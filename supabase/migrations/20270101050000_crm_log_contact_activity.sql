create or replace function crm_private.assert_contact_activity(p_activity jsonb, p_follow_up jsonb)
returns void
language plpgsql
stable
set search_path = ''
as $$
declare
  v_id constant text := '^[1-9][0-9]{0,17}$';
  v_instant constant text := '^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$';
begin
  if (p_activity ?& array['contact_id', 'channel', 'direction', 'occurred_at', 'summary']) is not true
    or not p_follow_up ?& array['text', 'due_date']
    or exists (
      select 1
      from jsonb_each(p_activity) as field
      where not case field.key
        when 'contact_id' then jsonb_typeof(field.value) = 'number' and field.value::text ~ v_id
        when 'deal_id' then field.value = 'null' or (jsonb_typeof(field.value) = 'number' and field.value::text ~ v_id)
        when 'channel' then field.value in ('"call"', '"text"', '"meeting"')
        when 'direction' then field.value in ('"inbound"', '"outbound"')
        when 'occurred_at' then jsonb_typeof(field.value) = 'string' and field.value #>> '{}' ~ v_instant
        when 'summary' then jsonb_typeof(field.value) = 'string'
        when 'outcome' then jsonb_typeof(field.value) in ('string', 'null')
        else false
      end
    )
    or exists (
      select 1
      from jsonb_each(p_follow_up) as field
      where not case field.key
        when 'text' then jsonb_typeof(field.value) = 'string'
        when 'due_date' then jsonb_typeof(field.value) = 'string' and field.value #>> '{}' ~ v_instant
        when 'type' then jsonb_typeof(field.value) in ('string', 'null')
        when 'sales_id' then field.value = 'null' or (jsonb_typeof(field.value) = 'number' and field.value::text ~ v_id)
        else false
      end
    )
  then
    raise data_exception;
  end if;

  perform (p_activity ->> 'occurred_at')::timestamptz, (p_follow_up ->> 'due_date')::timestamptz;
exception when data_exception then
  -- PostgreSQL's own message echoes the refused content.
  raise exception using errcode = '22023', message = 'invalid activity', hint = 'crm_activity_invalid';
end;
$$;

-- The UTC time zone gives one instant one request hash, whatever offset it was sent with.
create or replace function public.log_contact_activity(
  p_request_key text,
  p_activity jsonb,
  p_follow_up jsonb default null
)
returns table (event_id bigint, task_id bigint, replayed boolean)
language plpgsql
security invoker
set search_path = ''
set timezone = 'UTC'
as $$
declare
  v_operation constant text := 'log_contact_activity';
  v_facts jsonb;
  v_task jsonb;
  v_request_hash text;
  v_claim record;
  v_event record;
  v_is_task_replayed boolean;
  v_text text;
begin
  if crm_private.current_request_principal() not like 'user:%' then
    raise exception using errcode = '42501', message = 'unauthorized caller';
  end if;
  perform crm_private.assert_contact_activity(p_activity, p_follow_up);

  v_facts := jsonb_strip_nulls(
    p_activity - 'summary' || jsonb_build_object('occurred_at', (p_activity ->> 'occurred_at')::timestamptz)
  );
  v_task := jsonb_strip_nulls(p_follow_up || jsonb_build_object(
    'contact_id', p_activity -> 'contact_id',
    'deal_id', p_activity -> 'deal_id',
    'due_date', (p_follow_up ->> 'due_date')::timestamptz
  ));
  -- The summary is left out, because a retry can be reworded.
  v_request_hash := crm_private.request_payload_hash(v_facts || jsonb_build_object('follow_up', v_task));
  select * into v_claim
  from crm_private.claim_request_key(v_operation, p_request_key, v_request_hash);

  if v_claim.replayed then
    select stored.id, true as replayed into v_event
    from public.crm_activity_events as stored
    where stored.id = v_claim.result_entity_id;
  else
    if not exists (select 1 from public.contacts where id = (v_facts ->> 'contact_id')::bigint)
      or (v_facts ? 'deal_id' and not exists (select 1 from public.deals where id = (v_facts ->> 'deal_id')::bigint))
    then
      raise exception using errcode = 'P0002', message = 'contact or opportunity not found', hint = 'crm_activity_invalid';
    end if;

    if (v_facts ->> 'occurred_at')::timestamptz > now() + interval '5 minutes' then
      raise exception using errcode = '22023', message = 'activity time is in the future', hint = 'crm_activity_future';
    end if;

    foreach v_text in array array_remove(array[p_activity ->> 'summary', v_task ->> 'text'], null) loop
      if v_text !~ '\S' or length(v_text) > 500 then
        raise exception using errcode = '22023', message = 'invalid activity', hint = 'crm_activity_invalid';
      end if;
      if not crm_private.is_sales_summary(v_text) then
        raise exception using
          errcode = '22023',
          message = 'leave out patient, claim or account details',
          hint = 'crm_activity_sensitive';
      end if;
    end loop;

    select logged.event_id as id, logged.replayed into v_event
    from public.log_crm_activity(v_facts || jsonb_build_object(
      'source', 'manual',
      'source_event_id', auth.uid() || ':' || p_request_key,
      'summary', p_activity -> 'summary'
    )) as logged;
    perform crm_private.complete_request_key(
      v_operation, p_request_key, v_request_hash, 'crm_activity_events', v_event.id, gen_random_uuid()
    );
  end if;

  if v_task is not null then
    select saved.result_entity_id, saved.replayed into task_id, v_is_task_replayed
    from public.execute_crm_command(p_request_key, 'create_task', v_task) as saved;
  end if;

  if v_event.replayed is distinct from v_claim.replayed
    or v_is_task_replayed <> v_claim.replayed
  then
    raise exception using
      errcode = '23505',
      message = 'activity conflict: the request key was used for other records',
      hint = 'crm_activity_conflict';
  end if;

  event_id := v_event.id;
  replayed := v_claim.replayed;
  return next;
end;
$$;

revoke all on function crm_private.assert_contact_activity(jsonb, jsonb) from public, anon, authenticated, service_role;
grant execute on function crm_private.assert_contact_activity(jsonb, jsonb) to authenticated;

revoke all on function public.log_contact_activity(text, jsonb, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.log_contact_activity(text, jsonb, jsonb) to authenticated;

create or replace view public.company_timeline with (security_invoker = on) as
with current_company_contacts as not materialized (
  select id as contact_id, company_id from public.contacts where company_id is not null
  union
  select contact_id, company_id from public.contact_company_memberships
)
select
  entry.id,
  entry.company_id,
  entry.contact_id,
  entry.occurred_at,
  entry.entry_kind,
  entry.entry_group,
  case entry.actor_type when 'human' then 'person' when 'agent' then 'agent' end as actor_kind,
  case when entry.actor_type in ('human', 'agent') then entry.actor_sales_id end as actor_sales_id,
  entry.direction,
  entry.summary,
  entry.interest,
  entry.source_url,
  entry.note_id,
  entry.draft_id,
  entry.deal_id,
  entry.event_id,
  entry.inbox_address,
  entry.outcome
from (
  select
    'contact_note.' || note.id || '.' || member.company_id as id,
    member.company_id,
    note.contact_id,
    coalesce(note.date, created.occurred_at) as occurred_at,
    'note' as entry_kind,
    'note' as entry_group,
    case
      when note.sales_id is null then null
      when created.actor_type = 'agent' then 'agent'
      else 'human'
    end as actor_type,
    note.sales_id as actor_sales_id,
    null::text as direction,
    note.text as summary,
    null::text as interest,
    null::text as source_url,
    note.id as note_id,
    null::bigint as draft_id,
    null::bigint as deal_id,
    null::bigint as event_id,
    null::text as inbox_address,
    null::text as outcome
  from public.contact_notes as note
  join current_company_contacts as member on member.contact_id = note.contact_id
  left join lateral (
    select audit.occurred_at, audit.actor_type
    from public.crm_audit_events as audit
    where audit.entity_type = 'contact_notes' and audit.entity_id = note.id and audit.operation = 'insert'
    order by audit.occurred_at desc, audit.id desc
    limit 1
  ) as created on true
  union all
  select
    'event.' || event.id || '.' || linked.company_id as id,
    linked.company_id,
    linked.contact_id,
    event.occurred_at,
    event.channel as entry_kind,
    case event.channel when 'note' then 'note' else 'outreach' end as entry_group,
    event.actor_type,
    event.actor_sales_id,
    event.direction,
    event.summary,
    event.interest,
    event.source_url,
    null::bigint as note_id,
    null::bigint as draft_id,
    event.deal_id,
    event.id as event_id,
    case when event.direction = 'inbound' and event.company_id is not null and event.contact_id is null then (
      select case when count(*) = 1 then min(channel.value) end
      from public.contact_channels as channel
      where channel.company_id = event.company_id and channel.kind = 'email' and channel.retired_at is null
    ) end as inbox_address,
    event.outcome
  from (
    select id as event_id, company_id, contact_id
    from public.crm_activity_events
    where company_id is not null
    union all
    (
      select distinct on (person.event_id, member.company_id)
        person.event_id, member.company_id, person.contact_id
      from (
        select id as event_id, contact_id, true as is_own_contact
        from public.crm_activity_events
        where company_id is null
        union all
        select participant.event_id, participant.contact_id, false
        from public.crm_activity_participants as participant
        join public.crm_activity_events as attended on attended.id = participant.event_id
        where attended.company_id is null
      ) as person
      join current_company_contacts as member on member.contact_id = person.contact_id
      order by person.event_id, member.company_id, person.is_own_contact desc, person.contact_id
    )
  ) as linked
  join public.crm_activity_events as event on event.id = linked.event_id
  union all
  select
    'draft.' || addressed.draft_id || '.' || addressed.company_id as id,
    addressed.company_id,
    addressed.contact_id,
    addressed.prepared_at as occurred_at,
    'draft' as entry_kind,
    'outreach' as entry_group,
    addressed.actor_type,
    addressed.actor_sales_id,
    null::text as direction,
    addressed.subject as summary,
    null::text as interest,
    null::text as source_url,
    null::bigint as note_id,
    addressed.draft_id,
    null::bigint as deal_id,
    null::bigint as event_id,
    null::text as inbox_address,
    null::text as outcome
  from (
    select distinct on (draft.id, member.company_id)
      draft.id as draft_id, member.company_id, recipient.contact_id, recipient.subject,
      revision.prepared_at, revision.actor_type, revision.actor_sales_id
    from public.crm_outreach_draft_recipients as recipient
    join public.crm_outreach_draft_revisions as revision on revision.id = recipient.revision_id
    join public.crm_outreach_drafts as draft on draft.id = revision.draft_id
    join current_company_contacts as member on member.contact_id = recipient.contact_id
    order by draft.id, member.company_id, revision.revision_number, recipient.contact_id
  ) as addressed
  union all
  select
    'deal.' || deal.id || '.' || deal.company_id as id,
    deal.company_id,
    null::bigint as contact_id,
    deal.created_at as occurred_at,
    'deal_added' as entry_kind,
    'record' as entry_group,
    created.actor_type,
    created.actor_sales_id,
    null::text as direction,
    deal.name as summary,
    null::text as interest,
    null::text as source_url,
    null::bigint as note_id,
    null::bigint as draft_id,
    deal.id as deal_id,
    null::bigint as event_id,
    null::text as inbox_address,
    null::text as outcome
  from public.deals as deal
  left join lateral (
    select audit.actor_type, audit.actor_sales_id
    from public.crm_audit_events as audit
    where audit.entity_type = 'deals' and audit.entity_id = deal.id and audit.operation = 'insert'
    order by audit.occurred_at desc, audit.id desc
    limit 1
  ) as created on true
  union all
  select
    'deal_note.' || note.id || '.' || deal.company_id as id,
    deal.company_id,
    null::bigint as contact_id,
    coalesce(note.date, created.occurred_at) as occurred_at,
    'deal_note' as entry_kind,
    'note' as entry_group,
    case
      when note.sales_id is null then null
      when created.actor_type = 'agent' then 'agent'
      else 'human'
    end as actor_type,
    note.sales_id as actor_sales_id,
    null::text as direction,
    note.text as summary,
    null::text as interest,
    null::text as source_url,
    note.id as note_id,
    null::bigint as draft_id,
    deal.id as deal_id,
    null::bigint as event_id,
    null::text as inbox_address,
    null::text as outcome
  from public.deal_notes as note
  join public.deals as deal on deal.id = note.deal_id
  left join lateral (
    select audit.occurred_at, audit.actor_type
    from public.crm_audit_events as audit
    where audit.entity_type = 'deal_notes' and audit.entity_id = note.id and audit.operation = 'insert'
    order by audit.occurred_at desc, audit.id desc
    limit 1
  ) as created on true
  union all
  select
    'company.' || added.id || '.' || added.id as id,
    added.id as company_id,
    null::bigint as contact_id,
    added.created_at as occurred_at,
    'company_added' as entry_kind,
    'record' as entry_group,
    case
      when created.actor_type in ('human', 'agent') then created.actor_type
      when added.sales_id is not null then 'human'
    end as actor_type,
    case when created.actor_type in ('human', 'agent') then created.actor_sales_id else added.sales_id end as actor_sales_id,
    null::text as direction,
    null::text as summary,
    null::text as interest,
    null::text as source_url,
    null::bigint as note_id,
    null::bigint as draft_id,
    null::bigint as deal_id,
    null::bigint as event_id,
    null::text as inbox_address,
    null::text as outcome
  from public.companies as added
  left join lateral (
    select audit.actor_type, audit.actor_sales_id
    from public.crm_audit_events as audit
    where audit.entity_type = 'companies' and audit.entity_id = added.id and audit.operation = 'insert'
    order by audit.occurred_at desc, audit.id desc
    limit 1
  ) as created on true
) as entry
join public.companies as company on company.id = entry.company_id
where entry.occurred_at is not null;

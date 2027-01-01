alter table public.crm_activity_events
  add column outcome text
    constraint crm_activity_events_outcome_check
    check (
      outcome is null
      or (channel = 'call' and outcome in ('spoke', 'left_message', 'no_answer', 'wrong_number'))
      or (channel = 'meeting' and outcome in ('went_well', 'no_decision', 'did_not_show'))
    );

create or replace function public.log_crm_activity(p_event jsonb)
returns table (event_id bigint, replayed boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_principal constant text := crm_private.current_request_principal();
  v_is_member constant boolean := v_principal like 'user:%';
  v_required constant text[] := array['source', 'source_event_id', 'channel', 'direction', 'occurred_at', 'summary'];
  v_links constant text[] := array['contact_id', 'company_id', 'deal_id'];
  v_event public.crm_activity_events;
  v_stored public.crm_activity_events;
  v_constraint text;
begin
  if jsonb_typeof(p_event) is distinct from 'object'
    or not p_event ?& v_required
    or p_event ->> 'occurred_at' !~ '^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$'
    or exists (
      select 1
      from jsonb_each(case when jsonb_typeof(p_event) = 'object' then p_event else '{}' end) as field
      where not case
        when field.key = any (v_required) then jsonb_typeof(field.value) = 'string'
        when field.key = any (v_links) then jsonb_typeof(field.value) in ('number', 'null')
        when field.key in ('source_url', 'outcome') then jsonb_typeof(field.value) in ('string', 'null')
        else false
      end
    )
  then
    raise exception using errcode = '22023', message = 'invalid activity event', hint = 'crm_activity_invalid';
  end if;

  -- Constraint and cast failures are raised again with a fixed message, because PostgreSQL's own
  -- detail echoes the refused content.
  begin
    v_event := jsonb_populate_record(null::public.crm_activity_events, p_event);

    if v_is_member then
      v_event.actor_type := case
        when auth.jwt() -> 'app_metadata' ->> 'actor_type' = 'agent' then 'agent' else 'human'
      end;
      v_event.actor_sales_id := (select id from public.sales where user_id = auth.uid());
      v_event.fixture_run_id := crm_private.current_fixture_run_id();
    else
      v_event.actor_type := coalesce(nullif(current_setting('crm.audit_actor_type', true), ''), 'system');
      if v_event.actor_type not in ('agent', 'system') then
        raise exception using errcode = '22023', message = 'invalid crm.audit_actor_type';
      end if;
      v_event.fixture_run_id := coalesce(
        (select fixture_run_id from public.contacts where id = v_event.contact_id),
        (select fixture_run_id from public.companies where id = v_event.company_id)
      );
    end if;

    -- A repeated event stores nothing, and the deal it names may have been merged into another.
    if exists (
      select 1
      from public.crm_activity_events as stored
      where stored.source = v_event.source
        and stored.source_event_id = v_event.source_event_id
        and stored.fixture_run_id is not distinct from v_event.fixture_run_id
    ) then
      v_event.deal_id := null;
    end if;

    insert into public.crm_activity_events (
      source, source_event_id, channel, direction, occurred_at, summary, source_url,
      contact_id, company_id, deal_id, actor_type, actor_id, actor_sales_id, fixture_run_id, outcome
    ) values (
      v_event.source, v_event.source_event_id, v_event.channel, v_event.direction, v_event.occurred_at,
      btrim(v_event.summary, E' \t\r\n'), v_event.source_url,
      v_event.contact_id, v_event.company_id, v_event.deal_id,
      v_event.actor_type, substr(v_principal, strpos(v_principal, ':') + 1), v_event.actor_sales_id, v_event.fixture_run_id,
      v_event.outcome
    )
    on conflict do nothing
    returning * into v_stored;
  exception when check_violation or not_null_violation or data_exception then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint = 'crm_activity_events_outcome_check' then
      raise exception using
        errcode = '22023', message = 'invalid activity outcome', hint = 'crm_activity_outcome_invalid';
    end if;
    raise exception using errcode = '22023', message = 'invalid activity event', hint = 'crm_activity_invalid';
  end;

  if v_stored.id is not null then
    return query select v_stored.id, false;
    return;
  end if;

  select * into strict v_stored
  from public.crm_activity_events as stored
  where stored.source = v_event.source
    and stored.source_event_id = v_event.source_event_id
    and stored.fixture_run_id is not distinct from v_event.fixture_run_id;

  -- The summary and links are not compared: a retry can be reworded, and a merge moves the contact.
  if (v_stored.channel, v_stored.direction, v_stored.occurred_at)
    is distinct from (v_event.channel, v_event.direction, v_event.occurred_at)
  then
    raise exception using
      errcode = '23505',
      message = 'activity conflict: source event was logged with another channel, direction or time',
      hint = 'crm_activity_conflict';
  end if;

  return query select v_stored.id, true;
end;
$$;

create or replace function crm_private.advance_contact_last_seen()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.contacts
  set last_seen = new.occurred_at
  where id = new.contact_id and (last_seen is null or last_seen < new.occurred_at);
  return null;
end;
$$;

revoke all on function crm_private.advance_contact_last_seen() from public, anon, authenticated, service_role;

create or replace trigger advance_contact_last_seen
  after insert on public.crm_activity_events
  for each row
  when (new.source in ('manual', 'mcp') and new.contact_id is not null)
  execute function crm_private.advance_contact_last_seen();

create or replace view public.contact_timeline with (security_invoker = on) as
select
  entry.id,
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
  entry.outcome
from (
  select
    'contact_note.' || note.id || '.' || note.contact_id as id,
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
    null::text as outcome
  from public.contact_notes as note
  left join lateral (
    select audit.occurred_at, audit.actor_type
    from public.crm_audit_events as audit
    where audit.entity_type = 'contact_notes' and audit.entity_id = note.id and audit.operation = 'insert'
    order by audit.occurred_at desc, audit.id desc
    limit 1
  ) as created on true
  union all
  select
    'event.' || event.id || '.' || person.contact_id as id,
    person.contact_id,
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
    event.outcome
  from (
    select id as event_id, contact_id from public.crm_activity_events where contact_id is not null
    union
    select event_id, contact_id from public.crm_activity_participants where contact_id is not null
  ) as person
  join public.crm_activity_events as event on event.id = person.event_id
  union all
  select
    'draft.' || addressed.draft_id || '.' || addressed.contact_id as id,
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
    null::text as outcome
  from (
    select distinct on (recipient.contact_id, revision.draft_id)
      recipient.contact_id, revision.draft_id, recipient.subject,
      revision.prepared_at, revision.actor_type, revision.actor_sales_id
    from public.crm_outreach_draft_recipients as recipient
    join public.crm_outreach_draft_revisions as revision on revision.id = recipient.revision_id
    order by recipient.contact_id, revision.draft_id, revision.revision_number
  ) as addressed
  union all
  select
    'deal.' || deal.id || '.' || person.contact_id as id,
    person.contact_id,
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
    null::text as outcome
  from public.deals as deal
  cross join lateral (
    select distinct listed.contact_id
    from unnest(deal.contact_ids) as listed(contact_id)
    where listed.contact_id is not null
  ) as person
  left join lateral (
    select audit.actor_type, audit.actor_sales_id
    from public.crm_audit_events as audit
    where audit.entity_type = 'deals' and audit.entity_id = deal.id and audit.operation = 'insert'
    order by audit.occurred_at desc, audit.id desc
    limit 1
  ) as created on true
  union all
  select
    'contact.' || contact.id || '.' || contact.id as id,
    contact.id as contact_id,
    coalesce(contact.first_seen, created.occurred_at) as occurred_at,
    'contact_added' as entry_kind,
    'record' as entry_group,
    created.actor_type,
    created.actor_sales_id,
    null::text as direction,
    null::text as summary,
    null::text as interest,
    null::text as source_url,
    null::bigint as note_id,
    null::bigint as draft_id,
    null::bigint as deal_id,
    null::bigint as event_id,
    null::text as outcome
  from public.contacts as contact
  left join lateral (
    select audit.occurred_at, audit.actor_type, audit.actor_sales_id
    from public.crm_audit_events as audit
    where audit.entity_type = 'contacts' and audit.entity_id = contact.id and audit.operation = 'insert'
    order by audit.occurred_at desc, audit.id desc
    limit 1
  ) as created on true
) as entry
where entry.occurred_at is not null;

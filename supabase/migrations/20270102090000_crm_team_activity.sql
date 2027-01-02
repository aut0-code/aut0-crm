create index crm_activity_events_recent_idx
  on public.crm_activity_events (occurred_at desc, id desc);
create index contact_notes_recent_idx on public.contact_notes (date desc, id desc);
create index deals_recent_idx on public.deals (created_at desc, id desc);

-- The participants are read outside the union, so a limited page looks them up for its own rows only.
create or replace view public.team_activity with (security_invoker = on) as
select
  entry.id,
  entry.occurred_at,
  entry.entry_kind,
  entry.entry_group,
  case entry.actor_type when 'human' then 'person' when 'agent' then 'agent' end as actor_kind,
  case when entry.actor_type in ('human', 'agent') then entry.actor_sales_id end as actor_sales_id,
  case
    when entry.source = 'gmail' then 'gmail'
    when entry.source = 'google_calendar' then 'calendar'
    when entry.actor_type = 'agent' then 'agent'
    else 'manual'
  end as origin,
  entry.direction,
  entry.summary,
  entry.subject,
  entry.outcome,
  entry.interest,
  entry.source_url,
  entry.contact_ids || array(
    select participant.contact_id
    from public.crm_activity_participants as participant
    where participant.event_id = entry.event_id
      and participant.contact_id is not null
      and participant.contact_id <> all (entry.contact_ids)
    order by participant.contact_id
  ) as contact_ids,
  entry.company_id,
  entry.deal_id,
  entry.note_id,
  entry.draft_id,
  entry.event_id
from (
  select
    'contact_note.' || note.id as id,
    coalesce(note.date, created.occurred_at) as occurred_at,
    'note' as entry_kind,
    'note' as entry_group,
    case
      when note.sales_id is null then null
      when created.actor_type = 'agent' then 'agent'
      else 'human'
    end as actor_type,
    note.sales_id as actor_sales_id,
    null::text as source,
    null::text as direction,
    note.text as summary,
    null::text as subject,
    null::text as outcome,
    null::text as interest,
    null::text as source_url,
    array[note.contact_id] as contact_ids,
    null::bigint as company_id,
    null::bigint as deal_id,
    note.id as note_id,
    null::bigint as draft_id,
    null::bigint as event_id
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
    'event.' || event.id as id,
    event.occurred_at,
    event.channel as entry_kind,
    case event.channel when 'note' then 'note' else 'outreach' end as entry_group,
    event.actor_type,
    event.actor_sales_id,
    event.source,
    event.direction,
    event.summary,
    event.subject,
    event.outcome,
    event.interest,
    event.source_url,
    array_remove(array[event.contact_id], null) as contact_ids,
    event.company_id,
    event.deal_id,
    null::bigint as note_id,
    null::bigint as draft_id,
    event.id as event_id
  from public.crm_activity_events as event
  union all
  select
    'draft.' || revision.draft_id as id,
    revision.prepared_at as occurred_at,
    'draft' as entry_kind,
    'outreach' as entry_group,
    revision.actor_type,
    revision.actor_sales_id,
    null::text as source,
    null::text as direction,
    addressed.subjects[1] as summary,
    null::text as subject,
    null::text as outcome,
    null::text as interest,
    null::text as source_url,
    addressed.contact_ids,
    null::bigint as company_id,
    null::bigint as deal_id,
    null::bigint as note_id,
    revision.draft_id,
    null::bigint as event_id
  from public.crm_outreach_draft_revisions as revision
  cross join lateral (
    select
      array_agg(recipient.contact_id order by recipient.id) as contact_ids,
      array_agg(recipient.subject order by recipient.id) as subjects
    from public.crm_outreach_draft_recipients as recipient
    where recipient.revision_id = revision.id
  ) as addressed
  where revision.revision_number = 1
  union all
  select
    'deal.' || deal.id as id,
    deal.created_at as occurred_at,
    'deal_added' as entry_kind,
    'record' as entry_group,
    created.actor_type,
    created.actor_sales_id,
    null::text as source,
    null::text as direction,
    deal.name as summary,
    null::text as subject,
    null::text as outcome,
    null::text as interest,
    null::text as source_url,
    array(
      select listed.contact_id
      from unnest(deal.contact_ids) with ordinality as listed(contact_id, position)
      where listed.contact_id is not null
      group by listed.contact_id
      order by min(listed.position)
    ) as contact_ids,
    deal.company_id,
    deal.id as deal_id,
    null::bigint as note_id,
    null::bigint as draft_id,
    null::bigint as event_id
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
    'contact.' || contact.id as id,
    coalesce(contact.first_seen, created.occurred_at) as occurred_at,
    'contact_added' as entry_kind,
    'record' as entry_group,
    created.actor_type,
    created.actor_sales_id,
    null::text as source,
    null::text as direction,
    null::text as summary,
    null::text as subject,
    null::text as outcome,
    null::text as interest,
    null::text as source_url,
    array[contact.id] as contact_ids,
    contact.company_id,
    null::bigint as deal_id,
    null::bigint as note_id,
    null::bigint as draft_id,
    null::bigint as event_id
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

-- An open task more than 14 days overdue is abandoned, so it does not keep its deal off this list.
create or replace view public.quiet_deals with (security_invoker = on) as
select
  deal.id,
  deal.name,
  deal.stage,
  deal.company_id,
  deal.contact_ids,
  deal.sales_id,
  deal.amount,
  latest.last_activity_at
from public.deals as deal
cross join lateral (
  select greatest(
    deal.created_at,
    (select max(event.occurred_at) from public.crm_activity_events as event where event.deal_id = deal.id),
    (
      select max(newest.occurred_at)
      from unnest(deal.contact_ids) as listed(contact_id)
      cross join lateral (
        select event.occurred_at
        from public.crm_activity_events as event
        where event.contact_id = listed.contact_id and event.deal_id is null
        order by event.occurred_at desc
        limit 1
      ) as newest
    ),
    (
      select max(event.occurred_at)
      from public.crm_activity_participants as participant
      join public.crm_activity_events as event on event.id = participant.event_id
      where event.deal_id is null and participant.contact_id = any (deal.contact_ids)
    ),
    (select max(note.date) from public.deal_notes as note where note.deal_id = deal.id),
    (select max(note.date) from public.contact_notes as note where note.contact_id = any (deal.contact_ids))
  ) as last_activity_at
) as latest
where deal.archived_at is null
  and deal.stage not in ('won', 'lost')
  and latest.last_activity_at < now() - interval '14 days'
  and not exists (
    select 1
    from public.tasks as task
    where task.done_date is null
      and coalesce(task.due_date, task.created_at) >= now() - interval '14 days'
      and (task.deal_id = deal.id or (task.deal_id is null and task.contact_id = any (deal.contact_ids)))
  )
order by latest.last_activity_at, deal.id;

revoke all on table public.team_activity, public.quiet_deals from public, anon, authenticated, service_role;
grant select on table public.team_activity, public.quiet_deals to authenticated, service_role;

-- A null filter matches everything. A team_activity list matches these counts when it leaves out contact_added.
create or replace function public.team_activity_counts(
  p_since timestamptz,
  p_until timestamptz default null,
  p_entry_kinds text[] default null,
  p_direction text default null,
  p_actor_kind text default null,
  p_actor_sales_id bigint default null,
  p_origins text[] default null
)
returns table (
  total bigint,
  emails_sent bigint,
  replies bigint,
  interested_replies bigint,
  calls_and_texts bigint,
  conversations bigint,
  meetings_held bigint,
  meetings_accepted bigint
)
language plpgsql
stable
set search_path = ''
as $$
begin
  return query
  select
    count(*),
    count(*) filter (where entry.entry_kind = 'email' and entry.direction = 'outbound'),
    count(*) filter (where entry.entry_kind = 'email' and entry.direction = 'inbound'),
    count(*) filter (
      where entry.entry_kind = 'email' and entry.direction = 'inbound' and entry.interest = 'expressed'
    ),
    count(*) filter (where entry.entry_kind in ('call', 'text')),
    count(*) filter (where entry.entry_kind = 'call' and entry.outcome = 'spoke'),
    count(*) filter (
      where entry.entry_kind = 'meeting'
        and entry.occurred_at <= now()
        and entry.outcome is distinct from 'did_not_show'
    ),
    count(*) filter (where entry.interest = 'meeting_accepted')
  from public.team_activity as entry
  where entry.entry_kind <> 'contact_added'
    and (p_since is null or entry.occurred_at >= p_since)
    and (p_until is null or entry.occurred_at < p_until)
    and (p_entry_kinds is null or entry.entry_kind = any (p_entry_kinds))
    and (p_direction is null or entry.direction = p_direction)
    and (p_actor_kind is null or entry.actor_kind = p_actor_kind)
    and (p_actor_sales_id is null or entry.actor_sales_id = p_actor_sales_id)
    and (p_origins is null or entry.origin = any (p_origins));
end;
$$;

revoke all on function
  public.team_activity_counts(timestamptz, timestamptz, text[], text, text, bigint, text[])
from public, anon;
grant execute on function
  public.team_activity_counts(timestamptz, timestamptz, text[], text, text, bigint, text[])
to authenticated, service_role;

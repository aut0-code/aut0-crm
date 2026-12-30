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
  entry.event_id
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
    event.id as event_id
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
    first_revision.prepared_at as occurred_at,
    'draft' as entry_kind,
    'outreach' as entry_group,
    first_revision.actor_type,
    first_revision.actor_sales_id,
    null::text as direction,
    addressed.subject as summary,
    null::text as interest,
    null::text as source_url,
    null::bigint as note_id,
    addressed.draft_id,
    null::bigint as deal_id,
    null::bigint as event_id
  from (
    select distinct on (recipient.contact_id, revision.draft_id)
      recipient.contact_id, revision.draft_id, recipient.subject
    from public.crm_outreach_draft_recipients as recipient
    join public.crm_outreach_draft_revisions as revision on revision.id = recipient.revision_id
    order by recipient.contact_id, revision.draft_id, revision.revision_number
  ) as addressed
  join public.crm_outreach_draft_revisions as first_revision
    on first_revision.draft_id = addressed.draft_id and first_revision.revision_number = 1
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
    null::bigint as event_id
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

revoke all on table public.contact_timeline from public, anon, authenticated, service_role;
grant select on table public.contact_timeline to authenticated, service_role;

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
  entry.outcome,
  entry.subject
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
    null::text as outcome,
    null::text as subject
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
    event.outcome,
    event.subject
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
    null::text as outcome,
    null::text as subject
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
    null::text as outcome,
    null::text as subject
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
    null::text as outcome,
    null::text as subject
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
  entry.outcome,
  entry.subject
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
    null::text as outcome,
    null::text as subject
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
    event.outcome,
    event.subject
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
    null::text as outcome,
    null::text as subject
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
    null::text as outcome,
    null::text as subject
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
    null::text as outcome,
    null::text as subject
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
    null::text as outcome,
    null::text as subject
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

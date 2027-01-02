--
-- Views
-- This file declares all views in the public schema.
--

create or replace view public.activity_log with (security_invoker = on) as
select
    ('company.' || c.id || '.created') as id,
    'company.created' as type,
    c.created_at as date,
    c.id as company_id,
    c.sales_id,
    (to_jsonb(c.*) - 'fts')::json as company,
    null::json as contact,
    null::json as deal,
    null::json as contact_note,
    null::json as deal_note
from public.companies c
union all
select
    ('contact.' || co.id || '.created') as id,
    'contact.created' as type,
    co.first_seen as date,
    co.company_id,
    co.sales_id,
    null::json as company,
    (to_jsonb(co.*) - 'fts')::json as contact,
    null::json as deal,
    null::json as contact_note,
    null::json as deal_note
from public.contacts co
union all
select
    ('contactNote.' || cn.id || '.created') as id,
    'contactNote.created' as type,
    cn.date,
    co.company_id,
    cn.sales_id,
    null::json as company,
    null::json as contact,
    null::json as deal,
    (to_jsonb(cn.*) - 'fts')::json as contact_note,
    null::json as deal_note
from public.contact_notes cn
    left join public.contacts co on co.id = cn.contact_id
union all
select
    ('deal.' || d.id || '.created') as id,
    'deal.created' as type,
    d.created_at as date,
    d.company_id,
    d.sales_id,
    null::json as company,
    null::json as contact,
    (to_jsonb(d.*) - 'fts')::json as deal,
    null::json as contact_note,
    null::json as deal_note
from public.deals d
union all
select
    ('dealNote.' || dn.id || '.created') as id,
    'dealNote.created' as type,
    dn.date,
    d.company_id,
    dn.sales_id,
    null::json as company,
    null::json as contact,
    null::json as deal,
    null::json as contact_note,
    (to_jsonb(dn.*) - 'fts')::json as deal_note
from public.deal_notes dn
    left join public.deals d on d.id = dn.deal_id;

create or replace view public.companies_summary with (security_invoker = on) as
select
    c.id,
    c.created_at,
    c.name,
    c.sector,
    c.size,
    c.linkedin_url,
    c.website,
    c.phone_number,
    c.address,
    c.zipcode,
    c.city,
    c.state_abbr,
    c.sales_id,
    c.context_links,
    c.country,
    c.description,
    c.revenue,
    c.tax_identifier,
    c.logo,
    count(distinct d.id) as nb_deals,
    count(distinct co.id) as nb_contacts,
    c.company_type,
    c.vendor_arrangement,
    c.vendor_name,
    c.vendor_type,
    c.vendor_company_id,
    c.vendor_handles,
    c.vendor_known,
    c.vendor_source,
    c.vendor_learned_on,
    c.vendor_recorded_by
from public.companies c
    left join public.deals d on c.id = d.company_id
    left join public.contacts co on c.id = co.company_id
group by c.id;

create or replace view public.contacts_summary with (security_invoker = on) as
select
    co.id,
    co.first_name,
    co.last_name,
    co.gender,
    co.title,
    co.background,
    co.avatar,
    co.first_seen,
    co.last_seen,
    co.has_newsletter,
    co.status,
    co.tags,
    co.company_id,
    co.sales_id,
    co.linkedin_url,
    co.email_jsonb,
    co.phone_jsonb,
    (jsonb_path_query_array(co.email_jsonb, '$[*]."email"'))::text as email_fts,
    (jsonb_path_query_array(co.phone_jsonb, '$[*]."number"'))::text as phone_fts,
    c.name as company_name,
    count(distinct t.id) filter (where t.done_date is null) as nb_tasks
from public.contacts co
    left join public.tasks t on co.id = t.contact_id
    left join public.companies c on co.company_id = c.id
group by co.id, c.name;

create or replace view public.contact_identifier_conflicts with (security_invoker = on) as
select
  'shared_value' as reason,
  type,
  array[value] as identifier_values,
  array_agg(contact_id order by contact_id) as contact_ids
from public.contact_identifiers
group by type, value
having count(*) > 1
union all
select
  'multiple_npis' as reason,
  type,
  array_agg(value order by value) as identifier_values,
  array[contact_id] as contact_ids
from public.contact_identifiers
where type = 'npi'
group by type, contact_id
having count(*) > 1;

-- Emails and numbers on contact and company records count as channels, unless
-- contact_channels has an entry for that owner and value that overrides the record.
create or replace view public.contact_channel_entries with (security_invoker = on) as
select
  contact_id,
  company_id,
  kind,
  value,
  crm_private.channel_key(kind, value) as channel_key,
  retired_at
from public.contact_channels
union all
select
  field.contact_id,
  field.company_id,
  field.kind,
  field.value,
  field.channel_key,
  null::timestamptz as retired_at
from (
  select co.id as contact_id, null::bigint as company_id, listed.*
  from public.contacts co, crm_private.record_channels(to_jsonb(co)) as listed
  union all
  select null, c.id, listed.*
  from public.companies c, crm_private.record_channels(to_jsonb(c)) as listed
) as field
where not exists (
  select 1
  from public.contact_channels saved
  where (saved.contact_id = field.contact_id or saved.company_id = field.company_id)
    and saved.kind = field.kind
    and crm_private.channel_key(saved.kind, saved.value) = field.channel_key
    and not saved.removed_from_record
);

create or replace view public.contact_reachable_channels with (security_invoker = on) as
select contact_id, 'direct' as scope, null::bigint as company_id, kind, value
from public.contact_channel_entries
where contact_id is not null and retired_at is null
union
select link.contact_id, 'shared' as scope, entry.company_id, entry.kind, entry.value
from public.contact_channel_entries entry
join (
  select id as contact_id, company_id from public.contacts
  union
  select contact_id, company_id from public.contact_company_memberships
) as link on link.company_id = entry.company_id
where entry.retired_at is null;

-- Reachability only. It does not grant permission to contact someone.
create or replace view public.contact_reachability with (security_invoker = on) as
select
  co.id as contact_id,
  exists (
    select 1 from public.contact_reachable_channels channel where channel.contact_id = co.id
  ) as is_contactable
from public.contacts co;

-- Restrictions only. An eligible channel still needs an approval before anyone uses it.
create or replace view public.contact_outreach_eligibility with (security_invoker = on) as
select
  channel.contact_id,
  channel.scope,
  channel.company_id,
  channel.kind,
  channel.value,
  not (flags.contact_restricted or flags.channel_restricted) as is_eligible,
  case
    when channel.scope = 'shared' and flags.channel_restricted then 'channel_restricted'
    when flags.contact_restricted then 'contact_restricted'
    when flags.channel_restricted then 'channel_restricted'
  end as denial
from public.contact_reachable_channels channel
cross join lateral (
  select
    exists (
      select 1 from public.contact_restrictions restriction where restriction.contact_id = channel.contact_id
    ) as contact_restricted,
    crm_private.is_restricted_channel(channel.kind, channel.value) as channel_restricted
) as flags;

create or replace view public.crm_outreach_approval_state with (security_invoker = on) as
select
  draft.id as draft_id,
  draft.current_revision_id,
  revision.content_hash as current_content_hash,
  decision.id as decision_id,
  decision.decision,
  decision.decided_at,
  decision.decider_user_id,
  coalesce(decision.decision = 'approved', false) as is_approved
from public.crm_outreach_drafts as draft
join public.crm_outreach_draft_revisions as revision on revision.id = draft.current_revision_id
left join public.crm_outreach_approval_decisions as decision on decision.revision_id = draft.current_revision_id;

create or replace view public.crm_outreach_recipient_restrictions with (security_invoker = on) as
select
  recipient.id as recipient_id,
  restriction.reason_code
from public.crm_outreach_draft_recipients as recipient
cross join lateral crm_private.contact_merge_chain(recipient.contact_id) as merged(contact_id)
join public.contact_restrictions as restriction on restriction.contact_id = merged.contact_id;

-- One row per address and fixture run, because a run's contacts must not decide who owns an address in another.
-- contact_id is null when the address cannot identify one person. Retired entries still
-- count as owners, so retiring a shared address never hands its replies to one contact.
create or replace view public.email_reply_matches with (security_invoker = on) as
select
  entry.channel_key as email,
  case
    when count(entry.company_id) = 0
      and count(distinct entry.contact_id) = 1
      and bool_or(entry.retired_at is null)
    then min(entry.contact_id)
  end as contact_id,
  coalesce(contact.fixture_run_id, company.fixture_run_id) as fixture_run_id
from public.contact_channel_entries entry
left join public.contacts contact on contact.id = entry.contact_id
left join public.companies company on company.id = entry.company_id
where entry.kind = 'email'
group by entry.channel_key, coalesce(contact.fixture_run_id, company.fixture_run_id);

-- anon reads this before login, but RLS hides sales from anon: the definer
-- functions expose only whether a user exists and whether a fixture one does.
create or replace view public.init_state with (security_invoker = on) as
select
  public.is_initialized()::integer::bigint as is_initialized,
  public.has_fixture_sales() as has_fixture_sales;

-- One row for each source that has a snapshot, from its latest one with the manual edits applied.
-- A contact with manual edits and no snapshot has one row with a null source.
create or replace view public.contact_research with (security_invoker = on) as
select
  co.id as contact_id,
  imported.source,
  imported.source_id,
  imported.snapshot_key,
  imported.captured_at,
  imported.scores::jsonb as scores,
  nullif(coalesce(edited.sales_profile, imported.sales_profile), '') as sales_profile,
  coalesce(edited.in_working_cohort, imported.in_working_cohort) as in_working_cohort,
  coalesce(imported.relationship_flags, '{}')::jsonb || coalesce(edited.relationship_flags, '{}')::jsonb as relationship_flags,
  array_remove(array[
    case when edited.sales_profile is not null then 'sales_profile' end,
    case when edited.in_working_cohort is not null then 'in_working_cohort' end,
    case when edited.relationship_flags <> '{}' then 'relationship_flags' end
  ], null) as edited_fields,
  (
    select coalesce(jsonb_agg(jsonb_build_object('company_id', link.company_id, 'role', link.role) order by link.company_id), '[]')
    from (
      select company_id, role from public.contact_company_memberships where contact_id = co.id
      union all
      select co.company_id, null
      where co.company_id is not null and not exists (
        select 1 from public.contact_company_memberships where contact_id = co.id and company_id = co.company_id
      )
    ) as link
  ) as firm_links
from public.contacts co
left join (
  select distinct on (snapshot.contact_source_id) origin.contact_id, origin.source, origin.source_id, snapshot.*
  from public.contact_research_snapshots snapshot
  join public.contact_sources origin on origin.id = snapshot.contact_source_id
  order by snapshot.contact_source_id, snapshot.captured_at desc, snapshot.id desc
) as imported on imported.contact_id = co.id
left join public.contact_research_edits edited on edited.contact_id = co.id
where imported.contact_id is not null or edited.contact_id is not null;

create or replace view public.crm_customer_setups_summary with (security_invoker = on) as
select
  setup.id,
  setup.deal_id,
  setup.company_id,
  setup.status,
  setup.followup_task_id,
  setup.fixture_run_id,
  setup.created_at,
  setup.updated_at,
  setup.customer_id,
  setup.draft,
  setup.version,
  setup.invited_at,
  setup.onboarded_on,
  setup.first_used_on,
  customer.name as customer_name,
  customer.name_confirmed_at as customer_name_confirmed_at,
  candidates.contact_ids as candidate_contact_ids,
  candidates.contacts as candidate_contacts,
  invitations.entries as invitations,
  customer.app_org_id,
  customer.app_linked_at,
  customer.app_progress_seq,
  setup.accepted_at,
  invitation_progress.entries as invitation_progress
from public.crm_customer_setups as setup
join public.deals as deal on deal.id = setup.deal_id
left join public.crm_customers as customer on customer.id = setup.customer_id
cross join lateral (
  select
    coalesce(array_agg(contact.id order by listed.position, contact.id), '{}') as contact_ids,
    coalesce(jsonb_agg(jsonb_build_object(
      'id', contact.id, 'first_name', contact.first_name, 'last_name', contact.last_name, 'title', contact.title
    ) order by listed.position, contact.id), '[]') as contacts
  from (
    select unnest(deal.contact_ids)
    union
    select id from public.contacts where company_id = setup.company_id
    union
    select contact_id from public.contact_company_memberships where company_id = setup.company_id
  ) as candidate(id)
  join public.contacts as contact on contact.id = candidate.id
  cross join lateral (select array_position(deal.contact_ids, contact.id) as position) as listed
  where contact.fixture_run_id is not distinct from setup.fixture_run_id
) as candidates
cross join lateral (
  select coalesce(jsonb_agg(jsonb_build_object(
    'contact_id', person.contact_id,
    'state', coalesce(latest.state, 'not_sent'),
    'attempt', latest.attempt,
    'failure_code', latest.failure_code,
    'settled_at', latest.settled_at
  ) order by person.contact_id), '[]') as entries
  from (
    select case when selected.contact_id::text ~ '^-?[0-9]{1,18}$' then selected.contact_id::bigint end
    from jsonb_array_elements(
      case jsonb_typeof(setup.draft -> 'selected_contact_ids')
        when 'array' then setup.draft -> 'selected_contact_ids' else '[]'
      end
    ) as selected(contact_id)
    union
    select contact_id from public.crm_customer_setup_requests
    where setup_id = setup.id and customer_id = setup.customer_id and kind = 'invite'
  ) as person(contact_id)
  left join lateral (
    select request.state, request.attempt, request.failure_code, request.settled_at
    from public.crm_customer_setup_requests as request
    where request.setup_id = setup.id and request.customer_id = setup.customer_id and request.kind = 'invite'
      and request.contact_id = person.contact_id
    order by request.attempt desc
    limit 1
  ) as latest on true
  where person.contact_id is not null
) as invitations
cross join lateral (
  select coalesce(jsonb_agg(jsonb_build_object(
    'contact_id', request.contact_id,
    'accepted_at', request.accepted_at,
    'onboarded_at', request.onboarded_at,
    'first_used_at', request.first_used_at
  ) order by request.contact_id), '[]') as entries
  from public.crm_customer_setup_requests as request
  where request.setup_id = setup.id and request.customer_id = setup.customer_id and request.kind = 'invite'
    and request.state = 'succeeded'
) as invitation_progress;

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

-- An event recorded for a company stays there when its contact moves. Entries without one follow the contact.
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

create or replace view public.sales_report with (security_invoker = on) as
select totals.*
from crm_private.report_totals(null) totals
where current_user = 'service_role' or (select public.is_active_sale());

create or replace function crm_private.sales_report_for_run(p_run_id text)
returns setof public.sales_report
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_run_id is null or btrim(p_run_id) = '' then
    raise exception 'A fixture run id is required' using errcode = '22023';
  end if;

  if crm_private.current_fixture_run_id() is distinct from p_run_id and not public.is_admin() then
    raise exception 'Not allowed to read this fixture run' using errcode = '42501';
  end if;

  if not exists (select 1 from public.fixture_runs where run_id = p_run_id) then
    raise exception 'Unknown fixture run' using errcode = '22023';
  end if;

  return query select * from crm_private.report_totals(p_run_id);
end;
$$;

create or replace function public.get_sales_report(p_test_mode boolean default false, p_fixture_run_id text default null)
returns setof public.sales_report
language plpgsql
stable
set search_path = ''
as $$
begin
  if p_test_mode is null then
    raise exception 'Report mode is required' using errcode = '22023';
  end if;

  if not p_test_mode then
    if p_fixture_run_id is not null then
      raise exception 'A fixture run id requires test mode' using errcode = '22023';
    end if;
    if current_user <> 'service_role' and not public.is_active_sale() then
      raise exception 'Not allowed to read the sales report' using errcode = '42501';
    end if;
    return query select * from public.sales_report;
    return;
  end if;

  if current_user <> 'service_role' then
    return query select * from crm_private.sales_report_for_run(p_fixture_run_id);
    return;
  end if;

  if not exists (select 1 from public.fixture_runs where run_id = p_fixture_run_id) then
    raise exception 'Unknown fixture run' using errcode = '22023';
  end if;
  return query select * from crm_private.report_totals(p_fixture_run_id);
end;
$$;

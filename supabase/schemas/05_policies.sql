--
-- Row Level Security
-- This file declares RLS policies for all tables.
--

-- Enable RLS on all tables
alter table public.companies enable row level security;
alter table public.contacts enable row level security;
alter table public.contact_sources enable row level security;
alter table public.contact_identifiers enable row level security;
alter table public.contact_company_memberships enable row level security;
alter table public.rcm_practice_links enable row level security;
alter table public.crm_request_keys enable row level security;
alter table public.crm_google_sync_cursors enable row level security;
alter table public.contact_channels enable row level security;
alter table public.contact_restrictions enable row level security;
alter table public.contact_research_snapshots enable row level security;
alter table public.crm_activity_participants enable row level security;
alter table public.crm_activity_events enable row level security;
alter table public.crm_match_queue enable row level security;
alter table public.crm_customers enable row level security;
alter table public.crm_customer_setups enable row level security;
alter table public.crm_customer_setup_requests enable row level security;
alter table public.crm_outreach_drafts enable row level security;
alter table public.crm_outreach_draft_revisions enable row level security;
alter table public.crm_outreach_draft_recipients enable row level security;
alter table public.crm_outreach_approval_decisions enable row level security;
alter table public.crm_delivery_attempts enable row level security;
alter table public.crm_import_batches enable row level security;
alter table public.crm_import_batch_rows enable row level security;
alter table public.crm_calendar_copies enable row level security;
alter table public.contact_research_edits enable row level security;
alter table public.contact_notes enable row level security;
alter table public.deals enable row level security;
alter table public.deal_notes enable row level security;
alter table public.sales enable row level security;
alter table public.tags enable row level security;
alter table public.tasks enable row level security;
alter table public.configuration enable row level security;
alter table public.favicons_excluded_domains enable row level security;
alter table public.user_invitations enable row level security;
alter table public.fixture_runs enable row level security;
alter table public.crm_audit_events enable row level security;
alter table crm_private.pending_audit_histories enable row level security;
alter table crm_private.gmail_message_copies enable row level security;
alter table crm_private.gmail_held_participants enable row level security;
alter table crm_private.calendar_held_meetings enable row level security;
alter table crm_private.calendar_guest_lists enable row level security;
alter table crm_private.aut0_app_simulator enable row level security;
alter table crm_private.contact_merges enable row level security;

-- Companies
create policy "Enable read access for authenticated users" on public.companies for select to authenticated using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
create policy "Enable insert for authenticated users only" on public.companies for insert to authenticated with check ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
create policy "Enable update for authenticated users only" on public.companies for update to authenticated using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id())) with check ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
create policy "Company Delete Policy" on public.companies for delete to authenticated using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

-- Contacts
create policy "Enable read access for authenticated users" on public.contacts for select to authenticated using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
create policy "Enable insert for authenticated users only" on public.contacts for insert to authenticated with check ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
create policy "Enable update for authenticated users only" on public.contacts for update to authenticated using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id())) with check ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
create policy "Contact Delete Policy" on public.contacts for delete to authenticated using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

-- Contact sources and identifiers
create policy "CRM members manage contact sources" on public.contact_sources
  for all to authenticated
  using (
    (select crm_private.is_crm_member())
    and exists (
      select 1 from public.contacts c
      where c.id = contact_sources.contact_id
        and c.fixture_run_id is not distinct from (select crm_private.current_fixture_run_id())
    )
  )
  with check (
    (select crm_private.is_crm_member())
    and exists (
      select 1 from public.contacts c
      where c.id = contact_sources.contact_id
        and c.fixture_run_id is not distinct from (select crm_private.current_fixture_run_id())
    )
  );
create policy "CRM members manage contact identifiers" on public.contact_identifiers
  for all to authenticated
  using (
    (select crm_private.is_crm_member())
    and exists (
      select 1 from public.contacts c
      where c.id = contact_identifiers.contact_id
        and c.fixture_run_id is not distinct from (select crm_private.current_fixture_run_id())
    )
  )
  with check (
    (select crm_private.is_crm_member())
    and exists (
      select 1 from public.contacts c
      where c.id = contact_identifiers.contact_id
        and c.fixture_run_id is not distinct from (select crm_private.current_fixture_run_id())
    )
  );

-- Contact company memberships
create policy "CRM members manage memberships" on public.contact_company_memberships
  for all to authenticated
  using (
    (select crm_private.is_crm_member())
    and exists (
      select 1 from public.contacts c
      where c.id = contact_company_memberships.contact_id
        and c.fixture_run_id is not distinct from (select crm_private.current_fixture_run_id())
    )
    and exists (
      select 1 from public.companies c
      where c.id = contact_company_memberships.company_id
        and c.fixture_run_id is not distinct from (select crm_private.current_fixture_run_id())
    )
  )
  with check (
    (select crm_private.is_crm_member())
    and exists (
      select 1 from public.contacts c
      where c.id = contact_company_memberships.contact_id
        and c.fixture_run_id is not distinct from (select crm_private.current_fixture_run_id())
    )
    and exists (
      select 1 from public.companies c
      where c.id = contact_company_memberships.company_id
        and c.fixture_run_id is not distinct from (select crm_private.current_fixture_run_id())
    )
  );

-- Contact channels
create policy "CRM members read contact channels" on public.contact_channels
  for select to authenticated
  using (
    exists (select 1 from public.contacts c where c.id = contact_channels.contact_id)
    or exists (select 1 from public.companies c where c.id = contact_channels.company_id)
  );
create policy "CRM members add contact channels" on public.contact_channels
  for insert to authenticated
  with check (
    exists (select 1 from public.contacts c where c.id = contact_channels.contact_id)
    or exists (select 1 from public.companies c where c.id = contact_channels.company_id)
  );
create policy "CRM members retire contact channels" on public.contact_channels
  for update to authenticated
  using (
    retired_at is null
    and (
      exists (select 1 from public.contacts c where c.id = contact_channels.contact_id)
      or exists (select 1 from public.companies c where c.id = contact_channels.company_id)
    )
  )
  with check (true);

create policy "CRM members read contact restrictions" on public.contact_restrictions
  for select to authenticated
  using (exists (select 1 from public.contacts c where c.id = contact_restrictions.contact_id));
create policy "CRM members add contact restrictions" on public.contact_restrictions
  for insert to authenticated
  with check (exists (select 1 from public.contacts c where c.id = contact_restrictions.contact_id));

-- Contact research
create policy "CRM members read research snapshots" on public.contact_research_snapshots
  for select to authenticated
  using (exists (select 1 from public.contact_sources s where s.id = contact_research_snapshots.contact_source_id));
create policy "CRM members manage research edits" on public.contact_research_edits
  for all to authenticated
  using (exists (select 1 from public.contacts c where c.id = contact_research_edits.contact_id))
  with check (exists (select 1 from public.contacts c where c.id = contact_research_edits.contact_id));

-- Activity participants
create policy "CRM members read activity participants" on public.crm_activity_participants
  for select to authenticated
  using (exists (select 1 from public.crm_activity_events e where e.id = crm_activity_participants.event_id));

create policy "CRM members reassign activity participants" on public.crm_activity_participants
  for update to authenticated
  using (exists (select 1 from public.crm_activity_events e where e.id = crm_activity_participants.event_id))
  with check (exists (select 1 from public.contacts c where c.id = crm_activity_participants.contact_id));

-- Participants of held Gmail messages, for contact merges
create policy "CRM members read held participants" on crm_private.gmail_held_participants
  for select to authenticated
  using (exists (select 1 from public.contacts c where c.id = gmail_held_participants.contact_id));

create policy "CRM members reassign held participants" on crm_private.gmail_held_participants
  for update to authenticated
  using (exists (select 1 from public.contacts c where c.id = gmail_held_participants.contact_id))
  with check (exists (select 1 from public.contacts c where c.id = gmail_held_participants.contact_id));

create policy "CRM members record contact merges" on crm_private.contact_merges
  for insert to authenticated
  with check (
    exists (select 1 from public.contacts c where c.id = contact_merges.loser_id)
    and exists (select 1 from public.contacts c where c.id = contact_merges.winner_id)
  );

-- Activity events
create policy "CRM members read activity events" on public.crm_activity_events
  for select to authenticated
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

create policy "CRM members reassign activity events" on public.crm_activity_events
  for update to authenticated
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()))
  with check (exists (select 1 from public.contacts c where c.id = crm_activity_events.contact_id));

-- Match queue
create policy "CRM members read match queue" on public.crm_match_queue
  for select to authenticated
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

-- Customer setups
create policy "CRM members read customers" on public.crm_customers
  for select to authenticated
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
create policy "CRM members read customer setups" on public.crm_customer_setups
  for select to authenticated
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
create policy "CRM members read customer setup requests" on public.crm_customer_setup_requests
  for select to authenticated
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

-- Outreach drafts
create policy "CRM members read outreach drafts" on public.crm_outreach_drafts
  for select to authenticated
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

create policy "CRM members read outreach draft revisions" on public.crm_outreach_draft_revisions
  for select to authenticated
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

create policy "CRM members read outreach draft recipients" on public.crm_outreach_draft_recipients
  for select to authenticated
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

create policy "CRM members read outreach decisions" on public.crm_outreach_approval_decisions
  for select to authenticated
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

create policy "CRM members read delivery attempts" on public.crm_delivery_attempts
  for select to authenticated
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

-- Contact Notes
create policy "Enable read access for authenticated users" on public.contact_notes for select to authenticated using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
create policy "Enable insert for authenticated users only" on public.contact_notes for insert to authenticated with check ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
create policy "Contact Notes Update policy" on public.contact_notes for update to authenticated using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id())) with check ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
create policy "Contact Notes Delete Policy" on public.contact_notes for delete to authenticated using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

-- Deals
create policy "Enable read access for authenticated users" on public.deals for select to authenticated using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
create policy "Enable insert for authenticated users only" on public.deals for insert to authenticated with check ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
create policy "Enable update for authenticated users only" on public.deals for update to authenticated using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id())) with check ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
create policy "Deals Delete Policy" on public.deals for delete to authenticated using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

-- Deal Notes
create policy "Enable read access for authenticated users" on public.deal_notes for select to authenticated using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
create policy "Enable insert for authenticated users only" on public.deal_notes for insert to authenticated with check ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
create policy "Deal Notes Update Policy" on public.deal_notes for update to authenticated using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id())) with check ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
create policy "Deal Notes Delete Policy" on public.deal_notes for delete to authenticated using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

-- Sales
create policy "Enable read access for authenticated users" on public.sales for select to authenticated using (user_id = (select auth.uid()) or ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id())));

-- Tags
create policy "Enable read access for authenticated users" on public.tags for select to authenticated using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
create policy "Enable insert for authenticated users only" on public.tags for insert to authenticated with check ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
create policy "Enable update for authenticated users only" on public.tags for update to authenticated using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id())) with check ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
create policy "Enable delete for authenticated users only" on public.tags for delete to authenticated using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

-- Tasks
create policy "Enable read access for authenticated users" on public.tasks for select to authenticated using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
create policy "Enable insert for authenticated users only" on public.tasks for insert to authenticated with check ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
create policy "Task Update Policy" on public.tasks for update to authenticated using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id())) with check ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
create policy "Task Delete Policy" on public.tasks for delete to authenticated using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

-- Configuration (admin-only for writes)
create policy "Enable read for authenticated" on public.configuration for select to authenticated using (true);
create policy "Enable insert for admins" on public.configuration for insert to authenticated with check ((select public.is_admin()));
create policy "Enable update for admins" on public.configuration for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));

-- Favicons excluded domains
create policy "Enable read access for authenticated users" on public.favicons_excluded_domains for select to authenticated using (true);
create policy "Enable access for authenticated users only" on public.favicons_excluded_domains to authenticated using ((select public.is_active_sale())) with check ((select public.is_active_sale()));

create policy "Active members read audit events" on public.crm_audit_events for select to authenticated using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

create policy "CRM members manage RCM links" on public.rcm_practice_links
  for all to authenticated
  using (
    (select crm_private.is_crm_member())
    and exists (
      select 1 from public.companies c
      where c.id = rcm_practice_links.rcm_company_id
        and c.fixture_run_id is not distinct from (select crm_private.current_fixture_run_id())
    )
    and exists (
      select 1 from public.companies c
      where c.id = rcm_practice_links.practice_company_id
        and c.fixture_run_id is not distinct from (select crm_private.current_fixture_run_id())
    )
  )
  with check (
    (select crm_private.is_crm_member())
    and exists (
      select 1 from public.companies c
      where c.id = rcm_practice_links.rcm_company_id
        and c.fixture_run_id is not distinct from (select crm_private.current_fixture_run_id())
    )
    and exists (
      select 1 from public.companies c
      where c.id = rcm_practice_links.practice_company_id
        and c.fixture_run_id is not distinct from (select crm_private.current_fixture_run_id())
    )
  );

create policy "Active members read own request keys"
  on public.crm_request_keys
  for select
  to authenticated
  using (
    (select crm_private.is_crm_member())
    and principal_id = 'user:' || (select auth.uid())::text
  );

create policy "Active members read sync status"
  on public.crm_google_sync_cursors
  for select
  to authenticated
  using ((select crm_private.is_crm_member()));

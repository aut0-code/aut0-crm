--
-- Triggers
-- This file declares all triggers.
--

-- Auto-populate sales_id from current auth user on insert
create or replace trigger set_company_sales_id_trigger
    before insert on public.companies
    for each row execute function public.set_sales_id_default();

create or replace trigger set_contact_sales_id_trigger
    before insert on public.contacts
    for each row execute function public.set_sales_id_default();

create or replace trigger set_contact_notes_sales_id_trigger
    before insert on public.contact_notes
    for each row execute function public.set_sales_id_default();

create or replace trigger set_deal_sales_id_trigger
    before insert on public.deals
    for each row execute function public.set_sales_id_default();

create or replace trigger set_deal_notes_sales_id_trigger
    before insert on public.deal_notes
    for each row execute function public.set_sales_id_default();

create or replace trigger set_task_sales_id_trigger
    before insert on public.tasks
    for each row execute function public.set_sales_id_default();

-- Auto-fetch company logo from website favicon on save
create or replace trigger company_saved
    before insert or update on public.companies
    for each row execute function public.handle_company_saved();

-- Lowercase contact emails before insert or update (must run before contact_saved)
create or replace trigger "10_lowercase_contact_emails"
    before insert or update on public.contacts
    for each row execute function public.lowercase_email_jsonb();

-- Auto-fetch contact avatar from email on save (runs after lowercase_contact_emails)
create or replace trigger "20_contact_saved"
    before insert or update on public.contacts
    for each row execute function public.handle_contact_saved();

-- Update contact.last_seen when a contact note is created
create or replace trigger on_public_contact_notes_created_or_updated
    after insert on public.contact_notes
    for each row execute function public.handle_contact_note_created_or_updated();

-- Cleanup storage attachments when contact notes are updated or deleted
create or replace trigger on_contact_notes_attachments_updated_delete_note_attachments
    after update on public.contact_notes
    for each row
    when (old.attachments is distinct from new.attachments)
    execute function public.cleanup_note_attachments();

create or replace trigger on_contact_notes_deleted_delete_note_attachments
    after delete on public.contact_notes
    for each row execute function public.cleanup_note_attachments();

-- Cleanup storage attachments when deal notes are updated or deleted
create or replace trigger on_deal_notes_attachments_updated_delete_note_attachments
    after update on public.deal_notes
    for each row
    when (old.attachments is distinct from new.attachments)
    execute function public.cleanup_note_attachments();

create or replace trigger on_deal_notes_deleted_delete_note_attachments
    after delete on public.deal_notes
    for each row execute function public.cleanup_note_attachments();

-- Remove a deleted tag from every contact that references it
create or replace trigger on_tag_deleted
    after delete on public.tags
    for each row execute function public.handle_tag_deleted();

-- Auth triggers: sync auth.users to public.sales
create or replace trigger on_auth_user_created
    after insert on auth.users
    for each row execute function public.handle_new_user();

create or replace trigger on_auth_user_updated
    after update on auth.users
    for each row execute function public.handle_update_user();

create or replace trigger enforce_google_identity
    before insert or update on auth.identities
    for each row
    when (new.provider = 'google')
    execute function crm_private.enforce_google_identity();

create or replace trigger zz_enforce_fixture_scope
    before insert or update on public.companies
    for each row execute function crm_private.enforce_fixture_scope();

create or replace trigger zz_enforce_fixture_scope
    before insert or update on public.contacts
    for each row execute function crm_private.enforce_fixture_scope();

create or replace trigger zz_enforce_fixture_scope
    before insert or update on public.contact_notes
    for each row execute function crm_private.enforce_fixture_scope();

create or replace trigger zz_enforce_fixture_scope
    before insert or update on public.deals
    for each row execute function crm_private.enforce_fixture_scope();

create or replace trigger zz_enforce_fixture_scope
    before insert or update on public.deal_notes
    for each row execute function crm_private.enforce_fixture_scope();

create or replace trigger zz_enforce_fixture_scope
    before insert or update on public.tasks
    for each row execute function crm_private.enforce_fixture_scope();

create or replace trigger zz_enforce_fixture_scope
    before insert or update on public.tags
    for each row execute function crm_private.enforce_fixture_scope();

-- Nested updates are exempt: handle_tag_deleted removes deleted tags from contacts one at a time.
create or replace trigger zz_enforce_fixture_scope_assigned
    before update of tags on public.contacts
    for each row when (new.fixture_run_id is not null and pg_trigger_depth() = 0)
    execute function crm_private.enforce_assigned_fixture_parents();

create or replace trigger zz_enforce_fixture_scope_assigned
    before update of contact_ids on public.deals
    for each row when (new.fixture_run_id is not null)
    execute function crm_private.enforce_assigned_fixture_parents();

create or replace trigger zz_enforce_fixture_scope_assigned
    before update of sales_id on public.tasks
    for each row when (new.fixture_run_id is not null)
    execute function crm_private.enforce_assigned_fixture_parents();

-- "zza_" runs after the fixture scope checks, so a cross-scope or missing parent is reported first.
create or replace trigger zza_enforce_deal_stage
    before insert or update on public.deals
    for each row execute function crm_private.enforce_deal_stage();

create or replace trigger zzb_set_deal_estimate
    before insert or update on public.deals
    for each row execute function crm_private.set_deal_estimate();

create or replace trigger zz_enforce_company_vendor
    before insert or update on public.companies
    for each row execute function crm_private.enforce_company_vendor();

-- Runs after zz_enforce_account_link_scope, so a cross-scope link is reported first.
create or replace trigger zza_promote_rcm_company
    after insert on public.rcm_practice_links
    for each row execute function crm_private.promote_rcm_company();

create or replace trigger open_customer_setup
    after insert or update of stage on public.deals
    for each row
    when (new.stage = 'won' and new.signed_on is not null)
    execute function crm_private.open_customer_setup();

create or replace trigger keep_customer_setup_followup
    before delete on public.contacts
    for each row execute function crm_private.keep_customer_setup_followup();

create or replace trigger derive_customer_setup_milestones
    before update of customer_id on public.crm_customer_setups
    for each row when (old.customer_id is distinct from new.customer_id)
    execute function crm_private.derive_customer_setup_milestones();

create or replace trigger reconcile_customer_setup
    after update on public.deals
    for each row
    when (new.stage = 'won' and (old.company_id, old.contact_ids) is distinct from (new.company_id, new.contact_ids))
    execute function crm_private.reconcile_changed_account();

create or replace trigger reconcile_customer_setups
    after delete on public.contacts
    for each row execute function crm_private.reconcile_changed_account();

create or replace trigger reconcile_customer_setups
    after insert or update or delete on public.rcm_practice_links
    for each row execute function crm_private.reconcile_changed_account();

create or replace trigger protect_researched_source
    before delete on public.contact_sources
    for each row execute function crm_private.protect_researched_source();

create or replace trigger set_contact_source_scope
    before insert or update on public.contact_sources
    for each row execute function crm_private.set_contact_source_scope();

alter table public.companies alter column fixture_run_id set default crm_private.current_fixture_run_id();
alter table public.contacts alter column fixture_run_id set default crm_private.current_fixture_run_id();
alter table public.contact_notes alter column fixture_run_id set default crm_private.current_fixture_run_id();
alter table public.deals alter column fixture_run_id set default crm_private.current_fixture_run_id();
alter table public.deal_notes alter column fixture_run_id set default crm_private.current_fixture_run_id();
alter table public.tasks alter column fixture_run_id set default crm_private.current_fixture_run_id();
alter table public.tags alter column fixture_run_id set default crm_private.current_fixture_run_id();

create or replace trigger retire_removed_channels
    after update on public.contacts
    for each row
    when (old.email_jsonb is distinct from new.email_jsonb or old.phone_jsonb is distinct from new.phone_jsonb)
    execute function crm_private.retire_removed_channels();

create or replace trigger retire_removed_channels
    after update on public.companies
    for each row
    when (old.phone_number is distinct from new.phone_number)
    execute function crm_private.retire_removed_channels();

-- PostgreSQL fires same-event triggers in name order: "zz_" runs after the foreign-key checks
-- (RI_ConstraintTrigger_*), so a missing parent still reports 23503.
create or replace trigger zz_enforce_account_link_scope
    after insert or update on public.contact_company_memberships
    for each row execute function crm_private.enforce_account_link_scope();

create or replace trigger zz_enforce_account_link_scope
    after insert or update on public.rcm_practice_links
    for each row execute function crm_private.enforce_account_link_scope();

create or replace trigger zz_enforce_activity_participant_scope
  before insert or update on public.crm_activity_participants
  for each row execute function crm_private.enforce_activity_participant_scope();

create or replace trigger add_held_participants
  after insert on public.crm_activity_events
  for each row
  when (new.source = 'gmail')
  execute function crm_private.add_held_participants();

create or replace trigger refuse_unresolved_match
  before insert on public.crm_activity_events
  for each row
  when (new.source = 'gmail')
  execute function crm_private.refuse_unresolved_match();

-- After insert, because a replay of an event that still exists inserts nothing and must succeed.
create or replace trigger refuse_relogged_match
  after insert on public.crm_activity_events
  for each row
  when (new.source = 'gmail')
  execute function crm_private.refuse_relogged_match();

create or replace trigger advance_contact_last_seen
  after insert on public.crm_activity_events
  for each row
  when (new.source in ('manual', 'mcp') and new.contact_id is not null)
  execute function crm_private.advance_contact_last_seen();

create or replace trigger zz_enforce_activity_scope
  before insert or update on public.crm_activity_events
  for each row execute function crm_private.enforce_activity_scope();

create or replace trigger reject_outreach_revision_mutation
  before update or delete on public.crm_outreach_draft_revisions
  for each row execute function crm_private.reject_outreach_draft_mutation();

create or replace trigger reject_outreach_recipient_mutation
  before update or delete on public.crm_outreach_draft_recipients
  for each row execute function crm_private.reject_outreach_draft_mutation();

create or replace trigger guard_outreach_draft_head
  before update or delete on public.crm_outreach_drafts
  for each row execute function crm_private.guard_outreach_draft_head();

create or replace trigger enforce_outreach_revision_insert
  before insert on public.crm_outreach_draft_revisions
  for each row execute function crm_private.enforce_outreach_revision_insert();

create or replace trigger enforce_outreach_recipient_insert
  before insert on public.crm_outreach_draft_recipients
  for each row execute function crm_private.enforce_outreach_recipient_insert();

create or replace trigger enforce_outreach_decision_insert
  before insert on public.crm_outreach_approval_decisions
  for each row execute function crm_private.enforce_outreach_decision_insert();

create or replace trigger reject_outreach_decision_mutation
  before update or delete or truncate on public.crm_outreach_approval_decisions
  for each statement execute function crm_private.reject_outreach_decision_mutation();

create or replace trigger guard_delivery_attempt_update
  before update on public.crm_delivery_attempts
  for each row execute function crm_private.guard_delivery_attempt();

create or replace trigger reject_delivery_attempt_removal
  before delete or truncate on public.crm_delivery_attempts
  for each statement execute function crm_private.guard_delivery_attempt();

create or replace trigger crm_audit_companies
    after insert or update or delete on public.companies
    for each row execute function crm_private.record_crm_audit_event();

create or replace trigger crm_audit_contacts
    after insert or update or delete on public.contacts
    for each row execute function crm_private.record_crm_audit_event();

create or replace trigger crm_audit_contact_notes
    after insert or update or delete on public.contact_notes
    for each row execute function crm_private.record_crm_audit_event();

create or replace trigger crm_audit_deals
    after insert or update or delete on public.deals
    for each row execute function crm_private.record_crm_audit_event();

create or replace trigger crm_audit_deal_notes
    after insert or update or delete on public.deal_notes
    for each row execute function crm_private.record_crm_audit_event();

create or replace trigger crm_audit_tasks
    after insert or update or delete on public.tasks
    for each row execute function crm_private.record_crm_audit_event();

create or replace trigger crm_audit_tags
    after insert or update or delete on public.tags
    for each row execute function crm_private.record_crm_audit_event();

create or replace trigger crm_audit_sales
    after insert or update or delete on public.sales
    for each row execute function crm_private.record_crm_audit_event();

create or replace trigger crm_audit_configuration
    after insert or update or delete on public.configuration
    for each row execute function crm_private.record_crm_audit_event();

-- "zzz_" runs after every other BEFORE trigger, so the id is final.
create or replace trigger zzz_reserve_audit_history
    before insert or update on public.companies
    for each row execute function crm_private.reserve_audit_history();

create or replace trigger zzz_reserve_audit_history
    before insert or update on public.contacts
    for each row execute function crm_private.reserve_audit_history();

create or replace trigger zzz_reserve_audit_history
    before insert or update on public.contact_notes
    for each row execute function crm_private.reserve_audit_history();

create or replace trigger zzz_reserve_audit_history
    before insert or update on public.deals
    for each row execute function crm_private.reserve_audit_history();

create or replace trigger zzz_reserve_audit_history
    before insert or update on public.deal_notes
    for each row execute function crm_private.reserve_audit_history();

create or replace trigger zzz_reserve_audit_history
    before insert or update on public.tasks
    for each row execute function crm_private.reserve_audit_history();

create or replace trigger zzz_reserve_audit_history
    before insert or update on public.tags
    for each row execute function crm_private.reserve_audit_history();

create or replace trigger zzz_reserve_audit_history
    before insert or update on public.sales
    for each row execute function crm_private.reserve_audit_history();

create or replace trigger zzz_reserve_audit_history
    before insert or update on public.configuration
    for each row execute function crm_private.reserve_audit_history();

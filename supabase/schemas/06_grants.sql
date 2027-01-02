--
-- Grants
-- This file declares all grants and default privileges for the public and crm_private schemas.
--

-- Schema usage
grant usage on schema public to postgres;
grant usage on schema public to anon;
grant usage on schema public to authenticated;
grant usage on schema public to service_role;

revoke all on schema crm_private from public, anon;
grant usage on schema crm_private to authenticated, service_role;

-- Function grants
revoke all on function crm_private.is_crm_member() from public, anon;
grant execute on function crm_private.is_crm_member() to authenticated, service_role;

revoke all on function crm_private.enforce_google_identity() from public, anon, authenticated, service_role;

revoke all on function crm_private.channel_key(text, text) from public, anon;
grant execute on function crm_private.channel_key(text, text) to authenticated, service_role;
revoke all on function crm_private.is_research_map(jsonb, text) from public, anon;
grant execute on function crm_private.is_research_map(jsonb, text) to authenticated, service_role;

revoke all on function crm_private.record_channels(jsonb) from public, anon;
grant execute on function crm_private.record_channels(jsonb) to authenticated, service_role;

revoke all on function crm_private.retire_removed_channels() from public, anon, authenticated, service_role;

revoke all on function crm_private.copy_contact_reach(bigint, bigint) from public, anon;
grant execute on function crm_private.copy_contact_reach(bigint, bigint) to authenticated, service_role;

revoke all on function crm_private.contact_merge_chain(bigint) from public, anon;
grant execute on function crm_private.contact_merge_chain(bigint) to authenticated, service_role;

revoke all on function crm_private.is_restricted_channel(text, text) from public, anon;
grant execute on function crm_private.is_restricted_channel(text, text) to authenticated, service_role;

revoke all on function crm_private.current_fixture_run_id() from public, anon;
grant execute on function crm_private.current_fixture_run_id() to authenticated, service_role;

revoke all on function crm_private.assert_fixture_scope(regclass, bigint[], text) from public, anon, authenticated, service_role;

revoke all on function crm_private.enforce_fixture_scope() from public, anon, authenticated, service_role;

revoke all on function crm_private.enforce_assigned_fixture_parents() from public, anon, authenticated, service_role;

revoke all on function crm_private.protect_researched_source() from public, anon, authenticated, service_role;

revoke all on function crm_private.set_contact_source_scope() from public, anon, authenticated, service_role;

revoke all on function crm_private.enforce_deal_stage() from public, anon, authenticated, service_role;

revoke all on function crm_private.set_deal_estimate() from public, anon, authenticated, service_role;

revoke all on function crm_private.enforce_company_vendor(), crm_private.promote_rcm_company()
from public, anon, authenticated, service_role;

revoke all on function crm_private.open_customer_setup() from public, anon, authenticated, service_role;

revoke all on function crm_private.keep_customer_setup_followup() from public, anon, authenticated, service_role;

revoke all on function
  crm_private.lock_deal_participants(bigint[], text),
  crm_private.propose_customer(bigint, bigint[], text),
  crm_private.customer_setup_status(public.crm_customers),
  crm_private.reconcile_customer_setups(bigint[]),
  crm_private.reconcile_changed_account()
from public, anon, authenticated, service_role;

revoke all on function crm_private.move_solo_customer(bigint, bigint) from public, anon;
grant execute on function crm_private.move_solo_customer(bigint, bigint) to authenticated, service_role;

revoke all on function public.save_customer_setup(text, bigint, integer, jsonb) from public, anon;
grant execute on function public.save_customer_setup(text, bigint, integer, jsonb) to authenticated, service_role;

revoke all on function
  crm_private.is_aut0_app_timestamp(jsonb),
  crm_private.is_aut0_app_response(jsonb),
  crm_private.call_aut0_app(text, uuid, text),
  crm_private.apply_aut0_app_progress(jsonb, bigint),
  crm_private.derive_customer_setup_milestones()
from public, anon, authenticated, service_role;

revoke all on function public.record_aut0_app_response(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.record_aut0_app_response(jsonb) to service_role;

revoke all on function public.record_aut0_app_progress(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.record_aut0_app_progress(jsonb) to service_role;

revoke all on function public.execute_customer_setup(text, bigint, integer)
from public, anon, authenticated, service_role;
grant execute on function public.execute_customer_setup(text, bigint, integer) to authenticated;

revoke all on function
  crm_private.is_customer_setup_approver(),
  crm_private.deliver_customer_setup_invitation(public.crm_customer_setup_requests),
  crm_private.invite_customer_setup_contact(public.crm_customer_setups, bigint, integer, bigint)
from public, anon, authenticated, service_role;

revoke all on function public.send_customer_setup_invitations(text, bigint, integer)
from public, anon, authenticated, service_role;
grant execute on function public.send_customer_setup_invitations(text, bigint, integer) to authenticated;

revoke all on function public.retry_customer_setup_invitation(text, bigint, bigint)
from public, anon, authenticated, service_role;
grant execute on function public.retry_customer_setup_invitation(text, bigint, bigint) to authenticated;

revoke all on function crm_private.enforce_account_link_scope() from public, anon, authenticated, service_role;

revoke all on function crm_private.is_valid_audit_reason(text) from public, anon;

revoke all on function crm_private.current_audit_history(text, bigint, text) from public, anon, authenticated, service_role;

revoke all on function crm_private.reserve_audit_history() from public, anon, authenticated, service_role;

revoke all on function crm_private.record_crm_audit_event() from public, anon, authenticated;

revoke all on function crm_private.is_sales_summary(text) from public, anon, authenticated, service_role;
grant execute on function crm_private.is_sales_summary(text) to authenticated, service_role;

revoke all on function crm_private.is_email_subject(text) from public, anon, authenticated, service_role;
grant execute on function crm_private.is_email_subject(text) to authenticated, service_role;

revoke all on function crm_private.enforce_activity_scope() from public, anon, authenticated, service_role;
revoke all on function crm_private.enforce_activity_participant_scope() from public, anon, authenticated, service_role;
revoke all on function crm_private.add_held_participants() from public, anon, authenticated, service_role;
revoke all on function crm_private.advance_contact_last_seen() from public, anon, authenticated, service_role;

revoke all on function public.log_crm_activity(jsonb) from public, anon;
grant execute on function public.log_crm_activity(jsonb) to authenticated, service_role;

revoke all on function crm_private.assert_contact_activity(jsonb, jsonb) from public, anon, authenticated, service_role;
grant execute on function crm_private.assert_contact_activity(jsonb, jsonb) to authenticated;

revoke all on function public.log_contact_activity(text, jsonb, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.log_contact_activity(text, jsonb, jsonb) to authenticated;

revoke all on function public.log_crm_interest(jsonb) from public, anon;
grant execute on function public.log_crm_interest(jsonb) to authenticated, service_role;

revoke all on function crm_private.refuse_unresolved_match() from public, anon, authenticated, service_role;
revoke all on function crm_private.refuse_relogged_match() from public, anon, authenticated, service_role;

revoke all on function crm_private.log_held_meeting(jsonb, bigint, text, jsonb) from public, anon, authenticated, service_role;

revoke all on function public.resolve_crm_match(bigint, bigint, bigint, text)
from public, anon, authenticated, service_role;
grant execute on function public.resolve_crm_match(bigint, bigint, bigint, text) to authenticated;

revoke all on function
  crm_private.is_safe_outreach_text(text),
  crm_private.reject_outreach_draft_mutation(),
  crm_private.guard_outreach_draft_head(),
  crm_private.enforce_outreach_revision_insert(),
  crm_private.enforce_outreach_recipient_insert(),
  crm_private.parse_outreach_recipients(text, jsonb, text),
  crm_private.current_outreach_actor(),
  crm_private.append_outreach_revision(public.crm_outreach_drafts, jsonb, text, text)
from public, anon, authenticated, service_role;

revoke all on function
  public.create_outreach_draft(jsonb),
  public.revise_outreach_draft(bigint, bigint, jsonb, text)
from public, anon;
grant execute on function
  public.create_outreach_draft(jsonb),
  public.revise_outreach_draft(bigint, bigint, jsonb, text)
to authenticated, service_role;

revoke all on function
  crm_private.assert_outreach_decider(bigint),
  crm_private.enforce_outreach_decision_insert(),
  crm_private.reject_outreach_decision_mutation()
from public, anon, authenticated, service_role;

revoke all on function public.decide_outreach_draft(bigint, bigint, text, text, text)
from public, anon, authenticated, service_role;
grant execute on function public.decide_outreach_draft(bigint, bigint, text, text, text) to authenticated;

revoke all on function crm_private.guard_delivery_attempt() from public, anon, authenticated, service_role;

revoke all on function
  public.claim_delivery_attempt(bigint, bigint, text, bigint),
  public.settle_delivery_attempt(bigint, text, text)
from public, anon, authenticated, service_role;
grant execute on function
  public.claim_delivery_attempt(bigint, bigint, text, bigint),
  public.settle_delivery_attempt(bigint, text, text)
to service_role;

revoke all on function crm_private.move_deal_activity(bigint, bigint, bigint)
  from public, anon, authenticated, service_role;

revoke all on function
  public.link_deal_participant(text, bigint, bigint, bigint),
  public.split_deal_participant(text, bigint, bigint)
from public, anon;
grant execute on function
  public.link_deal_participant(text, bigint, bigint, bigint),
  public.split_deal_participant(text, bigint, bigint)
to authenticated, service_role;

revoke all on function public.move_deal_stage(bigint, text, text, date, text, text) from public, anon;
grant execute on function public.move_deal_stage(bigint, text, text, date, text, text) to authenticated, service_role;

revoke all on function public.cleanup_note_attachments() from public, anon, authenticated;
grant all on function public.cleanup_note_attachments() to service_role;

revoke all on function public.find_or_create_lead(text, text, text, text) from public, anon;
grant execute on function public.find_or_create_lead(text, text, text, text) to authenticated, service_role;

revoke all on function public.get_avatar_for_email(text) from public, anon;
grant all on function public.get_avatar_for_email(text) to authenticated;
grant all on function public.get_avatar_for_email(text) to service_role;

revoke all on function public.get_domain_favicon(text) from public, anon;
grant all on function public.get_domain_favicon(text) to authenticated;
grant all on function public.get_domain_favicon(text) to service_role;

revoke all on function public.get_note_attachments_function_url() from public, anon;
grant all on function public.get_note_attachments_function_url() to authenticated;
grant all on function public.get_note_attachments_function_url() to service_role;

revoke all on function public.get_user_id_by_email(text) from public, anon, authenticated;
grant all on function public.get_user_id_by_email(text) to service_role;

revoke all on function public.handle_company_saved() from public, anon;
grant all on function public.handle_company_saved() to authenticated;
grant all on function public.handle_company_saved() to service_role;

revoke all on function public.handle_contact_note_created_or_updated() from public, anon, authenticated;
grant all on function public.handle_contact_note_created_or_updated() to service_role;

revoke all on function public.handle_contact_saved() from public, anon;
grant all on function public.handle_contact_saved() to authenticated;
grant all on function public.handle_contact_saved() to service_role;

revoke all on function public.handle_new_user() from public, anon, authenticated;
grant all on function public.handle_new_user() to service_role;

revoke all on function public.handle_tag_deleted() from public, anon;
grant all on function public.handle_tag_deleted() to authenticated;
grant all on function public.handle_tag_deleted() to service_role;

revoke all on function public.handle_update_user() from public, anon, authenticated;
grant all on function public.handle_update_user() to service_role;

revoke execute on function public.is_active_sale() from public, anon;
grant all on function public.is_active_sale() to authenticated;
grant all on function public.is_active_sale() to service_role;

revoke all on function public.has_fixture_sales() from public;
grant all on function public.has_fixture_sales() to anon;
grant all on function public.has_fixture_sales() to authenticated;
grant all on function public.has_fixture_sales() to service_role;

revoke all on function public.is_admin() from public, anon;
grant all on function public.is_admin() to authenticated;
grant all on function public.is_admin() to service_role;

grant all on function public.is_initialized() to anon;
grant all on function public.is_initialized() to authenticated;
grant all on function public.is_initialized() to service_role;

revoke all on function public.lowercase_email_jsonb() from public, anon;
grant all on function public.lowercase_email_jsonb() to authenticated;
grant all on function public.lowercase_email_jsonb() to service_role;

revoke all on function public.merge_contacts(bigint, bigint) from public, anon;
grant all on function public.merge_contacts(bigint, bigint) to authenticated;
grant all on function public.merge_contacts(bigint, bigint) to service_role;

revoke all on function public.set_sales_id_default() from public, anon;
grant all on function public.set_sales_id_default() to authenticated;
grant all on function public.set_sales_id_default() to service_role;

-- The tables, views and sequences above were created while Supabase's default
-- privileges still granted anon everything (the alter default privileges at
-- the end of this file only apply to later objects), so revoke explicitly.
-- anon keeps public.init_state, read before sign-in.
revoke all on table
    public.companies,
    public.contacts,
    public.contact_notes,
    public.deals,
    public.deal_notes,
    public.sales,
    public.tags,
    public.tasks,
    public.configuration,
    public.favicons_excluded_domains,
    public.activity_log,
    public.companies_summary,
    public.contacts_summary
from anon;

revoke all on sequence
    public.companies_id_seq,
    public."contactNotes_id_seq",
    public.contacts_id_seq,
    public."dealNotes_id_seq",
    public.deals_id_seq,
    public.favicons_excluded_domains_id_seq,
    public.sales_id_seq,
    public.tags_id_seq,
    public.tasks_id_seq
from anon;

-- Table grants
grant all on table public.companies to authenticated;
grant all on table public.companies to service_role;

grant all on table public.contacts to authenticated;
grant all on table public.contacts to service_role;

revoke all on public.contact_sources, public.contact_identifiers, public.contact_identifier_conflicts
  from public, anon, authenticated, service_role;
grant select, insert, delete on public.contact_sources, public.contact_identifiers
  to authenticated, service_role;
grant update (contact_id) on public.contact_sources to authenticated, service_role;
grant select on public.contact_identifier_conflicts to authenticated, service_role;

revoke all on public.contact_company_memberships from public, anon, authenticated, service_role;
grant select, insert, delete on public.contact_company_memberships to authenticated, service_role;
grant update (role) on public.contact_company_memberships to authenticated, service_role;

revoke all on
  public.contact_channels,
  public.contact_channel_entries,
  public.contact_reachable_channels,
  public.contact_reachability,
  public.contact_outreach_eligibility,
  public.email_reply_matches
from public, anon, authenticated, service_role;
revoke all on sequence public.contact_channels_id_seq from public, anon, authenticated, service_role;
grant select, insert, update (retired_at) on public.contact_channels to authenticated, service_role;
grant select on
  public.contact_channel_entries,
  public.contact_reachable_channels,
  public.contact_reachability,
  public.contact_outreach_eligibility,
  public.email_reply_matches
to authenticated, service_role;

revoke all on public.contact_restrictions from public, anon, authenticated, service_role;
revoke all on sequence public.contact_restrictions_id_seq from public, anon, authenticated, service_role;
grant select, insert (contact_id, source, reason_code) on public.contact_restrictions to authenticated, service_role;

revoke all on sequence public.contact_sources_id_seq, public.contact_research_snapshots_id_seq
  from public, anon, authenticated, service_role;
revoke all on public.contact_research_snapshots, public.contact_research_edits, public.contact_research
  from public, anon, authenticated, service_role;
grant select on public.contact_research_snapshots, public.contact_research_edits, public.contact_research
  to authenticated, service_role;
grant insert (contact_source_id, snapshot_key, captured_at, scores, sales_profile, in_working_cohort, relationship_flags)
  on public.contact_research_snapshots to service_role;
grant insert, update, delete on public.contact_research_edits to authenticated;

revoke all on table public.crm_activity_participants from public, anon, authenticated, service_role;
grant select, update (contact_id) on table public.crm_activity_participants to authenticated, service_role;

revoke all on table public.crm_activity_events from public, anon, authenticated, service_role;
revoke all on sequence public.crm_activity_events_id_seq from public, anon, authenticated, service_role;
grant select, update (contact_id) on table public.crm_activity_events to authenticated, service_role;

revoke all on table public.crm_match_queue from public, anon, authenticated, service_role;
revoke all on sequence public.crm_match_queue_id_seq from public, anon, authenticated, service_role;
grant select on table public.crm_match_queue to authenticated, service_role;

revoke all on table
  public.crm_outreach_drafts,
  public.crm_outreach_draft_revisions,
  public.crm_outreach_draft_recipients
from public, anon, authenticated, service_role;
revoke all on sequence
  public.crm_outreach_drafts_id_seq,
  public.crm_outreach_draft_revisions_id_seq,
  public.crm_outreach_draft_recipients_id_seq
from public, anon, authenticated, service_role;
grant select on table
  public.crm_outreach_drafts,
  public.crm_outreach_draft_revisions,
  public.crm_outreach_draft_recipients
to authenticated, service_role;

revoke all on public.crm_outreach_recipient_restrictions from public, anon, authenticated, service_role;
grant select on public.crm_outreach_recipient_restrictions to authenticated, service_role;

revoke all on public.crm_outreach_approval_decisions, public.crm_outreach_approval_state
from public, anon, authenticated, service_role;
revoke all on sequence public.crm_outreach_approval_decisions_id_seq from public, anon, authenticated, service_role;
grant select on public.crm_outreach_approval_decisions, public.crm_outreach_approval_state
to authenticated, service_role;

revoke all on public.crm_delivery_attempts from public, anon, authenticated, service_role;
revoke all on sequence public.crm_delivery_attempts_id_seq from public, anon, authenticated, service_role;
grant select on public.crm_delivery_attempts to authenticated, service_role;

revoke all on table public.crm_calendar_copies from public, anon, authenticated, service_role;

grant all on table public.contact_notes to authenticated;
grant all on table public.contact_notes to service_role;

grant all on table public.deals to authenticated;
grant all on table public.deals to service_role;

revoke all on table public.crm_customers, public.crm_customer_setups_summary
  from public, anon, authenticated, service_role;
revoke all on sequence public.crm_customers_id_seq from public, anon, authenticated, service_role;
grant select on table public.crm_customers, public.crm_customer_setups_summary to authenticated, service_role;
grant all on table public.crm_customers to service_role;

revoke all on table public.crm_customer_setups from public, anon, authenticated, service_role;
revoke all on sequence public.crm_customer_setups_id_seq from public, anon, authenticated, service_role;
grant select on table public.crm_customer_setups to authenticated;
grant all on table public.crm_customer_setups to service_role;

revoke all on table public.crm_customer_setup_requests from public, anon, authenticated, service_role;
revoke all on sequence public.crm_customer_setup_requests_id_seq from public, anon, authenticated, service_role;
grant select on table public.crm_customer_setup_requests to authenticated, service_role;

grant all on table public.deal_notes to authenticated;
grant all on table public.deal_notes to service_role;

grant all on table public.sales to authenticated;
grant all on table public.sales to service_role;

grant all on table public.tags to authenticated;
grant all on table public.tags to service_role;

grant all on table public.tasks to authenticated;
grant all on table public.tasks to service_role;

grant all on table public.configuration to authenticated;
grant all on table public.configuration to service_role;

grant all on table public.favicons_excluded_domains to authenticated;
grant all on table public.favicons_excluded_domains to service_role;

-- TRUNCATE bypasses RLS and the row-level crm_audit_* triggers, so no API role
-- may use it on an audited table.
revoke truncate on table
    public.companies,
    public.contacts,
    public.contact_notes,
    public.deals,
    public.deal_notes,
    public.tasks,
    public.tags,
    public.sales,
    public.configuration
from authenticated, service_role;

revoke all on table public.user_invitations from anon, authenticated;
grant all on table public.user_invitations to service_role;

revoke all on table public.fixture_runs from public, anon, authenticated;
grant all on table public.fixture_runs to service_role;

revoke all on table public.crm_audit_events from public, anon, authenticated, service_role;
revoke all on sequence public.crm_audit_events_id_seq from public, anon, authenticated, service_role;
grant select on table public.crm_audit_events to authenticated, service_role;

revoke all on table crm_private.pending_audit_histories from public, anon, authenticated, service_role;
revoke all on table crm_private.gmail_message_copies from public, anon, authenticated, service_role;
revoke all on table crm_private.gmail_held_participants from public, anon, authenticated, service_role;
grant select, update (contact_id) on table crm_private.gmail_held_participants to authenticated, service_role;
revoke all on table crm_private.calendar_held_meetings from public, anon, authenticated, service_role;
revoke all on table crm_private.calendar_guest_lists from public, anon, authenticated, service_role;
revoke all on table crm_private.contact_merges from public, anon, authenticated, service_role;
grant insert (loser_id, winner_id) on table crm_private.contact_merges to authenticated, service_role;
revoke all on table crm_private.aut0_app_simulator from public, anon, authenticated, service_role;
revoke all on sequence crm_private.aut0_app_simulator_id_seq from public, anon, authenticated, service_role;

-- View grants
grant all on table public.activity_log to authenticated;
grant all on table public.activity_log to service_role;

grant all on table public.companies_summary to authenticated;
grant all on table public.companies_summary to service_role;

grant all on table public.contacts_summary to authenticated;
grant all on table public.contacts_summary to service_role;

revoke all on table public.contact_timeline from public, anon, authenticated, service_role;
grant select on table public.contact_timeline to authenticated, service_role;

revoke all on table public.company_timeline from public, anon, authenticated, service_role;
grant select on table public.company_timeline to authenticated, service_role;

revoke all on table public.team_activity, public.quiet_deals from public, anon, authenticated, service_role;
grant select on table public.team_activity, public.quiet_deals to authenticated, service_role;

grant all on table public.init_state to anon;
grant all on table public.init_state to authenticated;
grant all on table public.init_state to service_role;

-- Sequence grants
grant all on sequence public.companies_id_seq to authenticated;
grant all on sequence public.companies_id_seq to service_role;

grant all on sequence public."contactNotes_id_seq" to authenticated;
grant all on sequence public."contactNotes_id_seq" to service_role;

grant all on sequence public.contacts_id_seq to authenticated;
grant all on sequence public.contacts_id_seq to service_role;

grant all on sequence public."dealNotes_id_seq" to authenticated;
grant all on sequence public."dealNotes_id_seq" to service_role;

grant all on sequence public.deals_id_seq to authenticated;
grant all on sequence public.deals_id_seq to service_role;

grant all on sequence public.favicons_excluded_domains_id_seq to authenticated;
grant all on sequence public.favicons_excluded_domains_id_seq to service_role;

grant all on sequence public.sales_id_seq to authenticated;
grant all on sequence public.sales_id_seq to service_role;

grant all on sequence public.tags_id_seq to authenticated;
grant all on sequence public.tags_id_seq to service_role;

grant all on sequence public.tasks_id_seq to authenticated;
grant all on sequence public.tasks_id_seq to service_role;

-- Default privileges: anon gets nothing on new objects, and new functions are
-- not executable by PUBLIC. Every new table, view, sequence or function must
-- declare its grants explicitly in the migration that creates it.
alter default privileges for role postgres in schema public revoke all on tables from anon;
alter default privileges for role postgres in schema public revoke all on sequences from anon;
-- PUBLIC's EXECUTE on functions is a database-wide default: a schema-scoped
-- statement cannot revoke it.
alter default privileges for role postgres revoke execute on functions from public;
alter default privileges for role postgres in schema public revoke all on functions from anon;

revoke all on function public.overdue_tasks(text, timestamptz) from public, anon;
grant execute on function public.overdue_tasks(text, timestamptz) to authenticated, service_role;

revoke all on function
  public.team_activity_counts(timestamptz, timestamptz, text[], text, text, bigint, text[])
from public, anon;
grant execute on function
  public.team_activity_counts(timestamptz, timestamptz, text[], text, text, bigint, text[])
to authenticated, service_role;

revoke all on table public.crm_import_batches, public.crm_import_batch_rows from public, anon, authenticated, service_role;
revoke all on sequence public.crm_import_batches_id_seq from public, anon, authenticated, service_role;
grant select, insert on table public.crm_import_batches, public.crm_import_batch_rows to service_role;

revoke all on function crm_private.is_import_counts(jsonb) from public, anon, authenticated;
grant execute on function crm_private.is_import_counts(jsonb) to service_role;

revoke all on function crm_private.import_account_key(text, text, text, text) from public, anon, authenticated;
grant execute on function crm_private.import_account_key(text, text, text, text) to service_role;

revoke all on function public.apply_import_batch(jsonb) from public, anon, authenticated;
grant execute on function public.apply_import_batch(jsonb) to service_role;

revoke all on public.rcm_practice_links from public, anon, authenticated, service_role;
grant select, insert, delete on public.rcm_practice_links to authenticated, service_role;

revoke all on table public.crm_request_keys from public, anon, authenticated, service_role;
grant select on table public.crm_request_keys to authenticated, service_role;

revoke all on table public.crm_google_sync_cursors from public, anon, authenticated, service_role;
grant select (
  account_id, source, status, failure_count, next_attempt_at, last_error_code, last_synced_at
) on table public.crm_google_sync_cursors to authenticated;

revoke all on public.sales_report from public, anon, authenticated, service_role;
grant select on public.sales_report to authenticated, service_role;

revoke all on function
  crm_private.report_totals(text),
  crm_private.sales_report_for_run(text),
  public.get_sales_report(boolean, text)
from public, anon;
grant execute on function
  crm_private.report_totals(text),
  crm_private.sales_report_for_run(text),
  public.get_sales_report(boolean, text)
to authenticated, service_role;

revoke all on function crm_private.current_request_principal() from public, anon;
grant execute on function crm_private.current_request_principal() to authenticated, service_role;

revoke all on function crm_private.request_payload_hash(jsonb) from public, anon;
grant execute on function crm_private.request_payload_hash(jsonb) to authenticated, service_role;

revoke all on function crm_private.claim_request_key(text, text, text) from public, anon;
grant execute on function crm_private.claim_request_key(text, text, text) to authenticated, service_role;

revoke all on function crm_private.complete_request_key(text, text, text, text, bigint, uuid) from public, anon;
grant execute on function crm_private.complete_request_key(text, text, text, text, bigint, uuid) to authenticated, service_role;

revoke all on function crm_private.assert_command_payload(text, jsonb) from public, anon;
grant execute on function crm_private.assert_command_payload(text, jsonb) to authenticated, service_role;

revoke all on function public.execute_crm_command(text, text, jsonb) from public, anon;
grant execute on function public.execute_crm_command(text, text, jsonb) to authenticated, service_role;

revoke all on function crm_private.claim_google_sync_stream(text, text, integer)
  from public, anon, authenticated;
grant execute on function crm_private.claim_google_sync_stream(text, text, integer) to service_role;

revoke all on function crm_private.advance_google_sync_cursor(text, text, uuid, text, text, boolean)
  from public, anon, authenticated;
grant execute on function crm_private.advance_google_sync_cursor(text, text, uuid, text, text, boolean)
  to service_role;

revoke all on function crm_private.fail_google_sync_stream(text, text, uuid, text, integer, boolean)
  from public, anon, authenticated;
grant execute on function crm_private.fail_google_sync_stream(text, text, uuid, text, integer, boolean)
  to service_role;

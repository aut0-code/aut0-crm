alter table public.crm_outreach_approval_decisions
  add column is_self_approval boolean not null default false,
  add constraint crm_outreach_approval_decisions_self_approval_check
    check (not is_self_approval or decision = 'approved');

-- The approver role comes from auth.users, because a JWT outlives a revoked role.
create or replace function crm_private.is_active_outreach_approver(p_sales_id bigint)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1
    from public.sales as member
    join auth.users as account on account.id = member.user_id
    where member.id = p_sales_id
      and not member.disabled
      and account.raw_app_meta_data ->> 'crm_role' = 'approver'
      and account.raw_app_meta_data ->> 'actor_type' is distinct from 'agent'
      and account.deleted_at is null
      and (account.banned_until is null or account.banned_until <= now())
  );
$$;

create or replace function crm_private.evaluate_outreach_decider(
  p_draft_id bigint,
  out can_decide boolean,
  out is_preparer boolean,
  out is_self_approval boolean,
  out denial_reason text,
  out revision_id bigint,
  out user_id uuid,
  out sales_id bigint
)
language plpgsql
stable
set search_path = ''
as $$
declare
  v_actor constant record := crm_private.current_outreach_actor();
begin
  user_id := auth.uid();
  sales_id := v_actor.actor_sales_id;
  revision_id := (select draft.current_revision_id from public.crm_outreach_drafts as draft where draft.id = p_draft_id);
  is_preparer := exists (
    select 1
    from public.crm_outreach_draft_revisions as revision
    where revision.draft_id = p_draft_id
      and (revision.actor_id = v_actor.actor_id or revision.actor_sales_id = v_actor.actor_sales_id)
  );

  denial_reason := case
    when v_actor.actor_type <> 'human'
      or auth.jwt() -> 'app_metadata' ->> 'crm_role' = 'agent'
      or not crm_private.is_active_outreach_approver(v_actor.actor_sales_id)
    then 'not_approver'
    when not is_preparer then null
    when not exists (
      select 1
      from public.crm_outreach_drafts as draft
      join public.crm_outreach_draft_revisions as revision on revision.id = draft.current_revision_id
      join public.crm_google_accounts as account on account.account_id = revision.sender_account_id
      where draft.id = p_draft_id
        and draft.channel = 'email'
        and account.owner_sales_id = v_actor.actor_sales_id
        and account.status = 'connected'
        and 'https://www.googleapis.com/auth/gmail.send' = any(account.capabilities)
        and account.fixture_run_id is not distinct from draft.fixture_run_id
    ) then 'other_approver_inbox'
    when exists (
      select 1
      from public.crm_outreach_draft_revisions as revision
      where revision.draft_id = p_draft_id
        and revision.actor_type <> 'agent'
        and not crm_private.is_active_outreach_approver(revision.actor_sales_id)
    ) then 'other_approver_collaborator'
  end;
  can_decide := denial_reason is null;
  is_self_approval := can_decide and is_preparer;
end;
$$;

-- CREATE OR REPLACE cannot add an OUT parameter.
drop function crm_private.assert_outreach_decider(bigint);
create function crm_private.assert_outreach_decider(
  p_draft_id bigint,
  out user_id uuid,
  out sales_id bigint,
  out is_self_approval boolean
)
language plpgsql
stable
set search_path = ''
as $$
declare
  v_access constant record := crm_private.evaluate_outreach_decider(p_draft_id);
begin
  if not v_access.can_decide then
    raise exception using
      errcode = '42501',
      message = 'only a designated human who did not prepare the draft can decide it',
      hint = 'crm_approval_forbidden';
  end if;

  user_id := v_access.user_id;
  sales_id := v_access.sales_id;
  is_self_approval := v_access.is_self_approval;
end;
$$;

create or replace function crm_private.enforce_outreach_decision_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_decider constant record := crm_private.assert_outreach_decider(new.draft_id);
begin
  if new.decider_user_id is distinct from v_decider.user_id
    or new.fixture_run_id is distinct from crm_private.current_fixture_run_id()
    or not exists (
      select 1
      from public.crm_outreach_drafts as draft
      join public.crm_outreach_draft_revisions as revision on revision.id = draft.current_revision_id
      where draft.id = new.draft_id
        and draft.fixture_run_id is not distinct from new.fixture_run_id
        and revision.id = new.revision_id
        and revision.content_hash = new.content_hash
        and revision.recipient_count = new.recipient_count
      for update of draft
    )
  then
    raise exception using
      errcode = '42501',
      message = 'a decision must match its decider and the current draft revision',
      hint = 'crm_approval_forbidden';
  end if;

  if new.decision = 'approved' and exists (
    select 1
    from public.crm_outreach_draft_recipients as recipient
    cross join lateral crm_private.contact_merge_chain(recipient.contact_id) as merged(contact_id)
    join public.contact_restrictions as restriction on restriction.contact_id = merged.contact_id
    where recipient.revision_id = new.revision_id
  ) then
    raise exception using
      errcode = '42501',
      message = 'cannot approve an outreach draft for a do-not-contact recipient',
      hint = 'crm_approval_recipient_restricted';
  end if;

  new.decider_sales_id := v_decider.sales_id;
  new.is_self_approval := v_decider.is_self_approval and new.decision = 'approved';
  new.decided_at := clock_timestamp();
  return new;
end;
$$;

create or replace function public.get_outreach_decision_access(p_draft_id bigint)
returns table (can_decide boolean, is_preparer boolean, is_self_approval boolean, denial_reason text, revision_id bigint)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_access constant record := crm_private.evaluate_outreach_decider(p_draft_id);
begin
  if not exists (
    select 1
    from public.crm_outreach_drafts as draft
    where draft.id = p_draft_id
      and draft.fixture_run_id is not distinct from crm_private.current_fixture_run_id()
  ) then
    raise exception using errcode = 'P0002', message = 'outreach draft not found', hint = 'crm_draft_not_found';
  end if;

  return query
  select
    v_access.can_decide, v_access.is_preparer, v_access.is_self_approval, v_access.denial_reason, v_access.revision_id;
end;
$$;

revoke all on function
  crm_private.is_active_outreach_approver(bigint),
  crm_private.evaluate_outreach_decider(bigint),
  crm_private.assert_outreach_decider(bigint)
from public, anon, authenticated, service_role;

revoke all on function public.get_outreach_decision_access(bigint) from public, anon, authenticated, service_role;
grant execute on function public.get_outreach_decision_access(bigint) to authenticated;

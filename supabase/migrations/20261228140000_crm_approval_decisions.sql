create table if not exists public.crm_outreach_approval_decisions (
  id bigint generated always as identity primary key,
  draft_id bigint not null,
  revision_id bigint not null,
  content_hash text not null,
  recipient_count integer not null,
  decision text not null
    constraint crm_outreach_approval_decisions_decision_check check (decision in ('approved', 'rejected')),
  reason text
    constraint crm_outreach_approval_decisions_reason_check
    check (reason is null or (length(reason) <= 500 and crm_private.is_safe_outreach_text(reason))),
  decided_at timestamptz not null,
  decider_user_id uuid not null,
  decider_sales_id bigint not null,
  fixture_run_id text references public.fixture_runs(run_id),
  constraint crm_outreach_approval_decisions_revision_key unique (revision_id),
  constraint crm_outreach_approval_decisions_revision_fkey
    foreign key (revision_id, draft_id)
    references public.crm_outreach_draft_revisions (id, draft_id) on delete restrict
);

create index if not exists crm_outreach_approval_decisions_fixture_run_id_idx
  on public.crm_outreach_approval_decisions (fixture_run_id) where fixture_run_id is not null;

-- The approver role comes from auth.users, because a JWT outlives a revoked role.
create or replace function crm_private.assert_outreach_decider(
  p_draft_id bigint,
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
  if v_actor.actor_type <> 'human'
    or auth.jwt() -> 'app_metadata' ->> 'crm_role' = 'agent'
    or not exists (
      select 1
      from auth.users as account
      where account.id = auth.uid()
        and account.raw_app_meta_data ->> 'crm_role' = 'approver'
        and account.raw_app_meta_data ->> 'actor_type' is distinct from 'agent'
        and account.deleted_at is null
        and (account.banned_until is null or account.banned_until <= now())
    )
    or exists (
      select 1
      from public.crm_outreach_draft_revisions as revision
      where revision.draft_id = p_draft_id
        and (revision.actor_id = v_actor.actor_id or revision.actor_sales_id = v_actor.actor_sales_id)
    )
  then
    raise exception using
      errcode = '42501',
      message = 'only a designated human who did not prepare the draft can decide it',
      hint = 'crm_approval_forbidden';
  end if;

  user_id := auth.uid();
  sales_id := v_actor.actor_sales_id;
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

  new.decider_sales_id := v_decider.sales_id;
  new.decided_at := clock_timestamp();
  return new;
end;
$$;

create or replace function crm_private.reject_outreach_decision_mutation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  raise exception using errcode = '42501', message = 'outreach decisions are immutable';
end;
$$;

create or replace trigger enforce_outreach_decision_insert
  before insert on public.crm_outreach_approval_decisions
  for each row execute function crm_private.enforce_outreach_decision_insert();

create or replace trigger reject_outreach_decision_mutation
  before update or delete or truncate on public.crm_outreach_approval_decisions
  for each statement execute function crm_private.reject_outreach_decision_mutation();

create or replace function public.decide_outreach_draft(
  p_draft_id bigint,
  p_revision_id bigint,
  p_content_hash text,
  p_decision text,
  p_reason text default null
)
returns public.crm_outreach_approval_decisions
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_decider record;
  v_draft public.crm_outreach_drafts;
  v_revision public.crm_outreach_draft_revisions;
  v_decision public.crm_outreach_approval_decisions;
begin
  if p_draft_id is null
    or p_revision_id is null
    or p_content_hash is null
    or p_decision is null
    or p_decision not in ('approved', 'rejected')
    or (p_reason is not null and (length(p_reason) > 500 or not crm_private.is_safe_outreach_text(p_reason)))
  then
    raise exception using errcode = '22023', message = 'invalid outreach decision', hint = 'crm_decision_invalid';
  end if;

  v_decider := crm_private.assert_outreach_decider(p_draft_id);

  select * into v_draft
  from public.crm_outreach_drafts as draft
  where draft.id = p_draft_id
    and draft.fixture_run_id is not distinct from crm_private.current_fixture_run_id()
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'outreach draft not found', hint = 'crm_draft_not_found';
  end if;

  if v_draft.current_revision_id is distinct from p_revision_id then
    raise exception using errcode = '40001', message = 'stale draft revision', hint = 'crm_draft_stale_revision';
  end if;

  select * into v_revision from public.crm_outreach_draft_revisions where id = p_revision_id;
  if v_revision.content_hash <> p_content_hash then
    raise exception using errcode = '40001', message = 'decision content mismatch', hint = 'crm_decision_content_mismatch';
  end if;

  select * into v_decision from public.crm_outreach_approval_decisions where revision_id = p_revision_id;
  if found then
    if (v_decision.decider_user_id, v_decision.decision, v_decision.reason)
      is distinct from (v_decider.user_id, p_decision, p_reason)
    then
      raise exception using
        errcode = '23505', message = 'this draft revision already has a decision', hint = 'crm_decision_conflict';
    end if;
    return v_decision;
  end if;

  insert into public.crm_outreach_approval_decisions (
    draft_id, revision_id, content_hash, recipient_count, decision, reason,
    decider_user_id, decider_sales_id, fixture_run_id
  ) values (
    p_draft_id, p_revision_id, v_revision.content_hash, v_revision.recipient_count, p_decision, p_reason,
    v_decider.user_id, v_decider.sales_id, v_draft.fixture_run_id
  )
  returning * into v_decision;
  return v_decision;
end;
$$;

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

alter table public.crm_outreach_approval_decisions enable row level security;

drop policy if exists "CRM members read outreach decisions" on public.crm_outreach_approval_decisions;
create policy "CRM members read outreach decisions" on public.crm_outreach_approval_decisions
  for select to authenticated
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

revoke all on public.crm_outreach_approval_decisions, public.crm_outreach_approval_state
from public, anon, authenticated, service_role;
revoke all on sequence public.crm_outreach_approval_decisions_id_seq from public, anon, authenticated, service_role;
grant select on public.crm_outreach_approval_decisions, public.crm_outreach_approval_state
to authenticated, service_role;

revoke all on function
  crm_private.assert_outreach_decider(bigint),
  crm_private.enforce_outreach_decision_insert(),
  crm_private.reject_outreach_decision_mutation()
from public, anon, authenticated, service_role;

revoke all on function public.decide_outreach_draft(bigint, bigint, text, text, text)
from public, anon, authenticated, service_role;
grant execute on function public.decide_outreach_draft(bigint, bigint, text, text, text) to authenticated;

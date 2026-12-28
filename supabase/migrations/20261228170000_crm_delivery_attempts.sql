create table if not exists public.crm_delivery_attempts (
  id bigint generated always as identity primary key,
  draft_id bigint not null,
  revision_id bigint not null,
  content_hash text not null
    constraint crm_delivery_attempts_content_hash_check check (content_hash ~ '^[0-9a-f]{64}$'),
  state text not null
    constraint crm_delivery_attempts_state_check check (state in ('claimed', 'sent', 'failed', 'reconciling')),
  failure_code text
    constraint crm_delivery_attempts_failure_code_check check (failure_code ~ '^[a-z_]{1,40}$'),
  claimed_at timestamptz not null default now(),
  settled_at timestamptz,
  fixture_run_id text references public.fixture_runs(run_id),
  constraint crm_delivery_attempts_failure_state_check
    check ((state in ('failed', 'reconciling')) = (failure_code is not null)),
  constraint crm_delivery_attempts_settled_state_check
    check ((state = 'claimed') = (settled_at is null)),
  constraint crm_delivery_attempts_revision_fkey
    foreign key (revision_id, draft_id)
    references public.crm_outreach_draft_revisions (id, draft_id) on delete restrict
);

-- A reconciling attempt may have reached the recipient, so it stays live and blocks another one.
create unique index if not exists crm_delivery_attempts_live_key
  on public.crm_delivery_attempts (revision_id) where state <> 'failed';
create index if not exists crm_delivery_attempts_fixture_run_id_idx
  on public.crm_delivery_attempts (fixture_run_id) where fixture_run_id is not null;

create or replace function crm_private.guard_delivery_attempt()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_settled constant text[] := array['state', 'failure_code', 'settled_at'];
begin
  if tg_op = 'UPDATE' then
    if old.state = 'claimed'
      and new.state in ('sent', 'failed', 'reconciling')
      and to_jsonb(new) - v_settled = to_jsonb(old) - v_settled
    then
      return new;
    end if;
  end if;

  raise exception using
    errcode = '42501',
    message = 'a delivery attempt can only be settled once',
    hint = 'crm_delivery_attempt_immutable';
end;
$$;

create or replace trigger guard_delivery_attempt_update
  before update on public.crm_delivery_attempts
  for each row execute function crm_private.guard_delivery_attempt();

create or replace trigger reject_delivery_attempt_removal
  before delete or truncate on public.crm_delivery_attempts
  for each statement execute function crm_private.guard_delivery_attempt();

create or replace function public.claim_delivery_attempt(
  p_draft_id bigint,
  p_revision_id bigint,
  p_content_hash text
)
returns table (attempt_id bigint, state text, is_new boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_revision public.crm_outreach_draft_revisions;
begin
  -- Waits for a revision in progress, so the approval read below sees the draft it leaves.
  perform 1 from public.crm_outreach_drafts where id = p_draft_id for share;

  select revision.* into v_revision
  from public.crm_outreach_approval_state as approval
  join public.crm_outreach_draft_revisions as revision on revision.id = approval.current_revision_id
  where approval.draft_id = p_draft_id
    and approval.current_revision_id = p_revision_id
    and approval.current_content_hash = p_content_hash
    and approval.is_approved;
  if not found then
    raise exception using
      errcode = '42501',
      message = 'only the approved current draft revision can be delivered',
      hint = 'crm_delivery_not_approved';
  end if;

  begin
    return query
    insert into public.crm_delivery_attempts as attempt (draft_id, revision_id, content_hash, state, fixture_run_id)
    values (v_revision.draft_id, v_revision.id, v_revision.content_hash, 'claimed', v_revision.fixture_run_id)
    returning attempt.id, attempt.state, true;
  exception when unique_violation then
    return query
    select attempt.id, attempt.state, false
    from public.crm_delivery_attempts as attempt
    where attempt.revision_id = v_revision.id and attempt.state <> 'failed';
    -- No live attempt is visible: it failed meanwhile, or this snapshot predates it.
    if not found then
      raise;
    end if;
  end;
end;
$$;

create or replace function public.settle_delivery_attempt(
  p_attempt_id bigint,
  p_state text,
  p_failure_code text default null
)
returns public.crm_delivery_attempts
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_attempt public.crm_delivery_attempts;
begin
  update public.crm_delivery_attempts
  set state = p_state, failure_code = p_failure_code, settled_at = now()
  where id = p_attempt_id
  returning * into v_attempt;
  if not found then
    raise exception using
      errcode = 'P0002', message = 'delivery attempt not found', hint = 'crm_delivery_attempt_not_found';
  end if;
  return v_attempt;
end;
$$;

alter table public.crm_delivery_attempts enable row level security;

drop policy if exists "CRM members read delivery attempts" on public.crm_delivery_attempts;
create policy "CRM members read delivery attempts" on public.crm_delivery_attempts
  for select to authenticated
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

revoke all on public.crm_delivery_attempts from public, anon, authenticated, service_role;
revoke all on sequence public.crm_delivery_attempts_id_seq from public, anon, authenticated, service_role;
grant select on public.crm_delivery_attempts to authenticated, service_role;

revoke all on function crm_private.guard_delivery_attempt() from public, anon, authenticated, service_role;

revoke all on function
  public.claim_delivery_attempt(bigint, bigint, text),
  public.settle_delivery_attempt(bigint, text, text)
from public, anon, authenticated, service_role;
grant execute on function
  public.claim_delivery_attempt(bigint, bigint, text),
  public.settle_delivery_attempt(bigint, text, text)
to service_role;

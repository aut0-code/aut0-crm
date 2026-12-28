-- account_id is a SHA-256 of the address. The token checks keep addresses and
-- item text out of the only free-form columns.
create table if not exists public.crm_google_sync_cursors (
  account_id text not null
    constraint crm_google_sync_cursors_account_id_check
    check (account_id ~ '^[0-9a-f]{64}$'),
  source text not null
    constraint crm_google_sync_cursors_source_check
    check (source in ('gmail', 'calendar')),
  checkpoint text
    constraint crm_google_sync_cursors_checkpoint_check
    check (checkpoint ~ '^[A-Za-z0-9._~+/=-]+$' and length(checkpoint) <= 1024),
  page_token text
    constraint crm_google_sync_cursors_page_token_check
    check (page_token ~ '^[A-Za-z0-9._~+/=-]+$' and length(page_token) <= 1024),
  status text not null default 'idle'
    constraint crm_google_sync_cursors_status_check
    check (status in ('idle', 'running', 'backoff', 'resync_required', 'reconnect_required')),
  failure_count integer not null default 0
    constraint crm_google_sync_cursors_failure_count_check
    check (failure_count >= 0),
  next_attempt_at timestamptz,
  last_error_code text
    constraint crm_google_sync_cursors_last_error_code_check
    check (last_error_code in (
      'cursor_expired', 'rate_limited', 'provider_unavailable',
      'processing_failed', 'access_revoked', 'disconnected'
    )),
  lease_id uuid,
  lease_expires_at timestamptz,
  last_synced_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (account_id, source),
  constraint crm_google_sync_cursors_lease_check check (
    (status = 'running') = (lease_id is not null)
    and (lease_id is null) = (lease_expires_at is null)
  )
);

alter table public.crm_google_sync_cursors enable row level security;

revoke all on table public.crm_google_sync_cursors from public, anon, authenticated, service_role;
grant select (
  account_id, source, status, failure_count, next_attempt_at, last_error_code, last_synced_at
) on table public.crm_google_sync_cursors to authenticated;

drop policy if exists "Active members read sync status" on public.crm_google_sync_cursors;
create policy "Active members read sync status"
  on public.crm_google_sync_cursors
  for select
  to authenticated
  using ((select crm_private.is_crm_member()));

-- Each function locks the stream before it reads the clock. now() stays at the
-- start of the transaction, and a deadline can pass while waiting for the lock.
create or replace function crm_private.claim_google_sync_stream(
  p_account_id text,
  p_source text,
  p_lease_seconds integer
)
returns table (lease_id uuid, checkpoint text, page_token text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz;
begin
  if (p_account_id ~ '^[0-9a-f]{64}$' and p_source in ('gmail', 'calendar')) is not true then
    raise exception using errcode = '22023', message = 'invalid sync stream';
  end if;

  insert into public.crm_google_sync_cursors (account_id, source)
  values (p_account_id, p_source)
  on conflict do nothing;

  perform 1 from public.crm_google_sync_cursors as cursors
  where cursors.account_id = p_account_id and cursors.source = p_source
  for update;
  v_now := clock_timestamp();

  return query
  update public.crm_google_sync_cursors as cursors set
    status = 'running',
    lease_id = gen_random_uuid(),
    lease_expires_at = v_now + make_interval(secs => least(greatest(p_lease_seconds, 30), 900)),
    updated_at = v_now
  where cursors.account_id = p_account_id
    and cursors.source = p_source
    and (cursors.lease_id is null or cursors.lease_expires_at <= v_now)
    and (cursors.next_attempt_at is null or cursors.next_attempt_at <= v_now)
  returning cursors.lease_id, cursors.checkpoint, cursors.page_token;
end;
$$;

-- p_checkpoint is stored only when the run completes, because Gmail returns a
-- history id on every page. Check failures are raised again with a fixed
-- message, because PostgreSQL's own detail echoes the failing row.
create or replace function crm_private.advance_google_sync_cursor(
  p_account_id text,
  p_source text,
  p_lease_id uuid,
  p_page_token text,
  p_checkpoint text,
  p_is_run_complete boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz;
begin
  if p_is_run_complete is null
    or (p_is_run_complete and p_checkpoint is null)
    or (not p_is_run_complete and p_page_token is null)
  then
    raise exception using errcode = '22023', message = 'invalid sync cursor';
  end if;

  perform 1 from public.crm_google_sync_cursors as cursors
  where cursors.account_id = p_account_id and cursors.source = p_source
  for update;
  v_now := clock_timestamp();

  -- A leased row's updated_at is when the lease was last granted.
  update public.crm_google_sync_cursors as cursors set
    checkpoint = case when p_is_run_complete then p_checkpoint else cursors.checkpoint end,
    page_token = case when p_is_run_complete then null else p_page_token end,
    status = case when p_is_run_complete then 'idle' else 'running' end,
    failure_count = 0,
    next_attempt_at = null,
    last_error_code = null,
    lease_id = case when p_is_run_complete then null else cursors.lease_id end,
    lease_expires_at = case
      when p_is_run_complete then null
      else v_now + (cursors.lease_expires_at - cursors.updated_at)
    end,
    last_synced_at = case when p_is_run_complete then v_now else cursors.last_synced_at end,
    updated_at = v_now
  where cursors.account_id = p_account_id
    and cursors.source = p_source
    and cursors.lease_id = p_lease_id
    and cursors.lease_expires_at > v_now;

  if not found then
    raise exception using
      errcode = '42501',
      message = 'sync lease lost',
      hint = 'crm_sync_lease_lost';
  end if;
exception
  when check_violation then
    raise exception using errcode = '22023', message = 'invalid sync cursor';
end;
$$;

create or replace function crm_private.fail_google_sync_stream(
  p_account_id text,
  p_source text,
  p_lease_id uuid,
  p_error_code text,
  p_retry_after_seconds integer,
  p_should_reset_cursor boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status text := case
    when p_error_code in ('rate_limited', 'provider_unavailable', 'processing_failed') then 'backoff'
    when p_error_code = 'cursor_expired' then 'resync_required'
    when p_error_code in ('access_revoked', 'disconnected') then 'reconnect_required'
  end;
  v_now timestamptz;
begin
  if v_status is null then
    raise exception using errcode = '22023', message = 'invalid sync error code';
  end if;

  perform 1 from public.crm_google_sync_cursors as cursors
  where cursors.account_id = p_account_id and cursors.source = p_source
  for update;
  v_now := clock_timestamp();

  update public.crm_google_sync_cursors as cursors set
    checkpoint = case when p_should_reset_cursor then null else cursors.checkpoint end,
    page_token = case when p_should_reset_cursor then null else cursors.page_token end,
    status = v_status,
    failure_count = cursors.failure_count + 1,
    next_attempt_at = v_now + make_interval(
      secs => least(greatest(coalesce(p_retry_after_seconds, 60), 1), 3600)
    ),
    last_error_code = p_error_code,
    lease_id = null,
    lease_expires_at = null,
    updated_at = v_now
  where cursors.account_id = p_account_id
    and cursors.source = p_source
    and cursors.lease_id = p_lease_id
    and cursors.lease_expires_at > v_now;

  if not found then
    raise exception using
      errcode = '42501',
      message = 'sync lease lost',
      hint = 'crm_sync_lease_lost';
  end if;
end;
$$;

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

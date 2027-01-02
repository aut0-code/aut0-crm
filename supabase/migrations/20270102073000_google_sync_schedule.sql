create or replace function crm_private.list_google_sync_accounts(p_owner_sales_id bigint default null)
returns table (account_id text, account_email text)
language sql
stable
security definer
set search_path = ''
as $$
  select account.account_id, account.account_email
  from public.crm_google_accounts as account
  left join public.crm_google_sync_cursors as cursor_row
    on cursor_row.account_id = account.account_id
  where account.status = 'connected'
    and account.fixture_run_id is not distinct from crm_private.current_fixture_run_id()
    and (p_owner_sales_id is null or account.owner_sales_id = p_owner_sales_id)
  group by account.account_id
  -- Every claim, page, failure and pause sets updated_at, so an account that used
  -- up a run goes behind the others even when one of its sources never synced.
  order by
    max(cursor_row.updated_at) nulls first,
    account.connected_at,
    account.account_id;
$$;

revoke all on function crm_private.list_google_sync_accounts(bigint) from public, anon, authenticated;
grant execute on function crm_private.list_google_sync_accounts(bigint) to service_role;

create or replace function crm_private.release_google_sync_stream(
  p_account_id text,
  p_source text,
  p_lease_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz;
begin
  perform 1 from public.crm_google_sync_cursors as cursors
  where cursors.account_id = p_account_id and cursors.source = p_source
  for update;
  v_now := clock_timestamp();

  update public.crm_google_sync_cursors as cursors set
    status = 'idle',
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

revoke all on function crm_private.release_google_sync_stream(text, text, uuid) from public, anon, authenticated;
grant execute on function crm_private.release_google_sync_stream(text, text, uuid) to service_role;

create or replace function crm_private.list_google_sync_accounts(p_owner_sales_id bigint default null)
returns table (account_id text, account_email text)
language sql
stable
security definer
set search_path = ''
as $$
  select account.account_id, account.account_email
  from public.crm_google_accounts as account
  cross join (values ('gmail'), ('calendar')) as stream (source)
  left join public.crm_google_sync_cursors as cursor_row
    on cursor_row.account_id = account.account_id and cursor_row.source = stream.source
  where account.status = 'connected'
    and account.fixture_run_id is not distinct from crm_private.current_fixture_run_id()
    and (p_owner_sales_id is null or account.owner_sales_id = p_owner_sales_id)
  group by account.account_id
  order by
    min(coalesce(cursor_row.last_synced_at, '-infinity'::timestamptz)),
    account.connected_at,
    account.account_id;
$$;

revoke all on function crm_private.list_google_sync_accounts(bigint) from public, anon, authenticated;
grant execute on function crm_private.list_google_sync_accounts(bigint) to service_role;

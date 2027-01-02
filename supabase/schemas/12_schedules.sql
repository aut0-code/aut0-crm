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

create table public.crm_google_sync_schedule (
  id bigint generated always as identity primary key,
  enabled boolean not null default false,
  updated_at timestamptz not null default now(),
  updated_by_sales_id bigint references public.sales(id) on delete set null,
  fixture_run_id text references public.fixture_runs(run_id),
  constraint crm_google_sync_schedule_fixture_run_key unique nulls not distinct (fixture_run_id)
);

alter table public.crm_google_sync_schedule enable row level security;

revoke all on table public.crm_google_sync_schedule from public, anon, authenticated, service_role;
revoke all on sequence public.crm_google_sync_schedule_id_seq from public, anon, authenticated, service_role;
-- The import cutover reads this column on every public table that has it.
grant select (fixture_run_id) on table public.crm_google_sync_schedule to service_role;

insert into public.crm_google_sync_schedule (enabled) values (false)
on conflict on constraint crm_google_sync_schedule_fixture_run_key do nothing;

create or replace function public.set_google_sync_schedule(p_enabled boolean)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not (public.is_admin() and crm_private.is_campaign_settings_admin()) then
    raise exception using
      errcode = '42501',
      message = 'only an administrator can switch the Google capture schedule',
      hint = 'crm_google_sync_schedule_forbidden';
  end if;
  if p_enabled is null then
    raise exception using
      errcode = '22023',
      message = 'the Google capture schedule is either on or off',
      hint = 'crm_google_sync_schedule_invalid';
  end if;

  insert into public.crm_google_sync_schedule as schedule (enabled, updated_by_sales_id)
  select p_enabled, member.id from public.sales as member where member.user_id = auth.uid()
  on conflict on constraint crm_google_sync_schedule_fixture_run_key do update set
    enabled = excluded.enabled,
    updated_at = excluded.updated_at,
    updated_by_sales_id = excluded.updated_by_sales_id;
  return p_enabled;
end;
$$;

revoke all on function public.set_google_sync_schedule(boolean) from public, anon, authenticated, service_role;
grant execute on function public.set_google_sync_schedule(boolean) to authenticated;

create or replace function crm_private.run_google_sync_schedule()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_url_name constant text := 'google_sync_function_url';
  c_secret_name constant text := 'google_sync_schedule_secret';
  v_url text;
  v_secret text;
begin
  if not exists (
    select 1 from public.crm_google_sync_schedule as schedule
    where schedule.fixture_run_id is null and schedule.enabled
  ) then
    return null;
  end if;

  begin
    select
      max(nullif(btrim(vault_secret.decrypted_secret), '')) filter (where vault_secret.name = c_url_name),
      max(nullif(btrim(vault_secret.decrypted_secret), '')) filter (where vault_secret.name = c_secret_name)
    into v_url, v_secret
    from vault.decrypted_secrets as vault_secret
    where vault_secret.name in (c_url_name, c_secret_name);
  exception when others then
    raise warning 'Google capture was not called: cannot read Vault secrets % and % (%)',
      c_url_name, c_secret_name, sqlstate;
    return null;
  end;

  if v_url is null or v_secret is null then
    raise warning 'Google capture was not called: missing Vault secret %', concat_ws(
      ' and ',
      case when v_url is null then c_url_name end,
      case when v_secret is null then c_secret_name end
    );
    return null;
  end if;

  return net.http_post(
    url := v_url,
    body := '{"action": "run"}'::jsonb,
    params := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-google-sync-secret', v_secret),
    -- google-sync starts no new page after 90 seconds, and a page can take a while to finish.
    timeout_milliseconds := 120000
  );
end;
$$;

revoke all on function crm_private.run_google_sync_schedule() from public, anon, authenticated, service_role;

-- pg_cron can only be created in the one database that cron.database_name names.
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron')
    and current_database() = coalesce(nullif(current_setting('cron.database_name', true), ''), 'postgres')
  then
    create extension if not exists pg_cron;
    perform cron.schedule(
      'crm-google-sync', '*/5 * * * *', 'select crm_private.run_google_sync_schedule()'
    );
  end if;
end;
$$;

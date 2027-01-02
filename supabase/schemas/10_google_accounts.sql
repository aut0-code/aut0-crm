create or replace function crm_private.is_google_capabilities(p_capabilities text[])
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(array_ndims(p_capabilities), 1) = 1
    and cardinality(p_capabilities) <= 16
    and count(distinct capability) = cardinality(p_capabilities)
    and coalesce(bool_and(
      length(capability) <= 128 and capability ~ '^https://www\.googleapis\.com/auth/[a-z]+(\.[a-z]+)*$'
    ), true)
  from unnest(p_capabilities) as capability;
$$;

create table if not exists public.crm_google_accounts (
  account_id text primary key,
  account_email text not null
    constraint crm_google_accounts_account_email_key unique
    constraint crm_google_accounts_account_email_check check (
      account_email = lower(account_email)
      and length(account_email) <= 254
      and account_email ~ '^[^[:space:]@,]+@[^[:space:]@,]+\.[^[:space:]@,]+$'
    ),
  owner_sales_id bigint not null references public.sales(id) on delete cascade,
  capabilities text[] not null default '{}'
    constraint crm_google_accounts_capabilities_check check (crm_private.is_google_capabilities(capabilities)),
  status text not null
    constraint crm_google_accounts_status_check check (status in ('connected', 'reconnect_needed', 'disconnected')),
  connected_at timestamptz not null,
  disconnected_at timestamptz,
  updated_at timestamptz not null default now(),
  fixture_run_id text references public.fixture_runs(run_id),
  constraint crm_google_accounts_account_id_check
    check (account_id = encode(sha256(convert_to(account_email, 'UTF8')), 'hex')),
  constraint crm_google_accounts_connected_capabilities_check
    check ((status = 'connected') = (cardinality(capabilities) > 0)),
  constraint crm_google_accounts_disconnected_at_check
    check ((status = 'disconnected') = (disconnected_at is not null))
);

create index if not exists crm_google_accounts_owner_idx
  on public.crm_google_accounts (owner_sales_id);
create index if not exists crm_google_accounts_fixture_run_idx
  on public.crm_google_accounts (fixture_run_id) where fixture_run_id is not null;

-- Declared here because this table loads after 01_tables.sql.
alter table public.crm_outreach_draft_revisions
  add constraint crm_outreach_draft_revisions_sender_account_id_fkey
  foreign key (sender_account_id) references public.crm_google_accounts (account_id) on delete restrict;

alter table public.crm_google_accounts enable row level security;

-- Locks before it reads the owner: a concurrent disable is either seen here or sees this row.
create or replace function crm_private.record_google_account(
  p_account_id text,
  p_account_email text,
  p_owner_sales_id bigint,
  p_capabilities text[],
  p_status text,
  p_connected_at timestamptz,
  p_disconnected_at timestamptz default null
)
returns public.crm_google_accounts
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_fixture_run_id text;
  v_account public.crm_google_accounts;
begin
  perform pg_advisory_xact_lock(hashtext('crm_google_consent'));

  select member.fixture_run_id into v_fixture_run_id
  from public.sales as member
  join auth.users as account on account.id = member.user_id
  where member.id = p_owner_sales_id
    and (not member.disabled or p_status = 'disconnected')
    and 'agent' is distinct from account.raw_app_meta_data ->> 'crm_role'
    and 'agent' is distinct from account.raw_app_meta_data ->> 'actor_type';
  if not found then
    raise exception using
      errcode = '42501', message = 'google account owner is not an active person', hint = 'crm_google_owner_inactive';
  end if;

  begin
    insert into public.crm_google_accounts as existing (
      account_id, account_email, owner_sales_id, capabilities, status,
      connected_at, disconnected_at, updated_at, fixture_run_id
    ) values (
      p_account_id, p_account_email, p_owner_sales_id, p_capabilities, p_status,
      p_connected_at, p_disconnected_at, clock_timestamp(), v_fixture_run_id
    )
    on conflict (account_id) do update set
      owner_sales_id = excluded.owner_sales_id,
      capabilities = excluded.capabilities,
      status = excluded.status,
      connected_at = excluded.connected_at,
      disconnected_at = excluded.disconnected_at,
      updated_at = excluded.updated_at,
      fixture_run_id = excluded.fixture_run_id
    where existing.status = 'disconnected' or existing.owner_sales_id = excluded.owner_sales_id
    returning * into v_account;
  exception when check_violation or not_null_violation then
    -- The original error repeats the whole row, which may hold a misplaced token.
    raise exception using
      errcode = '22023', message = 'invalid google account registry row', hint = 'crm_google_account_invalid';
  end;

  if v_account.account_id is null then
    raise exception using
      errcode = '23505', message = 'google account belongs to another person', hint = 'crm_google_account_owned_elsewhere';
  end if;
  return v_account;
end;
$$;

-- SECURITY DEFINER: service_role disables members and has no access to Vault.
create or replace function crm_private.disconnect_disabled_owner_google_accounts()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz;
  v_emails text[] := '{}';
  v_account record;
  v_connection_name text;
  v_connection jsonb;
begin
  perform pg_advisory_xact_lock(hashtext('crm_google_consent'));
  v_now := clock_timestamp();

  for v_account in
    select account.account_id, account.account_email
    from public.crm_google_accounts as account
    where account.owner_sales_id = new.id and account.status <> 'disconnected'
    order by account.account_id
  loop
    v_emails := v_emails || v_account.account_email;
    v_connection_name := 'crm_google_connection:' || v_account.account_id;

    select stored.decrypted_secret::jsonb into v_connection
    from vault.decrypted_secrets as stored
    where stored.name = v_connection_name;
    if found then
      delete from vault.secrets as stored
      where stored.name in (v_connection_name, 'crm_google_credential:' || (v_connection ->> 'credentialRef'));
      perform vault.create_secret(
        (
          v_connection - array['providerSubject', 'credentialRef', 'scopes', 'reconnectReason']
          || jsonb_build_object(
            'status', 'disconnected',
            'disconnectedAt', to_char(v_now at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
          )
        )::text,
        v_connection_name
      );
    end if;

    update public.crm_google_accounts as account
    set status = 'disconnected', capabilities = '{}', disconnected_at = v_now, updated_at = v_now
    where account.account_id = v_account.account_id;
  end loop;

  if exists (select 1 from vault.secrets as stored where starts_with(stored.name, 'crm_google_state:')) then
    -- CASE, because the other secrets in Vault need not be JSON.
    delete from vault.secrets as pending
    where pending.name in (
      select stored.name
      from vault.decrypted_secrets as stored
      where case when starts_with(stored.name, 'crm_google_state:') then
        stored.decrypted_secret::jsonb ->> 'initiatedByUserId' = new.user_id::text
        or stored.decrypted_secret::jsonb ->> 'accountEmail' = any(v_emails)
      end
    );
  end if;
  return null;
end;
$$;

create or replace trigger disconnect_disabled_owner_google_accounts
  after update of disabled on public.sales
  for each row when (new.disabled and not old.disabled)
  execute function crm_private.disconnect_disabled_owner_google_accounts();

revoke all on table public.crm_google_accounts from public, anon, authenticated, service_role;
-- The import cutover check counts marked rows as service_role, so it reads the run marker only.
grant select (fixture_run_id) on table public.crm_google_accounts to service_role;
revoke all on function
  crm_private.is_google_capabilities(text[]),
  crm_private.record_google_account(text, text, bigint, text[], text, timestamptz, timestamptz),
  crm_private.disconnect_disabled_owner_google_accounts()
from public, anon, authenticated, service_role;

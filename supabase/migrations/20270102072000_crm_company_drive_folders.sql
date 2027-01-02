create table public.crm_company_drive_folders (
  id bigint generated always as identity primary key,
  company_id bigint not null references public.companies(id) on delete cascade,
  google_file_id text not null
    constraint crm_company_drive_folders_google_file_id_check check (google_file_id ~ '^[A-Za-z0-9_-]{10,200}$'),
  owner_account_id text not null references public.crm_google_accounts(account_id) on delete restrict,
  status text not null default 'pending'
    constraint crm_company_drive_folders_status_check check (status in ('pending', 'created')),
  web_view_link text
    constraint crm_company_drive_folders_web_view_link_check
    check (
      length(web_view_link) <= 1200
      and web_view_link ~ '^https://(docs|drive)\.google\.com/[^[:space:][:cntrl:]\\]+$'
    ),
  created_by_sales_id bigint not null references public.sales(id) on delete restrict,
  created_at timestamptz not null default now(),
  fixture_run_id text references public.fixture_runs(run_id),
  constraint crm_company_drive_folders_company_key unique nulls not distinct (fixture_run_id, company_id),
  constraint crm_company_drive_folders_status_link_check
    check ((status = 'created') = (web_view_link is not null))
);

create index crm_company_drive_folders_company_idx on public.crm_company_drive_folders (company_id);
create index crm_company_drive_folders_fixture_run_idx on public.crm_company_drive_folders (fixture_run_id)
  where fixture_run_id is not null;

alter table public.crm_company_drive_folders enable row level security;

create policy "CRM members read company Drive folders" on public.crm_company_drive_folders
  for select to authenticated
  using (
    (select crm_private.is_crm_member())
    and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id())
  );

revoke all on table public.crm_company_drive_folders from public, anon, authenticated, service_role;
revoke all on sequence public.crm_company_drive_folders_id_seq from public, anon, authenticated, service_role;
grant select on table public.crm_company_drive_folders to authenticated;
grant select (fixture_run_id) on table public.crm_company_drive_folders to service_role;

create or replace function crm_private.verify_drive_company_access(
  p_sales_id bigint,
  p_owner_account_id text,
  p_company_id bigint,
  out run_id text,
  out company_name text
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- FOR SHARE, because a concurrent disable or disconnect does not conflict with a key share lock.
  select member.fixture_run_id into run_id
  from public.sales as member
  join auth.users as account on account.id = member.user_id
  where member.id = p_sales_id
    and not member.disabled
    and 'agent' is distinct from account.raw_app_meta_data ->> 'crm_role'
    and 'agent' is distinct from account.raw_app_meta_data ->> 'actor_type'
  for share of member;
  if not found then
    raise exception using
      errcode = '42501', message = 'only an active person can use company files', hint = 'crm_file_actor_forbidden';
  end if;

  perform 1
  from public.crm_google_accounts as account
  where account.account_id = p_owner_account_id
    and account.owner_sales_id = p_sales_id
    and account.status = 'connected'
    and 'https://www.googleapis.com/auth/drive.file' = any (account.capabilities)
    and account.fixture_run_id is not distinct from run_id
  for share;
  if not found then
    raise exception using
      errcode = '42501', message = 'google account has no drive access for this person',
      hint = 'crm_file_account_forbidden';
  end if;

  select company.name into company_name
  from public.companies as company
  where company.id = p_company_id and company.fixture_run_id is not distinct from run_id
  for key share;
  if not found then
    raise exception using errcode = 'P0002', message = 'company not found', hint = 'crm_file_company_not_found';
  end if;
end;
$$;

create or replace function crm_private.get_company_drive_folder_context(
  p_sales_id bigint,
  p_owner_account_id text,
  p_company_id bigint
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_access record;
begin
  select * into v_access
  from crm_private.verify_drive_company_access(p_sales_id, p_owner_account_id, p_company_id);

  return jsonb_build_object(
    'company_name', v_access.company_name,
    'folder', (
      select to_jsonb(folder) - 'fixture_run_id'
      from public.crm_company_drive_folders as folder
      where folder.company_id = p_company_id and folder.fixture_run_id is not distinct from v_access.run_id
    )
  );
end;
$$;

create or replace function crm_private.reserve_company_drive_folder(
  p_sales_id bigint,
  p_owner_account_id text,
  p_company_id bigint,
  p_google_file_id text
)
returns public.crm_company_drive_folders
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_run_id text;
  v_folder public.crm_company_drive_folders;
begin
  select access.run_id into v_run_id
  from crm_private.verify_drive_company_access(p_sales_id, p_owner_account_id, p_company_id) as access;
  perform pg_advisory_xact_lock(
    hashtextextended(jsonb_build_array('crm_company_drive_folder', v_run_id, p_company_id)::text, 0)
  );

  begin
    insert into public.crm_company_drive_folders (
      company_id, google_file_id, owner_account_id, created_by_sales_id, created_at, fixture_run_id
    ) values (
      p_company_id, p_google_file_id, p_owner_account_id, p_sales_id, clock_timestamp(), v_run_id
    )
    on conflict on constraint crm_company_drive_folders_company_key do nothing;
  exception when check_violation or not_null_violation then
    -- The original error repeats the whole row, which may hold a refused ID.
    raise exception using errcode = '22023', message = 'invalid drive folder row', hint = 'crm_folder_invalid';
  end;

  select * into strict v_folder
  from public.crm_company_drive_folders as folder
  where folder.company_id = p_company_id and folder.fixture_run_id is not distinct from v_run_id;
  return v_folder;
end;
$$;

create or replace function crm_private.complete_company_drive_folder(
  p_sales_id bigint,
  p_owner_account_id text,
  p_company_id bigint,
  p_google_file_id text,
  p_web_view_link text
)
returns public.crm_company_drive_folders
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_run_id text;
  v_folder public.crm_company_drive_folders;
begin
  select access.run_id into v_run_id
  from crm_private.verify_drive_company_access(p_sales_id, p_owner_account_id, p_company_id) as access;
  perform pg_advisory_xact_lock(
    hashtextextended(jsonb_build_array('crm_company_drive_folder', v_run_id, p_company_id)::text, 0)
  );

  select * into v_folder
  from public.crm_company_drive_folders as folder
  where folder.company_id = p_company_id and folder.fixture_run_id is not distinct from v_run_id
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'drive folder not reserved', hint = 'crm_folder_not_found';
  end if;
  if v_folder.google_file_id is distinct from p_google_file_id then
    raise exception using
      errcode = '22023', message = 'drive folder does not match the reservation', hint = 'crm_folder_mismatch';
  end if;
  if v_folder.status = 'created' then
    return v_folder;
  end if;
  if v_folder.owner_account_id <> p_owner_account_id then
    raise exception using
      errcode = '42501', message = 'drive folder is reserved by another account',
      hint = 'crm_folder_pending_other_account';
  end if;

  begin
    update public.crm_company_drive_folders as folder
    set status = 'created', web_view_link = p_web_view_link
    where folder.id = v_folder.id
    returning * into v_folder;
  exception when check_violation then
    -- The original error repeats the whole row, which may hold a refused link.
    raise exception using errcode = '22023', message = 'invalid drive folder row', hint = 'crm_folder_invalid';
  end;
  return v_folder;
end;
$$;

revoke all on function
  crm_private.verify_drive_company_access(bigint, text, bigint),
  crm_private.get_company_drive_folder_context(bigint, text, bigint),
  crm_private.reserve_company_drive_folder(bigint, text, bigint, text),
  crm_private.complete_company_drive_folder(bigint, text, bigint, text, text)
from public, anon, authenticated, service_role;

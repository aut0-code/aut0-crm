create table public.crm_files (
  id bigint generated always as identity primary key,
  google_file_id text not null
    constraint crm_files_google_file_id_check check (google_file_id ~ '^[A-Za-z0-9_-]{10,200}$'),
  name text not null
    constraint crm_files_name_check
    check (
      length(name) <= 200
      and name !~ '[\u0001-\u001f\u007f-\u009f\u2028\u2029]'
      and crm_private.is_sales_summary(name)
    ),
  mime_type text not null
    constraint crm_files_mime_type_check
    check (length(mime_type) <= 200 and mime_type ~ '^[a-z0-9][a-z0-9!#$&^_.+-]*/[a-z0-9][a-z0-9!#$&^_.+-]*$'),
  web_view_link text not null
    constraint crm_files_web_view_link_check
    check (
      length(web_view_link) <= 1200
      and web_view_link ~ '^https://(docs|drive)\.google\.com/[^[:space:][:cntrl:]\\]+$'
    ),
  owner_account_id text not null references public.crm_google_accounts(account_id) on delete restrict,
  company_id bigint not null references public.companies(id) on delete cascade,
  deal_id bigint references public.deals(id) on delete set null,
  contact_id bigint references public.contacts(id) on delete set null,
  agreement_state text not null default 'none'
    constraint crm_files_agreement_state_check check (agreement_state in ('none', 'draft', 'waiting', 'signed')),
  agreement_set_by_sales_id bigint references public.sales(id) on delete set null,
  agreement_set_at timestamptz,
  attached_by_sales_id bigint not null references public.sales(id) on delete restrict,
  attached_at timestamptz not null default now(),
  fixture_run_id text references public.fixture_runs(run_id),
  constraint crm_files_company_file_key unique nulls not distinct (fixture_run_id, company_id, google_file_id),
  constraint crm_files_agreement_fields_check
    check (
      (agreement_state = 'none') = (agreement_set_at is null)
      and (agreement_state <> 'none' or agreement_set_by_sales_id is null)
    )
);

create index crm_files_company_attached_at_idx on public.crm_files (company_id, attached_at desc);
create index crm_files_deal_idx on public.crm_files (deal_id) where deal_id is not null;
create index crm_files_contact_idx on public.crm_files (contact_id) where contact_id is not null;
create index crm_files_fixture_run_idx on public.crm_files (fixture_run_id) where fixture_run_id is not null;

alter table public.crm_files enable row level security;

create policy "CRM members read company files" on public.crm_files
  for select to authenticated
  using (
    (select crm_private.is_crm_member())
    and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id())
  );

revoke all on table public.crm_files from public, anon, authenticated, service_role;
revoke all on sequence public.crm_files_id_seq from public, anon, authenticated, service_role;
grant select on table public.crm_files to authenticated;
grant select (fixture_run_id) on table public.crm_files to service_role;

-- No API role may call it. The caller must have read the name, type and link from Google as p_sales_id.
create or replace function crm_private.attach_crm_file(
  p_sales_id bigint,
  p_owner_account_id text,
  p_company_id bigint,
  p_deal_id bigint,
  p_contact_id bigint,
  p_google_file_id text,
  p_name text,
  p_mime_type text,
  p_web_view_link text
)
returns public.crm_files
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_mime_type constant text := lower(btrim(p_mime_type, E' \t\r\n'));
  v_name text := btrim(coalesce(p_name, ''), E' \t\r\n');
  v_extension text;
  v_type_label text;
  v_fixture_run_id text;
  v_file public.crm_files;
begin
  -- FOR SHARE, because a concurrent disable or disconnect does not conflict with a key share lock.
  select member.fixture_run_id into v_fixture_run_id
  from public.sales as member
  join auth.users as account on account.id = member.user_id
  where member.id = p_sales_id
    and not member.disabled
    and 'agent' is distinct from account.raw_app_meta_data ->> 'crm_role'
    and 'agent' is distinct from account.raw_app_meta_data ->> 'actor_type'
  for share of member;
  if not found then
    raise exception using
      errcode = '42501', message = 'only an active person can attach a file', hint = 'crm_file_actor_forbidden';
  end if;

  perform 1
  from public.crm_google_accounts as account
  where account.account_id = p_owner_account_id
    and account.owner_sales_id = p_sales_id
    and account.status = 'connected'
    and 'https://www.googleapis.com/auth/drive.file' = any (account.capabilities)
    and account.fixture_run_id is not distinct from v_fixture_run_id
  for share;
  if not found then
    raise exception using
      errcode = '42501', message = 'google account has no drive access for this person',
      hint = 'crm_file_account_forbidden';
  end if;

  perform 1
  from public.companies as company
  where company.id = p_company_id and company.fixture_run_id is not distinct from v_fixture_run_id
  for key share;
  if not found then
    raise exception using errcode = 'P0002', message = 'company not found', hint = 'crm_file_company_not_found';
  end if;

  if p_contact_id is not null then
    perform 1
    from public.contacts as contact
    where contact.id = p_contact_id
      and contact.fixture_run_id is not distinct from v_fixture_run_id
      and (
        contact.company_id = p_company_id
        or exists (
          select 1
          from public.contact_company_memberships as membership
          where membership.contact_id = contact.id and membership.company_id = p_company_id
        )
      )
    for key share;
    if not found then
      raise exception using
        errcode = '22023', message = 'contact does not belong to this company', hint = 'crm_file_contact_invalid';
    end if;
  end if;

  if p_deal_id is not null then
    perform 1
    from public.deals as deal
    where deal.id = p_deal_id
      and deal.company_id = p_company_id
      and deal.fixture_run_id is not distinct from v_fixture_run_id
    for key share;
    if not found then
      raise exception using
        errcode = '22023', message = 'deal does not belong to this company', hint = 'crm_file_deal_invalid';
    end if;
  end if;

  select kind.extension, kind.label into v_extension, v_type_label
  from (values
    ('application/vnd.google-apps.folder', null, 'Folder'),
    ('application/vnd.google-apps.document', null, 'Document'),
    ('application/vnd.google-apps.spreadsheet', null, 'Spreadsheet'),
    ('application/vnd.google-apps.presentation', null, 'Presentation'),
    ('application/pdf', 'pdf', 'PDF'),
    ('application/msword', 'doc', 'Document'),
    ('application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx', 'Document'),
    ('application/vnd.ms-excel', 'xls', 'Spreadsheet'),
    ('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx', 'Spreadsheet'),
    ('text/csv', 'csv', 'Spreadsheet'),
    ('application/vnd.ms-powerpoint', 'ppt', 'Presentation'),
    ('application/vnd.openxmlformats-officedocument.presentationml.presentation', 'pptx', 'Presentation'),
    ('image/png', 'png', 'File'),
    ('image/jpeg', 'jpe?g', 'File'),
    ('image/gif', 'gif', 'File'),
    ('image/tiff', 'tiff?', 'File'),
    ('application/zip', 'zip', 'File')
  ) as kind(mime_type, extension, label)
  where kind.mime_type = v_mime_type;

  if v_extension is not null then
    v_name := btrim(regexp_replace(v_name, '\.(' || v_extension || ')$', '', 'i'), E' \t\r\n');
  end if;
  if length(v_name) > 200
    or v_name ~ '[\u0001-\u001f\u007f-\u009f\u2028\u2029]'
    or not crm_private.is_sales_summary(v_name)
  then
    v_name := coalesce(v_type_label, 'File');
  end if;

  begin
    insert into public.crm_files as existing (
      google_file_id, name, mime_type, web_view_link, owner_account_id,
      company_id, deal_id, contact_id, attached_by_sales_id, attached_at, fixture_run_id
    ) values (
      p_google_file_id, v_name, v_mime_type, p_web_view_link, p_owner_account_id,
      p_company_id, p_deal_id, p_contact_id, p_sales_id, clock_timestamp(), v_fixture_run_id
    )
    on conflict on constraint crm_files_company_file_key do update set
      name = excluded.name,
      mime_type = excluded.mime_type,
      web_view_link = excluded.web_view_link,
      owner_account_id = excluded.owner_account_id,
      deal_id = coalesce(excluded.deal_id, existing.deal_id),
      contact_id = coalesce(excluded.contact_id, existing.contact_id),
      attached_by_sales_id = excluded.attached_by_sales_id,
      attached_at = excluded.attached_at
    returning * into v_file;
  exception when check_violation or not_null_violation then
    -- The original error repeats the whole row, which may hold a refused link.
    raise exception using errcode = '22023', message = 'invalid crm file row', hint = 'crm_file_invalid';
  end;
  return v_file;
end;
$$;

-- SECURITY DEFINER: members cannot write file links. They reach it through a merge.
create or replace function crm_private.move_crm_files(p_loser_id bigint, p_winner_id bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_is_member constant boolean := crm_private.current_request_principal() like 'user:%';
begin
  if (p_loser_id <> p_winner_id) is not true then
    return;
  end if;
  perform crm_private.assert_fixture_scope(
    'public.contacts'::regclass,
    array[p_loser_id, p_winner_id],
    case when v_is_member then crm_private.current_fixture_run_id()
      else (select fixture_run_id from public.contacts where id = p_winner_id)
    end
  );

  update public.crm_files set contact_id = p_winner_id where contact_id = p_loser_id;
end;
$$;

-- SECURITY DEFINER: members cannot write file links.
create or replace function public.remove_crm_file(p_file_id bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform 1
  from public.sales as member
  join auth.users as account on account.id = member.user_id
  where member.user_id = auth.uid()
    and not member.disabled
    and 'agent' is distinct from auth.jwt() -> 'app_metadata' ->> 'actor_type'
    and 'agent' is distinct from auth.jwt() -> 'app_metadata' ->> 'crm_role'
    and 'agent' is distinct from account.raw_app_meta_data ->> 'actor_type'
    and 'agent' is distinct from account.raw_app_meta_data ->> 'crm_role';
  if not found then
    raise exception using
      errcode = '42501', message = 'only a CRM teammate can remove a file', hint = 'crm_file_actor_forbidden';
  end if;

  perform 1
  from public.crm_files as file
  where file.id = p_file_id
    and file.fixture_run_id is not distinct from crm_private.current_fixture_run_id()
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'file not found', hint = 'crm_file_not_found';
  end if;

  delete from public.crm_files where id = p_file_id;
end;
$$;

-- SECURITY DEFINER: members cannot write file links. It never changes the deal.
create or replace function public.set_crm_file_agreement(p_file_id bigint, p_state text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sales_id bigint;
begin
  select member.id into v_sales_id
  from public.sales as member
  join auth.users as account on account.id = member.user_id
  where member.user_id = auth.uid()
    and not member.disabled
    and 'agent' is distinct from auth.jwt() -> 'app_metadata' ->> 'actor_type'
    and 'agent' is distinct from auth.jwt() -> 'app_metadata' ->> 'crm_role'
    and 'agent' is distinct from account.raw_app_meta_data ->> 'actor_type'
    and 'agent' is distinct from account.raw_app_meta_data ->> 'crm_role';
  if not found then
    raise exception using
      errcode = '42501', message = 'only a CRM teammate can set an agreement state',
      hint = 'crm_file_actor_forbidden';
  end if;

  if (p_state in ('none', 'draft', 'waiting', 'signed')) is not true then
    raise exception using
      errcode = '22023', message = 'invalid agreement state', hint = 'crm_file_agreement_invalid';
  end if;

  perform 1
  from public.crm_files as file
  where file.id = p_file_id
    and file.fixture_run_id is not distinct from crm_private.current_fixture_run_id()
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'file not found', hint = 'crm_file_not_found';
  end if;

  update public.crm_files
  set agreement_state = p_state,
    agreement_set_by_sales_id = case when p_state <> 'none' then v_sales_id end,
    agreement_set_at = case when p_state <> 'none' then clock_timestamp() end
  where id = p_file_id and agreement_state <> p_state;
end;
$$;

revoke all on function
  crm_private.attach_crm_file(bigint, text, bigint, bigint, bigint, text, text, text, text),
  crm_private.move_crm_files(bigint, bigint)
from public, anon, authenticated, service_role;
grant execute on function crm_private.move_crm_files(bigint, bigint) to authenticated, service_role;
revoke all on function public.remove_crm_file(bigint) from public, anon, authenticated, service_role;
grant execute on function public.remove_crm_file(bigint) to authenticated;
revoke all on function public.set_crm_file_agreement(bigint, text) from public, anon, authenticated, service_role;
grant execute on function public.set_crm_file_agreement(bigint, text) to authenticated;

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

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

revoke all on function
  crm_private.attach_crm_file(bigint, text, bigint, bigint, bigint, text, text, text, text),
  crm_private.move_crm_files(bigint, bigint)
from public, anon, authenticated, service_role;
grant execute on function crm_private.move_crm_files(bigint, bigint) to authenticated, service_role;

create or replace function crm_private.copy_contact_reach(p_loser_id bigint, p_winner_id bigint)
returns void
language plpgsql
set search_path = ''
as $$
begin
  insert into crm_private.contact_merges (loser_id, winner_id) values (p_loser_id, p_winner_id);

  insert into public.contact_company_memberships (contact_id, company_id, role)
  select p_winner_id, company_id, role
  from public.contact_company_memberships
  where contact_id = p_loser_id
  on conflict (contact_id, company_id) do nothing;

  -- The winner's record keeps its own company, so the loser's becomes a membership.
  insert into public.contact_company_memberships (contact_id, company_id, role)
  select winner.id, loser.company_id, case when loser.title ~ '[^[:space:]]' then loser.title else 'contact' end
  from public.contacts loser
  join public.contacts winner on winner.company_id <> loser.company_id
  where loser.id = p_loser_id and winner.id = p_winner_id
  on conflict (contact_id, company_id) do nothing;

  insert into public.contact_channels (contact_id, kind, value, created_at)
  select p_winner_id, kind, value, created_at
  from public.contact_channels
  where contact_id = p_loser_id and retired_at is null
  on conflict do nothing;

  -- A retired entry overrides the record, so a listed value that either contact can
  -- still use needs a current entry before the retired ones meet on the winner.
  insert into public.contact_channels (contact_id, kind, value)
  select p_winner_id, entry.kind, entry.value
  from public.contact_channel_entries entry
  where entry.contact_id in (p_loser_id, p_winner_id)
    and entry.retired_at is null
    and exists (
      select 1
      from public.contact_channels retired
      where retired.contact_id in (p_loser_id, p_winner_id)
        and retired.kind = entry.kind
        and crm_private.channel_key(retired.kind, retired.value) = entry.channel_key
        and retired.retired_at is not null
        and not retired.removed_from_record
    )
  on conflict do nothing;

  insert into public.contact_channels (contact_id, kind, value, created_at, retired_at, removed_from_record)
  select p_winner_id, kind, value, created_at, retired_at, removed_from_record
  from public.contact_channels
  where contact_id = p_loser_id and retired_at is not null;

  update public.crm_activity_events set contact_id = p_winner_id where contact_id = p_loser_id;

  -- Where the winner is already a participant, deleting the loser removes the loser's row.
  update public.crm_activity_participants as moved
  set contact_id = p_winner_id
  where moved.contact_id = p_loser_id
    and not exists (
      select 1
      from public.crm_activity_participants kept
      where kept.event_id = moved.event_id and kept.contact_id = p_winner_id
    );

  update crm_private.gmail_held_participants as moved
  set contact_id = p_winner_id
  where moved.contact_id = p_loser_id
    and not exists (
      select 1
      from crm_private.gmail_held_participants kept
      where kept.fixture_run_id is not distinct from moved.fixture_run_id
        and kept.source_event_id = moved.source_event_id
        and kept.contact_id = p_winner_id
    );

  -- Guarded because service_role cannot write edits but can merge contacts that have none.
  if exists (select 1 from public.contact_research_edits where contact_id = p_loser_id) then
    insert into public.contact_research_edits as winner (contact_id, sales_profile, in_working_cohort, relationship_flags)
    select p_winner_id, sales_profile, in_working_cohort, relationship_flags
    from public.contact_research_edits
    where contact_id = p_loser_id
    on conflict (contact_id) do update set
      sales_profile = coalesce(winner.sales_profile, excluded.sales_profile),
      in_working_cohort = coalesce(winner.in_working_cohort, excluded.in_working_cohort),
      relationship_flags = excluded.relationship_flags || winner.relationship_flags;
  end if;

  perform crm_private.move_solo_customer(p_loser_id, p_winner_id);
  perform crm_private.move_campaign_people(p_loser_id, p_winner_id);
  perform crm_private.move_meeting_guests(p_loser_id, p_winner_id);
  perform crm_private.move_crm_files(p_loser_id, p_winner_id);
end;
$$;

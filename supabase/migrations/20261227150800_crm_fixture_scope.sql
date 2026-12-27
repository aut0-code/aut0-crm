create table if not exists public.fixture_runs (
  run_id text primary key check (run_id ~ '^[a-z0-9][a-z0-9._-]{2,63}$'),
  created_at timestamptz not null default now()
);

alter table public.fixture_runs enable row level security;
revoke all on public.fixture_runs from public, anon, authenticated;
grant all on public.fixture_runs to service_role;

alter table public.sales add column if not exists fixture_run_id text references public.fixture_runs(run_id);
alter table public.companies add column if not exists fixture_run_id text references public.fixture_runs(run_id);
alter table public.contacts add column if not exists fixture_run_id text references public.fixture_runs(run_id);
alter table public.contact_notes add column if not exists fixture_run_id text references public.fixture_runs(run_id);
alter table public.deals add column if not exists fixture_run_id text references public.fixture_runs(run_id);
alter table public.deal_notes add column if not exists fixture_run_id text references public.fixture_runs(run_id);
alter table public.tasks add column if not exists fixture_run_id text references public.fixture_runs(run_id);
alter table public.tags add column if not exists fixture_run_id text references public.fixture_runs(run_id);

create index if not exists sales_fixture_run_id_idx on public.sales (fixture_run_id) where fixture_run_id is not null;
create index if not exists companies_fixture_run_id_idx on public.companies (fixture_run_id) where fixture_run_id is not null;
create index if not exists contacts_fixture_run_id_idx on public.contacts (fixture_run_id) where fixture_run_id is not null;
create index if not exists contact_notes_fixture_run_id_idx on public.contact_notes (fixture_run_id) where fixture_run_id is not null;
create index if not exists deals_fixture_run_id_idx on public.deals (fixture_run_id) where fixture_run_id is not null;
create index if not exists deal_notes_fixture_run_id_idx on public.deal_notes (fixture_run_id) where fixture_run_id is not null;
create index if not exists tasks_fixture_run_id_idx on public.tasks (fixture_run_id) where fixture_run_id is not null;
create index if not exists tags_fixture_run_id_idx on public.tags (fixture_run_id) where fixture_run_id is not null;

create or replace function crm_private.current_fixture_run_id()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select fixture_run_id
  from public.sales
  where user_id = (select auth.uid()) and not disabled;
$$;

revoke all on function crm_private.current_fixture_run_id() from public, anon;
grant execute on function crm_private.current_fixture_run_id() to authenticated, service_role;

create or replace function public.is_active_sale()
returns boolean
language sql
stable
set search_path = ''
as $$
  select crm_private.is_crm_member() and crm_private.current_fixture_run_id() is null;
$$;

create or replace function public.is_admin()
returns boolean
language plpgsql
set search_path = ''
as $$
begin
  return exists (
    select 1 from public.sales
    where user_id = auth.uid() and administrator and not disabled
      and fixture_run_id is null
  );
end;
$$;

create or replace function public.is_initialized()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.sales where fixture_run_id is null);
$$;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  initialized boolean := public.is_initialized();
begin
  delete from public.user_invitations where user_id = new.id;
  if initialized and not found and not new.is_sso_user then
    raise exception 'Sign up is not allowed';
  end if;

  insert into public.sales (first_name, last_name, email, user_id, administrator)
  values (
    coalesce(new.raw_user_meta_data ->> 'first_name', new.raw_user_meta_data -> 'custom_claims' ->> 'first_name', 'Pending'),
    coalesce(new.raw_user_meta_data ->> 'last_name', new.raw_user_meta_data -> 'custom_claims' ->> 'last_name', 'Pending'),
    new.email,
    new.id,
    not initialized
  );
  return new;
end;
$$;

alter policy "Enable read access for authenticated users" on public.sales
  using (user_id = (select auth.uid()) or ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id())));

alter policy "Enable read access for authenticated users" on public.companies
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
alter policy "Enable insert for authenticated users only" on public.companies
  with check ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
alter policy "Enable update for authenticated users only" on public.companies
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()))
  with check ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
alter policy "Company Delete Policy" on public.companies
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

alter policy "Enable read access for authenticated users" on public.contacts
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
alter policy "Enable insert for authenticated users only" on public.contacts
  with check ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
alter policy "Enable update for authenticated users only" on public.contacts
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()))
  with check ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
alter policy "Contact Delete Policy" on public.contacts
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

alter policy "Enable read access for authenticated users" on public.contact_notes
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
alter policy "Enable insert for authenticated users only" on public.contact_notes
  with check ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
alter policy "Contact Notes Update policy" on public.contact_notes
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()))
  with check ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
alter policy "Contact Notes Delete Policy" on public.contact_notes
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

alter policy "Enable read access for authenticated users" on public.deals
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
alter policy "Enable insert for authenticated users only" on public.deals
  with check ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
alter policy "Enable update for authenticated users only" on public.deals
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()))
  with check ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
alter policy "Deals Delete Policy" on public.deals
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

alter policy "Enable read access for authenticated users" on public.deal_notes
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
alter policy "Enable insert for authenticated users only" on public.deal_notes
  with check ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
alter policy "Deal Notes Update Policy" on public.deal_notes
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()))
  with check ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
alter policy "Deal Notes Delete Policy" on public.deal_notes
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

alter policy "Enable read access for authenticated users" on public.tasks
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
alter policy "Enable insert for authenticated users only" on public.tasks
  with check ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
alter policy "Task Update Policy" on public.tasks
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()))
  with check ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
alter policy "Task Delete Policy" on public.tasks
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

alter policy "Enable read access for authenticated users" on public.tags
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
alter policy "Enable insert for authenticated users only" on public.tags
  with check ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
alter policy "Enable update for authenticated users only" on public.tags
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()))
  with check ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));
alter policy "Enable delete for authenticated users only" on public.tags
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

create or replace function crm_private.assert_fixture_scope(parent_table regclass, parent_ids bigint[], run_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  mismatched boolean;
begin
  if parent_ids is null or cardinality(parent_ids) = 0 then
    return;
  end if;

  execute format(
    'select exists (select 1 from %s where id = any($1) and fixture_run_id is distinct from $2)',
    parent_table
  ) into mismatched using parent_ids, run_id;

  if mismatched then
    raise exception 'Cross-scope reference to %', parent_table using errcode = '42501';
  end if;
end;
$$;

revoke all on function crm_private.assert_fixture_scope(regclass, bigint[], text) from public, anon, authenticated, service_role;

create or replace function crm_private.enforce_fixture_scope()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and old.fixture_run_id is distinct from new.fixture_run_id then
    raise exception 'Cannot change fixture_run_id' using errcode = '42501';
  end if;

  if tg_table_name <> 'tags' then
    perform crm_private.assert_fixture_scope('public.sales', array[new.sales_id], new.fixture_run_id);
  end if;

  if tg_table_name in ('contacts', 'deals') then
    perform crm_private.assert_fixture_scope('public.companies', array[new.company_id], new.fixture_run_id);
  end if;

  if tg_table_name = 'contacts' then
    perform crm_private.assert_fixture_scope('public.tags', new.tags, new.fixture_run_id);
  elsif tg_table_name = 'deals' then
    perform crm_private.assert_fixture_scope('public.contacts', new.contact_ids, new.fixture_run_id);
  elsif tg_table_name in ('contact_notes', 'tasks') then
    perform crm_private.assert_fixture_scope('public.contacts', array[new.contact_id], new.fixture_run_id);
  elsif tg_table_name = 'deal_notes' then
    perform crm_private.assert_fixture_scope('public.deals', array[new.deal_id], new.fixture_run_id);
  end if;

  return new;
end;
$$;

revoke all on function crm_private.enforce_fixture_scope() from public, anon, authenticated, service_role;

do $$
declare
  pipeline_table text;
begin
  foreach pipeline_table in array array['companies', 'contacts', 'contact_notes', 'deals', 'deal_notes', 'tasks', 'tags']
  loop
    execute format(
      'create or replace trigger zz_enforce_fixture_scope before insert or update on public.%I
       for each row execute function crm_private.enforce_fixture_scope()',
      pipeline_table
    );
  end loop;
end;
$$;

create or replace function crm_private.report_totals(p_run_id text)
returns table (
  report_mode text,
  fixture_run_id text,
  company_count bigint,
  contact_count bigint,
  deal_count bigint,
  deal_amount bigint,
  won_deal_count bigint,
  won_deal_amount bigint,
  contact_note_count bigint,
  deal_note_count bigint,
  task_count bigint,
  open_task_count bigint,
  activity_count bigint
)
language sql
stable
set search_path = ''
as $$
  with won as (
    select coalesce(
      (select config -> 'dealPipelineStatuses' from public.configuration where id = 1),
      '["won"]'::jsonb
    ) as stages
  ),
  deal as (
    select
      count(*) as total,
      coalesce(sum(d.amount), 0)::bigint as amount,
      count(*) filter (where won.stages ? d.stage) as won_total,
      coalesce(sum(d.amount) filter (where won.stages ? d.stage), 0)::bigint as won_amount
    from public.deals d cross join won
    where d.fixture_run_id is not distinct from p_run_id
  ),
  task as (
    select count(*) as total, count(*) filter (where t.done_date is null) as open_total
    from public.tasks t
    where t.fixture_run_id is not distinct from p_run_id
  ),
  company as (
    select count(*) as total from public.companies c where c.fixture_run_id is not distinct from p_run_id
  ),
  contact as (
    select count(*) as total from public.contacts c where c.fixture_run_id is not distinct from p_run_id
  ),
  contact_note as (
    select count(*) as total from public.contact_notes n where n.fixture_run_id is not distinct from p_run_id
  ),
  deal_note as (
    select count(*) as total from public.deal_notes n where n.fixture_run_id is not distinct from p_run_id
  )
  select
    case when p_run_id is null then 'default' else 'test' end,
    p_run_id,
    company.total,
    contact.total,
    deal.total,
    deal.amount,
    deal.won_total,
    deal.won_amount,
    contact_note.total,
    deal_note.total,
    task.total,
    task.open_total,
    company.total + contact.total + deal.total + contact_note.total + deal_note.total
  from company, contact, deal, contact_note, deal_note, task;
$$;

create or replace view public.sales_report with (security_invoker = on) as
select totals.*
from crm_private.report_totals(null) totals
where current_user = 'service_role' or (select public.is_active_sale());

create or replace function crm_private.sales_report_for_run(p_run_id text)
returns setof public.sales_report
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_run_id is null or btrim(p_run_id) = '' then
    raise exception 'A fixture run id is required' using errcode = '22023';
  end if;

  if crm_private.current_fixture_run_id() is distinct from p_run_id and not public.is_admin() then
    raise exception 'Not allowed to read this fixture run' using errcode = '42501';
  end if;

  if not exists (select 1 from public.fixture_runs where run_id = p_run_id) then
    raise exception 'Unknown fixture run' using errcode = '22023';
  end if;

  return query select * from crm_private.report_totals(p_run_id);
end;
$$;

create or replace function public.get_sales_report(p_test_mode boolean default false, p_fixture_run_id text default null)
returns setof public.sales_report
language plpgsql
stable
set search_path = ''
as $$
begin
  if p_test_mode is null then
    raise exception 'Report mode is required' using errcode = '22023';
  end if;

  if not p_test_mode then
    if p_fixture_run_id is not null then
      raise exception 'A fixture run id requires test mode' using errcode = '22023';
    end if;
    if current_user <> 'service_role' and not public.is_active_sale() then
      raise exception 'Not allowed to read the sales report' using errcode = '42501';
    end if;
    return query select * from public.sales_report;
    return;
  end if;

  if current_user <> 'service_role' then
    return query select * from crm_private.sales_report_for_run(p_fixture_run_id);
    return;
  end if;

  if not exists (select 1 from public.fixture_runs where run_id = p_fixture_run_id) then
    raise exception 'Unknown fixture run' using errcode = '22023';
  end if;
  return query select * from crm_private.report_totals(p_fixture_run_id);
end;
$$;

revoke all on public.sales_report from public, anon, authenticated, service_role;
grant select on public.sales_report to authenticated, service_role;

revoke all on function
  crm_private.report_totals(text),
  crm_private.sales_report_for_run(text),
  public.get_sales_report(boolean, text)
from public, anon;
grant execute on function
  crm_private.report_totals(text),
  crm_private.sales_report_for_run(text),
  public.get_sales_report(boolean, text)
to authenticated, service_role;

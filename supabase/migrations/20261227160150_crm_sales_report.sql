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
  with deal as (
    select
      count(*) as total,
      coalesce(sum(d.amount), 0)::bigint as amount,
      count(*) filter (where d.stage = 'won') as won_total,
      coalesce(sum(d.amount) filter (where d.stage = 'won'), 0)::bigint as won_amount
    from public.deals d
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

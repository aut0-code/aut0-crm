alter table public.companies
  add column if not exists company_type text not null default 'provider',
  add column if not exists vendor_arrangement text,
  add column if not exists vendor_name text,
  add column if not exists vendor_type text,
  add column if not exists vendor_company_id bigint
    constraint companies_vendor_company_id_fkey references public.companies(id) on delete set null,
  add column if not exists vendor_handles text,
  add column if not exists vendor_known text,
  add column if not exists vendor_source text,
  add column if not exists vendor_learned_on date,
  add column if not exists vendor_recorded_by bigint
    constraint companies_vendor_recorded_by_fkey references public.sales(id) on delete set null;

create index if not exists companies_vendor_company_id_idx on public.companies using btree (vendor_company_id) where vendor_company_id is not null;

-- company_saved would look up a missing logo over HTTP for each company.
alter table public.companies disable trigger company_saved;
update public.companies
set company_type = 'rcm'
where company_type <> 'rcm' and id in (select rcm_company_id from public.rcm_practice_links);
alter table public.companies enable trigger company_saved;

create or replace view public.companies_summary with (security_invoker = on) as
select
    c.id,
    c.created_at,
    c.name,
    c.sector,
    c.size,
    c.linkedin_url,
    c.website,
    c.phone_number,
    c.address,
    c.zipcode,
    c.city,
    c.state_abbr,
    c.sales_id,
    c.context_links,
    c.country,
    c.description,
    c.revenue,
    c.tax_identifier,
    c.logo,
    count(distinct d.id) as nb_deals,
    count(distinct co.id) as nb_contacts,
    c.company_type,
    c.vendor_arrangement,
    c.vendor_name,
    c.vendor_type,
    c.vendor_company_id,
    c.vendor_handles,
    c.vendor_known,
    c.vendor_source,
    c.vendor_learned_on,
    c.vendor_recorded_by
from public.companies c
    left join public.deals d on c.id = d.company_id
    left join public.contacts co on c.id = co.company_id
group by c.id;

-- A trigger, because a failed CHECK constraint echoes the refused row, which could hold sensitive text.
create or replace function crm_private.enforce_company_vendor()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (new.company_type in ('provider', 'rcm')) is not true then
    raise exception using errcode = '22023', message = 'invalid company type', hint = 'crm_company_type_invalid';
  end if;

  new.vendor_name := nullif(btrim(new.vendor_name, E' \t\r\n'), '');
  new.vendor_handles := nullif(btrim(new.vendor_handles, E' \t\r\n'), '');
  new.vendor_known := nullif(btrim(new.vendor_known, E' \t\r\n'), '');
  new.vendor_source := nullif(btrim(new.vendor_source, E' \t\r\n'), '');

  if new.company_type = 'rcm' and num_nonnulls(
    new.vendor_arrangement, new.vendor_name, new.vendor_type, new.vendor_company_id,
    new.vendor_handles, new.vendor_known, new.vendor_source
  ) > 0 then
    raise exception using
      errcode = '22023', message = 'an RCM company cannot have vendor facts', hint = 'crm_company_vendor_on_rcm';
  end if;

  if new.vendor_arrangement not in ('not_known', 'in_house', 'outside_vendor')
    or new.vendor_type not in ('law_firm', 'rcm_company', 'billing_company', 'other')
    or (new.vendor_arrangement is null
      and num_nonnulls(new.vendor_handles, new.vendor_known, new.vendor_source) > 0)
    or (new.vendor_arrangement is distinct from 'outside_vendor'
      and num_nonnulls(new.vendor_name, new.vendor_type, new.vendor_company_id) > 0)
  then
    raise exception using errcode = '22023', message = 'invalid vendor facts', hint = 'crm_company_vendor_invalid';
  end if;

  if exists (
    select
    from unnest(array[new.vendor_name, new.vendor_handles, new.vendor_known, new.vendor_source]) as fact(value)
    where not crm_private.is_sales_summary(fact.value)
  ) then
    raise exception using errcode = '22023', message = 'invalid vendor text', hint = 'crm_company_vendor_text';
  end if;

  if new.vendor_company_id is not null and new.vendor_company_id is distinct from old.vendor_company_id then
    -- The lock keeps the target an RCM company until this note is saved.
    perform
    from public.companies as vendor
    where vendor.id = new.vendor_company_id
      and vendor.id <> new.id
      and vendor.company_type = 'rcm'
      and vendor.fixture_run_id is not distinct from new.fixture_run_id
    for share;
    if not found then
      raise exception using errcode = '22023', message = 'invalid vendor company', hint = 'crm_company_vendor_target';
    end if;
  end if;

  if old.company_type = 'rcm' and new.company_type = 'provider'
    and exists (select from public.companies where vendor_company_id = new.id)
  then
    raise exception using
      errcode = '22023', message = 'company is recorded as a vendor', hint = 'crm_company_vendor_target';
  end if;

  if new.vendor_arrangement is null then
    new.vendor_learned_on := null;
    new.vendor_recorded_by := null;
  elsif (new.vendor_arrangement, new.vendor_name, new.vendor_type,
      new.vendor_handles, new.vendor_known, new.vendor_source)
    is distinct from (old.vendor_arrangement, old.vendor_name, old.vendor_type,
      old.vendor_handles, old.vendor_known, old.vendor_source)
  then
    new.vendor_learned_on := current_date;
    new.vendor_recorded_by := (select id from public.sales where user_id = auth.uid());
  else
    new.vendor_learned_on := old.vendor_learned_on;
    -- Null once that person is deleted, so the foreign key can clear it.
    new.vendor_recorded_by := (select id from public.sales where id = old.vendor_recorded_by);
  end if;

  return new;
end;
$$;

create or replace function crm_private.promote_rcm_company()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.companies
  set company_type = 'rcm'
  where id = new.rcm_company_id and company_type <> 'rcm';
  return null;
end;
$$;

revoke all on function crm_private.enforce_company_vendor(), crm_private.promote_rcm_company()
from public, anon, authenticated, service_role;

create or replace trigger zz_enforce_company_vendor
    before insert or update on public.companies
    for each row execute function crm_private.enforce_company_vendor();

-- Runs after zz_enforce_account_link_scope, so a cross-scope link is reported first.
create or replace trigger zza_promote_rcm_company
    after insert on public.rcm_practice_links
    for each row execute function crm_private.promote_rcm_company();

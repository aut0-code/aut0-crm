alter policy "CRM members manage memberships" on public.contact_company_memberships
  using (
    (select crm_private.is_crm_member())
    and exists (
      select 1 from public.contacts c
      where c.id = contact_company_memberships.contact_id
        and c.fixture_run_id is not distinct from (select crm_private.current_fixture_run_id())
    )
    and exists (
      select 1 from public.companies c
      where c.id = contact_company_memberships.company_id
        and c.fixture_run_id is not distinct from (select crm_private.current_fixture_run_id())
    )
  )
  with check (
    (select crm_private.is_crm_member())
    and exists (
      select 1 from public.contacts c
      where c.id = contact_company_memberships.contact_id
        and c.fixture_run_id is not distinct from (select crm_private.current_fixture_run_id())
    )
    and exists (
      select 1 from public.companies c
      where c.id = contact_company_memberships.company_id
        and c.fixture_run_id is not distinct from (select crm_private.current_fixture_run_id())
    )
  );

alter policy "CRM members manage RCM links" on public.rcm_practice_links
  using (
    (select crm_private.is_crm_member())
    and exists (
      select 1 from public.companies c
      where c.id = rcm_practice_links.rcm_company_id
        and c.fixture_run_id is not distinct from (select crm_private.current_fixture_run_id())
    )
    and exists (
      select 1 from public.companies c
      where c.id = rcm_practice_links.practice_company_id
        and c.fixture_run_id is not distinct from (select crm_private.current_fixture_run_id())
    )
  )
  with check (
    (select crm_private.is_crm_member())
    and exists (
      select 1 from public.companies c
      where c.id = rcm_practice_links.rcm_company_id
        and c.fixture_run_id is not distinct from (select crm_private.current_fixture_run_id())
    )
    and exists (
      select 1 from public.companies c
      where c.id = rcm_practice_links.practice_company_id
        and c.fixture_run_id is not distinct from (select crm_private.current_fixture_run_id())
    )
  );

create or replace function crm_private.enforce_account_link_scope()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  same_scope boolean;
begin
  if tg_table_name = 'contact_company_memberships' then
    select exists (
      select 1
      from public.contacts contact
      join public.companies company on company.fixture_run_id is not distinct from contact.fixture_run_id
      where contact.id = new.contact_id and company.id = new.company_id
    ) into same_scope;
  else
    select exists (
      select 1
      from public.companies rcm
      join public.companies practice on practice.fixture_run_id is not distinct from rcm.fixture_run_id
      where rcm.id = new.rcm_company_id and practice.id = new.practice_company_id
    ) into same_scope;
  end if;

  if not same_scope then
    raise exception 'Cross-scope account link in %', tg_table_name using errcode = '42501';
  end if;

  return null;
end;
$$;

revoke all on function crm_private.enforce_account_link_scope() from public, anon, authenticated, service_role;

-- PostgreSQL fires same-event triggers in name order: "zz_" runs after the foreign-key checks
-- (RI_ConstraintTrigger_*), so a missing parent still reports 23503.
create or replace trigger zz_enforce_account_link_scope
  after insert or update on public.contact_company_memberships
  for each row execute function crm_private.enforce_account_link_scope();

create or replace trigger zz_enforce_account_link_scope
  after insert or update on public.rcm_practice_links
  for each row execute function crm_private.enforce_account_link_scope();

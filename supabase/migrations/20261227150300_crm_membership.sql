create schema if not exists crm_private;

revoke all on schema crm_private from public, anon;
grant usage on schema crm_private to authenticated, service_role;

-- SECURITY DEFINER avoids RLS recursion when public.sales SELECT evaluates membership.
create or replace function crm_private.is_crm_member()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.sales
    where user_id = (select auth.uid())
      and disabled = false
  );
$$;

revoke all on function crm_private.is_crm_member() from public, anon;
grant execute on function crm_private.is_crm_member() to authenticated, service_role;

create or replace function public.is_active_sale()
returns boolean
language sql
stable
set search_path = ''
as $$
  select crm_private.is_crm_member();
$$;

alter policy "Enable read access for authenticated users"
  on public.companies
  using ((select crm_private.is_crm_member()));

alter policy "Enable read access for authenticated users"
  on public.contacts
  using ((select crm_private.is_crm_member()));

alter policy "Enable read access for authenticated users"
  on public.contact_notes
  using ((select crm_private.is_crm_member()));

alter policy "Enable read access for authenticated users"
  on public.deals
  using ((select crm_private.is_crm_member()));

alter policy "Enable read access for authenticated users"
  on public.deal_notes
  using ((select crm_private.is_crm_member()));

alter policy "Enable read access for authenticated users"
  on public.tasks
  using ((select crm_private.is_crm_member()));

alter policy "Enable read access for authenticated users"
  on public.tags
  using ((select crm_private.is_crm_member()));

alter policy "Enable read access for authenticated users"
  on public.sales
  using (
    (select crm_private.is_crm_member())
    or user_id = (select auth.uid())
  );

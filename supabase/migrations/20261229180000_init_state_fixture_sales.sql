-- Tells a lane seeded only with fixtures from an empty database. Fixture rows
-- still never make public.is_initialized() true: the app honors this column only
-- on a synthetic lane.
create or replace function public.has_fixture_sales()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.sales where fixture_run_id is not null);
$$;

revoke all on function public.has_fixture_sales() from public;
grant all on function public.has_fixture_sales() to anon;
grant all on function public.has_fixture_sales() to authenticated;
grant all on function public.has_fixture_sales() to service_role;

create or replace view public.init_state with (security_invoker = on) as
select
  public.is_initialized()::integer::bigint as is_initialized,
  public.has_fixture_sales() as has_fixture_sales;

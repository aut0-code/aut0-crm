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

revoke all on function public.set_crm_file_agreement(bigint, text) from public, anon, authenticated, service_role;
grant execute on function public.set_crm_file_agreement(bigint, text) to authenticated;

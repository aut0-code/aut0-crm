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

revoke all on function public.remove_crm_file(bigint) from public, anon, authenticated, service_role;
grant execute on function public.remove_crm_file(bigint) to authenticated;

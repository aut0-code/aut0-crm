create or replace function crm_private.enforce_google_identity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1
    from public.sales as member
    join auth.users as account on account.id = member.user_id
    where member.user_id = new.user_id
      and not member.disabled
      and account.deleted_at is null
      and (account.banned_until is null or account.banned_until <= now())
      and 'agent' is distinct from account.raw_app_meta_data ->> 'crm_role'
      and 'agent' is distinct from account.raw_app_meta_data ->> 'actor_type'
      and lower(account.email) like '_%@aut0.io'
      and lower(new.identity_data ->> 'email') = lower(account.email)
      and new.identity_data -> 'email_verified' = 'true'
      and new.identity_data -> 'custom_claims' ->> 'hd' = 'aut0.io'
  ) then
    raise exception 'Google sign-in is limited to invited aut0.io accounts';
  end if;
  return new;
end;
$$;

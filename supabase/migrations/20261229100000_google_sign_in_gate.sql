CREATE OR REPLACE FUNCTION "public"."handle_new_user"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  initialized boolean := public.is_initialized();
begin
  if new.raw_app_meta_data ->> 'provider' = 'google' then
    raise exception 'Google sign-in requires an invitation';
  end if;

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

CREATE OR REPLACE FUNCTION "public"."handle_update_user"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_first_name text := coalesce(new.raw_user_meta_data ->> 'first_name', new.raw_user_meta_data -> 'custom_claims' ->> 'first_name');
  v_last_name text := coalesce(new.raw_user_meta_data ->> 'last_name', new.raw_user_meta_data -> 'custom_claims' ->> 'last_name');
begin
  update public.sales
  set
    first_name = coalesce(v_first_name, first_name),
    last_name = coalesce(v_last_name, last_name),
    email = new.email
  where user_id = new.id
    and (first_name, last_name, email::text)
      is distinct from (coalesce(v_first_name, first_name), coalesce(v_last_name, last_name), new.email::text);

  return new;
end;
$$;

-- Supabase Auth writes the Google identity on every Google sign-in, and a refusal here undoes the whole
-- sign-in. The email domain alone is not enough: only `hd` proves that Google Workspace manages the account.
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

revoke all on function crm_private.enforce_google_identity() from public, anon, authenticated, service_role;

create or replace trigger enforce_google_identity
    before insert or update on auth.identities
    for each row
    when (new.provider = 'google')
    execute function crm_private.enforce_google_identity();

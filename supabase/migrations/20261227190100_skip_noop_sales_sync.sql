CREATE OR REPLACE FUNCTION "public"."handle_update_user"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_first_name text := coalesce(new.raw_user_meta_data ->> 'first_name', new.raw_user_meta_data -> 'custom_claims' ->> 'first_name', 'Pending');
  v_last_name text := coalesce(new.raw_user_meta_data ->> 'last_name', new.raw_user_meta_data -> 'custom_claims' ->> 'last_name', 'Pending');
begin
  update public.sales
  set
    first_name = v_first_name,
    last_name = v_last_name,
    email = new.email
  where user_id = new.id
    and (first_name, last_name, email::text) is distinct from (v_first_name, v_last_name, new.email::text);

  return new;
end;
$$;

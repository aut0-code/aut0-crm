alter table public.contact_sources add column fixture_run_id text;

update public.contact_sources s
set fixture_run_id = c.fixture_run_id
from public.contacts c
where c.id = s.contact_id and c.fixture_run_id is not null;

alter table public.contact_sources
  drop constraint contact_sources_pkey,
  add constraint contact_sources_source_key unique nulls not distinct (source, source_id, fixture_run_id);

CREATE OR REPLACE FUNCTION "crm_private"."set_contact_source_scope"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  new.fixture_run_id := (select fixture_run_id from public.contacts where id = new.contact_id);
  return new;
end;
$$;

revoke all on function crm_private.set_contact_source_scope() from public, anon, authenticated, service_role;

create or replace trigger set_contact_source_scope
    before insert or update on public.contact_sources
    for each row execute function crm_private.set_contact_source_scope();

alter policy "CRM members manage contact sources" on public.contact_sources
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()))
  with check ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

CREATE OR REPLACE FUNCTION "public"."find_or_create_lead"("lead_source" "text", "lead_source_id" "text", "lead_first_name" "text", "lead_last_name" "text") RETURNS bigint
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
declare
  lead_id bigint;
begin
  perform pg_advisory_xact_lock(hashtextextended(jsonb_build_array(lead_source, lead_source_id)::text, 0));

  select contact_id into lead_id
  from public.contact_sources
  where source = lead_source and source_id = lead_source_id
    and fixture_run_id is not distinct from crm_private.current_fixture_run_id();

  if lead_id is null then
    insert into public.contacts (first_name, last_name, first_seen, last_seen, tags)
    values (lead_first_name, lead_last_name, now(), now(), '{}')
    returning id into lead_id;

    insert into public.contact_sources (source, source_id, contact_id)
    values (lead_source, lead_source_id, lead_id);
  end if;

  return lead_id;
end;
$$;

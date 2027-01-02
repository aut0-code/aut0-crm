-- Research goes only with its contact: that cascade runs after the contact row is gone.
CREATE OR REPLACE FUNCTION "crm_private"."protect_researched_source"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  if exists (select 1 from public.contact_research_snapshots where contact_source_id = old.id)
    and exists (select 1 from public.contacts where id = old.contact_id) then
    raise exception 'Cannot delete a source that has research' using errcode = '42501';
  end if;
  return old;
end;
$$;

revoke all on function crm_private.protect_researched_source() from public, anon, authenticated, service_role;

create or replace trigger protect_researched_source
    before delete on public.contact_sources
    for each row execute function crm_private.protect_researched_source();

CREATE OR REPLACE FUNCTION "crm_private"."set_contact_source_scope"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  new.fixture_run_id := (select fixture_run_id from public.contacts where id = new.contact_id);
  if tg_op = 'UPDATE' and old.fixture_run_id is distinct from new.fixture_run_id then
    raise exception 'Cannot change fixture_run_id' using errcode = '42501';
  end if;
  return new;
end;
$$;

create or replace view public.contact_research with (security_invoker = on) as
select
  co.id as contact_id,
  imported.source,
  imported.source_id,
  imported.snapshot_key,
  imported.captured_at,
  imported.scores::jsonb as scores,
  nullif(coalesce(edited.sales_profile, imported.sales_profile), '') as sales_profile,
  coalesce(edited.in_working_cohort, imported.in_working_cohort) as in_working_cohort,
  coalesce(imported.relationship_flags, '{}')::jsonb || coalesce(edited.relationship_flags, '{}')::jsonb as relationship_flags,
  array_remove(array[
    case when edited.sales_profile is not null then 'sales_profile' end,
    case when edited.in_working_cohort is not null then 'in_working_cohort' end,
    case when edited.relationship_flags <> '{}' then 'relationship_flags' end
  ], null) as edited_fields,
  (
    select coalesce(jsonb_agg(jsonb_build_object('company_id', link.company_id, 'role', link.role) order by link.company_id), '[]')
    from (
      select company_id, role from public.contact_company_memberships where contact_id = co.id
      union all
      select co.company_id, null
      where co.company_id is not null and not exists (
        select 1 from public.contact_company_memberships where contact_id = co.id and company_id = co.company_id
      )
    ) as link
  ) as firm_links
from public.contacts co
left join (
  select distinct on (snapshot.contact_source_id) origin.contact_id, origin.source, origin.source_id, snapshot.*
  from public.contact_research_snapshots snapshot
  join public.contact_sources origin on origin.id = snapshot.contact_source_id
  order by snapshot.contact_source_id, snapshot.captured_at desc, snapshot.id desc
) as imported on imported.contact_id = co.id
left join public.contact_research_edits edited on edited.contact_id = co.id
where imported.contact_id is not null or edited.contact_id is not null;

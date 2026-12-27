create table if not exists public.contact_sources (
  source text check (source ~ '^\S(.*\S)?$'),
  source_id text check (source_id ~ '^\S(.*\S)?$'),
  contact_id bigint not null references public.contacts(id) on update cascade on delete cascade,
  primary key (source, source_id)
);

create index if not exists contact_sources_contact_id_idx
  on public.contact_sources (contact_id);

create table if not exists public.contact_identifiers (
  contact_id bigint references public.contacts(id) on update cascade on delete cascade,
  type text check (type ~ '^[a-z][a-z0-9_]*$'),
  value text check (value ~ '^\S(.*\S)?$'),
  primary key (contact_id, type, value),
  constraint contact_identifiers_npi_check check (type <> 'npi' or value ~ '^[0-9]{10}$')
);

create index if not exists contact_identifiers_type_value_idx
  on public.contact_identifiers (type, value);

create or replace view public.contact_identifier_conflicts with (security_invoker = on) as
select
  'shared_value' as reason,
  type,
  array[value] as identifier_values,
  array_agg(contact_id order by contact_id) as contact_ids
from public.contact_identifiers
group by type, value
having count(*) > 1
union all
select
  'multiple_npis' as reason,
  type,
  array_agg(value order by value) as identifier_values,
  array[contact_id] as contact_ids
from public.contact_identifiers
where type = 'npi'
group by type, contact_id
having count(*) > 1;

create or replace function public.find_or_create_lead(
  lead_source text,
  lead_source_id text,
  lead_first_name text,
  lead_last_name text
)
returns bigint
language plpgsql
set search_path = ''
as $$
declare
  lead_id bigint;
begin
  perform pg_advisory_xact_lock(hashtextextended(jsonb_build_array(lead_source, lead_source_id)::text, 0));

  select contact_id into lead_id
  from public.contact_sources
  where source = lead_source and source_id = lead_source_id;

  if lead_id is null then
    insert into public.contacts (first_name, last_name)
    values (lead_first_name, lead_last_name)
    returning id into lead_id;

    insert into public.contact_sources (source, source_id, contact_id)
    values (lead_source, lead_source_id, lead_id);
  end if;

  return lead_id;
end;
$$;

alter table public.contact_sources enable row level security;
alter table public.contact_identifiers enable row level security;

revoke all on public.contact_sources, public.contact_identifiers, public.contact_identifier_conflicts
  from public, anon, authenticated, service_role;
grant select, insert, delete on public.contact_sources, public.contact_identifiers
  to authenticated, service_role;
grant update (contact_id) on public.contact_sources to authenticated, service_role;
grant select on public.contact_identifier_conflicts to authenticated, service_role;

revoke all on function public.find_or_create_lead(text, text, text, text) from public, anon;
grant execute on function public.find_or_create_lead(text, text, text, text) to authenticated, service_role;

drop policy if exists "CRM members manage contact sources" on public.contact_sources;
create policy "CRM members manage contact sources" on public.contact_sources
  for all to authenticated
  using ((select crm_private.is_crm_member()))
  with check ((select crm_private.is_crm_member()));

drop policy if exists "CRM members manage contact identifiers" on public.contact_identifiers;
create policy "CRM members manage contact identifiers" on public.contact_identifiers
  for all to authenticated
  using ((select crm_private.is_crm_member()))
  with check ((select crm_private.is_crm_member()));

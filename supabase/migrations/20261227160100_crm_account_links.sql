create table if not exists public.contact_company_memberships (
  contact_id bigint references public.contacts(id) on update cascade on delete cascade,
  company_id bigint references public.companies(id) on update cascade on delete cascade,
  role text not null check (role ~ '[^[:space:]]'),
  primary key (contact_id, company_id)
);

create index if not exists contact_company_memberships_company_id_idx
  on public.contact_company_memberships (company_id);

create table if not exists public.rcm_practice_links (
  rcm_company_id bigint references public.companies(id) on update cascade on delete cascade,
  practice_company_id bigint references public.companies(id) on update cascade on delete cascade,
  primary key (rcm_company_id, practice_company_id),
  check (rcm_company_id <> practice_company_id)
);

create index if not exists rcm_practice_links_practice_company_id_idx
  on public.rcm_practice_links (practice_company_id);

alter table public.contact_company_memberships enable row level security;
alter table public.rcm_practice_links enable row level security;

revoke all on public.contact_company_memberships, public.rcm_practice_links
  from public, anon, authenticated, service_role;
grant select, insert, delete on public.contact_company_memberships, public.rcm_practice_links
  to authenticated, service_role;
grant update (role) on public.contact_company_memberships to authenticated, service_role;

drop policy if exists "CRM members manage memberships" on public.contact_company_memberships;
create policy "CRM members manage memberships" on public.contact_company_memberships
  for all to authenticated
  using ((select crm_private.is_crm_member()))
  with check ((select crm_private.is_crm_member()));

drop policy if exists "CRM members manage RCM links" on public.rcm_practice_links;
create policy "CRM members manage RCM links" on public.rcm_practice_links
  for all to authenticated
  using ((select crm_private.is_crm_member()))
  with check ((select crm_private.is_crm_member()));

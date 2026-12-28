create table if not exists public.contact_restrictions (
  id bigint generated always as identity primary key,
  contact_id bigint not null references public.contacts(id) on update restrict on delete restrict,
  source text not null check (source in ('manual', 'import', 'inbound_reply')),
  reason_code text not null check (reason_code in ('requested', 'dispute', 'legal', 'source_flag')),
  restricted_at timestamptz not null default clock_timestamp(),
  restricted_by uuid default auth.uid(),
  unique (contact_id, source, reason_code)
);

alter table public.contact_restrictions enable row level security;

revoke all on public.contact_restrictions from public, anon, authenticated, service_role;
revoke all on sequence public.contact_restrictions_id_seq from public, anon, authenticated, service_role;
grant select, insert (contact_id, source, reason_code) on public.contact_restrictions to authenticated, service_role;

drop policy if exists "CRM members read contact restrictions" on public.contact_restrictions;
create policy "CRM members read contact restrictions" on public.contact_restrictions
  for select to authenticated
  using (exists (select 1 from public.contacts c where c.id = contact_restrictions.contact_id));

drop policy if exists "CRM members add contact restrictions" on public.contact_restrictions;
create policy "CRM members add contact restrictions" on public.contact_restrictions
  for insert to authenticated
  with check (exists (select 1 from public.contacts c where c.id = contact_restrictions.contact_id));

alter table public.contact_sources
  add column if not exists id bigint generated always as identity primary key;

-- The refused names match the patient and dispute key rules in supabase/functions/_shared/salesPrivacy.ts.
create or replace function crm_private.is_research_map(map jsonb, value_type text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select jsonb_typeof(map) = 'object' and not exists (
    select 1
    from jsonb_each(case when jsonb_typeof(map) = 'object' then map else '{}' end) as entry
    where entry.key !~ '^[a-z]+(_[a-z]+)*$'
      or length(entry.key) > 63
      or entry.key ~ '(^|_)(patient|medical_record|diagnos[ei]s|icd|(dob|date_of_birth|birth_?date|mrn|chart_number|phi|ssn|social_security)s?(_|$))'
      or entry.key ~ '(^|_)(dispute|claim|appeal|idr|arbitration|denial|remittance|(eob|era)s?(_|$))'
      or jsonb_typeof(entry.value) not in (value_type, 'null')
  );
$$;

revoke all on function crm_private.is_research_map(jsonb, text) from public, anon;
grant execute on function crm_private.is_research_map(jsonb, text) to authenticated, service_role;

-- Domains, because a failed table check would echo the refused row in its error detail.
do $$
begin
  if to_regtype('crm_private.research_scores') is null then
    create domain crm_private.research_scores as jsonb check (crm_private.is_research_map(value, 'number'));
  end if;
  if to_regtype('crm_private.relationship_flags') is null then
    create domain crm_private.relationship_flags as jsonb check (crm_private.is_research_map(value, 'boolean'));
  end if;
  if to_regtype('crm_private.sales_profile') is null then
    create domain crm_private.sales_profile as text check (length(value) <= 500);
  end if;
end;
$$;

create table if not exists public.contact_research_snapshots (
  id bigint generated always as identity primary key,
  contact_source_id bigint not null references public.contact_sources(id) on delete cascade,
  snapshot_key text not null check (snapshot_key ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  captured_at timestamptz not null,
  recorded_at timestamptz not null default clock_timestamp(),
  scores crm_private.research_scores not null default '{}',
  sales_profile crm_private.sales_profile,
  in_working_cohort boolean,
  relationship_flags crm_private.relationship_flags not null default '{}',
  unique (contact_source_id, snapshot_key)
);

-- What sales entered by hand. Null, or a flag that is not listed, keeps the imported value. A flag
-- set to null is unknown and an empty profile is blank, whatever was imported.
create table if not exists public.contact_research_edits (
  contact_id bigint primary key references public.contacts(id) on update cascade on delete cascade,
  sales_profile crm_private.sales_profile,
  in_working_cohort boolean,
  relationship_flags crm_private.relationship_flags not null default '{}'
);

-- One row for each source that has a snapshot, from its latest one with the manual edits applied.
-- A contact with manual edits and no snapshot has one row with a null source.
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
    from public.contact_company_memberships link
    where link.contact_id = co.id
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

-- Gives the winner of a merge the practice links, channels and research edits of the loser. Both
-- merge paths call it before they update the winner and delete the loser.
create or replace function crm_private.copy_contact_reach(p_loser_id bigint, p_winner_id bigint)
returns void
language plpgsql
set search_path = ''
as $$
begin
  insert into public.contact_company_memberships (contact_id, company_id, role)
  select p_winner_id, company_id, role
  from public.contact_company_memberships
  where contact_id = p_loser_id
  on conflict (contact_id, company_id) do nothing;

  -- The winner's record keeps its own company, so the loser's becomes a membership.
  insert into public.contact_company_memberships (contact_id, company_id, role)
  select winner.id, loser.company_id, case when loser.title ~ '[^[:space:]]' then loser.title else 'contact' end
  from public.contacts loser
  join public.contacts winner on winner.company_id <> loser.company_id
  where loser.id = p_loser_id and winner.id = p_winner_id
  on conflict (contact_id, company_id) do nothing;

  insert into public.contact_channels (contact_id, kind, value, created_at)
  select p_winner_id, kind, value, created_at
  from public.contact_channels
  where contact_id = p_loser_id and retired_at is null
  on conflict do nothing;

  -- A retired entry overrides the record, so a listed value that either contact can
  -- still use needs a current entry before the retired ones meet on the winner.
  insert into public.contact_channels (contact_id, kind, value)
  select p_winner_id, entry.kind, entry.value
  from public.contact_channel_entries entry
  where entry.contact_id in (p_loser_id, p_winner_id)
    and entry.retired_at is null
    and exists (
      select 1
      from public.contact_channels retired
      where retired.contact_id in (p_loser_id, p_winner_id)
        and retired.kind = entry.kind
        and crm_private.channel_key(retired.kind, retired.value) = entry.channel_key
        and retired.retired_at is not null
        and not retired.removed_from_record
    )
  on conflict do nothing;

  insert into public.contact_channels (contact_id, kind, value, created_at, retired_at, removed_from_record)
  select p_winner_id, kind, value, created_at, retired_at, removed_from_record
  from public.contact_channels
  where contact_id = p_loser_id and retired_at is not null;

  -- Guarded because service_role cannot write edits but can merge contacts that have none.
  if exists (select 1 from public.contact_research_edits where contact_id = p_loser_id) then
    insert into public.contact_research_edits as winner (contact_id, sales_profile, in_working_cohort, relationship_flags)
    select p_winner_id, sales_profile, in_working_cohort, relationship_flags
    from public.contact_research_edits
    where contact_id = p_loser_id
    on conflict (contact_id) do update set
      sales_profile = coalesce(winner.sales_profile, excluded.sales_profile),
      in_working_cohort = coalesce(winner.in_working_cohort, excluded.in_working_cohort),
      relationship_flags = excluded.relationship_flags || winner.relationship_flags;
  end if;
end;
$$;

alter table public.contact_research_snapshots enable row level security;
alter table public.contact_research_edits enable row level security;

revoke all on sequence public.contact_sources_id_seq, public.contact_research_snapshots_id_seq
  from public, anon, authenticated, service_role;
revoke all on public.contact_research_snapshots, public.contact_research_edits, public.contact_research
  from public, anon, authenticated, service_role;
grant select on public.contact_research_snapshots, public.contact_research_edits, public.contact_research
  to authenticated, service_role;
grant insert (contact_source_id, snapshot_key, captured_at, scores, sales_profile, in_working_cohort, relationship_flags)
  on public.contact_research_snapshots to service_role;
grant insert, update, delete on public.contact_research_edits to authenticated;

drop policy if exists "CRM members read research snapshots" on public.contact_research_snapshots;
create policy "CRM members read research snapshots" on public.contact_research_snapshots
  for select to authenticated
  using (exists (select 1 from public.contact_sources s where s.id = contact_research_snapshots.contact_source_id));

drop policy if exists "CRM members manage research edits" on public.contact_research_edits;
create policy "CRM members manage research edits" on public.contact_research_edits
  for all to authenticated
  using (exists (select 1 from public.contacts c where c.id = contact_research_edits.contact_id))
  with check (exists (select 1 from public.contacts c where c.id = contact_research_edits.contact_id));

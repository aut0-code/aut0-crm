-- Every known contact and sales member on an activity, including the one in its contact_id.
create table if not exists public.crm_activity_participants (
  event_id bigint not null references public.crm_activity_events(id) on delete cascade,
  contact_id bigint references public.contacts(id) on update cascade on delete cascade,
  sales_id bigint references public.sales(id) on update cascade on delete cascade,
  constraint crm_activity_participants_person_check check (num_nonnulls(contact_id, sales_id) = 1),
  constraint crm_activity_participants_person_key
    unique nulls not distinct (event_id, contact_id, sales_id)
);

-- One row for each mailbox copy of a message that Gmail capture has decided on, as hashes only.
-- A copy is ambiguous if it names no single contact or another one than the logged activity.
-- A message with an ambiguous copy stays off the timeline unless a reviewer logs it.
create table if not exists crm_private.gmail_message_copies (
  fixture_run_id text references public.fixture_runs(run_id),
  source_event_id text not null,
  copy_key text not null,
  is_ambiguous boolean not null,
  constraint gmail_message_copies_copy_key
    unique nulls not distinct (fixture_run_id, source_event_id, copy_key)
);

-- Every known participant of a message with an ambiguous copy. An activity that a reviewer logs takes them.
create table if not exists crm_private.gmail_held_participants (
  fixture_run_id text references public.fixture_runs(run_id),
  source_event_id text not null,
  contact_id bigint references public.contacts(id) on update cascade on delete cascade,
  sales_id bigint references public.sales(id) on update cascade on delete cascade,
  constraint gmail_held_participants_person_check check (num_nonnulls(contact_id, sales_id) = 1),
  constraint gmail_held_participants_person_key
    unique nulls not distinct (fixture_run_id, source_event_id, contact_id, sales_id)
);

create index if not exists crm_activity_participants_contact_id_idx
  on public.crm_activity_participants (contact_id);
create index if not exists gmail_held_participants_contact_id_idx
  on crm_private.gmail_held_participants (contact_id);

alter table public.crm_activity_participants enable row level security;
alter table crm_private.gmail_message_copies enable row level security;
alter table crm_private.gmail_held_participants enable row level security;

revoke all on table public.crm_activity_participants from public, anon, authenticated, service_role;
grant select, update (contact_id) on table public.crm_activity_participants to authenticated, service_role;
revoke all on table crm_private.gmail_message_copies from public, anon, authenticated, service_role;
revoke all on table crm_private.gmail_held_participants from public, anon, authenticated, service_role;
grant select, update (contact_id) on table crm_private.gmail_held_participants to authenticated, service_role;

drop policy if exists "CRM members read activity participants" on public.crm_activity_participants;
create policy "CRM members read activity participants" on public.crm_activity_participants
  for select to authenticated
  using (exists (select 1 from public.crm_activity_events e where e.id = crm_activity_participants.event_id));

drop policy if exists "CRM members reassign activity participants" on public.crm_activity_participants;
create policy "CRM members reassign activity participants" on public.crm_activity_participants
  for update to authenticated
  using (exists (select 1 from public.crm_activity_events e where e.id = crm_activity_participants.event_id))
  with check (exists (select 1 from public.contacts c where c.id = crm_activity_participants.contact_id));

-- For contact merges, which run as the member.
drop policy if exists "CRM members read held participants" on crm_private.gmail_held_participants;
create policy "CRM members read held participants" on crm_private.gmail_held_participants
  for select to authenticated
  using (exists (select 1 from public.contacts c where c.id = gmail_held_participants.contact_id));

drop policy if exists "CRM members reassign held participants" on crm_private.gmail_held_participants;
create policy "CRM members reassign held participants" on crm_private.gmail_held_participants
  for update to authenticated
  using (exists (select 1 from public.contacts c where c.id = gmail_held_participants.contact_id))
  with check (exists (select 1 from public.contacts c where c.id = gmail_held_participants.contact_id));

create or replace function crm_private.enforce_activity_participant_scope()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_run_id constant text := (select fixture_run_id from public.crm_activity_events where id = new.event_id);
begin
  perform crm_private.assert_fixture_scope('public.contacts', array[new.contact_id], v_run_id);
  perform crm_private.assert_fixture_scope('public.sales', array[new.sales_id], v_run_id);
  return new;
end;
$$;

revoke all on function crm_private.enforce_activity_participant_scope() from public, anon, authenticated, service_role;

create or replace trigger zz_enforce_activity_participant_scope
  before insert or update on public.crm_activity_participants
  for each row execute function crm_private.enforce_activity_participant_scope();

create or replace function crm_private.add_held_participants()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- The lock of Gmail capture: a copy that is being captured commits its participants first.
  perform pg_advisory_xact_lock(hashtext('crm_gmail_capture'));
  insert into public.crm_activity_participants (event_id, contact_id, sales_id)
  select new.id, held.contact_id, held.sales_id
  from crm_private.gmail_held_participants held
  where held.source_event_id = new.source_event_id
    and held.fixture_run_id is not distinct from new.fixture_run_id
  on conflict do nothing;
  return null;
end;
$$;

revoke all on function crm_private.add_held_participants() from public, anon, authenticated, service_role;

create or replace trigger add_held_participants
  after insert on public.crm_activity_events
  for each row
  when (new.source = 'gmail')
  execute function crm_private.add_held_participants();

-- Gives the winner of a merge the practice links, channels, activity and research edits of the loser.
-- Both merge paths call it before they update the winner and delete the loser.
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

  update public.crm_activity_events set contact_id = p_winner_id where contact_id = p_loser_id;

  -- Where the winner is already a participant, deleting the loser removes the loser's row.
  update public.crm_activity_participants as moved
  set contact_id = p_winner_id
  where moved.contact_id = p_loser_id
    and not exists (
      select 1
      from public.crm_activity_participants kept
      where kept.event_id = moved.event_id and kept.contact_id = p_winner_id
    );

  update crm_private.gmail_held_participants as moved
  set contact_id = p_winner_id
  where moved.contact_id = p_loser_id
    and not exists (
      select 1
      from crm_private.gmail_held_participants kept
      where kept.fixture_run_id is not distinct from moved.fixture_run_id
        and kept.source_event_id = moved.source_event_id
        and kept.contact_id = p_winner_id
    );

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

-- One row per address and fixture run, because a run's contacts must not decide who owns an address in another.
-- contact_id is null when the address cannot identify one person. Retired entries still
-- count as owners, so retiring a shared address never hands its replies to one contact.
create or replace view public.email_reply_matches with (security_invoker = on) as
select
  entry.channel_key as email,
  case
    when count(entry.company_id) = 0
      and count(distinct entry.contact_id) = 1
      and bool_or(entry.retired_at is null)
    then min(entry.contact_id)
  end as contact_id,
  coalesce(contact.fixture_run_id, company.fixture_run_id) as fixture_run_id
from public.contact_channel_entries entry
left join public.contacts contact on contact.id = entry.contact_id
left join public.companies company on company.id = entry.company_id
where entry.kind = 'email'
group by entry.channel_key, coalesce(contact.fixture_run_id, company.fixture_run_id);

-- No foreign keys: the loser is gone, and the winner can lose a later merge.
create table crm_private.contact_merges (
  loser_id bigint primary key,
  winner_id bigint not null,
  merged_at timestamp with time zone not null default clock_timestamp()
);

alter table crm_private.contact_merges enable row level security;

create policy "CRM members record contact merges" on crm_private.contact_merges
  for insert to authenticated
  with check (
    exists (select 1 from public.contacts c where c.id = contact_merges.loser_id)
    and exists (select 1 from public.contacts c where c.id = contact_merges.winner_id)
  );

revoke all on table crm_private.contact_merges from public, anon, authenticated, service_role;
grant insert (loser_id, winner_id) on table crm_private.contact_merges to authenticated, service_role;

create or replace function crm_private.copy_contact_reach(p_loser_id bigint, p_winner_id bigint)
returns void
language plpgsql
set search_path = ''
as $$
begin
  insert into crm_private.contact_merges (loser_id, winner_id) values (p_loser_id, p_winner_id);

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

  perform crm_private.move_solo_customer(p_loser_id, p_winner_id);
end;
$$;

-- SECURITY DEFINER: a member can follow a merge but not read the table of merges.
create or replace function crm_private.contact_merge_chain(p_contact_id bigint)
returns setof bigint
language sql
stable
security definer
set search_path = ''
as $$
  with recursive chain as (
    select p_contact_id as contact_id
    union
    select merge.winner_id
    from chain
    join crm_private.contact_merges as merge on merge.loser_id = chain.contact_id
  )
  select contact_id from chain;
$$;

revoke all on function crm_private.contact_merge_chain(bigint) from public, anon;
grant execute on function crm_private.contact_merge_chain(bigint) to authenticated, service_role;

create or replace function crm_private.enforce_outreach_decision_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_decider constant record := crm_private.assert_outreach_decider(new.draft_id);
begin
  if new.decider_user_id is distinct from v_decider.user_id
    or new.fixture_run_id is distinct from crm_private.current_fixture_run_id()
    or not exists (
      select 1
      from public.crm_outreach_drafts as draft
      join public.crm_outreach_draft_revisions as revision on revision.id = draft.current_revision_id
      where draft.id = new.draft_id
        and draft.fixture_run_id is not distinct from new.fixture_run_id
        and revision.id = new.revision_id
        and revision.content_hash = new.content_hash
        and revision.recipient_count = new.recipient_count
      for update of draft
    )
  then
    raise exception using
      errcode = '42501',
      message = 'a decision must match its decider and the current draft revision',
      hint = 'crm_approval_forbidden';
  end if;

  if new.decision = 'approved' and exists (
    select 1
    from public.crm_outreach_draft_recipients as recipient
    cross join lateral crm_private.contact_merge_chain(recipient.contact_id) as merged(contact_id)
    join public.contact_restrictions as restriction on restriction.contact_id = merged.contact_id
    where recipient.revision_id = new.revision_id
  ) then
    raise exception using
      errcode = '42501',
      message = 'cannot approve an outreach draft for a do-not-contact recipient',
      hint = 'crm_approval_recipient_restricted';
  end if;

  new.decider_sales_id := v_decider.sales_id;
  new.decided_at := clock_timestamp();
  return new;
end;
$$;

create or replace view public.crm_outreach_recipient_restrictions with (security_invoker = on) as
select
  recipient.id as recipient_id,
  restriction.reason_code
from public.crm_outreach_draft_recipients as recipient
cross join lateral crm_private.contact_merge_chain(recipient.contact_id) as merged(contact_id)
join public.contact_restrictions as restriction on restriction.contact_id = merged.contact_id;

revoke all on public.crm_outreach_recipient_restrictions from public, anon, authenticated, service_role;
grant select on public.crm_outreach_recipient_restrictions to authenticated, service_role;

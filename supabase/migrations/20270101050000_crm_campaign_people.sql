create index contact_channels_office_email_idx
  on public.contact_channels (lower(btrim(value)))
  where company_id is not null and kind = 'email' and retired_at is null;

-- Covers what an approver signs off. A person's state is left out, so taking someone out keeps the approval.
create or replace function crm_private.campaign_content_hash(p_campaign_id bigint)
returns text
language sql
stable
set search_path = ''
as $$
  select encode(sha256(convert_to(jsonb_build_object(
    'daily_new_people', campaign.daily_new_people,
    'postal_address', campaign.postal_address,
    'unsubscribe_line', campaign.unsubscribe_line,
    'sending_account_ids', (
      select jsonb_agg(account_id order by account_id) from unnest(campaign.sending_account_ids) as account_id
    ),
    'steps', (
      select jsonb_agg(jsonb_build_array(step.step_order, step.day_offset) order by step.step_order)
      from public.crm_campaign_steps as step
      where step.campaign_id = campaign.id
    ),
    'people', (
      select jsonb_agg(
        jsonb_build_array(person.contact_id, person.chosen_address, person.assigned_account_id) order by person.contact_id
      )
      from public.crm_campaign_people as person
      where person.campaign_id = campaign.id
    ),
    'messages', (
      select jsonb_agg(
        jsonb_build_array(person.contact_id, step.step_order, message.subject, message.body)
        order by person.contact_id, step.step_order
      )
      from public.crm_campaign_messages as message
      join public.crm_campaign_people as person on person.id = message.person_id
      join public.crm_campaign_steps as step on step.id = message.step_id
      where message.campaign_id = campaign.id
    )
  )::text, 'UTF8')), 'hex')
  from public.crm_campaigns as campaign
  where campaign.id = p_campaign_id;
$$;

-- With p_chosen_address, checks that saved address again instead of picking one. Callers bypass RLS, so lookups
-- that are not tied to the contact's own record are limited to the campaign's fixture run.
create or replace function crm_private.campaign_person_exclusion(
  p_campaign_id bigint,
  p_contact_id bigint,
  p_chosen_address text default null
)
returns table (chosen_address text, exclusion_reason text)
language plpgsql
stable
set search_path = ''
as $$
declare
  v_fixture_run_id constant text := (select fixture_run_id from public.crm_campaigns where id = p_campaign_id);
  v_wanted constant text := lower(btrim(p_chosen_address));
  v_has_office boolean;
begin
  select
    min(direct.address collate "C") filter (where not direct.is_office),
    coalesce(bool_or(direct.is_office), false)
  into chosen_address, v_has_office
  from (
    select
      listed.address,
      exists (
        select 1
        from public.contact_channels as office
        join public.companies as company on company.id = office.company_id
        where office.kind = 'email'
          and office.retired_at is null
          and lower(btrim(office.value)) = listed.address
          and company.fixture_run_id is not distinct from v_fixture_run_id
      ) as is_office
    from (
      select lower(btrim(channel.value)) as address
      from public.contact_outreach_eligibility as channel
      where channel.contact_id = p_contact_id
        and channel.scope = 'direct'
        and channel.kind = 'email'
        and channel.is_eligible
    ) as listed
    where length(listed.address) <= 320
      and listed.address ~ '^[^[:space:]@,;<>]+@[^[:space:]@,;<>]+\.[^[:space:]@,;<>]+$'
      and (v_wanted is null or listed.address = v_wanted)
  ) as direct;

  -- Not read from contact_outreach_eligibility: its shared scope scans every contact on each lookup.
  if chosen_address is null and not v_has_office then
    v_has_office := exists (
      select 1
      from (
        select contact.company_id from public.contacts as contact where contact.id = p_contact_id
        union all
        select membership.company_id
        from public.contact_company_memberships as membership
        where membership.contact_id = p_contact_id
      ) as link
      join public.contact_channels as office on office.company_id = link.company_id
      where office.kind = 'email'
        and office.retired_at is null
        and (v_wanted is null or lower(btrim(office.value)) = v_wanted)
        and not crm_private.is_restricted_channel(office.kind, office.value)
    );
  end if;

  exclusion_reason := case
    when exists (
      select 1
      from public.contact_restrictions as restriction
      where restriction.contact_id in (select crm_private.contact_merge_chain(p_contact_id))
    ) then 'do_not_contact'
    when chosen_address is null and v_has_office then 'shared_address'
    when chosen_address is null then 'no_direct_address'
    when exists (
      select 1
      from public.crm_activity_events as event
      where event.id in (
          select own.id from public.crm_activity_events as own where own.contact_id = p_contact_id
          union all
          select participant.event_id
          from public.crm_activity_participants as participant
          where participant.contact_id = p_contact_id
        )
        and event.direction = 'outbound'
        and event.occurred_at >= now() - interval '30 days'
        and event.fixture_run_id is not distinct from v_fixture_run_id
    ) then 'contacted_recently'
    when exists (
      select 1
      from public.crm_campaign_people as person
      join public.crm_campaigns as other on other.id = person.campaign_id
      where person.contact_id = p_contact_id
        and person.state = 'included'
        and other.id <> p_campaign_id
        and other.status in ('approved', 'running', 'paused')
        and other.fixture_run_id is not distinct from v_fixture_run_id
    ) then 'in_running_campaign'
    when exists (
      select 1
      from public.deals as deal
      where deal.stage in ('won', 'lost')
        and deal.contact_ids @> array[p_contact_id]
        and deal.fixture_run_id is not distinct from v_fixture_run_id
    ) then 'closed_deal'
  end;
  return next;
end;
$$;

-- Replaces the list, which drops the messages written for the old one, so the campaign needs approval again.
-- SECURITY DEFINER: API roles have no write grant, so the actor, fixture run and exclusions cannot be forged.
create or replace function public.build_campaign_people(p_campaign_id bigint, p_contact_ids bigint[])
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_max_people constant integer := 1000;
  v_actor constant record := crm_private.current_outreach_actor();
  v_campaign public.crm_campaigns;
  v_people jsonb;
  v_excluded jsonb;
  v_included jsonb;
begin
  if p_contact_ids is null or array_ndims(p_contact_ids) > 1 or array_position(p_contact_ids, null) is not null then
    raise exception using errcode = '22023', message = 'invalid campaign people', hint = 'crm_campaign_invalid';
  end if;

  select * into v_campaign
  from public.crm_campaigns as campaign
  where campaign.id = p_campaign_id
    and (
      v_actor.actor_sales_id is null
      or campaign.fixture_run_id is not distinct from crm_private.current_fixture_run_id()
    )
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'campaign not found', hint = 'crm_campaign_not_found';
  end if;
  if v_campaign.status = 'finished' then
    raise exception using
      errcode = '22023', message = 'a finished campaign cannot change', hint = 'crm_campaign_status_invalid';
  end if;
  if exists (
    select 1
    from unnest(v_campaign.sending_account_ids) as sending(account_id)
    where not exists (
      select 1
      from public.crm_google_accounts as account
      where account.account_id = sending.account_id
        and account.fixture_run_id is not distinct from v_campaign.fixture_run_id
    )
  ) then
    raise exception using
      errcode = '22023', message = 'unknown sending inbox', hint = 'crm_campaign_account_invalid';
  end if;
  perform crm_private.assert_fixture_scope('public.contacts'::regclass, p_contact_ids, v_campaign.fixture_run_id);

  with candidate as (
    select listed.contact_id, min(listed.position) as position
    from unnest(p_contact_ids) with ordinality as listed(contact_id, position)
    group by listed.contact_id
  ), checked as (
    select candidate.contact_id, candidate.position, verdict.chosen_address, verdict.exclusion_reason
    from candidate
    cross join lateral crm_private.campaign_person_exclusion(p_campaign_id, candidate.contact_id) as verdict
  ), judged as (
    select
      checked.contact_id, checked.position, checked.chosen_address,
      case
        when checked.exclusion_reason is null and row_number() over (
          partition by checked.chosen_address, checked.exclusion_reason order by checked.position
        ) > 1 then 'duplicate_address'
        else checked.exclusion_reason
      end as reason
    from checked
  )
  select
    coalesce(
      jsonb_agg(
        jsonb_build_object('contact_id', contact_id, 'chosen_address', chosen_address) order by position
      ) filter (where reason is null),
      '[]'
    ),
    jsonb_build_object(
      'do_not_contact', count(*) filter (where reason = 'do_not_contact'),
      'no_direct_address', count(*) filter (where reason = 'no_direct_address'),
      'shared_address', count(*) filter (where reason = 'shared_address'),
      'contacted_recently', count(*) filter (where reason = 'contacted_recently'),
      'in_running_campaign', count(*) filter (where reason = 'in_running_campaign'),
      'closed_deal', count(*) filter (where reason = 'closed_deal'),
      'duplicate_address', count(*) filter (where reason = 'duplicate_address')
    )
  into v_people, v_excluded
  from judged;

  if jsonb_array_length(v_people) > c_max_people then
    raise exception using
      errcode = '22023',
      message = format('a campaign holds at most %s people', c_max_people),
      hint = 'crm_campaign_limit_exceeded';
  end if;

  delete from public.crm_campaign_people where campaign_id = p_campaign_id;

  with added as (
    insert into public.crm_campaign_people (
      campaign_id, contact_id, chosen_address, assigned_account_id, fixture_run_id
    )
    select
      p_campaign_id, (entry.person ->> 'contact_id')::bigint, entry.person ->> 'chosen_address',
      v_campaign.sending_account_ids[
        (entry.position - 1) % nullif(cardinality(v_campaign.sending_account_ids), 0) + 1
      ],
      v_campaign.fixture_run_id
    from jsonb_array_elements(v_people) with ordinality as entry(person, position)
    order by entry.position
    returning id, contact_id, chosen_address, assigned_account_id
  )
  select coalesce(
    jsonb_agg(jsonb_build_object(
      'person_id', added.id, 'contact_id', added.contact_id,
      'chosen_address', added.chosen_address, 'assigned_account_id', added.assigned_account_id
    ) order by added.id),
    '[]'
  )
  into v_included
  from added;

  insert into public.crm_campaign_preparers (campaign_id, actor_type, actor_id, sales_id, fixture_run_id)
  values (
    p_campaign_id, v_actor.actor_type, v_actor.actor_id, v_actor.actor_sales_id, v_campaign.fixture_run_id
  )
  on conflict (campaign_id, actor_type, actor_id) do nothing;

  update public.crm_campaigns
  set status = 'draft', content_hash = crm_private.campaign_content_hash(p_campaign_id), updated_at = now()
  where id = p_campaign_id;

  return jsonb_build_object('campaign_id', p_campaign_id, 'included', v_included, 'excluded', v_excluded);
end;
$$;

-- SECURITY DEFINER: members cannot write campaign people. They reach it through a merge, so it repeats the member's scope.
create or replace function crm_private.move_campaign_people(p_loser_id bigint, p_winner_id bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_is_member constant boolean := crm_private.current_request_principal() like 'user:%';
  v_changed_campaign_ids bigint[];
begin
  perform crm_private.assert_fixture_scope(
    'public.contacts'::regclass,
    array[p_loser_id, p_winner_id],
    case when v_is_member then crm_private.current_fixture_run_id()
      else (select fixture_run_id from public.contacts where id = p_winner_id)
    end
  );

  -- Campaigns before people, as in build_campaign_people, so a merge and a rebuild cannot deadlock.
  perform 1
  from public.crm_campaigns as campaign
  where campaign.id in (
    select person.campaign_id
    from public.crm_campaign_people as person
    where person.contact_id in (p_loser_id, p_winner_id)
  )
  order by campaign.id
  for update;

  v_changed_campaign_ids := array(
    select person.campaign_id from public.crm_campaign_people as person where person.contact_id = p_loser_id
  );

  update public.crm_campaign_people as kept
  set state = moved.state, stop_reason = moved.stop_reason
  from public.crm_campaign_people as moved
  where moved.contact_id = p_loser_id
    and moved.state <> 'included'
    and kept.contact_id = p_winner_id
    and kept.campaign_id = moved.campaign_id
    and kept.state = 'included';

  delete from public.crm_campaign_people as moved
  using public.crm_campaign_people as kept
  where moved.contact_id = p_loser_id
    and kept.contact_id = p_winner_id
    and kept.campaign_id = moved.campaign_id;

  update public.crm_campaign_people set contact_id = p_winner_id where contact_id = p_loser_id;

  if exists (
    select 1
    from public.contact_restrictions as restriction
    where restriction.contact_id in (
      select crm_private.contact_merge_chain(p_loser_id)
      union all
      select crm_private.contact_merge_chain(p_winner_id)
    )
  ) then
    update public.crm_campaign_people
    set state = 'stopped', stop_reason = 'restricted'
    where contact_id = p_winner_id and state = 'included';
  end if;

  -- Losing or swapping the merged contact changes what was approved. Only stopping the kept person does not.
  update public.crm_campaigns
  set status = 'draft', content_hash = crm_private.campaign_content_hash(id), updated_at = now()
  where id = any(v_changed_campaign_ids) and status <> 'finished';
end;
$$;

revoke all on function
  crm_private.campaign_content_hash(bigint),
  crm_private.campaign_person_exclusion(bigint, bigint, text)
from public, anon, authenticated, service_role;
revoke all on function
  public.build_campaign_people(bigint, bigint[]),
  crm_private.move_campaign_people(bigint, bigint)
from public, anon, authenticated, service_role;
grant execute on function
  public.build_campaign_people(bigint, bigint[]),
  crm_private.move_campaign_people(bigint, bigint)
to authenticated, service_role;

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
  perform crm_private.move_campaign_people(p_loser_id, p_winner_id);
end;
$$;

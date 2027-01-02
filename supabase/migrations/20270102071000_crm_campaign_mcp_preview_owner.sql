-- With p_chosen_address, checks that saved address again instead of picking one. Callers bypass RLS, so lookups
-- that are not tied to the contact's own record are limited to the campaign's fixture run, or without a campaign to
-- the caller's.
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
  v_fixture_run_id constant text := case
    when p_campaign_id is null then crm_private.current_fixture_run_id()
    else (select fixture_run_id from public.crm_campaigns where id = p_campaign_id)
  end;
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
        and other.id is distinct from p_campaign_id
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

-- Judges people as build_campaign_people does but takes no lock and writes nothing, so it runs in a read-only
-- transaction.
create or replace function public.preview_campaign_people(p_contact_ids bigint[], p_campaign_id bigint default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor constant record := crm_private.current_outreach_actor();
  v_fixture_run_id text := crm_private.current_fixture_run_id();
  v_expected_count bigint;
  v_found_count bigint;
  v_in_scope_count bigint;
begin
  if p_contact_ids is null or array_ndims(p_contact_ids) > 1 or array_position(p_contact_ids, null) is not null then
    raise exception using errcode = '22023', message = 'invalid campaign people', hint = 'crm_campaign_invalid';
  end if;

  if p_campaign_id is not null then
    select campaign.fixture_run_id into v_fixture_run_id
    from public.crm_campaigns as campaign
    where campaign.id = p_campaign_id
      and (v_actor.actor_sales_id is null or campaign.fixture_run_id is not distinct from v_fixture_run_id);
    if not found then
      raise exception using errcode = 'P0002', message = 'campaign not found', hint = 'crm_campaign_not_found';
    end if;
  end if;

  select count(distinct listed.contact_id) into v_expected_count from unnest(p_contact_ids) as listed(contact_id);
  select count(*), count(*) filter (where contact.fixture_run_id is not distinct from v_fixture_run_id)
  into v_found_count, v_in_scope_count
  from public.contacts as contact
  where contact.id = any(p_contact_ids);
  if v_in_scope_count < v_found_count then
    raise exception 'Cross-scope reference to contacts' using errcode = '42501';
  end if;
  if v_found_count < v_expected_count then
    raise exception 'Missing parent reference to contacts' using errcode = '23503';
  end if;

  return (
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
    select jsonb_build_object(
      'included', coalesce(
        jsonb_agg(
          jsonb_build_object('contact_id', contact_id, 'chosen_address', chosen_address) order by position
        ) filter (where reason is null),
        '[]'
      ),
      'excluded', coalesce(
        jsonb_agg(
          jsonb_build_object('contact_id', contact_id, 'reason', reason) order by position
        ) filter (where reason is not null),
        '[]'
      ),
      'excluded_counts', jsonb_build_object(
        'do_not_contact', count(*) filter (where reason = 'do_not_contact'),
        'no_direct_address', count(*) filter (where reason = 'no_direct_address'),
        'shared_address', count(*) filter (where reason = 'shared_address'),
        'contacted_recently', count(*) filter (where reason = 'contacted_recently'),
        'in_running_campaign', count(*) filter (where reason = 'in_running_campaign'),
        'closed_deal', count(*) filter (where reason = 'closed_deal'),
        'duplicate_address', count(*) filter (where reason = 'duplicate_address')
      )
    )
    from judged
  );
end;
$$;

revoke all on function public.preview_campaign_people(bigint[], bigint)
from public, anon, authenticated, service_role;
grant execute on function public.preview_campaign_people(bigint[], bigint) to authenticated, service_role;

-- The caller names the owner but never the inbox, so an agent can prepare a campaign for a teammate to approve.
-- One refusal for every ineligible owner, so it does not tell which sales ids exist in another fixture run.
create or replace function public.create_campaign_for_owner(
  p_owner_sales_id bigint,
  p_name text,
  p_audience_filter jsonb default '{}',
  p_goal text default null
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_fixture_run_id constant text := crm_private.current_fixture_run_id();
  v_account_id text;
  v_campaign_id bigint;
begin
  perform crm_private.current_request_principal();

  select inbox.account_id into v_account_id
  from public.sales as member
  join auth.users as account on account.id = member.user_id
  join public.crm_google_accounts as inbox on inbox.owner_sales_id = member.id
  where member.id = p_owner_sales_id
    and not member.disabled
    and member.fixture_run_id is not distinct from v_fixture_run_id
    and account.deleted_at is null
    and (account.banned_until is null or account.banned_until <= now())
    and 'agent' is distinct from account.raw_app_meta_data ->> 'crm_role'
    and 'agent' is distinct from account.raw_app_meta_data ->> 'actor_type'
    and inbox.status = 'connected'
    and 'https://www.googleapis.com/auth/gmail.send' = any(inbox.capabilities)
    and inbox.fixture_run_id is not distinct from v_fixture_run_id
  order by inbox.connected_at, inbox.account_id
  limit 1;
  if not found then
    raise exception using
      errcode = '22023',
      message = 'the owner is not an active teammate with a connected sending inbox',
      hint = 'crm_campaign_owner_not_connected';
  end if;

  -- Raised again with a fixed message, because PostgreSQL's own detail echoes the refused content.
  begin
    insert into public.crm_campaigns (
      name, audience_filter, goal, sending_account_ids, owner_sales_id, fixture_run_id
    ) values (
      p_name, p_audience_filter, p_goal, array[v_account_id], p_owner_sales_id, v_fixture_run_id
    )
    returning id into v_campaign_id;
  exception when check_violation or not_null_violation or data_exception then
    raise exception using errcode = '22023', message = 'invalid campaign settings', hint = 'crm_campaign_invalid';
  end;

  perform crm_private.note_campaign_change(v_campaign_id);
  return v_campaign_id;
end;
$$;

revoke all on function public.create_campaign_for_owner(bigint, text, jsonb, text)
from public, anon, authenticated, service_role;
grant execute on function public.create_campaign_for_owner(bigint, text, jsonb, text) to authenticated, service_role;

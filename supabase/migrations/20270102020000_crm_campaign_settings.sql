create or replace function public.save_campaign(p_campaign jsonb)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_editable_keys constant text[] := array[
    'id', 'name', 'audience_filter', 'goal', 'start_date', 'daily_new_people', 'sending_start_hour',
    'sending_end_hour', 'time_zone', 'sending_account_ids', 'postal_address', 'unsubscribe_line'
  ];
  v_actor constant record := crm_private.current_outreach_actor();
  v_is_valid boolean;
  v_campaign public.crm_campaigns;
begin
  v_is_valid := case when jsonb_typeof(p_campaign) = 'object' then
    p_campaign - c_editable_keys = '{}'
    and (not p_campaign ? 'id' or p_campaign ->> 'id' ~ '^[0-9]{1,18}$')
    and (
      p_campaign ->> 'time_zone' is null
      or exists (select 1 from pg_catalog.pg_timezone_names as zone where zone.name = p_campaign ->> 'time_zone')
    )
  end;
  if v_is_valid is not true then
    raise exception using errcode = '22023', message = 'invalid campaign settings', hint = 'crm_campaign_invalid';
  end if;

  if p_campaign ? 'id' then
    v_campaign := crm_private.lock_campaign((p_campaign ->> 'id')::bigint);
  elsif v_actor.actor_sales_id is null then
    raise exception using
      errcode = '42501', message = 'a campaign needs an owner', hint = 'crm_campaign_owner_required';
  else
    v_campaign.owner_sales_id := v_actor.actor_sales_id;
    v_campaign.fixture_run_id := crm_private.current_fixture_run_id();
    v_campaign.sending_account_ids := '{}';
  end if;

  -- Raised again with a fixed message, because PostgreSQL's own detail echoes the refused content.
  begin
    v_campaign := jsonb_populate_record(v_campaign, p_campaign);
    if p_campaign ? 'id' then
      update public.crm_campaigns
      set
        name = v_campaign.name,
        audience_filter = v_campaign.audience_filter,
        goal = v_campaign.goal,
        start_date = v_campaign.start_date,
        daily_new_people = v_campaign.daily_new_people,
        sending_start_hour = v_campaign.sending_start_hour,
        sending_end_hour = v_campaign.sending_end_hour,
        time_zone = v_campaign.time_zone,
        sending_account_ids = v_campaign.sending_account_ids,
        postal_address = v_campaign.postal_address,
        unsubscribe_line = v_campaign.unsubscribe_line
      where id = v_campaign.id;
    else
      insert into public.crm_campaigns (
        name, audience_filter, goal, start_date, daily_new_people, sending_start_hour, sending_end_hour, time_zone,
        sending_account_ids, postal_address, unsubscribe_line, owner_sales_id, fixture_run_id
      ) values (
        v_campaign.name, v_campaign.audience_filter, v_campaign.goal, v_campaign.start_date,
        v_campaign.daily_new_people, v_campaign.sending_start_hour, v_campaign.sending_end_hour, v_campaign.time_zone,
        v_campaign.sending_account_ids, v_campaign.postal_address, v_campaign.unsubscribe_line,
        v_campaign.owner_sales_id, v_campaign.fixture_run_id
      )
      returning id into v_campaign.id;
    end if;
  exception when check_violation or not_null_violation or data_exception then
    raise exception using errcode = '22023', message = 'invalid campaign settings', hint = 'crm_campaign_invalid';
  end;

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

  update public.crm_campaign_people as person
  set assigned_account_id = v_campaign.sending_account_ids[
    (orphan.position - 1) % nullif(cardinality(v_campaign.sending_account_ids), 0) + 1
  ]
  from (
    select listed.id, row_number() over (order by listed.id) as position
    from public.crm_campaign_people as listed
    where listed.campaign_id = v_campaign.id
      and listed.state = 'included'
      and (listed.assigned_account_id = any(v_campaign.sending_account_ids)) is not true
  ) as orphan
  where person.id = orphan.id;

  perform crm_private.note_campaign_change(v_campaign.id);

  -- The content hash leaves the schedule out, so clearing it would not return the campaign to draft.
  if exists (
    select 1
    from public.crm_campaigns as saved
    where saved.id = v_campaign.id
      and saved.status in ('needs_approval', 'approved', 'running', 'paused')
      and num_nulls(saved.start_date, saved.sending_start_hour, saved.sending_end_hour, saved.time_zone) > 0
  ) then
    raise exception using
      errcode = '22023', message = 'a submitted campaign needs its whole schedule', hint = 'crm_campaign_invalid';
  end if;
  return v_campaign.id;
end;
$$;

create or replace function public.set_campaign_person_address(
  p_campaign_id bigint,
  p_person_id bigint,
  p_address text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_person public.crm_campaign_people;
  v_address text;
  v_reason text;
begin
  perform crm_private.lock_campaign(p_campaign_id);

  select * into v_person
  from public.crm_campaign_people as person
  where person.id = p_person_id and person.campaign_id = p_campaign_id;
  if not found then
    raise exception using
      errcode = 'P0002', message = 'campaign person not found', hint = 'crm_campaign_person_not_found';
  end if;
  if v_person.state <> 'included' or (p_address ~ '\S') is not true then
    raise exception using errcode = '22023', message = 'invalid campaign person', hint = 'crm_campaign_invalid';
  end if;

  select verdict.chosen_address, verdict.exclusion_reason into v_address, v_reason
  from crm_private.campaign_person_exclusion(p_campaign_id, v_person.contact_id, p_address) as verdict;
  if v_reason is null and exists (
    select 1
    from public.crm_campaign_people as other
    where other.campaign_id = p_campaign_id and other.id <> p_person_id and other.chosen_address = v_address
  ) then
    v_reason := 'duplicate_address';
  end if;
  if v_reason is not null then
    raise exception using
      errcode = '22023',
      message = 'this address cannot be used in the campaign',
      detail = v_reason,
      hint = 'crm_campaign_person_excluded';
  end if;

  if v_address <> v_person.chosen_address then
    update public.crm_campaign_people set chosen_address = v_address where id = p_person_id;
    perform crm_private.note_campaign_change(p_campaign_id);
  end if;
end;
$$;

revoke all on function
  public.save_campaign(jsonb),
  public.set_campaign_person_address(bigint, bigint, text)
from public, anon, authenticated, service_role;
grant execute on function
  public.save_campaign(jsonb),
  public.set_campaign_person_address(bigint, bigint, text)
to authenticated, service_role;

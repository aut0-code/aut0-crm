alter table public.crm_request_keys
  drop constraint if exists crm_request_keys_result_entity_type_check;
alter table public.crm_request_keys
  add constraint crm_request_keys_result_entity_type_check
  check (result_entity_type in (
    'companies', 'contacts', 'contact_notes', 'deals', 'deal_notes',
    'tasks', 'tags', 'sales', 'configuration', 'crm_activity_events',
    'crm_outreach_draft_revisions', 'crm_customer_setups', 'crm_customers', 'crm_campaigns'
  ));

-- An agent account may carry only crm_role, which current_outreach_actor does not read.
create or replace function crm_private.is_campaign_agent()
returns boolean
language plpgsql
stable
set search_path = ''
as $$
declare
  v_actor constant record := crm_private.current_outreach_actor();
begin
  return v_actor.actor_type = 'agent' or (
    v_actor.actor_sales_id is not null and exists (
      select 1
      from (
        select auth.jwt() -> 'app_metadata' as app_metadata
        union all
        select account.raw_app_meta_data from auth.users as account where account.id = auth.uid()
      ) as source
      where 'agent' in (source.app_metadata ->> 'crm_role', source.app_metadata ->> 'actor_type')
    )
  );
end;
$$;

create or replace function crm_private.check_campaign_status_move()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_is_allowed boolean;
begin
  if new.status is not distinct from old.status then
    return new;
  end if;

  v_is_allowed := case new.status
    when 'draft' then tg_op = 'INSERT' or old.status <> 'finished'
    when 'needs_approval' then old.status = 'draft'
    when 'running' then old.status in ('approved', 'paused') and new.content_hash = new.approved_content_hash
    when 'paused' then old.status = 'running'
    when 'finished' then old.status in ('running', 'paused')
    else old.status = 'needs_approval' and exists (
      select 1
      from public.crm_campaign_decisions as decision
      where decision.campaign_id = new.id
        and decision.approval_round = new.approval_round
        and decision.content_hash = new.content_hash
        and decision.decision = new.status
    )
  end;
  if v_is_allowed is not true then
    raise exception using
      errcode = '22023', message = 'campaign status move not allowed', hint = 'crm_campaign_status_invalid';
  end if;

  if new.status = 'approved' then
    new.approved_content_hash := new.content_hash;
  end if;

  if new.status = 'running' and crm_private.is_campaign_agent() then
    raise exception using
      errcode = '42501',
      message = 'an agent cannot start or resume a campaign',
      hint = 'crm_campaign_agent_forbidden';
  end if;
  return new;
end;
$$;

-- The caller must hold the lock on the campaign row.
create or replace function crm_private.note_campaign_change(p_campaign_id bigint)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_actor constant record := crm_private.current_outreach_actor();
  v_content_hash constant text := crm_private.campaign_content_hash(p_campaign_id);
begin
  update public.crm_campaigns
  set
    status = case when content_hash is distinct from v_content_hash then 'draft' else status end,
    content_hash = v_content_hash,
    updated_at = now()
  where id = p_campaign_id and status <> 'finished';
  if not found then
    raise exception using
      errcode = '22023', message = 'a finished campaign cannot change', hint = 'crm_campaign_status_invalid';
  end if;

  insert into public.crm_campaign_preparers (campaign_id, actor_type, actor_id, sales_id, fixture_run_id)
  select
    campaign.id,
    case when crm_private.is_campaign_agent() then 'agent' else v_actor.actor_type end,
    v_actor.actor_id,
    v_actor.actor_sales_id,
    campaign.fixture_run_id
  from public.crm_campaigns as campaign
  where campaign.id = p_campaign_id
  on conflict (campaign_id, actor_type, actor_id) do nothing;
end;
$$;

-- Saving the same content again moves only updated_at, and a timestamp's text depends on the session time zone,
-- so neither timestamp counts.
create or replace function crm_private.campaign_version_of(p_campaign public.crm_campaigns)
returns text
language sql
stable
set search_path = ''
as $$
  select encode(extensions.digest(convert_to(jsonb_build_object(
    'campaign', to_jsonb(p_campaign) - array['created_at', 'updated_at'],
    'steps', (
      select jsonb_agg(to_jsonb(step) order by step.id)
      from public.crm_campaign_steps as step
      where step.campaign_id = p_campaign.id
    ),
    'people', (
      select jsonb_agg(to_jsonb(person) order by person.id)
      from public.crm_campaign_people as person
      where person.campaign_id = p_campaign.id
    ),
    'messages', (
      select jsonb_agg(to_jsonb(message) order by message.id)
      from public.crm_campaign_messages as message
      where message.campaign_id = p_campaign.id
    )
  )::text, 'UTF8'), 'sha256'), 'hex');
$$;

create or replace function public.campaign_version(p_campaign_id bigint)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor constant record := crm_private.current_outreach_actor();
  v_campaign public.crm_campaigns;
begin
  select * into v_campaign
  from public.crm_campaigns as campaign
  where campaign.id = p_campaign_id
    and (
      v_actor.actor_sales_id is null
      or campaign.fixture_run_id is not distinct from crm_private.current_fixture_run_id()
    );
  if not found then
    raise exception using errcode = 'P0002', message = 'campaign not found', hint = 'crm_campaign_not_found';
  end if;
  return crm_private.campaign_version_of(v_campaign);
end;
$$;

create or replace function public.assert_campaign_version(p_campaign_id bigint, p_expected_version text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_campaign constant public.crm_campaigns := crm_private.lock_campaign(p_campaign_id);
  v_version constant text := crm_private.campaign_version_of(v_campaign);
begin
  if (p_expected_version ~ '\S') is not true then
    raise exception using
      errcode = '22023', message = 'a campaign version is required', hint = 'crm_campaign_invalid';
  end if;
  if p_expected_version <> v_version then
    raise exception using
      errcode = '40001',
      message = 'the campaign changed since it was read',
      detail = v_version,
      hint = 'crm_campaign_version_stale';
  end if;
end;
$$;

create or replace function public.set_campaign_status(p_campaign_id bigint, p_action text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_campaign constant public.crm_campaigns := crm_private.lock_campaign(p_campaign_id);
  v_from text[];
  v_to text;
begin
  select move.from_statuses, move.to_status into v_from, v_to
  from (values
    ('start', array['approved'], 'running'),
    ('pause', array['running'], 'paused'),
    ('resume', array['paused'], 'running'),
    ('finish', array['running', 'paused'], 'finished'),
    ('withdraw', array['needs_approval', 'approved', 'rejected'], 'draft')
  ) as move(action, from_statuses, to_status)
  where move.action = p_action;
  if not found then
    raise exception using errcode = '22023', message = 'unknown campaign action', hint = 'crm_campaign_invalid';
  end if;
  if v_to = 'running' and crm_private.is_campaign_agent() then
    raise exception using
      errcode = '42501',
      message = 'an agent cannot start or resume a campaign',
      hint = 'crm_campaign_agent_forbidden';
  end if;
  if v_campaign.status <> all(v_from) then
    raise exception using
      errcode = '22023',
      message = format('cannot %s a campaign that is %s', p_action, v_campaign.status),
      hint = 'crm_campaign_status_invalid';
  end if;

  update public.crm_campaigns set status = v_to, updated_at = now() where id = p_campaign_id;
  return v_to;
end;
$$;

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
  c_agent_forbidden_keys constant text[] := array[
    'sending_account_ids', 'start_date', 'daily_new_people', 'sending_start_hour', 'sending_end_hour',
    'time_zone', 'postal_address', 'unsubscribe_line'
  ];
  v_actor constant record := crm_private.current_outreach_actor();
  v_is_valid boolean;
  v_campaign public.crm_campaigns;
begin
  if jsonb_typeof(p_campaign) = 'object'
    and p_campaign ?| c_agent_forbidden_keys
    and crm_private.is_campaign_agent()
  then
    raise exception using
      errcode = '42501',
      message = 'an agent cannot change a campaign''s inboxes or sending settings',
      hint = 'crm_campaign_agent_forbidden';
  end if;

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

revoke all on function
  crm_private.is_campaign_agent(),
  crm_private.campaign_version_of(public.crm_campaigns)
from public, anon, authenticated, service_role;
revoke all on function
  public.campaign_version(bigint),
  public.assert_campaign_version(bigint, text)
from public, anon, authenticated, service_role;
grant execute on function
  public.campaign_version(bigint),
  public.assert_campaign_version(bigint, text)
to authenticated, service_role;

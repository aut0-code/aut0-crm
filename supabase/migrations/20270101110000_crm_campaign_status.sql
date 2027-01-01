create or replace function crm_private.check_campaign_status_move()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_actor record;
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

  -- An agent account may carry only crm_role, which current_outreach_actor does not read.
  if new.status = 'running' then
    v_actor := crm_private.current_outreach_actor();
    if v_actor.actor_type = 'agent' or (
      v_actor.actor_sales_id is not null and exists (
        select 1
        from (
          select auth.jwt() -> 'app_metadata' as app_metadata
          union all
          select account.raw_app_meta_data from auth.users as account where account.id = auth.uid()
        ) as source
        where 'agent' in (source.app_metadata ->> 'crm_role', source.app_metadata ->> 'actor_type')
      )
    ) then
      raise exception using
        errcode = '42501',
        message = 'an agent cannot start or resume a campaign',
        hint = 'crm_campaign_agent_forbidden';
    end if;
  end if;
  return new;
end;
$$;

create or replace trigger check_campaign_status_move
  before insert or update of status on public.crm_campaigns
  for each row execute function crm_private.check_campaign_status_move();

create or replace function crm_private.lock_campaign(p_campaign_id bigint)
returns public.crm_campaigns
language plpgsql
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
    )
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'campaign not found', hint = 'crm_campaign_not_found';
  end if;
  return v_campaign;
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
  select campaign.id, v_actor.actor_type, v_actor.actor_id, v_actor.actor_sales_id, campaign.fixture_run_id
  from public.crm_campaigns as campaign
  where campaign.id = p_campaign_id
  on conflict (campaign_id, actor_type, actor_id) do nothing;
end;
$$;

create or replace function public.submit_campaign(p_campaign_id bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_campaign constant public.crm_campaigns := crm_private.lock_campaign(p_campaign_id);
  v_missing text;
begin
  if v_campaign.status <> 'draft' then
    raise exception using
      errcode = '22023', message = 'only a draft campaign can be submitted', hint = 'crm_campaign_status_invalid';
  end if;

  select concat_ws(
    ', ',
    case when cardinality(v_campaign.sending_account_ids) = 0 or exists (
      select 1
      from unnest(v_campaign.sending_account_ids) as sending(account_id)
      where not exists (
        select 1
        from public.crm_google_accounts as account
        where account.account_id = sending.account_id
          and account.status = 'connected'
          and 'https://www.googleapis.com/auth/gmail.send' = any(account.capabilities)
          and account.fixture_run_id is not distinct from v_campaign.fixture_run_id
      )
    ) then 'sending_account_ids' end,
    case when v_campaign.start_date is null then 'start_date' end,
    case when v_campaign.daily_new_people is null then 'daily_new_people' end,
    case when v_campaign.sending_start_hour is null then 'sending_start_hour' end,
    case when v_campaign.sending_end_hour is null then 'sending_end_hour' end,
    case when v_campaign.time_zone is null then 'time_zone' end,
    case when v_campaign.postal_address is null then 'postal_address' end,
    case when v_campaign.unsubscribe_line is null then 'unsubscribe_line' end,
    case when not exists (
      select 1 from public.crm_campaign_steps as step where step.campaign_id = p_campaign_id
    ) then 'steps' end,
    case when count(*) = 0 then 'people' end,
    case when bool_or((person.assigned_account_id = any(v_campaign.sending_account_ids)) is not true)
      then 'person_inboxes' end,
    case when bool_or(exists (
      select 1
      from public.crm_campaign_steps as step
      where step.campaign_id = p_campaign_id
        and not exists (
          select 1
          from public.crm_campaign_messages as message
          where message.person_id = person.id and message.step_id = step.id
        )
    )) then 'messages' end
  )
  into v_missing
  from public.crm_campaign_people as person
  where person.campaign_id = p_campaign_id and person.state = 'included';

  if v_missing <> '' then
    raise exception using
      errcode = '22023', message = 'campaign is incomplete', detail = v_missing, hint = 'crm_campaign_incomplete';
  end if;

  perform crm_private.note_campaign_change(p_campaign_id);
  update public.crm_campaigns
  set status = 'needs_approval', approval_round = approval_round + 1
  where id = p_campaign_id;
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

create or replace function public.remove_campaign_person(p_campaign_id bigint, p_person_id bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform crm_private.lock_campaign(p_campaign_id);

  if not exists (
    select 1
    from public.crm_campaign_people as person
    where person.id = p_person_id and person.campaign_id = p_campaign_id
  ) then
    raise exception using
      errcode = 'P0002', message = 'campaign person not found', hint = 'crm_campaign_person_not_found';
  end if;

  update public.crm_campaign_people set state = 'removed' where id = p_person_id and state = 'included';
  if found then
    perform crm_private.note_campaign_change(p_campaign_id);
  end if;
end;
$$;

revoke all on function
  crm_private.check_campaign_status_move(),
  crm_private.lock_campaign(bigint),
  crm_private.note_campaign_change(bigint)
from public, anon, authenticated, service_role;
revoke all on function
  public.submit_campaign(bigint),
  public.set_campaign_status(bigint, text),
  public.remove_campaign_person(bigint, bigint)
from public, anon, authenticated, service_role;
grant execute on function
  public.submit_campaign(bigint),
  public.set_campaign_status(bigint, text),
  public.remove_campaign_person(bigint, bigint)
to authenticated, service_role;

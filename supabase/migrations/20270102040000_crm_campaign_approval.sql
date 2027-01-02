create or replace function crm_private.has_usable_campaign_inboxes(
  p_campaign public.crm_campaigns,
  p_owner_sales_id bigint default null
)
returns boolean
language sql
stable
set search_path = ''
as $$
  select count(*) > 0 and bool_and(exists (
    select 1
    from public.crm_google_accounts as account
    where account.account_id = sending.account_id
      and account.status = 'connected'
      and 'https://www.googleapis.com/auth/gmail.send' = any(account.capabilities)
      and account.owner_sales_id = coalesce(p_owner_sales_id, account.owner_sales_id)
      and account.fixture_run_id is not distinct from p_campaign.fixture_run_id
  ))
  from unnest(p_campaign.sending_account_ids) as sending(account_id);
$$;

-- The approver role comes from auth.users, because a JWT outlives a revoked role.
create or replace function crm_private.assert_campaign_approver(
  p_campaign public.crm_campaigns,
  out user_id uuid,
  out sales_id bigint
)
language plpgsql
stable
set search_path = ''
as $$
declare
  v_actor constant record := crm_private.current_outreach_actor();
begin
  if v_actor.actor_type <> 'human'
    or auth.jwt() -> 'app_metadata' ->> 'crm_role' = 'agent'
    or not exists (
      select 1
      from auth.users as account
      where account.id = auth.uid()
        and account.raw_app_meta_data ->> 'crm_role' = 'approver'
        and account.raw_app_meta_data ->> 'actor_type' is distinct from 'agent'
        and account.deleted_at is null
        and (account.banned_until is null or account.banned_until <= now())
    )
    or (
      (
        p_campaign.owner_sales_id = v_actor.actor_sales_id
        or exists (
          select 1
          from public.crm_campaign_preparers as preparer
          where preparer.campaign_id = p_campaign.id
            and (preparer.actor_id = v_actor.actor_id or preparer.sales_id = v_actor.actor_sales_id)
        )
      )
      and not crm_private.has_usable_campaign_inboxes(p_campaign, v_actor.actor_sales_id)
    )
  then
    raise exception using
      errcode = '42501',
      message = 'only a designated human can decide a campaign, and its preparer only when every inbox is their own',
      hint = 'crm_campaign_approval_forbidden';
  end if;

  user_id := auth.uid();
  sales_id := v_actor.actor_sales_id;
end;
$$;

create or replace function public.decide_campaign(
  p_campaign_id bigint,
  p_approval_round integer,
  p_content_hash text,
  p_decision text,
  p_reason text default null
)
returns public.crm_campaign_decisions
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_campaign public.crm_campaigns;
  v_decider record;
  v_decision public.crm_campaign_decisions;
  v_missing text;
  v_excluded jsonb;
begin
  if p_campaign_id is null
    or (p_approval_round >= 1) is not true
    or (p_content_hash ~ '^[0-9a-f]{64}$') is not true
    or (p_decision in ('approved', 'rejected')) is not true
    or (p_reason is not null and (length(p_reason) > 500 or not crm_private.is_safe_outreach_text(p_reason)))
  then
    raise exception using errcode = '22023', message = 'invalid campaign decision', hint = 'crm_campaign_invalid';
  end if;

  v_campaign := crm_private.lock_campaign(p_campaign_id);
  v_decider := crm_private.assert_campaign_approver(v_campaign);

  if v_campaign.status = 'draft'
    or v_campaign.approval_round <> p_approval_round
    or v_campaign.content_hash is distinct from p_content_hash
    or crm_private.campaign_content_hash(p_campaign_id) is distinct from p_content_hash
  then
    raise exception using
      errcode = '40001', message = 'the campaign changed since it was submitted', hint = 'crm_campaign_stale';
  end if;

  select * into v_decision
  from public.crm_campaign_decisions as decision
  where decision.campaign_id = p_campaign_id and decision.approval_round = p_approval_round;
  if found then
    if (v_decision.decider_user_id, v_decision.decision, v_decision.reason)
      is distinct from (v_decider.user_id, p_decision, p_reason)
    then
      raise exception using
        errcode = '23505',
        message = 'this approval round already has a decision',
        hint = 'crm_campaign_decision_conflict';
    end if;
    return v_decision;
  end if;

  if p_decision = 'approved' then
    -- One approval at a time, so two campaigns that share a contact cannot both pass the check below.
    perform pg_advisory_xact_lock(hashtext('crm_campaign_approval'));

    v_missing := concat_ws(
      ', ',
      case when not crm_private.has_usable_campaign_inboxes(v_campaign) then 'sending_account_ids' end,
      case when not exists (
        select 1
        from public.crm_campaign_people as person
        where person.campaign_id = p_campaign_id and person.state = 'included'
      ) then 'people' end
    );
    if v_missing <> '' then
      raise exception using
        errcode = '22023', message = 'campaign is incomplete', detail = v_missing, hint = 'crm_campaign_incomplete';
    end if;

    select jsonb_object_agg(excluded.exclusion_reason, excluded.people) into v_excluded
    from (
      select verdict.exclusion_reason, count(*) as people
      from public.crm_campaign_people as person
      cross join lateral crm_private.campaign_person_exclusion(
        p_campaign_id, person.contact_id, person.chosen_address
      ) as verdict
      where person.campaign_id = p_campaign_id
        and person.state = 'included'
        and verdict.exclusion_reason is not null
      group by verdict.exclusion_reason
    ) as excluded;
    if v_excluded is not null then
      raise exception using
        errcode = '22023',
        message = 'some people can no longer be in the campaign',
        detail = v_excluded::text,
        hint = 'crm_campaign_people_excluded';
    end if;
  end if;

  insert into public.crm_campaign_decisions (
    campaign_id, approval_round, content_hash, decision, reason, decided_at,
    decider_user_id, decider_sales_id, fixture_run_id
  ) values (
    p_campaign_id, p_approval_round, p_content_hash, p_decision, p_reason, clock_timestamp(),
    v_decider.user_id, v_decider.sales_id, v_campaign.fixture_run_id
  )
  returning * into v_decision;

  update public.crm_campaigns set status = p_decision, updated_at = now() where id = p_campaign_id;
  return v_decision;
end;
$$;

revoke all on function
  crm_private.has_usable_campaign_inboxes(public.crm_campaigns, bigint),
  crm_private.assert_campaign_approver(public.crm_campaigns)
from public, anon, authenticated, service_role;
revoke all on function public.decide_campaign(bigint, integer, text, text, text)
from public, anon, authenticated, service_role;
grant execute on function public.decide_campaign(bigint, integer, text, text, text) to authenticated;

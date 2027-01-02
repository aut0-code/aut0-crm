-- Invites a person again after a failed invitation, as a new attempt. A replayed key returns that attempt and sends
-- nothing.
CREATE OR REPLACE FUNCTION "public"."retry_customer_setup_invitation"("p_request_key" "text", "p_setup_id" bigint, "p_contact_id" bigint) RETURNS TABLE("setup_id" bigint, "contact_id" bigint, "state" "text", "attempt" integer, "request_id" "uuid", "failure_code" "text", "settled_at" timestamp with time zone, "replayed" boolean)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_request_hash text;
  v_claim record;
  v_customer_id bigint;
  v_setup public.crm_customer_setups;
  v_app_org_id text;
  v_latest public.crm_customer_setup_requests;
  v_last_attempt integer;
  v_has_live_request boolean;
  v_request_id uuid;
begin
  if not crm_private.is_customer_setup_approver() then
    raise exception using
      errcode = '42501', message = 'only a designated approver can retry setup invitations',
      hint = 'crm_setup_invitation_forbidden';
  end if;
  if p_setup_id is null or p_contact_id is null then
    raise exception using errcode = '22023', message = 'a setup and a person are required';
  end if;

  -- Read before any lock, so a move to another customer during a wait is refused below.
  select setup.customer_id into v_customer_id from public.crm_customer_setups as setup where setup.id = p_setup_id;

  v_request_hash := crm_private.request_payload_hash(jsonb_build_object(
    'setup_id', p_setup_id, 'contact_id', p_contact_id
  ));
  select * into v_claim
  from crm_private.claim_request_key('retry_customer_setup_invitation', p_request_key, v_request_hash);

  perform
  from public.crm_customers as customer
  where customer.id = v_customer_id
  for update;
  select setup.* into v_setup
  from public.crm_customer_setups as setup
  where setup.id = p_setup_id
    and setup.fixture_run_id is not distinct from crm_private.current_fixture_run_id()
  for update;
  if not found then
    raise exception using
      errcode = '22023', message = 'customer setup not found', hint = 'crm_customer_setup_not_found';
  end if;

  if v_claim.replayed then
    if v_claim.result_entity_id is distinct from v_setup.customer_id then
      raise exception using
        errcode = '22023', message = 'customer setup changed since it was read', hint = 'crm_customer_setup_conflict';
    end if;
    v_request_id := v_claim.correlation_id;
  else
    if v_setup.customer_id is distinct from v_customer_id then
      raise exception using
        errcode = '22023', message = 'customer setup changed since it was read', hint = 'crm_customer_setup_conflict';
    end if;
    if v_setup.status <> 'open' or v_setup.customer_id is null then
      raise exception using
        errcode = '22023', message = 'customer setup is not confirmed', hint = 'crm_customer_setup_not_ready';
    end if;
    select customer.app_org_id into v_app_org_id
    from public.crm_customers as customer
    where customer.id = v_setup.customer_id
    for update;
    if v_app_org_id is null then
      raise exception using
        errcode = '22023', message = 'customer is not linked to aut0-app', hint = 'crm_setup_invitation_not_linked';
    end if;

    select request.* into v_latest
    from public.crm_customer_setup_requests as request
    where request.setup_id = v_setup.id and request.kind = 'invite' and request.contact_id = p_contact_id
      and request.customer_id = v_setup.customer_id
    order by request.attempt desc
    limit 1
    for update;
    if not found then
      raise exception using
        errcode = '22023', message = 'this person has no invitation to retry', hint = 'crm_setup_invitation_not_found';
    elsif v_latest.state = 'pending' then
      raise exception using
        errcode = '22023', message = 'the invitation is still pending', hint = 'crm_setup_invitation_pending';
    elsif v_latest.state = 'succeeded' then
      raise exception using
        errcode = '22023', message = 'the invitation was already sent', hint = 'crm_setup_invitation_sent';
    elsif v_latest.state = 'blocked' then
      raise exception using
        errcode = '22023', message = 'the invitation is blocked', hint = 'crm_setup_invitation_blocked';
    end if;

    -- Attempts are numbered per setup and person, whichever customer they were for.
    select max(request.attempt), bool_or(request.state in ('pending', 'succeeded'))
    into v_last_attempt, v_has_live_request
    from public.crm_customer_setup_requests as request
    where request.setup_id = v_setup.id and request.kind = 'invite' and request.contact_id = p_contact_id;
    if v_has_live_request then
      raise exception using
        errcode = '22023', message = 'this person was already invited for another customer of this setup',
        hint = 'crm_setup_invitation_customer_changed';
    end if;
    if not exists (
      select from public.crm_customer_setups_summary as summary
      where summary.id = v_setup.id and p_contact_id = any(summary.candidate_contact_ids)
    ) then
      raise exception using
        errcode = '22023', message = 'this person does not belong to this customer',
        hint = 'crm_setup_invitation_not_candidate';
    end if;

    select invited.request_id into v_request_id
    from crm_private.invite_customer_setup_contact(
      v_setup, p_contact_id, v_last_attempt + 1,
      (select member.id from public.sales as member where member.user_id = auth.uid())
    ) as invited;
    perform crm_private.complete_request_key(
      'retry_customer_setup_invitation', p_request_key, v_request_hash, 'crm_customers', v_setup.customer_id,
      v_request_id
    );
  end if;

  return query
  select
    request.setup_id, request.contact_id, request.state, request.attempt, request.request_id, request.failure_code,
    request.settled_at, v_claim.replayed
  from public.crm_customer_setup_requests as request
  where request.request_id = v_request_id;
end;
$$;

revoke all on function public.retry_customer_setup_invitation(text, bigint, bigint)
from public, anon, authenticated, service_role;
grant execute on function public.retry_customer_setup_invitation(text, bigint, bigint) to authenticated;

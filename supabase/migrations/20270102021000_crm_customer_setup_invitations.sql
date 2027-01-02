-- The approver role comes from auth.users, because a JWT outlives a revoked role.
CREATE OR REPLACE FUNCTION "crm_private"."is_customer_setup_approver"() RETURNS boolean
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  select crm_private.is_crm_member()
    and auth.jwt() -> 'app_metadata' ->> 'actor_type' is distinct from 'agent'
    and auth.jwt() -> 'app_metadata' ->> 'crm_role' is distinct from 'agent'
    and exists (
      select 1
      from auth.users as account
      where account.id = auth.uid()
        and account.raw_app_meta_data ->> 'crm_role' = 'approver'
        and account.raw_app_meta_data ->> 'actor_type' is distinct from 'agent'
        and account.deleted_at is null
        and (account.banned_until is null or account.banned_until <= now())
    );
$$;

-- Every send and resend goes through here, so a restriction added since the request was opened blocks it.
CREATE OR REPLACE FUNCTION "crm_private"."deliver_customer_setup_invitation"("p_request" "public"."crm_customer_setup_requests") RETURNS "public"."crm_customer_setup_requests"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
declare
  v_request public.crm_customer_setup_requests := p_request;
  v_response jsonb;
begin
  if exists (
    select 1
    from crm_private.contact_merge_chain(p_request.contact_id) as merged(contact_id)
    join public.contact_restrictions as restriction on restriction.contact_id = merged.contact_id
  ) then
    update public.crm_customer_setup_requests as request
    set state = 'blocked', failure_code = 'contact_restricted', settled_at = now()
    where request.id = p_request.id
    returning request.* into v_request;
    return v_request;
  end if;

  v_response := crm_private.call_aut0_app('invite', p_request.request_id, p_request.fixture_run_id);
  if v_response is not null then
    select * into v_request from public.record_aut0_app_response(v_response);
  end if;
  return v_request;
end;
$$;

CREATE OR REPLACE FUNCTION "crm_private"."invite_customer_setup_contact"("p_setup" "public"."crm_customer_setups", "p_contact_id" bigint, "p_attempt" integer, "p_sales_id" bigint) RETURNS "public"."crm_customer_setup_requests"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
declare
  v_request public.crm_customer_setup_requests;
begin
  insert into public.crm_customer_setup_requests as request (
    setup_id, customer_id, kind, contact_id, attempt, requested_by_sales_id, fixture_run_id
  ) values (
    p_setup.id, p_setup.customer_id, 'invite', p_contact_id, p_attempt, p_sales_id, p_setup.fixture_run_id
  )
  returning request.* into v_request;
  return crm_private.deliver_customer_setup_invitation(v_request);
end;
$$;

-- Returns the latest outcome of everyone invited from the setup for its current customer. A new key resends a selected
-- person's pending invitation under its own id. A replayed key sends nothing, and replays only for the customer it
-- invited people to.
CREATE OR REPLACE FUNCTION "public"."send_customer_setup_invitations"("p_request_key" "text", "p_setup_id" bigint, "p_expected_version" integer) RETURNS TABLE("setup_id" bigint, "contact_id" bigint, "state" "text", "attempt" integer, "request_id" "uuid", "failure_code" "text", "settled_at" timestamp with time zone, "replayed" boolean)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_request_hash text;
  v_claim record;
  v_setup public.crm_customer_setups;
  v_app_org_id text;
  v_selection jsonb;
  v_selected_ids bigint[];
  v_new_ids bigint[];
  v_sales_id bigint;
  v_contact_id bigint;
  v_request public.crm_customer_setup_requests;
begin
  if not crm_private.is_customer_setup_approver() then
    raise exception using
      errcode = '42501', message = 'only a designated approver can send setup invitations',
      hint = 'crm_setup_invitation_forbidden';
  end if;
  if (p_setup_id is not null and p_expected_version >= 1) is not true then
    raise exception using errcode = '22023', message = 'invalid customer setup version';
  end if;

  v_request_hash := crm_private.request_payload_hash(jsonb_build_object(
    'setup_id', p_setup_id, 'expected_version', p_expected_version
  ));
  select * into v_claim
  from crm_private.claim_request_key('send_customer_setup_invitations', p_request_key, v_request_hash);

  perform
  from public.crm_customers as customer
  where customer.id = (select setup.customer_id from public.crm_customer_setups as setup where setup.id = p_setup_id)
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
  if v_claim.replayed and v_claim.result_entity_id is distinct from v_setup.customer_id then
    raise exception using
      errcode = '22023', message = 'customer setup changed since it was read', hint = 'crm_customer_setup_conflict';
  end if;

  if not v_claim.replayed then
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

    v_selection := case jsonb_typeof(v_setup.draft -> 'selected_contact_ids')
      when 'array' then v_setup.draft -> 'selected_contact_ids' else '[]'
    end;
    if exists (
      select from jsonb_array_elements(v_selection) as selected(contact_id)
      where selected.contact_id::text !~ '^-?[0-9]{1,18}$'
    ) then
      raise exception using
        errcode = '22023', message = 'invalid customer setup draft', hint = 'crm_customer_setup_draft';
    end if;
    select array_agg(distinct selected.contact_id::bigint order by selected.contact_id::bigint) into v_selected_ids
    from jsonb_array_elements(v_selection) as selected(contact_id);
    if v_selected_ids is null then
      raise exception using
        errcode = '22023', message = 'nobody is selected for an invitation', hint = 'crm_setup_invitation_none_selected';
    end if;
    if not v_selected_ids <@ (
      select summary.candidate_contact_ids
      from public.crm_customer_setups_summary as summary
      where summary.id = v_setup.id
    ) then
      raise exception using
        errcode = '22023', message = 'a selected person does not belong to this customer',
        hint = 'crm_setup_invitation_not_candidate';
    end if;
    v_new_ids := array(
      select unnest(v_selected_ids)
      except
      select request.contact_id
      from public.crm_customer_setup_requests as request
      where request.setup_id = v_setup.id and request.kind = 'invite' and request.customer_id = v_setup.customer_id
    );
    if v_setup.version <> p_expected_version and v_new_ids <> '{}' then
      raise exception using
        errcode = '22023', message = 'customer setup changed since it was read', hint = 'crm_customer_setup_conflict';
    end if;
    if exists (
      select from public.crm_customer_setup_requests as request
      where request.setup_id = v_setup.id and request.kind = 'invite' and request.contact_id = any(v_new_ids)
        and request.state in ('pending', 'succeeded')
    ) then
      raise exception using
        errcode = '22023', message = 'a selected person was already invited for the previous customer of this setup',
        hint = 'crm_setup_invitation_customer_changed';
    end if;

    select member.id into v_sales_id from public.sales as member where member.user_id = auth.uid();
    foreach v_contact_id in array v_selected_ids loop
      select request.* into v_request
      from public.crm_customer_setup_requests as request
      where request.setup_id = v_setup.id and request.kind = 'invite' and request.contact_id = v_contact_id
        and request.customer_id = v_setup.customer_id
      order by request.attempt desc
      limit 1
      for update;
      if not found then
        -- Attempts are numbered per setup and person, whichever customer they were for.
        perform crm_private.invite_customer_setup_contact(v_setup, v_contact_id, (
          select coalesce(max(request.attempt), 0) + 1
          from public.crm_customer_setup_requests as request
          where request.setup_id = v_setup.id and request.kind = 'invite' and request.contact_id = v_contact_id
        ), v_sales_id);
      elsif v_request.state = 'pending' then
        perform crm_private.deliver_customer_setup_invitation(v_request);
      end if;
    end loop;

    perform crm_private.complete_request_key(
      'send_customer_setup_invitations', p_request_key, v_request_hash, 'crm_customers', v_setup.customer_id,
      gen_random_uuid()
    );
  end if;

  return query
  select distinct on (request.contact_id)
    request.setup_id, request.contact_id, request.state, request.attempt, request.request_id, request.failure_code,
    request.settled_at, v_claim.replayed
  from public.crm_customer_setup_requests as request
  where request.setup_id = v_setup.id and request.kind = 'invite' and request.customer_id = v_setup.customer_id
  order by request.contact_id, request.attempt desc;
end;
$$;

create or replace view public.crm_customer_setups_summary with (security_invoker = on) as
select
  setup.*,
  customer.name as customer_name,
  customer.name_confirmed_at as customer_name_confirmed_at,
  candidates.contact_ids as candidate_contact_ids,
  candidates.contacts as candidate_contacts,
  invitations.entries as invitations
from public.crm_customer_setups as setup
join public.deals as deal on deal.id = setup.deal_id
left join public.crm_customers as customer on customer.id = setup.customer_id
cross join lateral (
  select
    coalesce(array_agg(contact.id order by listed.position, contact.id), '{}') as contact_ids,
    coalesce(jsonb_agg(jsonb_build_object(
      'id', contact.id, 'first_name', contact.first_name, 'last_name', contact.last_name, 'title', contact.title
    ) order by listed.position, contact.id), '[]') as contacts
  from (
    select unnest(deal.contact_ids)
    union
    select id from public.contacts where company_id = setup.company_id
    union
    select contact_id from public.contact_company_memberships where company_id = setup.company_id
  ) as candidate(id)
  join public.contacts as contact on contact.id = candidate.id
  cross join lateral (select array_position(deal.contact_ids, contact.id) as position) as listed
  where contact.fixture_run_id is not distinct from setup.fixture_run_id
) as candidates
cross join lateral (
  select coalesce(jsonb_agg(jsonb_build_object(
    'contact_id', person.contact_id,
    'state', coalesce(latest.state, 'not_sent'),
    'attempt', latest.attempt,
    'failure_code', latest.failure_code,
    'settled_at', latest.settled_at
  ) order by person.contact_id), '[]') as entries
  from (
    select case when selected.contact_id::text ~ '^-?[0-9]{1,18}$' then selected.contact_id::bigint end
    from jsonb_array_elements(
      case jsonb_typeof(setup.draft -> 'selected_contact_ids')
        when 'array' then setup.draft -> 'selected_contact_ids' else '[]'
      end
    ) as selected(contact_id)
    union
    select contact_id from public.crm_customer_setup_requests
    where setup_id = setup.id and customer_id = setup.customer_id and kind = 'invite'
  ) as person(contact_id)
  left join lateral (
    select request.state, request.attempt, request.failure_code, request.settled_at
    from public.crm_customer_setup_requests as request
    where request.setup_id = setup.id and request.customer_id = setup.customer_id and request.kind = 'invite'
      and request.contact_id = person.contact_id
    order by request.attempt desc
    limit 1
  ) as latest on true
  where person.contact_id is not null
) as invitations;

revoke all on function
  crm_private.is_customer_setup_approver(),
  crm_private.deliver_customer_setup_invitation(public.crm_customer_setup_requests),
  crm_private.invite_customer_setup_contact(public.crm_customer_setups, bigint, integer, bigint)
from public, anon, authenticated, service_role;

revoke all on function public.send_customer_setup_invitations(text, bigint, integer)
from public, anon, authenticated, service_role;
grant execute on function public.send_customer_setup_invitations(text, bigint, integer) to authenticated;

alter table public.crm_request_keys
  drop constraint if exists crm_request_keys_result_entity_type_check;
alter table public.crm_request_keys
  add constraint crm_request_keys_result_entity_type_check
  check (result_entity_type in (
    'companies', 'contacts', 'contact_notes', 'deals', 'deal_notes',
    'tasks', 'tags', 'sales', 'configuration', 'crm_activity_events', 'crm_outreach_draft_revisions',
    'crm_customer_setups', 'crm_customers'
  ));

-- SECURITY DEFINER: members cannot write customers or requests. Each call returns the customer's current link,
-- and a pending request is resent under its own id. A key names the customer it linked, and replays only for it.
CREATE OR REPLACE FUNCTION "public"."execute_customer_setup"("p_request_key" "text", "p_setup_id" bigint, "p_expected_version" integer) RETURNS TABLE("setup_id" bigint, "customer_id" bigint, "link_state" "text", "app_org_id" "text", "request_id" "uuid", "replayed" boolean)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_request_hash text;
  v_claim record;
  v_setup public.crm_customer_setups;
  v_customer public.crm_customers;
  v_request public.crm_customer_setup_requests;
  v_response jsonb;
  v_org_id text;
begin
  if not crm_private.is_crm_member()
    or 'agent' in (auth.jwt() -> 'app_metadata' ->> 'actor_type', auth.jwt() -> 'app_metadata' ->> 'crm_role')
    or not exists (
      select 1
      from auth.users as account
      where account.id = auth.uid()
        and account.raw_app_meta_data ->> 'actor_type' is distinct from 'agent'
        and account.raw_app_meta_data ->> 'crm_role' is distinct from 'agent'
        and account.deleted_at is null
        and (account.banned_until is null or account.banned_until <= now())
    )
  then
    raise exception using
      errcode = '42501', message = 'only a CRM teammate can link a customer', hint = 'crm_customer_setup_forbidden';
  end if;
  if (p_setup_id is not null and p_expected_version >= 1) is not true then
    raise exception using errcode = '22023', message = 'invalid customer setup version';
  end if;

  v_request_hash := crm_private.request_payload_hash(jsonb_build_object(
    'setup_id', p_setup_id, 'expected_version', p_expected_version
  ));
  select * into v_claim
  from crm_private.claim_request_key('execute_customer_setup', p_request_key, v_request_hash);

  -- Locked before the setup, in the order that saving a setup and merging contacts use.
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
  select customer.* into v_customer
  from public.crm_customers as customer
  where customer.id = v_setup.customer_id
  for update;

  select request.* into v_request
  from public.crm_customer_setup_requests as request
  where request.customer_id = v_setup.customer_id and request.kind = 'link_customer'
  order by request.attempt desc
  limit 1
  for update;
  v_org_id := coalesce(v_customer.app_org_id, v_request.app_org_id);

  if v_org_id is null and not v_claim.replayed then
    if v_request.state is distinct from 'pending' then
      if v_setup.version <> p_expected_version then
        raise exception using
          errcode = '22023', message = 'customer setup changed since it was read', hint = 'crm_customer_setup_conflict';
      end if;
      if v_setup.status <> 'open' or v_setup.customer_id is null then
        raise exception using
          errcode = '22023', message = 'customer setup is not confirmed', hint = 'crm_customer_setup_not_ready';
      end if;

      insert into public.crm_customer_setup_requests as request (
        setup_id, customer_id, kind, attempt, requested_by_sales_id, fixture_run_id
      ) values (
        v_setup.id, v_setup.customer_id, 'link_customer', coalesce(v_request.attempt, 0) + 1,
        (select member.id from public.sales as member where member.user_id = auth.uid()), v_setup.fixture_run_id
      )
      returning request.* into v_request;
    end if;

    v_response := crm_private.call_aut0_app('link_customer', v_request.request_id, v_request.fixture_run_id);
    if v_response is not null then
      select * into v_request from public.record_aut0_app_response(v_response);
      v_org_id := v_request.app_org_id;
    end if;
  end if;

  if not v_claim.replayed then
    perform crm_private.complete_request_key(
      'execute_customer_setup', p_request_key, v_request_hash, 'crm_customers', v_setup.customer_id,
      coalesce(v_request.request_id, gen_random_uuid())
    );
  end if;
  return query select
    v_setup.id, v_setup.customer_id,
    case when v_org_id is null then v_request.state else 'linked' end,
    v_org_id,
    case when v_org_id is null or v_request.state <> 'failed' then v_request.request_id end,
    v_claim.replayed;
end;
$$;

revoke all on function public.execute_customer_setup(text, bigint, integer)
from public, anon, authenticated, service_role;
grant execute on function public.execute_customer_setup(text, bigint, integer) to authenticated;

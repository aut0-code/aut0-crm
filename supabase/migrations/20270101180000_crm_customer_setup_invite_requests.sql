alter table public.crm_customer_setup_requests
  add column contact_id bigint references public.contacts(id) on update cascade on delete restrict,
  drop constraint crm_customer_setup_requests_customer_id_kind_attempt_key,
  drop constraint crm_customer_setup_requests_kind_check,
  drop constraint crm_customer_setup_requests_state_check,
  drop constraint crm_customer_setup_requests_outcome_check,
  add constraint crm_customer_setup_requests_kind_check check (kind in ('link_customer', 'invite')),
  add constraint crm_customer_setup_requests_state_check
    check (state in ('pending', 'succeeded', 'failed', 'blocked')),
  add constraint crm_customer_setup_requests_contact_check check ((kind = 'invite') = (contact_id is not null)),
  add constraint crm_customer_setup_requests_outcome_check check (
    case kind
      when 'link_customer' then
        case state
          when 'pending' then num_nonnulls(settled_at, failure_code, app_org_id, org_status) = 0
          when 'succeeded' then num_nonnulls(settled_at, app_org_id, org_status) = 3 and failure_code is null
          when 'failed' then num_nonnulls(settled_at, failure_code) = 2 and num_nonnulls(app_org_id, org_status) = 0
          else false
        end
      when 'invite' then
        num_nonnulls(app_org_id, org_status) = 0
        and case state
          when 'pending' then num_nonnulls(settled_at, failure_code) = 0
          when 'succeeded' then settled_at is not null and failure_code is null
          else num_nonnulls(settled_at, failure_code) = 2
        end
    end
  );

create unique index crm_customer_setup_requests_live_invite_key
  on public.crm_customer_setup_requests (setup_id, contact_id)
  where kind = 'invite' and state in ('pending', 'succeeded');
create unique index crm_customer_setup_requests_link_attempt_key
  on public.crm_customer_setup_requests (customer_id, attempt) where kind = 'link_customer';
create unique index crm_customer_setup_requests_invite_attempt_key
  on public.crm_customer_setup_requests (setup_id, contact_id, attempt) where kind = 'invite';
create index crm_customer_setup_requests_contact_id_idx on public.crm_customer_setup_requests (contact_id);

create or replace function crm_private.is_aut0_app_response(p_response jsonb)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
begin
  if jsonb_typeof(p_response) is distinct from 'object' then
    return false;
  end if;
  if p_response -> 'contract' is distinct from '"aut0-app/v1"' then
    raise exception using
      errcode = '22023', message = 'unsupported aut0-app response contract', hint = 'crm_aut0_app_contract';
  end if;

  return coalesce(
    p_response ->> 'request_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and p_response ->> 'operation' in ('link_customer', 'invite')
    and case p_response ->> 'result'
      when 'succeeded' then
        case p_response ->> 'operation'
          when 'link_customer' then
            jsonb_typeof(p_response -> 'org_id') = 'string'
            and p_response ->> 'org_id' ~ '\S'
            and p_response ->> 'org_status' in ('existing', 'created')
            and p_response - '{contract,request_id,operation,result,org_id,org_status}'::text[] = '{}'
          when 'invite' then
            p_response - '{contract,request_id,operation,result}'::text[] = '{}'
        end
      when 'failed' then
        jsonb_typeof(p_response -> 'failure_code') = 'string'
        and p_response ->> 'failure_code' ~ '^[a-z_]{1,40}$'
        and p_response - '{contract,request_id,operation,result,failure_code}'::text[] = '{}'
    end,
    false
  );
end;
$$;

alter table crm_private.aut0_app_simulator
  drop constraint aut0_app_simulator_operation_check,
  add constraint aut0_app_simulator_operation_check check (operation in ('link_customer', 'invite'));

create or replace function crm_private.call_aut0_app(
  p_operation text, p_request_id uuid, p_fixture_run_id text
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_script crm_private.aut0_app_simulator;
begin
  if p_fixture_run_id is null then
    raise exception using
      errcode = '22023', message = 'aut0-app has no transport for this record',
      hint = 'crm_customer_setup_transport_unavailable';
  end if;
  if p_request_id is null or (p_operation in ('link_customer', 'invite')) is not true then
    raise exception using
      errcode = '22023', message = 'unsupported aut0-app request', hint = 'crm_aut0_app_contract';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('call_aut0_app:' || p_request_id, 0));

  select script.* into v_script
  from crm_private.aut0_app_simulator as script
  where script.request_id = p_request_id
  for update;
  if found then
    if (v_script.fixture_run_id, v_script.operation) is distinct from (p_fixture_run_id, p_operation) then
      raise exception using
        errcode = '22023', message = 'aut0-app request id belongs to another request',
        hint = 'crm_aut0_app_request_conflict';
    end if;
    update crm_private.aut0_app_simulator as script
    set calls = script.calls + 1
    where script.id = v_script.id;
  else
    update crm_private.aut0_app_simulator as script
    set request_id = p_request_id,
      calls = 1,
      response = jsonb_set(script.response, '{request_id}', to_jsonb(p_request_id::text))
    where script.id = (
      select unused.id
      from crm_private.aut0_app_simulator as unused
      where unused.fixture_run_id = p_fixture_run_id
        and unused.operation = p_operation
        and unused.request_id is null
      order by unused.id
      limit 1
      for update skip locked
    )
    returning script.* into v_script;
    if not found then
      raise exception using
        errcode = '22023', message = 'aut0-app has no scripted response for this run',
        hint = 'crm_customer_setup_transport_unavailable';
    end if;
  end if;

  return case when v_script.mode = 'immediate' then v_script.response end;
end;
$$;

CREATE OR REPLACE FUNCTION "public"."record_aut0_app_response"("p_response" "jsonb") RETURNS "public"."crm_customer_setup_requests"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_customer_id bigint;
  v_customer public.crm_customers;
  v_request public.crm_customer_setup_requests;
  v_org_id constant text := p_response ->> 'org_id';
begin
  if not crm_private.is_aut0_app_response(p_response) then
    raise exception using
      errcode = '22023', message = 'invalid aut0-app response', hint = 'crm_aut0_app_contract';
  end if;

  select request.customer_id into v_customer_id
  from public.crm_customer_setup_requests as request
  where request.request_id = (p_response ->> 'request_id')::uuid
    and request.kind = p_response ->> 'operation';
  if not found then
    raise exception using
      errcode = '22023', message = 'aut0-app response has no matching request', hint = 'crm_aut0_app_request_unknown';
  end if;

  select * into v_customer from public.crm_customers where id = v_customer_id for update;
  select * into v_request
  from public.crm_customer_setup_requests
  where request_id = (p_response ->> 'request_id')::uuid
  for update;
  if v_request.kind = 'link_customer' and coalesce(v_request.app_org_id, v_customer.app_org_id) <> v_org_id then
    raise exception using
      errcode = '22023', message = 'customer is linked to another aut0-app org', hint = 'crm_aut0_app_org_conflict';
  end if;
  if v_request.state <> 'pending' then
    return v_request;
  end if;

  if v_request.kind = 'link_customer' and p_response ->> 'result' = 'succeeded' then
    begin
      update public.crm_customers
      set app_org_id = v_org_id, app_linked_at = now(), updated_at = now()
      where id = v_customer.id and app_org_id is null;
    exception when unique_violation then
      raise exception using
        errcode = '22023', message = 'aut0-app org is linked to another customer', hint = 'crm_aut0_app_org_conflict';
    end;
  end if;

  update public.crm_customer_setup_requests
  set state = p_response ->> 'result',
    failure_code = p_response ->> 'failure_code',
    app_org_id = v_org_id,
    org_status = p_response ->> 'org_status',
    settled_at = now()
  where id = v_request.id
  returning * into v_request;
  return v_request;
end;
$$;

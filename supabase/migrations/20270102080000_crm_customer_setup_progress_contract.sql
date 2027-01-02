alter table public.crm_customers
  add column app_progress_seq bigint not null default 0
    constraint crm_customers_app_progress_seq_check check (app_progress_seq >= 0),
  add constraint crm_customers_app_progress_link_check check (app_org_id is not null or app_progress_seq = 0);

alter table public.crm_customer_setups add column accepted_at timestamptz;

alter table public.crm_customer_setup_requests
  add column accepted_at timestamptz,
  add column onboarded_at timestamptz,
  add column first_used_at timestamptz,
  add constraint crm_customer_setup_requests_progress_check check (
    (kind = 'invite' and state = 'succeeded') or num_nonnulls(accepted_at, onboarded_at, first_used_at) = 0
  );

create or replace function crm_private.is_aut0_app_timestamp(p_value jsonb)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_parts constant text[] := regexp_match(
    p_value #>> '{}',
    '^([0-9]{4})-([0-9]{2})-([0-9]{2})T([01][0-9]|2[0-3]):([0-5][0-9]):([0-5][0-9](?:\.[0-9]{1,6})?)(?:Z|([+-](?:(?:0[0-9]|1[0-3]):[0-5][0-9]|14:00)))$'
  );
begin
  if coalesce(jsonb_typeof(p_value), 'null') = 'null' then
    return true;
  end if;
  if jsonb_typeof(p_value) <> 'string' or v_parts is null then
    return false;
  end if;
  return (
    make_timestamp(
      v_parts[1]::integer, v_parts[2]::integer, v_parts[3]::integer,
      v_parts[4]::integer, v_parts[5]::integer, v_parts[6]::double precision
    ) - coalesce(v_parts[7], '00:00')::interval
  )::date between '1900-01-01' and '2900-12-31';
exception when datetime_field_overflow then
  return false;
end;
$$;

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
    and p_response ->> 'operation' in ('link_customer', 'invite', 'progress')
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
          when 'progress' then
            jsonb_typeof(p_response -> 'org_id') = 'string'
            and p_response ->> 'org_id' ~ '\S'
            and jsonb_typeof(p_response -> 'sequence') = 'number'
            and p_response ->> 'sequence' ~ '^[1-9][0-9]{0,17}$'
            and p_response - '{contract,request_id,operation,result,org_id,sequence,progress}'::text[] = '{}'
            and case when jsonb_typeof(p_response -> 'progress') = 'array' then (
              select count(*) = count(distinct person ->> 'contact_id')
                and coalesce(bool_and(case when jsonb_typeof(person) = 'object' then
                  jsonb_typeof(person -> 'contact_id') = 'number'
                  and person ->> 'contact_id' ~ '^-?[0-9]{1,18}$'
                  and crm_private.is_aut0_app_timestamp(person -> 'accepted_at')
                  and crm_private.is_aut0_app_timestamp(person -> 'onboarded_at')
                  and crm_private.is_aut0_app_timestamp(person -> 'first_used_at')
                  and person - '{contact_id,accepted_at,onboarded_at,first_used_at}'::text[] = '{}'
                else false end), true)
              from jsonb_array_elements(p_response -> 'progress') as person
            ) end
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
  add constraint aut0_app_simulator_operation_check check (operation in ('link_customer', 'invite', 'progress'));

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
  if p_request_id is null or (p_operation in ('link_customer', 'invite', 'progress')) is not true then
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

revoke all on function crm_private.is_aut0_app_timestamp(jsonb) from public, anon, authenticated, service_role;

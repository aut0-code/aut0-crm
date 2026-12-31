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
    and p_response ->> 'operation' = 'link_customer'
    and case p_response ->> 'result'
      when 'succeeded' then
        jsonb_typeof(p_response -> 'org_id') = 'string'
        and p_response ->> 'org_id' ~ '\S'
        and p_response ->> 'org_status' in ('existing', 'created')
        and p_response - '{contract,request_id,operation,result,org_id,org_status}'::text[] = '{}'
      when 'failed' then
        jsonb_typeof(p_response -> 'failure_code') = 'string'
        and p_response ->> 'failure_code' ~ '^[a-z_]{1,40}$'
        and p_response - '{contract,request_id,operation,result,failure_code}'::text[] = '{}'
    end,
    false
  );
end;
$$;

create table if not exists crm_private.aut0_app_simulator (
  id bigint generated always as identity primary key,
  fixture_run_id text not null references public.fixture_runs(run_id),
  operation text not null
    constraint aut0_app_simulator_operation_check check (operation in ('link_customer')),
  mode text not null
    constraint aut0_app_simulator_mode_check check (mode in ('immediate', 'delayed')),
  response jsonb not null
    constraint aut0_app_simulator_response_check check (crm_private.is_aut0_app_response(response)),
  request_id uuid
    constraint aut0_app_simulator_request_id_key unique,
  calls integer not null default 0
    constraint aut0_app_simulator_calls_check check (calls >= 0),
  created_at timestamptz not null default now(),
  constraint aut0_app_simulator_response_operation_check check (response ->> 'operation' = operation),
  constraint aut0_app_simulator_bound_calls_check check ((request_id is null) = (calls = 0))
);

create index if not exists aut0_app_simulator_run_operation_idx
  on crm_private.aut0_app_simulator (fixture_run_id, operation, id);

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
  if p_request_id is null or (p_operation in ('link_customer')) is not true then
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

alter table crm_private.aut0_app_simulator enable row level security;

revoke all on function
  crm_private.is_aut0_app_response(jsonb),
  crm_private.call_aut0_app(text, uuid, text)
from public, anon, authenticated, service_role;

revoke all on table crm_private.aut0_app_simulator from public, anon, authenticated, service_role;
revoke all on sequence crm_private.aut0_app_simulator_id_seq from public, anon, authenticated, service_role;

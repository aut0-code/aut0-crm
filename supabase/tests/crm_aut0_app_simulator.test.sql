begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

\ir fixtures/aut0_app_v1.psql

select plan(51);

create function pg_temp.attempt(p_sql text)
returns text
language plpgsql
as $$
declare
  v_result text;
  v_hint text;
begin
  execute p_sql into v_result;
  return coalesce(v_result, 'null');
exception when others then
  get stacked diagnostics v_hint = pg_exception_hint;
  return concat_ws(' ', sqlstate, nullif(v_hint, ''));
end;
$$;

create function pg_temp.validate(p_response jsonb)
returns text
language sql
as $$
  select pg_temp.attempt(format('select crm_private.is_aut0_app_response(%L)', p_response));
$$;

create function pg_temp.script(p_run text, p_mode text, p_response jsonb, p_operation text default 'link_customer')
returns text
language sql
as $$
  select pg_temp.attempt(format(
    'insert into crm_private.aut0_app_simulator (fixture_run_id, operation, mode, response)
     values (%L, %L, %L, %L) returning ''scripted''',
    p_run, p_operation, p_mode, p_response
  ));
$$;

create function pg_temp.request(p_number integer)
returns uuid
language sql
as $$
  select ('10000000-0000-4000-8000-' || lpad(p_number::text, 12, '0'))::uuid;
$$;

create function pg_temp.call(p_run text, p_request_id uuid, p_operation text default 'link_customer')
returns text
language sql
as $$
  select pg_temp.attempt(format(
    'select crm_private.call_aut0_app(%L, %L, %L)', p_operation, p_request_id, p_run
  ));
$$;

create function pg_temp.answer(p_response jsonb, p_request_id uuid)
returns text
language sql
as $$
  select (p_response || jsonb_build_object('request_id', p_request_id))::text;
$$;

create function pg_temp.scripts(p_run text)
returns jsonb
language sql
as $$
  select jsonb_agg(jsonb_build_array(request_id, calls) order by id)
  from crm_private.aut0_app_simulator where fixture_run_id = p_run;
$$;

create temporary table example (name text primary key, response jsonb not null);
insert into example values
  ('created', :'aut0_app_v1_link_created'),
  ('existing', :'aut0_app_v1_link_existing'),
  ('failed', :'aut0_app_v1_link_failed'),
  ('v2', :'aut0_app_v2_link_created');

insert into public.fixture_runs (run_id) values
  ('synthetic-aut0-app'), ('synthetic-aut0-app-delayed'), ('synthetic-aut0-app-other'), ('synthetic-aut0-app-empty');

select is(pg_temp.validate(response), 'true', 'the contract accepts the v1 ' || name || ' example')
from example where name <> 'v2' order by name;
select is(pg_temp.validate(response), '22023 crm_aut0_app_contract', 'the contract refuses the v2 example')
from example where name = 'v2';
select is(
  pg_temp.validate(response - 'contract'), '22023 crm_aut0_app_contract', 'the contract refuses an unversioned response'
)
from example where name = 'created';
select is(crm_private.is_aut0_app_response(null), false, 'the contract refuses a missing response');
select is(crm_private.is_aut0_app_response('[]'), false, 'the contract refuses a response that is not an object');

select is(pg_temp.validate(example.response || malformed.change), 'false', 'the contract refuses ' || malformed.label)
from (values
  (1, 'created', '{"request_id": "not-a-uuid"}'::jsonb, 'a request id that is not a uuid'),
  (2, 'created', '{"operation": "delete_customer"}', 'an unknown operation'),
  (3, 'created', '{"result": "pending"}', 'an unknown result'),
  (4, 'created', '{"org_id": " "}', 'a blank org id'),
  (5, 'created', '{"org_id": 7}', 'an org id that is not text'),
  (6, 'created', '{"org_status": "merged"}', 'an unknown org status'),
  (7, 'created', '{"failure_code": "org_unavailable"}', 'a success with a failure code'),
  (8, 'created', '{"email": "member@example.invalid"}', 'a success with an unknown field'),
  (9, 'failed', '{"failure_code": "Org unavailable"}', 'a failure code that is not a code'),
  (10, 'failed', '{"failure_code": true}', 'a failure code that is not text'),
  (11, 'failed', '{"org_id": "org-synthetic"}', 'a failure with an org id')
) as malformed(position, name, change, label)
join example using (name)
order by malformed.position;
select is(
  pg_temp.validate(example.response - missing.field), 'false', format('the contract refuses a %s response without %s', name, field)
)
from (values
  ('created', 'request_id'), ('created', 'operation'), ('created', 'result'),
  ('created', 'org_id'), ('created', 'org_status'), ('failed', 'failure_code')
) as missing(name, field)
join example using (name)
order by name, field;

select is(
  pg_temp.script('synthetic-aut0-app', 'immediate', response), '22023 crm_aut0_app_contract', 'a v2 response cannot be scripted'
)
from example where name = 'v2';
select is(
  pg_temp.script('synthetic-aut0-app', 'immediate', response || '{"org_id": ""}'), '23514', 'a malformed v1 response cannot be scripted'
)
from example where name = 'created';

select results_eq(
  $$select pg_temp.script('synthetic-aut0-app', 'immediate', response)
    from example where name <> 'v2' order by name$$,
  $$select 'scripted' from generate_series(1, 3)$$,
  'each v1 example can be scripted'
);
select is(
  pg_temp.call('synthetic-aut0-app', pg_temp.request(1)), pg_temp.answer(response, pg_temp.request(1)),
  'the first request gets the oldest script under its own request id'
)
from example where name = 'created';
select is(
  pg_temp.scripts('synthetic-aut0-app'), jsonb_build_array(
    jsonb_build_array(pg_temp.request(1), 1), '[null, 0]'::jsonb, '[null, 0]'::jsonb
  ), 'the first request uses one script'
);
select is(
  pg_temp.call('synthetic-aut0-app', pg_temp.request(1)), pg_temp.answer(response, pg_temp.request(1)),
  'a resent request gets its original answer'
)
from example where name = 'created';
select is(
  pg_temp.scripts('synthetic-aut0-app'), jsonb_build_array(
    jsonb_build_array(pg_temp.request(1), 2), '[null, 0]'::jsonb, '[null, 0]'::jsonb
  ), 'a resent request adds one call and uses no other script'
);
select is(
  pg_temp.call('synthetic-aut0-app', pg_temp.request(2)), pg_temp.answer(response, pg_temp.request(2)),
  'the next request gets the existing organization'
)
from example where name = 'existing';
select is(
  pg_temp.call('synthetic-aut0-app', pg_temp.request(3)), pg_temp.answer(response, pg_temp.request(3)),
  'the last request gets the failure'
)
from example where name = 'failed';

select is(
  pg_temp.call('synthetic-aut0-app-other', pg_temp.request(1)), '22023 crm_aut0_app_request_conflict',
  'another run cannot reuse a request id'
);

select results_eq(
  $$select pg_temp.script('synthetic-aut0-app-delayed', 'delayed', response)
    from example, generate_series(1, 2) where name = 'created'$$,
  $$select 'scripted' from generate_series(1, 2)$$,
  'a delayed response can be scripted'
);
select is(pg_temp.call('synthetic-aut0-app-delayed', pg_temp.request(4)), 'null', 'a delayed script answers null');
select is(pg_temp.call('synthetic-aut0-app-delayed', pg_temp.request(4)), 'null', 'a resent delayed request still gets null');
select is(
  pg_temp.scripts('synthetic-aut0-app-delayed'),
  jsonb_build_array(jsonb_build_array(pg_temp.request(4), 2), '[null, 0]'::jsonb),
  'a resent delayed request adds one call and uses no other script'
);
select is(
  (select response ->> 'request_id' from crm_private.aut0_app_simulator where request_id = pg_temp.request(4)),
  pg_temp.request(4)::text, 'a delayed script keeps the answer for its request'
);

select is(
  pg_temp.call(null, pg_temp.request(5)), '22023 crm_customer_setup_transport_unavailable', 'an unmarked record has no transport'
);
select is(
  pg_temp.call('synthetic-aut0-app-empty', pg_temp.request(5)), '22023 crm_customer_setup_transport_unavailable',
  'a run without a script has no transport'
);
select is(
  pg_temp.call('synthetic-aut0-app-delayed', null), '22023 crm_aut0_app_contract', 'a request needs a request id'
);
select is(
  pg_temp.call('synthetic-aut0-app-delayed', pg_temp.request(5), 'delete_customer'), '22023 crm_aut0_app_contract',
  'a request needs a known operation'
);
select is(
  pg_temp.scripts('synthetic-aut0-app-delayed') -> 1, '[null, 0]', 'refused requests use no script'
);

select table_privs_are('crm_private', 'aut0_app_simulator', role, array[]::text[], role || ' has no access to the scripts')
from unnest(array['anon', 'authenticated', 'service_role']) as role;
select is(
  has_function_privilege(role, 'crm_private.is_aut0_app_response(jsonb)', 'execute')
    or has_function_privilege(role, 'crm_private.call_aut0_app(text, uuid, text)', 'execute'),
  false, role || ' cannot run the contract or the transport'
)
from unnest(array['anon', 'authenticated', 'service_role']) as role;
select is(
  (select relrowsecurity from pg_class where oid = 'crm_private.aut0_app_simulator'::regclass), true,
  'the scripts have row level security'
);

select * from finish();
rollback;

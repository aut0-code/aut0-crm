begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

\ir fixtures/aut0_app_v1.psql

select plan(95);

create function pg_temp.attempt(p_sql text)
returns text
language plpgsql
as $$
declare
  v_result text;
  v_hint text;
  v_constraint text;
begin
  execute p_sql into v_result;
  return coalesce(v_result, 'null');
exception when others then
  get stacked diagnostics v_hint = pg_exception_hint, v_constraint = constraint_name;
  return concat_ws(' ', sqlstate, nullif(v_hint, ''), nullif(v_constraint, ''));
end;
$$;

create function pg_temp.validate(p_response jsonb)
returns text
language sql
as $$
  select pg_temp.attempt(format('select crm_private.is_aut0_app_response(%L)', p_response));
$$;

create function pg_temp.script(p_run text, p_mode text, p_response jsonb, p_operation text default 'progress')
returns text
language sql
as $$
  select pg_temp.attempt(format(
    'insert into crm_private.aut0_app_simulator (fixture_run_id, operation, mode, response)
     values (%L, %L, %L, %L) returning ''scripted''',
    p_run, p_operation, p_mode, p_response
  ));
$$;

create function pg_temp.request_id(p_number integer)
returns uuid
language sql
as $$
  select ('10000000-0000-4000-8000-' || lpad(p_number::text, 12, '0'))::uuid;
$$;

create function pg_temp.call(p_run text, p_number integer, p_operation text default 'progress')
returns text
language sql
as $$
  select pg_temp.attempt(format(
    'select crm_private.call_aut0_app(%L, %L, %L)', p_operation, pg_temp.request_id(p_number), p_run
  ));
$$;

create function pg_temp.answer(p_response jsonb, p_number integer)
returns text
language sql
as $$
  select (p_response || jsonb_build_object('request_id', pg_temp.request_id(p_number)))::text;
$$;

create function pg_temp.scripts(p_run text)
returns jsonb
language sql
as $$
  select jsonb_agg(jsonb_build_array(operation, request_id, calls) order by id)
  from crm_private.aut0_app_simulator where fixture_run_id = p_run;
$$;

create temporary table example (name text primary key, response jsonb not null);
insert into example values
  ('accepted', :'aut0_app_v1_progress_accepted'),
  ('onboarded', :'aut0_app_v1_progress_onboarded'),
  ('first use', :'aut0_app_v1_progress_first_used'),
  ('failed', :'aut0_app_v1_progress_failed'),
  ('v2', :'aut0_app_v2_progress'),
  ('link', :'aut0_app_v1_link_created'),
  ('invite', :'aut0_app_v1_invite_sent');

select is(pg_temp.validate(response), 'true', format('the contract accepts the v1 progress %s example', name))
from example where name in ('accepted', 'onboarded', 'first use', 'failed') order by name;
select is(pg_temp.validate(response), '22023 crm_aut0_app_contract', 'the contract refuses the v2 progress example')
from example where name = 'v2';
select is(
  pg_temp.validate(response - 'contract'), '22023 crm_aut0_app_contract', 'the contract refuses an unversioned progress response'
)
from example where name = 'accepted';
select is(pg_temp.validate(response || accepted.change), 'true', 'the contract accepts ' || accepted.label)
from (values
  (1, '{"progress": []}'::jsonb, 'progress for no one'),
  (2, '{"progress": [{"contact_id": 7}, {"contact_id": 8, "accepted_at": null}]}', 'people without a milestone'),
  (3, '{"sequence": 999999999999999999}', 'an 18-digit sequence'),
  (4, '{"progress": [{"contact_id": 0, "accepted_at": "2027-01-04T09:30:00Z"}]}', 'progress for contact 0')
) as accepted(position, change, label), example
where name = 'accepted'
order by accepted.position;

select is(pg_temp.validate(example.response || malformed.change), 'false', 'the contract refuses ' || malformed.label)
from (values
  (1, 'accepted', '{"sequence": 0}'::jsonb, 'a zero sequence'),
  (2, 'accepted', '{"sequence": -1}', 'a negative sequence'),
  (3, 'accepted', '{"sequence": 1.5}', 'a fractional sequence'),
  (4, 'accepted', '{"sequence": "1"}', 'a sequence that is not a number'),
  (5, 'accepted', '{"sequence": 9223372036854775808}', 'a sequence past bigint'),
  (6, 'accepted', '{"org_id": " "}', 'progress with a blank org id'),
  (7, 'accepted', '{"org_id": 7}', 'progress with an org id that is not text'),
  (8, 'accepted', '{"org_status": "created"}', 'progress with an org status'),
  (9, 'accepted', '{"failure_code": "org_unavailable"}', 'progress with a failure code'),
  (10, 'accepted', '{"progress": {"contact_id": 7}}', 'progress that is not a list'),
  (11, 'accepted', '{"progress": null}', 'null progress'),
  (12, 'accepted', '{"progress": [7]}', 'a progress entry that is not an object'),
  (13, 'accepted', '{"progress": [{"accepted_at": "2027-01-04T09:30:00Z"}]}', 'a progress entry without a contact'),
  (14, 'accepted', '{"progress": [{"contact_id": "7"}]}', 'a contact id that is not a number'),
  (15, 'accepted', '{"progress": [{"contact_id": 7.5}]}', 'a fractional contact id'),
  (16, 'accepted', '{"progress": [{"contact_id": 7}, {"contact_id": 7, "accepted_at": "2027-01-04T09:30:00Z"}]}', 'a repeated contact'),
  (17, 'accepted', '{"progress": [{"contact_id": 7, "email": "member@example.invalid"}]}', 'a progress entry with an unknown field'),
  (18, 'accepted', '{"progress": [{"contact_id": 7, "accepted_at": "2027-02-30T10:00:00Z"}]}', 'an acceptance on Feb 30'),
  (19, 'accepted', '{"progress": [{"contact_id": 7, "onboarded_at": "2027-01-04T09:30:00"}]}', 'an onboarding without a timezone'),
  (20, 'accepted', '{"progress": [{"contact_id": 7}, {"contact_id": 8, "first_used_at": "soon"}]}', 'a bad first use in a later entry'),
  (21, 'failed', '{"sequence": 1}', 'failed progress with a sequence'),
  (22, 'link', '{"operation": "progress"}', 'a link answer relabelled as progress'),
  (23, 'accepted', '{"operation": "invite"}', 'a progress answer relabelled as an invite'),
  (24, 'accepted', '{"progress": [{"contact_id": 0}, {"contact_id": 0}]}', 'a repeated contact 0'),
  (25, 'accepted', '{"progress": [{"contact_id": 7, "accepted_at": "2027-01-04T09:30:60Z"}]}', 'an acceptance at second 60')
) as malformed(position, name, change, label)
join example using (name)
order by malformed.position;
select is(
  pg_temp.validate(example.response - missing.field), 'false', format('the contract refuses %s progress without %s', name, field)
)
from (values
  ('accepted', 'org_id'), ('accepted', 'sequence'), ('accepted', 'progress'), ('failed', 'failure_code')
) as missing(name, field)
join example using (name)
order by name, field;

select is(
  pg_temp.attempt(format('select crm_private.is_aut0_app_timestamp(%L)', stamp.value)), stamp.expected, 'a milestone time: ' || stamp.label
)
from (values
  (1, null::jsonb, 'true', 'absent'),
  (2, 'null', 'true', 'null'),
  (3, '"2028-02-29T23:59:59.123456Z"', 'true', 'a leap day in UTC'),
  (4, '"2027-01-04T09:30:00+05:30"', 'true', 'an offset'),
  (5, '"2027-02-29T10:00:00Z"', 'false', 'Feb 29 outside a leap year'),
  (6, '"2027-01-04T25:00:00Z"', 'false', 'hour 25'),
  (7, '"2027-01-04T09:30:00+14:01"', 'false', 'an offset past 14 hours'),
  (8, '"2027-01-04T09:30:00-05:60"', 'false', 'an offset with 60 minutes'),
  (9, '"2027-01-04"', 'false', 'a date alone'),
  (10, '"2027-01-04 09:30:00Z"', 'false', 'a space for the T'),
  (11, '20270104', 'false', 'a number'),
  (12, '"1899-12-31T23:59:59Z"', 'false', 'before 1900'),
  (13, '"1900-01-01T00:30:00+01:00"', 'false', 'before 1900 once in UTC'),
  (14, '"1899-12-31T23:30:00-01:00"', 'true', 'from 1900 once in UTC'),
  (15, '"2900-12-31T23:30:00-01:00"', 'false', 'past 2900 once in UTC'),
  (16, '"2027-01-04T09:30:60Z"', 'false', 'second 60'),
  (17, '"2027-01-04T09:30:60.5Z"', 'false', 'a fraction past second 60'),
  (18, '"2027-01-04T24:00:00Z"', 'false', 'hour 24'),
  (19, '"2027-01-04T23:59:59.999999Z"', 'true', 'the last microsecond of a day')
) as stamp(position, value, expected, label)
order by stamp.position;
select is(
  (select provolatile from pg_proc where oid = 'crm_private.is_aut0_app_timestamp(jsonb)'::regprocedure), 'i',
  'the timestamp check is immutable'
);
select is(
  has_function_privilege(role, 'crm_private.is_aut0_app_timestamp(jsonb)', 'execute'), false, role || ' cannot run the timestamp check'
)
from unnest(array['anon', 'authenticated', 'service_role']) as role;

insert into public.fixture_runs (run_id) values ('synthetic-progress'), ('synthetic-progress-writes');
insert into public.companies (id, name, logo, fixture_run_id)
select id, 'Synthetic Practice ' || id, '{}', 'synthetic-progress' from generate_series(-2, -1) as id;
insert into public.deals (id, name, company_id, stage, fixture_run_id)
values (-1, 'Synthetic Deal', -1, 'initial', 'synthetic-progress');
insert into public.contacts (id, first_name, last_name, avatar, company_id, fixture_run_id)
select id, 'Synthetic', 'Person ' || id, '{}', -1, 'synthetic-progress' from generate_series(-13, -11) as id;
insert into public.crm_customers (id, company_id, name, app_org_id, app_linked_at, fixture_run_id) overriding system value
values
  (-1, -1, 'Synthetic Practice -1', 'org-synthetic-created', '2027-01-02', 'synthetic-progress'),
  (-2, -2, 'Synthetic Practice -2', null, null, 'synthetic-progress');
insert into public.crm_customer_setups (id, deal_id, company_id, customer_id, status, fixture_run_id) overriding system value
values (-1, -1, -1, -1, 'open', 'synthetic-progress');
insert into public.crm_customer_setup_requests (
  id, setup_id, customer_id, kind, contact_id, attempt, request_id, state, settled_at, failure_code, app_org_id, org_status,
  fixture_run_id
) overriding system value
values
  (-1, -1, -1, 'link_customer', null, 1, pg_temp.request_id(101), 'succeeded', '2027-01-02', null, 'org-synthetic-created', 'created',
    'synthetic-progress'),
  (-2, -1, -1, 'invite', -11, 1, pg_temp.request_id(102), 'succeeded', '2027-01-02', null, null, null, 'synthetic-progress'),
  (-3, -1, -1, 'invite', -12, 1, pg_temp.request_id(103), 'pending', null, null, null, null, 'synthetic-progress'),
  (-4, -1, -1, 'invite', -13, 1, pg_temp.request_id(104), 'failed', '2027-01-02', 'recipient_unavailable', null, null,
    'synthetic-progress');

select is(
  (select jsonb_agg(app_progress_seq) from public.crm_customers where fixture_run_id = 'synthetic-progress'), '[0, 0]',
  'a customer starts with no progress'
);
select is(
  pg_temp.attempt(format(
    'update public.crm_customers set app_progress_seq = %s where id = %s returning app_progress_seq', sequence, customer_id
  )),
  expected, label
)
from (values
  (1, -1, -1, '23514 crm_customers_app_progress_seq_check', 'a linked customer has no negative progress'),
  (2, -2, 1, '23514 crm_customers_app_progress_link_check', 'an unlinked customer has no progress'),
  (3, -1, 3, '3', 'a linked customer records its progress')
) as progress(position, customer_id, sequence, expected, label)
order by position;
select is(
  pg_temp.attempt('update public.crm_customers set app_org_id = null, app_linked_at = null where id = -1'),
  '23514 crm_customers_app_progress_link_check', 'a customer with progress keeps its link'
);

select is(
  pg_temp.attempt(format(
    'update public.crm_customer_setup_requests set %I = ''2027-01-04T09:30:00Z'' where id = %s returning ''saved''', milestone, request
  )),
  expected, format('%s of %s', milestone, label)
)
from (values
  (-1, '23514 crm_customer_setup_requests_progress_check', 'a link is refused'),
  (-2, 'saved', 'a sent invite is saved'),
  (-3, '23514 crm_customer_setup_requests_progress_check', 'a pending invite is refused'),
  (-4, '23514 crm_customer_setup_requests_progress_check', 'a failed invite is refused')
) as target(request, expected, label),
  unnest(array['accepted_at', 'onboarded_at', 'first_used_at']) as milestone
order by request desc, milestone;
select col_type_is(
  'public', 'crm_customer_setups', 'accepted_at', 'timestamp with time zone', 'a setup records when it was accepted'
);

grant execute on function pg_temp.attempt(text) to service_role;
set local role service_role;
select is(
  pg_temp.attempt(format('select public.record_aut0_app_response(%L)', response)), '22023 crm_aut0_app_request_unknown', label
)
from (values
  (1, :'aut0_app_v1_progress_accepted'::jsonb, 'a progress answer settles no request'),
  (2, :'aut0_app_v1_progress_accepted'::jsonb || '{"request_id": "10000000-0000-4000-8000-000000000103"}',
    'a progress answer does not settle the invite whose id it carries')
) as answer(position, response, label)
order by position;
reset role;

select results_eq(
  $$select pg_temp.script('synthetic-progress', mode, response, operation)
    from (values
      (1, 'link', 'link_customer', 'immediate'), (2, 'invite', 'invite', 'immediate'),
      (3, 'accepted', 'progress', 'immediate'), (4, 'onboarded', 'progress', 'delayed')
    ) as script(position, name, operation, mode)
    join example using (name) order by position$$,
  $$select 'scripted' from generate_series(1, 4)$$,
  'progress can be scripted beside a link and an invite'
);
select is(
  pg_temp.script('synthetic-progress', 'immediate', response), '23514 aut0_app_simulator_response_operation_check',
  'a link answer cannot be scripted for progress'
)
from example where name = 'link';
select is(
  pg_temp.script('synthetic-progress', 'immediate', response || '{"sequence": 0}'), '23514 aut0_app_simulator_response_check',
  'malformed progress cannot be scripted'
)
from example where name = 'accepted';

select is(
  pg_temp.call('synthetic-progress', 1), pg_temp.answer(response, 1), 'the first progress call gets the oldest script under its own id'
)
from example where name = 'accepted';
select is(pg_temp.call('synthetic-progress', 2), 'null', 'the next progress call gets the delayed script');
select is(
  pg_temp.call('synthetic-progress', 1), pg_temp.answer(response, 1), 'a resent progress call gets its original answer'
)
from example where name = 'accepted';
select is(
  pg_temp.scripts('synthetic-progress'),
  jsonb_build_array(
    '["link_customer", null, 0]'::jsonb, '["invite", null, 0]'::jsonb,
    jsonb_build_array('progress', pg_temp.request_id(1), 2), jsonb_build_array('progress', pg_temp.request_id(2), 1)
  ),
  'progress calls use their scripts in order and leave the link and invite scripts unused'
);
select is(
  pg_temp.call('synthetic-progress', 1, 'invite'), '22023 crm_aut0_app_request_conflict', 'an invite cannot reuse a progress request id'
);
select is(
  pg_temp.call('synthetic-progress', 3), '22023 crm_customer_setup_transport_unavailable', 'a run out of progress scripts has no transport'
);
select is(
  pg_temp.call(null, 3), '22023 crm_customer_setup_transport_unavailable', 'progress of an unmarked record has no transport'
);
select results_eq(
  $$select pg_temp.script('synthetic-progress-writes', 'immediate', response, operation)
    from (values (1, 'link', 'link_customer'), (2, 'invite', 'invite')) as script(position, name, operation)
    join example using (name) order by position$$,
  $$select 'scripted' from generate_series(1, 2)$$,
  'a run can script only writes'
);
select is(
  pg_temp.call('synthetic-progress-writes', 3), '22023 crm_customer_setup_transport_unavailable',
  'progress never takes a write script'
);
select is(
  pg_temp.scripts('synthetic-progress-writes'), '[["link_customer", null, 0], ["invite", null, 0]]',
  'a refused progress call leaves the write scripts unused'
);

select * from finish();
rollback;

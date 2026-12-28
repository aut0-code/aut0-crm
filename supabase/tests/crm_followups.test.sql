begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(59);

create function pg_temp.run_as(p_role text, p_uid uuid, p_sql text, p_claims jsonb default '{}')
returns jsonb
language plpgsql
as $$
declare
  v_result jsonb;
  v_hint text;
begin
  perform set_config('request.jwt.claims', (jsonb_build_object('sub', p_uid, 'role', p_role) || p_claims)::text, true);
  execute format('set local role %I', p_role);
  execute p_sql into v_result;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return v_result;
exception when others then
  get stacked diagnostics v_hint = pg_exception_hint;
  return jsonb_strip_nulls(jsonb_build_object('error', sqlstate, 'hint', substring(v_hint from '^crm_[a-z_]+$')));
end;
$$;

create function pg_temp.member(p_name text)
returns uuid
language sql
as $$
  select ('00000000-0000-4000-8000-0000000002' || case p_name
    when 'admin' then '10' when 'ann' then '11' when 'ben' then '12'
    when 'disabled' then '13' when 'fixture' then '14' when 'stranger' then '19'
  end)::uuid;
$$;

create function pg_temp.sales_id(p_name text)
returns bigint
language sql
as $$ select id from public.sales where user_id = pg_temp.member(p_name); $$;

create function pg_temp.command_sql(p_request_key text, p_operation text, p_payload jsonb)
returns text
language sql
as $$
  select format(
    'select to_jsonb(command) from public.execute_crm_command(%L, %L, %L) as command',
    p_request_key, p_operation, p_payload
  );
$$;

create function pg_temp.follow_up(p_overrides jsonb default '{}')
returns jsonb
language sql
as $$
  select '{"contact_id": 210000001, "text": "Call back", "due_date": "2027-01-05T09:00:00Z"}'::jsonb || p_overrides;
$$;

create function pg_temp.schedule_as(p_name text, p_request_key text, p_overrides jsonb default '{}')
returns jsonb
language sql
as $$
  select pg_temp.run_as(
    'authenticated', pg_temp.member(p_name),
    pg_temp.command_sql(p_request_key, 'create_task', pg_temp.follow_up(p_overrides))
  );
$$;

create function pg_temp.crm_state()
returns jsonb
language sql
volatile
as $$
  select jsonb_build_object(
    'tasks', (select jsonb_agg(to_jsonb(task) order by id) from public.tasks as task),
    'audit_events', (select count(*) from public.crm_audit_events),
    'request_keys', (select count(*) from public.crm_request_keys)
  );
$$;

insert into public.fixture_runs (run_id) values ('followup-test');
insert into auth.users (id, email, is_sso_user)
select pg_temp.member(name), name || '@example.invalid', true
from unnest(array['admin', 'ann', 'ben', 'disabled', 'fixture']) as name;
update public.sales set fixture_run_id = 'followup-test' where user_id = pg_temp.member('fixture');
update public.sales set disabled = true where user_id = pg_temp.member('disabled');

insert into public.companies (id, name, logo, fixture_run_id) values
  (210000001, 'Test Practice', '{}', null),
  (210000009, 'Test Fixture Practice', '{}', 'followup-test');
insert into public.contacts (id, first_name, last_name, fixture_run_id) values
  (210000001, 'Test', 'Provider', null),
  (210000009, 'Test', 'Fixture Provider', 'followup-test');
insert into public.deals (id, name, stage, company_id, contact_ids, fixture_run_id) values
  (210000001, 'Test Agreement', 'initial', 210000001, '{210000001}', null),
  (210000009, 'Test Fixture Agreement', 'initial', 210000009, '{210000009}', 'followup-test');

create temporary table steps (position integer, step text, command text, actor text, claims jsonb, result jsonb);

insert into steps
select 1, 'schedule', command, 'ann', '{}', pg_temp.run_as('authenticated', pg_temp.member('ann'), command)
from pg_temp.command_sql('followup-1', 'create_task', pg_temp.follow_up(jsonb_build_object(
  'deal_id', 210000001, 'sales_id', pg_temp.sales_id('ben'), 'due_date', '2027-01-05T09:00:00-05:00'
))) as command;

create temporary table follow_up as
select task.* from public.tasks as task, steps
where task.id = (steps.result ->> 'result_entity_id')::bigint;

select results_eq(
  'select contact_id, deal_id, sales_id, due_date, done_date from follow_up',
  $$ values (210000001::bigint, 210000001::bigint, pg_temp.sales_id('ben'), '2027-01-05T14:00:00Z'::timestamptz, null::timestamptz) $$,
  'a member schedules a follow-up with a contact, an opportunity, an owner and a due instant'
);

insert into steps
select position, step, command, actor, claims,
  pg_temp.run_as('authenticated', pg_temp.member(actor), command, claims)
from follow_up
cross join lateral (values
  (2, 'reschedule', 'reschedule_task', '{"due_date": "2027-01-07T09:00:00Z"}'::jsonb, 'ann', '{"app_metadata": {"actor_type": "agent"}}'::jsonb),
  (3, 'reschedule again', 'reschedule_task', '{"due_date": "2027-01-08T09:00:00Z"}', 'ben', '{}')
) as changes(position, step, operation, input, actor, claims)
cross join lateral pg_temp.command_sql('followup-' || position, operation, jsonb_build_object('task_id', id) || input) as command
order by position;

select results_eq(
  'select id, due_date, done_date, sales_id, deal_id from public.tasks where contact_id = 210000001',
  $$ select id, '2027-01-08T09:00:00Z'::timestamptz, null::timestamptz, sales_id, deal_id from follow_up $$,
  'rescheduling moves the due instant of the same task and keeps its owner'
);

select is(
  pg_temp.run_as('authenticated', pg_temp.member(actor), command, claims),
  result || '{"replayed": true}',
  format('repeating "%s" returns its first result', step)
)
from steps
order by position;

select results_eq(
  'select due_date from public.tasks where contact_id = 210000001',
  $$ values ('2027-01-08T09:00:00Z'::timestamptz) $$,
  'a late repeat of an earlier reschedule does not move the follow-up back'
);

insert into steps
select 4, 'complete', command, 'ben', '{}', pg_temp.run_as('authenticated', pg_temp.member('ben'), command)
from follow_up
cross join lateral pg_temp.command_sql('followup-4', 'complete_task', jsonb_build_object('task_id', id)) as command;

create temporary table completed as select * from public.tasks where contact_id = 210000001;

select results_eq(
  'select id, done_date from completed', 'select id, now() from follow_up',
  'completing the follow-up stamps the same task'
);

select is(
  pg_temp.run_as('authenticated', pg_temp.member(actor), command, claims), result || '{"replayed": true}',
  format('repeating "%s" after completion returns its first result', step)
)
from steps
order by position;

select results_eq(
  'select * from public.tasks where contact_id = 210000001', 'select * from completed',
  'after every repeat there is still one task, unchanged'
);

select results_eq(
  $$
    select reason, operation, changed_fields, actor_type, actor_sales_id
    from public.crm_audit_events
    where entity_type = 'tasks' and entity_id = (select id from follow_up)
    order by id
  $$,
  $$
    values
      ('followup_scheduled', 'insert', '{}'::text[], 'human', pg_temp.sales_id('ann')),
      ('followup_rescheduled', 'update', '{due_date}', 'agent', pg_temp.sales_id('ann')),
      ('followup_rescheduled', 'update', '{due_date}', 'human', pg_temp.sales_id('ben')),
      ('followup_completed', 'update', '{done_date}', 'human', pg_temp.sales_id('ben'))
  $$,
  'the audit history names who scheduled, rescheduled and completed the follow-up'
);

create temporary table default_follow_up as select pg_temp.schedule_as('ann', 'followup-default') as result;
select results_eq(
  $$ select deal_id, sales_id from public.tasks, default_follow_up where id = (result ->> 'result_entity_id')::bigint $$,
  $$ values (null::bigint, pg_temp.sales_id('ann')) $$,
  'the opportunity is optional and the owner defaults to the member who schedules'
);

set local crm.audit_actor_type = 'agent';
set local crm.audit_actor_id = 'assistant';
create temporary table service_follow_up as
select pg_temp.run_as('service_role', pg_temp.member('ann'), pg_temp.command_sql(
  'followup-service', 'create_task', pg_temp.follow_up(jsonb_build_object('sales_id', pg_temp.sales_id('ben')))
)) as result;
select is(
  pg_temp.run_as('service_role', pg_temp.member('ann'), pg_temp.command_sql(
    'followup-unowned', 'create_task', pg_temp.follow_up()
  )),
  '{"error": "22023", "hint": "crm_followup_owner_invalid"}',
  'a service must name the owner of a follow-up'
);
reset crm.audit_actor_type;
reset crm.audit_actor_id;

select is(
  pg_temp.run_as('authenticated', pg_temp.member('ben'), format(
    'select to_jsonb(sales_id) from public.tasks where id = %s', result ->> 'result_entity_id'
  )),
  to_jsonb(pg_temp.sales_id('ben')),
  'a follow-up scheduled by a service agent is in the list its owner reads'
)
from service_follow_up;

create temporary table before_refusals as select pg_temp.crm_state() as state;

select is(
  pg_temp.schedule_as('ann', 'followup-refused', overrides), expected, format('refused: %s', label)
)
from (values
  ('a disabled owner', jsonb_build_object('sales_id', pg_temp.sales_id('disabled')), '{"error": "22023", "hint": "crm_followup_owner_invalid"}'::jsonb),
  ('a missing owner', '{"sales_id": 219999999}', '{"error": "23503"}'),
  ('an owner in a fixture run', jsonb_build_object('sales_id', pg_temp.sales_id('fixture')), '{"error": "42501"}'),
  ('a missing opportunity', '{"deal_id": 219999999}', '{"error": "23503"}'),
  ('a missing contact', '{"contact_id": 219999999}', '{"error": "23503"}'),
  ('a due time without an offset', '{"due_date": "2027-01-05T09:00:00"}', '{"error": "22023"}'),
  ('a due date without a time', '{"due_date": "2027-01-05"}', '{"error": "22023"}'),
  ('an impossible due date', '{"due_date": "2027-02-30T09:00:00Z"}', '{"error": "22023"}'),
  ('no due date', '{"due_date": null}', '{"error": "22023"}'),
  ('a forged completion', '{"done_date": "2027-01-05T09:00:00Z"}', '{"error": "22023"}')
) as refused(label, overrides, expected);

select is(
  pg_temp.run_as('authenticated', pg_temp.member(actor), pg_temp.command_sql(
    'followup-refused', operation, jsonb_build_object('task_id', coalesce(task_id, follow_up.id)) || input
  )),
  expected,
  format('refused: %s', label)
)
from follow_up
cross join (values
  ('rescheduling a completed follow-up', 'ann', 'reschedule_task', null::bigint, '{"due_date": "2027-02-01T09:00:00Z"}'::jsonb, '{"error": "22023", "hint": "crm_followup_not_open"}'::jsonb),
  ('completing a follow-up twice', 'ann', 'complete_task', null, '{}', '{"error": "22023", "hint": "crm_followup_not_open"}'),
  ('completing a missing follow-up', 'ann', 'complete_task', 219999999, '{}', '{"error": "22023", "hint": "crm_followup_not_open"}'),
  ('rescheduling without a due date', 'ann', 'reschedule_task', null, '{}', '{"error": "22023"}'),
  ('rescheduling to a time without an offset', 'ann', 'reschedule_task', null, '{"due_date": "2027-02-01T09:00:00"}', '{"error": "22023"}'),
  ('choosing the completion time', 'ann', 'complete_task', null, '{"done_date": "2027-02-01T09:00:00Z"}', '{"error": "22023"}'),
  ('a disabled member', 'disabled', 'complete_task', null, '{}', '{"error": "42501"}'),
  ('a signed-in stranger', 'stranger', 'complete_task', null, '{}', '{"error": "42501"}')
) as refused(label, actor, operation, task_id, input, expected);

select is(
  pg_temp.run_as('authenticated', pg_temp.member('fixture'), pg_temp.command_sql(
    'followup-refused', 'complete_task', jsonb_build_object('task_id', result -> 'result_entity_id')
  )),
  '{"error": "22023", "hint": "crm_followup_not_open"}',
  'a fixture member cannot complete a sales follow-up'
)
from service_follow_up;

select is(
  pg_temp.run_as('anon', null, pg_temp.command_sql('followup-refused', 'create_task', pg_temp.follow_up())),
  '{"error": "42501"}', 'an anonymous visitor cannot schedule a follow-up'
);

select is(
  pg_temp.run_as('authenticated', pg_temp.member(actor), format(
    'insert into public.tasks (contact_id, deal_id, text) values (%s, %s, ''Direct'') returning to_jsonb(id)', contact_id, deal_id
  )),
  '{"error": "42501"}', format('a direct write cannot link %s', label)
)
from (values
  ('a sales follow-up to a fixture opportunity', 'ann', 210000001, 210000009),
  ('a fixture follow-up to a sales opportunity', 'fixture', 210000009, 210000001)
) as crossed(label, actor, contact_id, deal_id);

select is(
  pg_temp.crm_state(), state, 'refused commands change no task, audit event or request key'
)
from before_refusals;

delete from public.deals where id = 210000001;
select results_eq(
  'select id, deal_id from public.tasks where id = (select id from follow_up)',
  'select id, null::bigint from follow_up',
  'deleting the opportunity keeps the follow-up'
);

delete from public.tasks where contact_id in (210000001, 210000009);
insert into public.tasks (id, contact_id, text, due_date, done_date, sales_id, fixture_run_id)
select id, contact_id, 'Boundary', due_date::timestamptz, null, pg_temp.sales_id(owner), fixture_run_id
from (values
  (210000001, 210000001, '2026-03-09T03:59:59Z', 'ann', null),
  (210000002, 210000001, '2026-03-09T04:00:00Z', 'ann', null),
  (210000003, 210000001, '2026-03-09T14:59:59Z', 'ben', null),
  (210000004, 210000001, '2026-03-09T15:00:00Z', 'ben', null),
  (210000005, 210000001, null, 'ann', null),
  (210000009, 210000009, '2026-03-09T03:59:59Z', 'fixture', 'followup-test')
) as task(id, contact_id, due_date, owner, fixture_run_id);

create function pg_temp.overdue_as(p_role text, p_uid uuid, p_time_zone text, p_now timestamptz)
returns jsonb
language sql
as $$
  select pg_temp.run_as(p_role, p_uid, format(
    'select jsonb_agg(id - 210000000 order by id) from public.overdue_tasks(%L, %L) where id between 210000001 and 210000009', p_time_zone, p_now
  ));
$$;

select is(
  pg_temp.overdue_as('authenticated', pg_temp.member('ann'), time_zone, instant), expected, label
)
from (values
  ('at 23:30 on March 9 in New York, only tasks due before March 9 there are overdue',
    'America/New_York', '2026-03-10T03:30:00Z'::timestamptz, '[1]'::jsonb),
  ('at that instant it is March 10 in Tokyo, where tasks due on March 9 are overdue',
    'Asia/Tokyo', '2026-03-10T03:30:00Z', '[1, 2, 3]'),
  ('one second before midnight in New York, tasks due that day are not overdue',
    'America/New_York', '2026-03-10T03:59:59Z', '[1]'),
  ('at midnight in New York, every task due the day before becomes overdue',
    'America/New_York', '2026-03-10T04:00:00Z', '[1, 2, 3, 4]'),
  ('one second before midnight in Tokyo, tasks due that day are not overdue',
    'Asia/Tokyo', '2026-03-09T14:59:59Z', null),
  ('at midnight in Tokyo, every task due the day before becomes overdue',
    'Asia/Tokyo', '2026-03-09T15:00:00Z', '[1, 2, 3]')
) as boundary(label, time_zone, instant, expected);

insert into public.tasks (id, contact_id, text, due_date, sales_id) values
  (210000006, 210000001, 'Clock change', '2026-03-08T04:59:59Z', pg_temp.sales_id('ann')),
  (210000007, 210000001, 'Clock change', '2026-03-08T05:00:00Z', pg_temp.sales_id('ann'));
select is(
  pg_temp.overdue_as('authenticated', pg_temp.member('ann'), 'America/New_York', '2026-03-08T12:00:00Z'), '[6]',
  'on the day New York clocks change, the day still starts at local midnight'
);
delete from public.tasks where id in (210000006, 210000007);

select is(
  pg_temp.run_as('authenticated', pg_temp.member('ben'), pg_temp.command_sql('followup-overdue', 'complete_task', '{"task_id": 210000001}')) -> 'replayed',
  'false', 'an overdue follow-up is completed'
);
select is(
  pg_temp.overdue_as('authenticated', pg_temp.member('ann'), time_zone, '2026-03-10T03:30:00Z'), expected,
  format('the completed follow-up leaves the overdue set in %s', time_zone)
)
from (values ('America/New_York', null::jsonb), ('Asia/Tokyo', '[2, 3]')) as zone(time_zone, expected);
select results_eq(
  $$
    select reason, changed_fields, count(*) over (partition by history_id)
    from public.crm_audit_events where entity_type = 'tasks' and entity_id = 210000001 order by id
  $$,
  $$ values ('record_created', '{}'::text[], 2::bigint), ('followup_completed', '{done_date}', 2) $$,
  'the completed follow-up keeps its whole audit history'
);

select is(
  pg_temp.overdue_as(role_name, pg_temp.member(actor), 'Asia/Tokyo', '2026-03-10T03:30:00Z'), expected, label
)
from (values
  ('a fixture member reads only the overdue tasks of their run', 'authenticated', 'fixture', '[9]'::jsonb),
  ('a disabled member reads no overdue task', 'authenticated', 'disabled', null),
  ('an anonymous visitor cannot read overdue tasks', 'anon', null, '{"error": "42501"}')
) as reader(label, role_name, actor, expected);

select is(
  pg_temp.overdue_as('authenticated', pg_temp.member('ann'), time_zone, '2026-03-10T03:30:00Z') ->> 'error', '22023',
  format('refused time zone: %s', coalesce(time_zone, 'null'))
)
from unnest(array[null, '', '-05:00', 'EST5', 'Mars/Base']) as time_zone;

select * from finish();

rollback;

begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(73);

create function pg_temp.run_as(p_role text, p_uid uuid, p_sql text)
returns jsonb
language plpgsql
as $$
declare
  v_result jsonb;
  v_hint text;
  v_detail text;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_uid, 'role', p_role)::text, true);
  execute format('set local role %I', p_role);
  execute p_sql into v_result;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return v_result;
exception when others then
  get stacked diagnostics v_hint = pg_exception_hint, v_detail = pg_exception_detail;
  return jsonb_strip_nulls(jsonb_build_object(
    'error', sqlstate,
    'hint', substring(v_hint from '^crm_[a-z_]+$'),
    'names_patient', case when concat_ws(' ', sqlerrm, v_detail, v_hint) ~ 'Jane Roe' then true end
  ));
end;
$$;

create function pg_temp.member(p_name text)
returns uuid
language sql
as $$
  select ('00000000-0000-4000-8000-0000000003' || case p_name
    when 'ann' then '11' when 'ben' then '12' when 'disabled' then '13' when 'fixture' then '14'
  end)::uuid;
$$;

create function pg_temp.sales_id(p_name text)
returns bigint
language sql
as $$ select id from public.sales where user_id = pg_temp.member(p_name); $$;

create function pg_temp.activity(p_overrides jsonb default '{}')
returns jsonb
language sql
as $$
  select jsonb_build_object(
    'contact_id', 220000001, 'channel', 'call', 'direction', 'outbound',
    'occurred_at', now() - interval '1 hour', 'summary', 'Confirmed the meeting'
  ) || p_overrides;
$$;

create function pg_temp.follow_up(p_overrides jsonb default '{}')
returns jsonb
language sql
as $$ select jsonb_build_object('text', 'Send the agreement', 'due_date', now() + interval '3 days') || p_overrides; $$;

create function pg_temp.log_sql(p_request_key text, p_activity jsonb, p_follow_up jsonb default null)
returns text
language sql
as $$
  select format(
    'select to_jsonb(logged) from public.log_contact_activity(%L, %L, %L) as logged',
    p_request_key, p_activity, p_follow_up
  );
$$;

create function pg_temp.log_as(p_name text, p_request_key text, p_activity jsonb, p_follow_up jsonb default null)
returns jsonb
language sql
as $$
  select pg_temp.run_as('authenticated', pg_temp.member(p_name), pg_temp.log_sql(p_request_key, p_activity, p_follow_up));
$$;

create function pg_temp.stored(p_contact_id bigint)
returns jsonb
language sql
volatile
as $$
  select jsonb_build_object(
    'events', (select count(*) from public.crm_activity_events where contact_id = p_contact_id),
    'tasks', (select count(*) from public.tasks where contact_id = p_contact_id),
    'last_seen', (select last_seen from public.contacts where id = p_contact_id)
  );
$$;

insert into public.fixture_runs (run_id) values ('contact-activity-test');
insert into auth.users (id, email, is_sso_user)
select pg_temp.member(name), name || '@example.invalid', true
from unnest(array['ann', 'ben', 'disabled', 'fixture']) as name;
update public.sales set fixture_run_id = 'contact-activity-test' where user_id = pg_temp.member('fixture');
update public.sales set disabled = true where user_id = pg_temp.member('disabled');

insert into public.companies (id, name, logo) values (220000001, 'Test Practice', '{}');
insert into public.contacts (id, first_name, last_name, company_id, fixture_run_id) values
  (220000001, 'Test', 'Provider', 220000001, null),
  (220000002, 'Test', 'Refused Provider', null, null),
  (220000003, 'Test', 'Repeated Provider', null, null),
  (220000009, 'Test', 'Fixture Provider', null, 'contact-activity-test');
insert into public.deals (id, name, stage, contact_ids, fixture_run_id) values
  (220000001, 'Test Agreement', 'initial', '{220000001}', null),
  (220000009, 'Test Fixture Agreement', 'initial', '{220000009}', 'contact-activity-test');

select is(
  pg_temp.log_as('ann', 'call-1', pg_temp.activity('{"outcome": "spoke", "deal_id": 220000001}')) - 'event_id',
  '{"task_id": null, "replayed": false}',
  'a member logs an outbound call without a follow-up'
);

select results_eq(
  $$
    select source, channel, direction, outcome, summary, deal_id, actor_type, actor_sales_id, occurred_at
    from public.crm_activity_events where contact_id = 220000001
  $$,
  $$
    values (
      'manual', 'call', 'outbound', 'spoke', 'Confirmed the meeting', 220000001::bigint,
      'human', pg_temp.sales_id('ann'), now() - interval '1 hour'
    )
  $$,
  'the call is stored once with its outcome, attributed to the member who logged it'
);

select is(
  pg_temp.run_as('authenticated', pg_temp.member('ben'), $$
    select jsonb_agg(array[entry_kind, direction, outcome]) from public.contact_timeline
    where contact_id = 220000001 and event_id is not null
  $$),
  '[["call", "outbound", "spoke"]]',
  'the contact timeline returns the call with its outcome'
);

select is(
  pg_temp.run_as('authenticated', pg_temp.member('ben'), $$
    select jsonb_object_agg(entry_kind, outcome) from public.company_timeline where company_id = 220000001
  $$),
  '{"call": "spoke", "company_added": null}',
  'the company timeline returns the outcome of the call, and none for the other entries'
);

select is(
  (select last_seen from public.contacts where id = 220000001), now() - interval '1 hour',
  'the call sets an empty last_seen'
);

select is(
  pg_temp.log_as('ann', 'call-2', pg_temp.activity(jsonb_build_object('occurred_at', now() - interval '2 hours'))) -> 'replayed',
  'false',
  'a call two hours ago is accepted'
);

select is(
  (select last_seen from public.contacts where id = 220000001), now() - interval '1 hour',
  'an earlier call does not move last_seen back'
);

select is(
  pg_temp.log_as('ann', 'call-3', pg_temp.activity(jsonb_build_object('occurred_at', now() + interval '4 minutes'))) -> 'replayed',
  'false',
  'a call four minutes ahead is accepted'
);

select is(
  (select last_seen from public.contacts where id = 220000001), now() + interval '4 minutes',
  'a later call moves last_seen forward'
);

select is(
  pg_temp.log_as('ann', 'call-4', pg_temp.activity('{"summary": "Patient intake walkthrough moved to 01/12/2027"}')) -> 'replayed',
  'false',
  'a summary with a scheduling date is accepted'
);

select is(
  pg_temp.log_as('ann', 'call-5', pg_temp.activity('{"summary": "Demo at 2 PT Tue, January 12, 2027"}')) -> 'replayed',
  'false',
  'a summary with a Pacific time and a short weekday is accepted'
);

select is(
  pg_temp.log_as('ann', 'call-6', pg_temp.activity('{"summary": "Patient collections\u00a0demo (01/12/2027)"}')) -> 'replayed',
  'false',
  'a summary with a nonbreaking space and a scheduling date is accepted'
);

select is(
  pg_temp.log_as('ann', 'call-7', pg_temp.activity('{"summary": "Demo at 2 PT Tue afternoon (01/12/2027)"}')) -> 'replayed',
  'false',
  'a summary with a short weekday and a time of day before the date is accepted'
);

select is(
  pg_temp.log_as('ann', 'call-8', pg_temp.activity('{"summary": "Demo at 2 PT Tue after lunch (01/12/2027)"}')) -> 'replayed',
  'false',
  'a summary with a short weekday and a mealtime before the date is accepted'
);

select is(
  pg_temp.log_as('ann', 'call-9', pg_temp.activity('{"summary": "Demo at 12 PT Tue noon (01/12/2027)"}')) -> 'replayed',
  'false',
  'a summary with a short weekday and noon before the date is accepted'
);

select is(
  pg_temp.log_as('ann', 'call-10', pg_temp.activity('{"summary": "Demo at 2 PT Tuesday after lunch via Teams (01/12/2027)"}')) -> 'replayed',
  'false',
  'a summary with a full weekday and a meeting app before the date is accepted'
);

create temporary table fixture_text as
select pg_temp.log_as(
  'fixture', 'text-1',
  pg_temp.activity('{"contact_id": 220000009, "channel": "text", "deal_id": 220000009}'),
  pg_temp.follow_up()
) as result;

select results_eq(
  $$
    select id, channel, fixture_run_id from public.crm_activity_events where contact_id = 220000009
  $$,
  $$ select (result ->> 'event_id')::bigint, 'text', 'contact-activity-test' from fixture_text $$,
  'a text with a follow-up stores one event in the fixture run of the caller'
);

select results_eq(
  $$
    select id, text, due_date, deal_id, sales_id, fixture_run_id from public.tasks where contact_id = 220000009
  $$,
  $$
    select
      (result ->> 'task_id')::bigint, 'Send the agreement', now() + interval '3 days', 220000009::bigint,
      pg_temp.sales_id('fixture'), 'contact-activity-test'
    from fixture_text
  $$,
  'the same text stores one follow-up, due in three days and owned by the caller'
);

create temporary table before_refusals as
select id, pg_temp.stored(id) as state from public.contacts where id between 220000001 and 220000009;
create temporary table keys_before_refusals as select count(*) as total from public.crm_request_keys;

select is(
  pg_temp.log_as('ann', 'refused', pg_temp.activity('{"contact_id": 220000002}' || overrides), follow_up),
  jsonb_build_object('error', code, 'hint', hint),
  format('refused: %s', label)
)
from (values
  ('a follow-up with a disabled owner', '{}'::jsonb, pg_temp.follow_up(jsonb_build_object('sales_id', pg_temp.sales_id('disabled'))), '22023', 'crm_followup_owner_invalid'),
  ('a follow-up with patient details', '{}', pg_temp.follow_up('{"text": "Patient name Jane Roe, DOB 01/02/1980"}'), '22023', 'crm_activity_sensitive'),
  ('a summary with patient details', '{"summary": "Called about patient name Jane Roe, DOB 01/02/1980"}', null, '22023', 'crm_activity_sensitive'),
  ('a summary with an unlabeled patient name and birth date', '{"summary": "Patient Jane Roe, born 01/02/1980"}', null, '22023', 'crm_activity_sensitive'),
  ('a summary with a patient name and a bare birth date', '{"summary": "Patient Jane Roe (01/02/2001)"}', null, '22023', 'crm_activity_sensitive'),
  ('a summary with a patient name and a 2025 birth date', '{"summary": "Patient Jane Roe (01/02/2025)"}', null, '22023', 'crm_activity_sensitive'),
  ('a summary with a patient name and a 2026 birth date', '{"summary": "Patient Jane Roe (01/02/2026)"}', null, '22023', 'crm_activity_sensitive'),
  ('a summary with a patient named Weeks and a birth date', '{"summary": "Patient Jane Weeks (01/02/2026)"}', null, '22023', 'crm_activity_sensitive'),
  ('a summary with a patient named Billings and a birth date', '{"summary": "Patient Jane Billings (01/02/2026)"}', null, '22023', 'crm_activity_sensitive'),
  ('a summary with a patient named Billing and a birth date', '{"summary": "Patient Jane Billing (01/02/2026)"}', null, '22023', 'crm_activity_sensitive'),
  ('a summary with a patient name after a nonbreaking space and a birth date', '{"summary": "Patient\u00a0Jane Weeks (01/02/2026)"}', null, '22023', 'crm_activity_sensitive'),
  ('a summary with a punctuated birth date label', '{"summary": "Patient Jane Roe D.O.B. 01/02/2001"}', null, '22023', 'crm_activity_sensitive'),
  ('a summary with a short weekday and a meeting app before the date', '{"summary": "Demo at 2 PT Tue after lunch via Teams (01/12/2027)"}', null, '22023', 'crm_activity_sensitive'),
  ('a summary with patient details and a follow-up', '{"summary": "Called about patient name Jane Roe, DOB 01/02/1980"}', pg_temp.follow_up(), '22023', 'crm_activity_sensitive'),
  ('a text with a call outcome', '{"channel": "text", "outcome": "spoke"}', null, '22023', 'crm_activity_outcome_invalid'),
  ('a call with a meeting outcome', '{"outcome": "went_well"}', null, '22023', 'crm_activity_outcome_invalid'),
  ('a call six minutes ahead', jsonb_build_object('occurred_at', now() + interval '6 minutes'), null, '22023', 'crm_activity_future'),
  ('a blank summary', '{"summary": " "}', null, '22023', 'crm_activity_invalid'),
  ('a summary over 500 characters', jsonb_build_object('summary', repeat('a ', 251)), null, '22023', 'crm_activity_invalid'),
  ('a blank follow-up', '{}', pg_temp.follow_up('{"text": " "}'), '22023', 'crm_activity_invalid'),
  ('an email', '{"channel": "email"}', null, '22023', 'crm_activity_invalid'),
  ('an unknown direction', '{"direction": "sideways"}', null, '22023', 'crm_activity_invalid'),
  ('a time without an offset', '{"occurred_at": "2026-01-01T09:00:00"}', null, '22023', 'crm_activity_invalid'),
  ('an impossible time', '{"occurred_at": "2026-02-30T09:00:00Z"}', null, '22023', 'crm_activity_invalid'),
  ('a contact that is not a number', '{"contact_id": "220000002"}', null, '22023', 'crm_activity_invalid'),
  ('a null summary', '{"summary": null}', null, '22023', 'crm_activity_invalid'),
  ('a forged source', '{"source": "gmail"}', null, '22023', 'crm_activity_invalid'),
  ('a forged actor', '{"actor_sales_id": 1}', null, '22023', 'crm_activity_invalid'),
  ('a forged fixture run', '{"fixture_run_id": "contact-activity-test"}', null, '22023', 'crm_activity_invalid'),
  ('a follow-up without a due date', '{}', '{"text": "Call back"}', '22023', 'crm_activity_invalid'),
  ('a follow-up on another contact', '{}', pg_temp.follow_up('{"contact_id": 220000001}'), '22023', 'crm_activity_invalid'),
  ('a follow-up that is not an object', '{}', '["text", "due_date"]', '22023', 'crm_activity_invalid'),
  ('a missing contact', '{"contact_id": 229999999}', null, 'P0002', 'crm_activity_invalid'),
  ('a contact in a fixture run', '{"contact_id": 220000009}', pg_temp.follow_up(), 'P0002', 'crm_activity_invalid'),
  ('an opportunity in a fixture run', '{"deal_id": 220000009}', null, 'P0002', 'crm_activity_invalid')
) as refused(label, overrides, follow_up, code, hint);

select is(
  pg_temp.log_as('ann', 'refused', '["contact_id", "channel", "direction", "occurred_at", "summary"]'),
  '{"error": "22023", "hint": "crm_activity_invalid"}',
  'refused: an activity that is not an object'
);

select is(
  pg_temp.log_as('disabled', 'refused', pg_temp.activity()), '{"error": "42501"}',
  'refused: a disabled member'
);

select is(
  pg_temp.run_as(role, null, pg_temp.log_sql('refused', pg_temp.activity())), '{"error": "42501"}',
  format('refused: the %s role', role)
)
from unnest(array['anon', 'service_role']) as role;

select results_eq(
  'select id, pg_temp.stored(id) from before_refusals order by id',
  'select id, state from before_refusals order by id',
  'a refused follow-up (disabled owner, or sensitive text) leaves no event, and no refusal stores anything or moves last_seen'
);
select results_eq(
  'select count(*) from public.crm_request_keys', 'select total from keys_before_refusals',
  'a refused request does not use up its key'
);

create temporary table repeats as
select
  request_key, follow_up, activity,
  pg_temp.log_as('ann', request_key, activity, follow_up) as result
from (values
  ('repeat-1', null::jsonb),
  ('repeat-2', pg_temp.follow_up())
) as requests(request_key, follow_up)
cross join lateral pg_temp.activity('{"contact_id": 220000003, "occurred_at": "2026-12-01T09:00:00.000900Z"}') as activity;

select is(
  pg_temp.log_as('ann', request_key, activity || overrides, follow_up),
  result || '{"replayed": true}',
  format('repeating %s %s replays its ids', request_key, label)
)
from repeats
cross join (values
  ('unchanged', '{}'::jsonb),
  ('with the time in another offset', '{"occurred_at": "2026-12-01T04:00:00.0009-05:00"}'),
  ('with a reworded summary', '{"summary": "Confirmed the meeting again"}')
) as changes(label, overrides);

select is(
  pg_temp.stored(220000003) - 'last_seen', '{"events": 2, "tasks": 1}',
  'the same request twice stores one event and one task and replays the ids'
);

select is(
  pg_temp.log_as('ann', 'repeat-2', activity || overrides, follow_up),
  '{"error": "23505", "hint": "crm_request_key_conflict"}',
  format('refused: a repeat with %s', label)
)
from (select activity from repeats where request_key = 'repeat-2') as first
cross join (values
  ('the follow-up dropped', '{}'::jsonb, null::jsonb),
  ('another outcome', '{"outcome": "spoke"}', pg_temp.follow_up())
) as changes(label, overrides, follow_up);

select is(
  pg_temp.log_as('ben', 'repeat-1', activity) -> 'replayed', 'false',
  'the key of one member does not replay for another'
)
from repeats where request_key = 'repeat-1';

create temporary table other_records as
select
  pg_temp.run_as('authenticated', pg_temp.member('ann'), format(
    'select to_jsonb(saved) from public.execute_crm_command(%L, %L, %L) as saved',
    'taken-task', 'create_task', pg_temp.follow_up('{"contact_id": 220000002, "due_date": "2027-01-05T09:00:00+00:00"}')
  )) as task,
  pg_temp.run_as('authenticated', pg_temp.member('ann'), format(
    'select to_jsonb(logged) from public.log_crm_activity(%L) as logged',
    pg_temp.activity('{"contact_id": 220000002}') || jsonb_build_object(
      'source', 'manual', 'source_event_id', pg_temp.member('ann') || ':taken-event'
    )
  )) as event;

delete from public.crm_activity_events
where id = (select (result ->> 'event_id')::bigint from repeats where request_key = 'repeat-1');

select is(
  pg_temp.log_as('ann', request_key, pg_temp.activity(overrides), follow_up),
  '{"error": "23505", "hint": "crm_activity_conflict"}',
  format('refused: %s', label)
)
from (values
  ('a key that already saved the same follow-up alone', 'taken-task', '{"contact_id": 220000002}'::jsonb, pg_temp.follow_up('{"due_date": "2027-01-05T09:00:00Z"}')),
  ('a key whose event was written past this command', 'taken-event', '{"contact_id": 220000002}', null),
  ('a repeat whose event was deleted', 'repeat-1', '{"contact_id": 220000003, "occurred_at": "2026-12-01T09:00:00.000900Z"}', null)
) as refused(label, request_key, overrides, follow_up);

select is(
  pg_temp.stored(220000002) - 'last_seen', '{"events": 1, "tasks": 1}',
  'a conflicting request leaves only the records saved before it'
);

select * from finish();

rollback;

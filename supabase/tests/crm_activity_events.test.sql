begin;

create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
set local search_path = public, extensions;

select plan(84);

create function pg_temp.activity(p_overrides jsonb default '{}')
returns jsonb
language sql
as $$
  select jsonb_build_object(
    'source', 'manual', 'source_event_id', 'event-1', 'channel', 'call', 'direction', 'inbound',
    'occurred_at', '2026-01-02T10:00:00Z', 'summary', 'Asked for pricing', 'contact_id', -1
  ) || p_overrides;
$$;

create function pg_temp.log_sql(p_event jsonb)
returns text
language sql
as $$
  select format('select to_jsonb(logged) from public.log_crm_activity(%L) as logged', p_event);
$$;

create function pg_temp.run_as(p_role text, p_uid uuid, p_sql text, p_claims jsonb default '{}')
returns jsonb
language plpgsql
as $$
declare
  v_result jsonb;
  v_message text;
  v_detail text;
  v_hint text;
begin
  perform set_config('request.jwt.claims', (jsonb_build_object('sub', p_uid, 'role', p_role) || p_claims)::text, true);
  execute format('set local role %I', p_role);
  execute p_sql into v_result;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return v_result;
exception when others then
  get stacked diagnostics v_message = message_text, v_detail = pg_exception_detail, v_hint = pg_exception_hint;
  return jsonb_build_object('error', sqlstate, 'text', concat_ws(' ', v_message, v_detail, v_hint));
end;
$$;

create function pg_temp.log_as_member(p_overrides jsonb default '{}')
returns jsonb
language sql
as $$
  select pg_temp.run_as(
    'authenticated', '00000000-0000-4000-8000-000000000171', pg_temp.log_sql(pg_temp.activity(p_overrides))
  );
$$;

insert into public.fixture_runs (run_id) values ('activity-test');
insert into auth.users (id, email, is_sso_user) values
  ('00000000-0000-4000-8000-000000000170', 'bootstrap@example.invalid', true),
  ('00000000-0000-4000-8000-000000000171', 'member@example.invalid', true),
  ('00000000-0000-4000-8000-000000000172', 'fixture@example.invalid', true),
  ('00000000-0000-4000-8000-000000000173', 'disabled@example.invalid', true);
update public.sales set fixture_run_id = 'activity-test' where user_id = '00000000-0000-4000-8000-000000000172';
update public.sales set disabled = true where user_id = '00000000-0000-4000-8000-000000000173';

insert into public.companies (id, name, logo, fixture_run_id) values
  (-1, 'Test Practice', '{}', null),
  (-9, 'Test Fixture Practice', '{}', 'activity-test');
insert into public.contacts (id, first_name, last_name, fixture_run_id) values
  (-1, 'Test', 'Provider One', null),
  (-2, 'Test', 'Provider Two', null),
  (-9, 'Test', 'Fixture Provider', 'activity-test');
insert into public.deals (id, name, stage, company_id, contact_ids) values (-1, 'Test Agreement', 'initial', -1, '{-1}');

select is(
  pg_temp.log_as_member(event) - 'event_id', '{"replayed": false}',
  format('a member logs an %s %s', activity ->> 'direction', activity ->> 'channel')
)
from (values
  (1, '{"source_event_id": "text-1", "channel": "text", "direction": "outbound", "occurred_at": "2026-01-03T09:00:00Z", "summary": "Sent the overview"}'::jsonb),
  (2, '{"source_event_id": "call-1", "deal_id": -1}'),
  (3, '{"source": "gmail", "source_event_id": "18c0ffee", "channel": "email", "occurred_at": "2026-01-04T09:00:00+02:00", "summary": "Interested in a demo", "source_url": "https://mail.google.com/mail/u/0/#all/18c0ffee"}'),
  (4, '{"source": "google_calendar", "source_event_id": "meet_20260101T090000Z", "channel": "meeting", "direction": "outbound", "occurred_at": "2026-01-01T09:00:00Z", "summary": "Introductory meeting", "contact_id": null, "company_id": -1}'),
  (5, '{"source_event_id": "note-1", "channel": "note", "occurred_at": "2026-01-04T07:00:00Z", "summary": "Prefers mornings", "company_id": -1}')
) as logged(position, event)
cross join lateral pg_temp.activity(event) as activity
order by position;

select is(
  pg_temp.run_as('authenticated', '00000000-0000-4000-8000-000000000171', $$
    select jsonb_agg(array[
      channel, direction, to_char(occurred_at at time zone 'utc', 'MM-DD HH24:MI'), summary,
      contact_id::text, company_id::text, deal_id::text
    ] order by occurred_at, id)
    from public.crm_activity_events
    where contact_id = -1 or company_id = -1
  $$),
  '[
    ["meeting", "outbound", "01-01 09:00", "Introductory meeting", null, "-1", null],
    ["call", "inbound", "01-02 10:00", "Asked for pricing", "-1", null, "-1"],
    ["text", "outbound", "01-03 09:00", "Sent the overview", "-1", null, null],
    ["email", "inbound", "01-04 07:00", "Interested in a demo", "-1", null, null],
    ["note", "inbound", "01-04 07:00", "Prefers mornings", "-1", "-1", null]
  ]'::jsonb,
  'a member reads the timeline in time order, with ties in id order'
);

select is(
  (select to_jsonb(array_agg(distinct array[actor_type, actor_id, actor_sales_id::text])) from public.crm_activity_events
    where contact_id = -1 or company_id = -1),
  (select jsonb_build_array(jsonb_build_array('human', user_id, id::text)) from public.sales where user_id = '00000000-0000-4000-8000-000000000171'),
  'each event names the member who logged it'
);

select is(
  pg_temp.run_as('service_role', '00000000-0000-4000-8000-000000000171', pg_temp.log_sql(pg_temp.activity('{"source_event_id": "service-1"}'))) -> 'replayed',
  'false', 'a service logs an event'
);
set local crm.audit_actor_type = 'agent';
set local crm.audit_actor_id = 'capture:mailbox-a';
select is(
  pg_temp.run_as('service_role', null, pg_temp.log_sql(pg_temp.activity('{"source_event_id": "service-2"}'))) -> 'replayed',
  'false', 'a named service agent logs an event'
);
reset crm.audit_actor_type;
reset crm.audit_actor_id;
select is(
  pg_temp.run_as(
    'authenticated', '00000000-0000-4000-8000-000000000171', pg_temp.log_sql(pg_temp.activity('{"source_event_id": "agent-1"}')),
    '{"app_metadata": {"actor_type": "agent"}}'
  ) -> 'replayed',
  'false', 'an agent signed in as a member logs an event'
);
select results_eq(
  $$
    select source_event_id, actor_type, actor_id, actor_sales_id is not null
    from public.crm_activity_events where source_event_id in ('service-1', 'service-2', 'agent-1') order by 1
  $$,
  $$ values
    ('agent-1', 'agent', '00000000-0000-4000-8000-000000000171', true),
    ('service-1', 'system', 'system', false),
    ('service-2', 'agent', 'capture:mailbox-a', false)
  $$,
  'agents and services are named, and a service does not inherit a stale token'
);

select is(
  pg_temp.log_as_member('{"source_event_id": "text-2", "summary": "Wants help with claim denials and patient billing. Call back from 9 to 5."}') -> 'replayed',
  'false', 'a summary may discuss claims and patients in general'
);

create temporary table before_replay as select * from public.crm_activity_events;

select is(
  pg_temp.log_as_member(event),
  (select jsonb_build_object('event_id', id, 'replayed', true) from public.crm_activity_events where source_event_id = 'call-1'),
  format('a repeated source event returns the first event ID: %s', label)
)
from (values
  ('same input', '{"source_event_id": "call-1", "deal_id": -1}'::jsonb),
  ('reworded summary', '{"source_event_id": "call-1", "summary": "Pricing question"}'),
  ('same instant in another time zone', '{"source_event_id": "call-1", "occurred_at": "2026-01-02T12:00:00+02:00"}')
) as repeated(label, event);

select is(
  pg_temp.log_as_member(event) ->> 'text',
  'activity conflict: source event was logged with another channel, direction or time  crm_activity_conflict',
  format('a source event ID cannot be reused for another %s', label)
)
from (values
  ('channel', '{"source_event_id": "call-1", "channel": "text"}'::jsonb),
  ('direction', '{"source_event_id": "call-1", "direction": "outbound"}'),
  ('time', '{"source_event_id": "call-1", "occurred_at": "2026-01-02T10:01:00Z"}')
) as reused(label, event);

select is(
  pg_temp.log_as_member(event),
  '{"error": "22023", "text": "invalid activity event  crm_activity_invalid"}',
  format('refused without echoing the input: %s', label)
)
from (values
  ('unknown direction', '{"source_event_id": "bad", "direction": "sideways"}'::jsonb),
  ('null direction', '{"source_event_id": "bad", "direction": null}'),
  ('unknown channel', '{"source_event_id": "bad", "channel": "fax"}'),
  ('no contact or account', '{"source_event_id": "bad", "contact_id": null}'),
  ('time without an offset', '{"source_event_id": "bad", "occurred_at": "2026-01-02T10:00:00"}'),
  ('impossible date', '{"source_event_id": "bad", "occurred_at": "2026-02-30T10:00:00Z"}'),
  ('far future time', '{"source_event_id": "bad", "occurred_at": "2999-01-01T10:00:00Z"}'),
  ('empty source event ID', '{"source_event_id": ""}'),
  ('blank summary', '{"source_event_id": "bad", "summary": "  "}'),
  ('nested summary', '{"source_event_id": "bad", "summary": {"body": "MARKER"}}'),
  ('fractional contact', '{"source_event_id": "bad", "contact_id": 1.5}'),
  ('message body field', '{"source_event_id": "bad", "body": "MARKER"}'),
  ('attachments field', '{"source_event_id": "bad", "attachments": ["MARKER"]}'),
  ('patient field', '{"source_event_id": "bad", "patient_name": "MARKER"}'),
  ('forged actor', '{"source_event_id": "bad", "actor_id": "MARKER"}'),
  ('patient detail', '{"source_event_id": "bad", "summary": "Patient: MARKER"}'),
  ('dispute detail', '{"source_event_id": "bad", "summary": "Discussed claim #12345"}'),
  ('mail header', '{"source_event_id": "bad", "summary": "Hello\nSubject: MARKER"}'),
  ('quoted mail', '{"source_event_id": "bad", "summary": "Thanks\n> MARKER"}'),
  ('attachment name', '{"source_event_id": "bad", "summary": "Sent MARKER.pdf"}'),
  ('unrelated mail', '{"source_event_id": "bad", "summary": "Click to unsubscribe"}'),
  ('encoded content', jsonb_build_object('source_event_id', 'bad', 'summary', repeat('aB3/', 20))),
  ('public source link', '{"source_event_id": "bad", "source_url": "https://example.com/MARKER"}'),
  ('signed source link', '{"source_event_id": "bad", "source_url": "https://mail.google.com/mail?token=MARKER"}')
) as refused(label, event);

select is(
  pg_temp.log_as_member(jsonb_build_object('source_event_id', 'bad', 'summary', repeat('long ', 101))) ->> 'error',
  '22023', 'refused: summary over 500 characters'
);

select is(
  pg_temp.log_as_member(event) ->> 'error', code, format('refused: %s', label)
)
from (values
  ('missing contact', '{"source_event_id": "bad", "contact_id": -404}'::jsonb, '23503'),
  ('contact in a fixture run', '{"source_event_id": "bad", "contact_id": -9}', '42501'),
  ('account in a fixture run', '{"source_event_id": "bad", "company_id": -9}', '42501')
) as refused(label, event, code);

select is(
  pg_temp.run_as(role_name, uid, pg_temp.log_sql(pg_temp.activity('{"source_event_id": "bad"}'))) ->> 'error',
  '42501', format('%s cannot log an event', label)
)
from (values
  ('an anonymous visitor', 'anon', null::uuid),
  ('a disabled member', 'authenticated', '00000000-0000-4000-8000-000000000173'),
  ('a signed-in stranger', 'authenticated', '00000000-0000-4000-8000-000000000179')
) as denied(label, role_name, uid);

select set_eq(
  'select * from public.crm_activity_events', 'select * from before_replay',
  'replays, conflicts and refused events add and change no record'
);

select is(
  pg_temp.run_as('authenticated', '00000000-0000-4000-8000-000000000171', statement) ->> 'error',
  '42501', format('a member cannot %s', label)
)
from (values
  ('insert past the function', $$insert into public.crm_activity_events (source, source_event_id, channel, direction, occurred_at, summary, contact_id, actor_type, actor_id) values ('manual', 'bad', 'call', 'inbound', now(), 'Direct', -1, 'human', 'someone')$$),
  ('rewrite an event', $$update public.crm_activity_events set summary = 'Changed'$$),
  ('delete an event', $$delete from public.crm_activity_events$$)
) as denied(label, statement);

select is(
  pg_temp.run_as(
    'authenticated', '00000000-0000-4000-8000-000000000172',
    pg_temp.log_sql(pg_temp.activity('{"source_event_id": "call-1", "contact_id": -9}'))
  ) -> 'replayed',
  'false', 'a fixture run logs its own event under an ID that sales already uses'
);
select is(
  pg_temp.run_as('service_role', null, pg_temp.log_sql(pg_temp.activity('{"source_event_id": "call-1", "contact_id": -9}'))) -> 'replayed',
  'true', 'a service event for a fixture contact joins its fixture run'
);
select is(
  pg_temp.run_as(role_name, uid, 'select to_jsonb(count(*)) from public.crm_activity_events'), visible,
  format('%s reads the right events', label)
)
from (values
  ('a fixture member', 'authenticated', '00000000-0000-4000-8000-000000000172'::uuid, '1'::jsonb),
  ('a member', 'authenticated', '00000000-0000-4000-8000-000000000171', (select to_jsonb(count(*)) from before_replay)),
  ('a disabled member', 'authenticated', '00000000-0000-4000-8000-000000000173', '0')
) as reader(label, role_name, uid, visible);

select is(
  pg_temp.run_as('authenticated', '00000000-0000-4000-8000-000000000171', 'select to_jsonb(public.merge_contacts(-1, -2))'),
  '-2', 'a member merges the contact into another'
);
select set_eq(
  'select id, contact_id from public.crm_activity_events where fixture_run_id is null',
  'select id, case when contact_id = -1 then -2 else contact_id end from before_replay',
  'the merged contact keeps every event under the same event ID'
);
select is(
  pg_temp.log_as_member('{"source_event_id": "call-1", "contact_id": -2}') -> 'replayed',
  'true', 'a source event repeated after the merge is still the same event'
);

insert into public.contacts (id, first_name, last_name) values (-3, 'Test', 'Provider Three');

create function pg_temp.last_seen_after(p_overrides jsonb)
returns timestamptz
language plpgsql
as $$
begin
  perform pg_temp.log_as_member('{"contact_id": -3}' || p_overrides);
  return (select last_seen from public.contacts where id = -3);
end;
$$;

select is(
  pg_temp.last_seen_after(event), expected::timestamptz, label
)
from (values
  (1, 'a captured email leaves last_seen empty', '{"source": "gmail", "source_event_id": "seen-1", "channel": "email", "occurred_at": "2026-02-09T10:00:00Z"}'::jsonb, null),
  (2, 'a seeded event leaves last_seen empty', '{"source": "design_parity", "source_event_id": "seen-2", "occurred_at": "2026-02-09T10:00:00Z"}', null),
  (3, 'a manual event sets an empty last_seen', '{"source_event_id": "seen-3", "occurred_at": "2026-02-02T10:00:00Z"}', '2026-02-02T10:00:00Z'),
  (4, 'a later manual event moves last_seen forward', '{"source_event_id": "seen-4", "occurred_at": "2026-02-03T10:00:00Z"}', '2026-02-03T10:00:00Z'),
  (5, 'an earlier manual event leaves last_seen unchanged', '{"source_event_id": "seen-5", "occurred_at": "2026-02-01T10:00:00Z"}', '2026-02-03T10:00:00Z'),
  (6, 'a later MCP event moves last_seen forward', '{"source": "mcp", "source_event_id": "seen-6", "occurred_at": "2026-02-04T10:00:00Z"}', '2026-02-04T10:00:00Z')
) as logged(position, label, event, expected)
order by position;
select is(
  (select count(*) from public.crm_activity_events where contact_id = -3), 6::bigint,
  'every event of the last_seen checks was stored'
);

select is(
  pg_temp.log_as_member('{"contact_id": -3}' || event) -> 'replayed', 'false',
  format('a member logs a %s with the outcome %s', event ->> 'channel', event ->> 'outcome')
)
from (values
  ('{"source_event_id": "outcome-1", "channel": "call", "outcome": "spoke"}'::jsonb),
  ('{"source_event_id": "outcome-2", "channel": "meeting", "outcome": "did_not_show"}'),
  ('{"source_event_id": "outcome-3", "channel": "text", "outcome": null}')
) as logged(event);

select is(
  pg_temp.log_as_member('{"source_event_id": "bad", "contact_id": -3}' || event),
  '{"error": "22023", "text": "invalid activity outcome  crm_activity_outcome_invalid"}',
  format('refused: %s with the outcome %s', event ->> 'channel', event ->> 'outcome')
)
from (values
  ('{"channel": "call", "outcome": "went_well"}'::jsonb),
  ('{"channel": "meeting", "outcome": "spoke"}'),
  ('{"channel": "text", "outcome": "spoke"}'),
  ('{"channel": "note", "outcome": "went_well"}'),
  ('{"channel": "email", "outcome": "left_message"}'),
  ('{"channel": "call", "outcome": "MARKER"}'),
  ('{"channel": "call", "outcome": ""}')
) as refused(event);
select is(
  pg_temp.log_as_member('{"source_event_id": "bad", "contact_id": -3, "outcome": 1}'),
  '{"error": "22023", "text": "invalid activity event  crm_activity_invalid"}',
  'refused: an outcome that is not text'
);
select is_empty(
  $$select 1 from public.crm_activity_events where source_event_id = 'bad'$$,
  'a refused outcome stores no event'
);
select throws_ok(
  $$insert into public.crm_activity_events (source, source_event_id, channel, direction, occurred_at, summary, contact_id, actor_type, actor_id, outcome)
    values ('manual', 'bad', 'text', 'inbound', now(), 'Direct', -3, 'system', 'test', 'spoke')$$,
  '23514',
  'new row for relation "crm_activity_events" violates check constraint "crm_activity_events_outcome_check"',
  'the table refuses a mismatched outcome written past the function'
);

select pg_temp.run_as(
  'authenticated', '00000000-0000-4000-8000-000000000171',
  $$with note as (insert into public.contact_notes (contact_id, text, date) values (-3, 'Prefers mornings', '2026-02-05T10:00:00Z') returning id)
    select to_jsonb(id) from note$$
);
select is(
  pg_temp.run_as('authenticated', '00000000-0000-4000-8000-000000000171', $$
    select jsonb_agg(array[entry.entry_kind, entry.outcome] order by event.source_event_id nulls last)
    from public.contact_timeline as entry
    left join public.crm_activity_events as event on event.id = entry.event_id
    where entry.contact_id = -3 and (event.source_event_id like 'outcome-%' or entry.note_id is not null)
  $$),
  '[["call", "spoke"], ["meeting", "did_not_show"], ["text", null], ["note", null]]'::jsonb,
  'the contact timeline returns the outcome of an event, and none for a note'
);

create function pg_temp.race_for_source_event(p_first_ending text)
returns jsonb
language plpgsql
as $$
declare
  v_first jsonb;
  v_second jsonb;
  v_stored bigint;
  v_second_pid integer;
  v_race_sql constant text := pg_temp.log_sql(pg_temp.activity('{"source": "race", "contact_id": null, "company_id": -170}'));
begin
  perform dblink_exec('first', $sql$insert into public.companies (id, name, logo) values (-170, 'Test Race Practice', '{}')$sql$);
  select pid into v_second_pid from dblink('second', 'select pg_backend_pid()') as session(pid integer);

  perform dblink_exec('first', 'begin');
  select result into v_first from dblink('first', v_race_sql) as logged(result jsonb);
  perform dblink_send_query('second', v_race_sql);
  for attempt in 1..200 loop
    exit when cardinality(pg_blocking_pids(v_second_pid)) > 0 or dblink_is_busy('second') = 0;
    perform pg_sleep(0.05);
  end loop;
  perform dblink_exec('first', p_first_ending);
  select result into v_second from dblink_get_result('second') as logged(result jsonb);
  perform * from dblink_get_result('second') as logged(result jsonb);

  select stored into v_stored
  from dblink('first', $sql$select count(*) from public.crm_activity_events where source = 'race'$sql$) as events(stored bigint);
  perform dblink_exec('first', $sql$
    delete from public.companies where id = -170;
    delete from public.crm_audit_events where entity_type = 'companies' and entity_id = -170;
  $sql$);

  return jsonb_build_object(
    'stored', v_stored,
    'second_replayed', v_second -> 'replayed',
    'same_id', v_first -> 'event_id' = v_second -> 'event_id'
  );
end;
$$;

-- dblink refuses a server that asks for no password, unless the caller is a superuser.
select dblink_connect(
  session_name,
  format(
    'host=%s port=%s dbname=%s user=%s password=postgres',
    coalesce(host(inet_server_addr()), '127.0.0.1'), current_setting('port'), current_database(), current_user
  )
)
from unnest(array['first', 'second']) as session_name;

select is(
  pg_temp.race_for_source_event('commit'), '{"stored": 1, "second_replayed": true, "same_id": true}',
  'a concurrent retry waits, then returns the event the first call stored'
);
select is(
  pg_temp.race_for_source_event('rollback'), '{"stored": 1, "second_replayed": false, "same_id": false}',
  'a concurrent retry stores the event when the first call rolls back'
);

select dblink_disconnect(session_name) from unnest(array['first', 'second']) as session_name;

select * from finish();

rollback;

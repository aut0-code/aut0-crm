begin;

create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
set local search_path = public, extensions;

select plan(63);

create function pg_temp.event(p_overrides jsonb default '{}')
returns jsonb
language sql
as $$
  select jsonb_build_object(
    'source', 'manual', 'source_event_id', 'event-1', 'channel', 'call', 'direction', 'inbound',
    'occurred_at', '2026-01-02T10:00:00Z', 'summary', 'Asked for an agreement'
  ) || p_overrides;
$$;

create function pg_temp.run_as(p_role text, p_uid uuid, p_sql text)
returns jsonb
language plpgsql
as $$
declare
  v_result jsonb;
  v_message text;
  v_detail text;
  v_hint text;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_uid, 'role', p_role)::text, true);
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

create function pg_temp.as_member(p_sql text)
returns jsonb
language sql
as $$
  select pg_temp.run_as('authenticated', '00000000-0000-4000-8000-000000000181', p_sql);
$$;

create function pg_temp.activity_sql(p_overrides jsonb)
returns text
language sql
as $$
  select format('select to_jsonb(logged) from public.log_crm_activity(%L) as logged', pg_temp.event(p_overrides));
$$;

create function pg_temp.interest_sql(p_overrides jsonb)
returns text
language sql
as $$
  select format('select to_jsonb(logged) from public.log_crm_interest(%L) as logged', pg_temp.event(p_overrides));
$$;

insert into public.fixture_runs (run_id) values ('interest-test');
insert into auth.users (id, email, is_sso_user) values
  ('00000000-0000-4000-8000-000000000180', 'bootstrap@example.invalid', true),
  ('00000000-0000-4000-8000-000000000181', 'member@example.invalid', true),
  ('00000000-0000-4000-8000-000000000182', 'fixture@example.invalid', true),
  ('00000000-0000-4000-8000-000000000183', 'disabled@example.invalid', true),
  ('00000000-0000-4000-8000-000000000184', 'owner@example.invalid', true);
update public.sales set fixture_run_id = 'interest-test' where user_id = '00000000-0000-4000-8000-000000000182';
update public.sales set disabled = true where user_id = '00000000-0000-4000-8000-000000000183';

create temporary table deals_before as select id from public.deals;

create function pg_temp.new_deals()
returns bigint
language sql
as $$
  select count(*) from public.deals where id not in (select id from deals_before);
$$;

insert into public.companies (id, name, logo, fixture_run_id) values
  (-1, 'Test Shared Office', '{}', null),
  (-2, 'Test Second Office', '{}', null),
  (-9, 'Test Fixture Practice', '{}', 'interest-test');
insert into public.contacts (id, first_name, last_name, company_id, sales_id, email_jsonb, fixture_run_id) values
  (-1, 'Test', 'Provider One', -1, null, '[{"email": "office@example.invalid"}]', null),
  (-2, 'Test', 'Provider Two', -1, (select id from public.sales where user_id = '00000000-0000-4000-8000-000000000184'), '[{"email": "office@example.invalid"}]', null),
  (-3, 'Test', 'Solo Provider', null, null, null, null),
  (-4, 'Test', 'Provider Four', -1, null, null, null),
  (-5, 'Test', 'Provider Five', -1, null, null, null),
  (-9, 'Test', 'Fixture Provider', -9, null, null, 'interest-test');

select isnt(
  pg_temp.run_as('service_role', null, $$select to_jsonb(public.find_or_create_lead('test_workbook', 'row-1', 'Test', 'Imported Lead'))$$) ->> 0,
  null, 'an import adds a lead'
);
select is(
  pg_temp.as_member(pg_temp.activity_sql(event)) -> 'replayed', 'false', format('%s is logged as activity', label)
)
from (values
  ('imported outreach history', '{"source": "test_workbook", "source_event_id": "row-1", "channel": "note", "contact_id": -1, "summary": "Contacted last year"}'::jsonb),
  ('an unanswered outbound call', '{"source_event_id": "attempt-1", "direction": "outbound", "contact_id": -1, "summary": "No answer"}'),
  ('an unanswered outbound email', '{"source_event_id": "attempt-2", "channel": "email", "direction": "outbound", "contact_id": -1, "summary": "Sent the overview"}'),
  ('a routine reply', '{"source_event_id": "reply-1", "channel": "email", "contact_id": -1, "summary": "Thanks, received"}'),
  ('a meeting invitation', '{"source": "google_calendar", "source_event_id": "meeting-1", "channel": "meeting", "direction": "outbound", "contact_id": -2, "summary": "Introductory meeting"}')
) as routine(label, event);
select is(pg_temp.new_deals(), 0::bigint, 'imports, unanswered attempts, routine replies and invitations open no deal');

select is(
  pg_temp.as_member(pg_temp.interest_sql(event)), '{"error": "22023", "text": "invalid activity event  crm_activity_invalid"}',
  format('refused as interest: %s', label)
)
from (values
  ('no stated interest', '{"source_event_id": "bad", "contact_id": -1}'::jsonb),
  ('null interest', '{"source_event_id": "bad", "contact_id": -1, "interest": null}'),
  ('unknown interest', '{"source_event_id": "bad", "contact_id": -1, "interest": "maybe"}'),
  ('our own email', '{"source_event_id": "bad", "contact_id": -1, "interest": "expressed", "channel": "email", "direction": "outbound"}'),
  ('our own text', '{"source_event_id": "bad", "contact_id": -1, "interest": "meeting_accepted", "channel": "text", "direction": "outbound"}'),
  ('our own note', '{"source_event_id": "bad", "contact_id": -1, "interest": "expressed", "channel": "note", "direction": "outbound"}'),
  ('the unanswered email already logged', '{"source_event_id": "attempt-2", "contact_id": -1, "interest": "expressed", "channel": "email", "direction": "outbound"}'),
  ('patient detail', '{"source_event_id": "bad", "contact_id": -1, "interest": "expressed", "summary": "Patient: MARKER"}'),
  ('forged deal owner', '{"source_event_id": "bad", "contact_id": -1, "interest": "expressed", "sales_id": 1}')
) as refused(label, event);
select is(
  pg_temp.as_member(pg_temp.activity_sql('{"source_event_id": "bad", "contact_id": -1, "interest": "expressed"}')) ->> 'error',
  '22023', 'plain activity logging refuses an interest field'
);
select is(
  (select count(*) from public.crm_activity_events where source_event_id = 'bad' or interest is not null), 0::bigint,
  'refused interest stores no event and marks none'
);
select is(pg_temp.new_deals(), 0::bigint, 'refused interest opens no deal');

create temporary table opened as
select label, pg_temp.as_member(pg_temp.interest_sql(event)) as result
from (values
  ('expressed', '{"source": "gmail", "source_event_id": "18c0ffee", "channel": "email", "contact_id": -1, "interest": "expressed", "source_url": "https://mail.google.com/mail/u/0/#all/18c0ffee"}'::jsonb),
  ('accepted', '{"source": "google_calendar", "source_event_id": "meeting-1", "channel": "meeting", "direction": "outbound", "contact_id": -2, "interest": "meeting_accepted"}'),
  ('solo', '{"source_event_id": "solo-1", "contact_id": -3, "interest": "expressed"}')
) as interest(label, event);

select is(
  (select jsonb_object_agg(opened.label, jsonb_build_array(
    opened.result -> 'replayed', deal.stage, deal.name, deal.company_id, deal.contact_ids, event.interest, event.source_url
  )) from opened
  join public.deals deal on deal.id = (opened.result ->> 'deal_id')::bigint
  join public.crm_activity_events event on event.id = (opened.result ->> 'event_id')::bigint and event.deal_id = deal.id),
  '{
    "expressed": [false, "initial", "Test Shared Office", -1, [-1], "expressed", "https://mail.google.com/mail/u/0/#all/18c0ffee"],
    "accepted": [false, "initial", "Test Shared Office", -1, [-2], "meeting_accepted", null],
    "solo": [false, "initial", "Test Solo Provider", null, [-3], "expressed", null]
  }'::jsonb,
  'expressed interest and an accepted meeting each open an Initial deal linked to the event that proves it'
);
select is(pg_temp.new_deals(), 3::bigint, 'each contact has one deal');
select is(
  (select count(*) from public.crm_activity_events where source = 'google_calendar' and source_event_id = 'meeting-1'),
  1::bigint, 'accepting a logged invitation marks that event and adds no second one'
);
select is(
  (select array_agg(sales.email::text order by deal.contact_ids) from public.deals deal join public.sales on sales.id = deal.sales_id
    where deal.id not in (select id from deals_before) and deal.contact_ids <@ '{-1,-2}'),
  array['owner@example.invalid', 'member@example.invalid'],
  'the deal belongs to the owner of the contact, or else to the member who logged the interest'
);
select is(
  pg_temp.as_member($$
    select to_jsonb(array_agg(distinct event.source_event_id))
    from public.deals deal join public.crm_activity_events event on event.deal_id = deal.id
    where deal.contact_ids = '{-1}'
  $$),
  '["18c0ffee"]', 'a member reads the evidence from the deal'
);

create temporary table events_before_replay as select * from public.crm_activity_events;
create temporary table deals_before_replay as select id, name, stage, contact_ids, company_id from public.deals;

select is(
  pg_temp.as_member(pg_temp.interest_sql(event)),
  (select result || '{"replayed": true}' from opened where label = 'expressed'),
  format('a replayed interest event returns the first event and deal: %s', label)
)
from (values
  ('same input', '{"source": "gmail", "source_event_id": "18c0ffee", "channel": "email", "contact_id": -1, "interest": "expressed"}'::jsonb),
  ('reworded', '{"source": "gmail", "source_event_id": "18c0ffee", "channel": "email", "contact_id": -1, "interest": "expressed", "summary": "Interested"}'),
  ('another contact', '{"source": "gmail", "source_event_id": "18c0ffee", "channel": "email", "contact_id": -3, "interest": "expressed"}')
) as repeated(label, event);
select is(
  pg_temp.as_member(pg_temp.activity_sql('{"source": "gmail", "source_event_id": "18c0ffee", "channel": "email", "contact_id": -1}')) -> 'replayed',
  'true', 'the same event replayed as plain activity is still the same event'
);
select set_eq('select * from public.crm_activity_events', 'select * from events_before_replay', 'replays leave one unchanged activity');
select set_eq(
  'select id, name, stage, contact_ids, company_id from public.deals', 'select * from deals_before_replay',
  'replays leave one unchanged deal'
);

select is(
  pg_temp.as_member(pg_temp.interest_sql('{"source_event_id": "second-signal", "contact_id": -1, "interest": "meeting_accepted"}')) -> 'deal_id',
  (select result -> 'deal_id' from opened where label = 'expressed'),
  'more interest from a contact with one open deal is evidence for that deal'
);
update public.deals set stage = 'lost', lost_reason = 'Chose another vendor' where id = (select (result ->> 'deal_id')::bigint from opened where label = 'solo');
select isnt(
  pg_temp.as_member(pg_temp.interest_sql('{"source_event_id": "solo-2", "contact_id": -3, "interest": "expressed"}')) -> 'deal_id',
  (select result -> 'deal_id' from opened where label = 'solo'),
  'interest after a lost deal opens a new one'
);
insert into public.deals (id, name, stage, company_id, contact_ids) values
  (-41, 'Test Agreement A', 'initial', -1, '{-4}'), (-42, 'Test Agreement B', 'initial', -1, '{-4}');
select is(
  pg_temp.as_member(pg_temp.interest_sql(event)) -> 'deal_id', deal_id, format('with two open deals, %s', label)
)
from (values
  ('interest that names one is linked to it', '{"source_event_id": "two-deals-1", "contact_id": -4, "deal_id": -42, "interest": "expressed"}'::jsonb, '-42'::jsonb),
  ('interest that names none is not guessed', '{"source_event_id": "two-deals-2", "contact_id": -4, "interest": "expressed"}', 'null'),
  ('interest that names only their practice is not guessed', '{"source_event_id": "two-deals-3", "contact_id": -4, "company_id": -1, "interest": "expressed"}', 'null')
) as choice(label, event, deal_id);
select is(
  (select count(*) from public.deals where contact_ids = '{-4}'), 2::bigint, 'and none opens a third deal'
);
select is(
  pg_temp.as_member(pg_temp.interest_sql('{"source_event_id": "reply-1", "channel": "email", "contact_id": -1, "deal_id": -42, "interest": "expressed"}')) -> 'deal_id',
  '-42', 'a reply already logged without a deal is linked to the deal its interest names'
);

insert into public.contact_company_memberships (contact_id, company_id, role) values (-1, -2, 'representative');
create temporary table second_practice as
select pg_temp.as_member(pg_temp.interest_sql(
  '{"source_event_id": "practice-b", "contact_id": -1, "company_id": -2, "interest": "expressed", "summary": "Requested a separate agreement for the second office"}'
)) as result;
select results_eq(
  $$select event.company_id, deal.company_id, deal.name, deal.stage, deal.contact_ids
    from public.crm_activity_events event join public.deals deal on deal.id = event.deal_id
    where event.source_event_id = 'practice-b'$$,
  $$values (-2::bigint, -2::bigint, 'Test Second Office', 'initial', '{-1}'::bigint[])$$,
  'interest for a second practice opens an Initial deal for that practice'
);
select is(
  pg_temp.as_member(pg_temp.activity_sql('{"source_event_id": "reply-2", "channel": "email", "contact_id": -1, "summary": "Asked about the second office"}')) -> 'replayed',
  'false', 'a reply is logged before its practice is known'
);
select is(
  pg_temp.as_member(pg_temp.interest_sql(event)) -> 'deal_id', deal_id, format('with one open deal at each practice, %s', label)
)
from (values
  ('interest for the second is linked to its deal', '{"source_event_id": "practice-b-2", "contact_id": -1, "company_id": -2, "interest": "meeting_accepted"}'::jsonb, (select result -> 'deal_id' from second_practice)),
  ('interest for the first is linked to its deal', '{"source_event_id": "practice-a-2", "contact_id": -1, "company_id": -1, "interest": "expressed"}', (select result -> 'deal_id' from opened where label = 'expressed')),
  ('a logged reply is linked to the practice its interest names', '{"source_event_id": "reply-2", "channel": "email", "contact_id": -1, "company_id": -2, "interest": "expressed"}', (select result -> 'deal_id' from second_practice)),
  ('interest that names no practice is not guessed', '{"source_event_id": "practice-unknown", "contact_id": -1, "interest": "expressed"}', 'null')
) as choice(label, event, deal_id);
select is(
  (select company_id from public.crm_activity_events where source_event_id = 'reply-2'), -2::bigint,
  'the logged reply records the practice its interest names'
);

create temporary table deals_before_ambiguous as select * from public.deals;
select is(
  pg_temp.as_member($$select to_jsonb(m) from public.email_reply_matches m where email = 'office@example.invalid'$$),
  '{"email": "office@example.invalid", "contact_id": null, "fixture_run_id": null}', 'a shared address matches no single person'
);
select is(
  pg_temp.as_member(pg_temp.interest_sql('{"source_event_id": "shared-1", "channel": "email", "company_id": -1, "interest": "expressed"}'))
    - 'event_id',
  jsonb_build_object('deal_id', null, 'replayed', replayed), label
)
from (values
  (false, 'interest from a shared address is logged for the practice without a deal'),
  (true, 'its replay is still unresolved')
) as attempt(replayed, label);
select is(
  pg_temp.as_member(pg_temp.interest_sql('{"source_event_id": "shared-1", "channel": "email", "contact_id": -1, "company_id": -1, "interest": "expressed"}'))
    -> 'deal_id',
  'null', 'a replay that names a person does not attribute it to them'
);
select results_eq(
  $$select contact_id, company_id, deal_id, interest from public.crm_activity_events where source_event_id = 'shared-1'$$,
  $$values (null::bigint, -1::bigint, null::bigint, 'expressed')$$,
  'the ambiguous interest is one event with no person and no deal'
);
select set_eq('select * from public.deals', 'select * from deals_before_ambiguous', 'ambiguous interest adds and changes no deal');
select is(
  pg_temp.as_member(pg_temp.interest_sql('{"source_event_id": "bad", "interest": "expressed"}')) ->> 'error',
  '22023', 'interest with neither a person nor a practice is refused'
);

select is(
  pg_temp.run_as(role_name, uid, pg_temp.interest_sql('{"source_event_id": "bad", "contact_id": -5, "interest": "expressed"}')) ->> 'error',
  '42501', format('%s cannot log interest', label)
)
from (values
  ('an anonymous visitor', 'anon', null::uuid),
  ('a disabled member', 'authenticated', '00000000-0000-4000-8000-000000000183'),
  ('a signed-in stranger', 'authenticated', '00000000-0000-4000-8000-000000000189')
) as denied(label, role_name, uid);
select is(
  pg_temp.as_member(pg_temp.interest_sql('{"source_event_id": "bad", "contact_id": -9, "interest": "expressed"}')) ->> 'error',
  '42501', 'a member cannot log interest for a contact in a fixture run'
);
select is(
  pg_temp.as_member($$update public.crm_activity_events set interest = 'expressed' where source_event_id = 'reply-1'$$) ->> 'error',
  '42501', 'a member cannot mark interest past the function'
);
select is(
  (select count(*) from public.crm_activity_events where source_event_id = 'bad'), 0::bigint, 'denied interest stores no event'
);
select is((select count(*) from public.deals where contact_ids && '{-5,-9}'), 0::bigint, 'denied interest opens no deal');

select results_eq(
  format(
    $$select fixture_run_id, contact_ids from public.deals where id = %L$$,
    pg_temp.run_as(role_name, uid, pg_temp.interest_sql(jsonb_build_object('source_event_id', 'scoped-1', 'contact_id', contact_id, 'interest', 'expressed'))) ->> 'deal_id'
  ),
  format('values (%L::text, array[%s]::bigint[])', run_id, contact_id),
  label
)
from (values
  ('a fixture member opens a deal inside the fixture run', 'authenticated', '00000000-0000-4000-8000-000000000182'::uuid, -9, 'interest-test'),
  ('a service opens a deal in sales', 'service_role', null, -5, null)
) as scoped(label, role_name, uid, contact_id, run_id);

delete from public.deals where contact_ids = '{-5}';
select is(
  pg_temp.as_member(pg_temp.interest_sql('{"source_event_id": "scoped-1", "contact_id": -5, "interest": "expressed"}')) - 'event_id',
  '{"deal_id": null, "replayed": true}', 'a replay does not bring back a deleted deal'
);

create function pg_temp.race(p_second_event text)
returns jsonb
language plpgsql
as $$
declare
  v_first jsonb;
  v_second jsonb;
  v_stored jsonb;
  v_second_pid integer;
begin
  perform dblink_exec('first', $sql$insert into public.contacts (id, first_name, last_name) values (-180, 'Test', 'Race Provider')$sql$);
  select pid into v_second_pid from dblink('second', 'select pg_backend_pid()') as session(pid integer);

  perform dblink_exec('first', 'begin');
  select result into v_first
  from dblink('first', pg_temp.interest_sql('{"source": "race", "contact_id": -180, "interest": "expressed"}')) as logged(result jsonb);
  perform dblink_send_query('second', pg_temp.interest_sql(jsonb_build_object(
    'source', 'race', 'source_event_id', p_second_event, 'contact_id', -180, 'interest', 'expressed'
  )));
  for attempt in 1..200 loop
    exit when cardinality(pg_blocking_pids(v_second_pid)) > 0 or dblink_is_busy('second') = 0;
    perform pg_sleep(0.05);
  end loop;
  perform dblink_exec('first', 'commit');
  select result into v_second from dblink_get_result('second') as logged(result jsonb);
  perform * from dblink_get_result('second') as logged(result jsonb);

  select stored into v_stored from dblink('first', $sql$
    select jsonb_build_object(
      'events', (select count(*) from public.crm_activity_events where source = 'race'),
      'deals', (select count(*) from public.deals where contact_ids = '{-180}')
    )
  $sql$) as counts(stored jsonb);
  perform dblink_exec('first', $sql$
    with removed as (delete from public.deals where contact_ids = '{-180}' returning id)
    select count(*) from removed;
    delete from public.contacts where id = -180;
    delete from public.crm_audit_events where entity_type = 'contacts' and entity_id = -180;
  $sql$);
  perform dblink_exec('first', format(
    'delete from public.crm_audit_events where entity_type = ''deals'' and entity_id in (%s, %s)',
    coalesce(v_first ->> 'deal_id', '0'), coalesce(v_second ->> 'deal_id', '0')
  ));

  return v_stored || jsonb_build_object('same_deal', v_first -> 'deal_id' = v_second -> 'deal_id');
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
  pg_temp.race('event-1'), '{"events": 1, "deals": 1, "same_deal": true}',
  'a concurrent retry returns the deal the first call opened'
);
select is(
  pg_temp.race('event-2'), '{"events": 2, "deals": 1, "same_deal": true}',
  'two concurrent interest events from one contact open one deal'
);

select dblink_disconnect(session_name) from unnest(array['first', 'second']) as session_name;

select * from finish();

rollback;

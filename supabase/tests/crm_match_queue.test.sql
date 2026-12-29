begin;

create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
set local search_path = public, extensions;

select plan(38);

-- The race comes first: later rows here hold locks until the end, and its sessions would wait for them.
-- dblink refuses a server that asks for no password, unless the caller is a superuser.
select dblink_connect(
  session_name,
  format(
    'host=%s port=%s dbname=%s user=%s password=postgres',
    coalesce(host(inet_server_addr()), '127.0.0.1'), current_setting('port'), current_database(), current_user
  )
)
from unnest(array['first', 'second']) as session_name;

create function pg_temp.remove_race_rows()
returns void
language plpgsql
as $$
begin
  perform dblink_exec('first', $sql$
    delete from public.crm_match_queue where source_event_id = 'match-race';
    delete from public.contacts where id in (-4411, -4412);
    delete from public.crm_audit_events where entity_type = 'contacts' and entity_id in (-4411, -4412);
    delete from public.crm_audit_events where entity_type = 'sales' and entity_id in (
      select id from public.sales where user_id = '00000000-0000-4000-8000-000000004411'
    );
    alter table public.sales disable trigger crm_audit_sales;
    delete from public.sales where user_id = '00000000-0000-4000-8000-000000004411';
    alter table public.sales enable trigger crm_audit_sales;
    delete from auth.users where id = '00000000-0000-4000-8000-000000004411';
  $sql$);
end;
$$;

create function pg_temp.race()
returns jsonb
language plpgsql
as $$
declare
  v_item_id bigint;
  v_second_pid integer;
  v_is_blocked boolean := false;
  v_second_error text;
  v_stored jsonb;
begin
  perform pg_temp.remove_race_rows();
  perform dblink_exec('first', $sql$
    insert into auth.users (id, email, is_sso_user)
    values ('00000000-0000-4000-8000-000000004411', 'match-race@example.invalid', true);
    insert into public.contacts (id, first_name, last_name) values (-4411, 'Test', 'Racer One'), (-4412, 'Test', 'Racer Two');
    insert into public.crm_match_queue (source, source_event_id, channel, direction, occurred_at, summary)
    values ('gmail', 'match-race', 'email', 'inbound', '2026-01-05T10:00:00Z', 'Received a sales email');
  $sql$);
  select id into v_item_id
  from dblink('first', $sql$select id from public.crm_match_queue where source_event_id = 'match-race'$sql$) as item(id bigint);
  select pid into v_second_pid from dblink('second', 'select pg_backend_pid()') as session(pid integer);
  perform dblink_exec(session_name, $sql$
    set request.jwt.claims = '{"sub": "00000000-0000-4000-8000-000000004411", "role": "authenticated"}';
    set role authenticated;
  $sql$) from unnest(array['first', 'second']) as session_name;

  perform dblink_exec('first', 'begin');
  perform * from dblink('first', format('select event_id from public.resolve_crm_match(%s, -4411, null, ''First'')', v_item_id)) as logged(id bigint);
  perform dblink_send_query('second', format('select event_id from public.resolve_crm_match(%s, -4412, null, ''Second'')', v_item_id));
  for attempt in 1..200 loop
    v_is_blocked := cardinality(pg_blocking_pids(v_second_pid)) > 0;
    exit when v_is_blocked or dblink_is_busy('second') = 0;
    perform pg_sleep(0.05);
  end loop;
  perform dblink_exec('first', 'commit');
  begin
    perform * from dblink_get_result('second') as logged(id bigint);
  exception when others then
    v_second_error := sqlstate;
  end;

  perform dblink_exec('first', 'reset role');
  select stored into v_stored from dblink('first', $sql$
    select jsonb_build_object(
      'events', count(*), 'contact_id', min(event.contact_id),
      'reason', (select reason from public.crm_match_queue where source_event_id = 'match-race')
    )
    from public.crm_activity_events event where event.source_event_id = 'match-race'
  $sql$) as result(stored jsonb);
  perform pg_temp.remove_race_rows();
  return v_stored || jsonb_build_object('second_waited', v_is_blocked, 'second_error', v_second_error);
end;
$$;

select is(
  pg_temp.race(),
  '{"events": 1, "contact_id": -4411, "reason": "First", "second_waited": true, "second_error": "23505"}',
  'of two concurrent resolutions to different people, the first wins and one event exists'
);

select dblink_disconnect(session_name) from unnest(array['first', 'second']) as session_name;

create function pg_temp.run_as(p_role text, p_claims jsonb, p_sql text)
returns jsonb
language plpgsql
as $$
declare
  v_result jsonb;
  v_hint text;
begin
  perform set_config('request.jwt.claims', (p_claims || jsonb_build_object('role', p_role))::text, true);
  execute format('set local role %I', p_role);
  execute p_sql into v_result;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return v_result;
exception when others then
  get stacked diagnostics v_hint = pg_exception_hint;
  return jsonb_strip_nulls(jsonb_build_object('error', sqlstate, 'hint', substring(v_hint from '^crm_.*')));
end;
$$;

create function pg_temp.as_member(p_sql text)
returns jsonb
language sql
as $$
  select pg_temp.run_as('authenticated', '{"sub": "00000000-0000-4000-8000-000000004401"}', p_sql);
$$;

create function pg_temp.resolve_sql(
  p_source_event_id text, p_contact_id bigint, p_company_id bigint, p_reason text default 'Confirmed by phone'
)
returns text
language sql
as $$
  select format(
    'select to_jsonb(resolved) from public.resolve_crm_match(%s, %L, %L, %L) as resolved',
    coalesce((select id from public.crm_match_queue where source_event_id = p_source_event_id), 0),
    p_contact_id, p_company_id, p_reason
  );
$$;

create function pg_temp.log_sql(p_function text, p_source_event_id text, p_overrides jsonb default '{}')
returns text
language sql
as $$
  select format('select to_jsonb(logged) from public.%I(%L) as logged', p_function, jsonb_build_object(
    'source', 'gmail', 'source_event_id', p_source_event_id, 'channel', 'email', 'direction', 'inbound',
    'occurred_at', '2026-01-05T10:00:00Z', 'summary', 'Received a sales email', 'contact_id', -4401
  ) || p_overrides);
$$;

insert into public.fixture_runs (run_id) values ('match-test');
insert into auth.users (id, email, is_sso_user) values
  ('00000000-0000-4000-8000-000000004400', 'bootstrap@example.invalid', true),
  ('00000000-0000-4000-8000-000000004401', 'member@example.invalid', true),
  ('00000000-0000-4000-8000-000000004402', 'fixture@example.invalid', true),
  ('00000000-0000-4000-8000-000000004403', 'disabled@example.invalid', true);
update public.sales set fixture_run_id = 'match-test' where user_id = '00000000-0000-4000-8000-000000004402';
update public.sales set disabled = true where user_id = '00000000-0000-4000-8000-000000004403';
insert into public.companies (id, name, logo, fixture_run_id) values
  (-4401, 'Test Shared Office', '{}', null);
insert into public.contacts (id, first_name, last_name, company_id, fixture_run_id) values
  (-4401, 'Test', 'Provider One', -4401, null),
  (-4402, 'Test', 'Provider Two', -4401, null),
  (-4409, 'Test', 'Fixture Provider', null, 'match-test');
insert into public.crm_match_queue
  (source, source_event_id, channel, direction, occurred_at, summary, source_url, fixture_run_id)
select 'gmail', name, 'email', 'inbound', '2026-01-05T10:00:00Z', 'Received a sales email',
  'https://mail.google.com/mail/u/0/#all/18c0', run_id
from (values ('open', null), ('person', null), ('practice', null), ('scoped', 'match-test')) as item(name, run_id);

create temporary table counts_before as
select (select count(*) from public.crm_activity_events) as events, (select count(*) from public.deals) as deals;

select is(
  pg_temp.as_member($$select to_jsonb(array_agg(source_event_id order by source_event_id)) from public.crm_match_queue where source_event_id in ('open', 'person', 'practice', 'scoped')$$),
  '["open", "person", "practice"]', 'an active member reads the items outside fixture runs'
);
select is(
  pg_temp.run_as(role_name, claims, 'select to_jsonb(count(*)) from public.crm_match_queue'), expected,
  format('%s reads no item', label)
)
from (values
  ('an anonymous visitor', 'anon', '{}'::jsonb, '{"error": "42501"}'::jsonb),
  ('a disabled member', 'authenticated', '{"sub": "00000000-0000-4000-8000-000000004403"}', '0'),
  ('a signed-in stranger', 'authenticated', '{"sub": "00000000-0000-4000-8000-000000004409"}', '0')
) as reader(label, role_name, claims, expected);
select is(
  pg_temp.run_as('service_role', '{}', $$select to_jsonb(array_agg(source_event_id order by source_event_id)) from public.crm_match_queue where source_event_id in ('open', 'person', 'practice', 'scoped')$$),
  '["open", "person", "practice", "scoped"]', 'a service reads the items of every fixture run, so the cutover check can count them'
);

select is(
  pg_temp.run_as(role_name, claims, pg_temp.resolve_sql('open', -4401, null)), expected,
  format('%s cannot resolve an item', label)
)
from (values
  ('an anonymous visitor', 'anon', '{}'::jsonb, '{"error": "42501"}'::jsonb),
  ('a service', 'service_role', '{}', '{"error": "42501"}'),
  ('a disabled member', 'authenticated', '{"sub": "00000000-0000-4000-8000-000000004403"}', '{"error": "42501", "hint": "crm_match_forbidden"}'),
  ('a signed-in stranger', 'authenticated', '{"sub": "00000000-0000-4000-8000-000000004409"}', '{"error": "42501", "hint": "crm_match_forbidden"}'),
  ('an agent by actor type', 'authenticated', '{"sub": "00000000-0000-4000-8000-000000004401", "app_metadata": {"actor_type": "agent"}}', '{"error": "42501", "hint": "crm_match_forbidden"}'),
  ('an agent by role', 'authenticated', '{"sub": "00000000-0000-4000-8000-000000004401", "app_metadata": {"crm_role": "agent"}}', '{"error": "42501", "hint": "crm_match_forbidden"}'),
  ('a member of a fixture run', 'authenticated', '{"sub": "00000000-0000-4000-8000-000000004402"}', '{"error": "P0002", "hint": "crm_match_not_found"}')
) as caller(label, role_name, claims, expected);

select is(
  pg_temp.run_as(role_name, claims, statement), '{"error": "42501"}', format('%s cannot %s the queue directly', caller, label)
)
from (values
  ('a member', 'authenticated', '{"sub": "00000000-0000-4000-8000-000000004401"}'::jsonb), ('a service', 'service_role', '{}')
) as callers(caller, role_name, claims)
cross join (values
  ('insert into', $$insert into public.crm_match_queue (source, source_event_id, channel, direction, occurred_at, summary) values ('gmail', 'forged', 'email', 'inbound', now(), 'Forged')$$),
  ('update', $$update public.crm_match_queue set reason = 'Forged'$$),
  ('delete from', 'delete from public.crm_match_queue')
) as writes(label, statement);

select is(
  pg_temp.as_member(pg_temp.resolve_sql('open', contact_id, company_id, reason)), expected,
  format('a resolution is refused with %s', label)
)
from (values
  ('no target', null::bigint, null::bigint, 'Confirmed by phone', '{"error": "22023", "hint": "crm_match_invalid"}'::jsonb),
  ('two targets', -4401, -4401, 'Confirmed by phone', '{"error": "22023", "hint": "crm_match_invalid"}'),
  ('no reason', -4401, null, null, '{"error": "22023", "hint": "crm_match_invalid"}'),
  ('a blank reason', -4401, null, E' \n', '{"error": "22023", "hint": "crm_match_invalid"}'),
  ('a sensitive reason', -4401, null, 'Patient: MARKER', '{"error": "22023", "hint": "crm_match_invalid"}'),
  ('a reason over 500 characters', -4401, null, repeat('long ', 101), '{"error": "22023", "hint": "crm_match_invalid"}'),
  ('a missing contact', -4499, null, 'Confirmed by phone', '{"error": "23503"}'),
  ('a contact of a fixture run', -4409, null, 'Confirmed by phone', '{"error": "42501"}')
) as invalid(label, contact_id, company_id, reason, expected);
select is(
  pg_temp.as_member(pg_temp.log_sql(function_name, 'open', overrides)), '{"error": "42501", "hint": "crm_match_unresolved"}',
  format('%s is refused for an open item', function_name)
)
from (values
  ('log_crm_activity', '{}'::jsonb), ('log_crm_interest', '{"interest": "expressed"}')
) as direct(function_name, overrides);
select results_eq(
  $$select item.resolved_at is null,
      (select count(*) from public.crm_activity_events) - counts_before.events,
      (select count(*) from public.deals) - counts_before.deals
    from public.crm_match_queue item, counts_before
    where item.source_event_id = 'open'$$,
  $$values (true, 0::bigint, 0::bigint)$$,
  'every refusal leaves the item open and adds no event or deal'
);

select is(
  pg_temp.as_member(pg_temp.resolve_sql(name, contact_id, company_id)) -> 'replayed', 'false', format('a member resolves an item to a %s', name)
)
from (values ('person', -4402::bigint, null::bigint), ('practice', null, -4401)) as target(name, contact_id, company_id);
select results_eq(
  $$select item.source_event_id, event.contact_id, event.company_id, event.deal_id, item.reason, item.resolved_by_user_id,
      item.resolved_by_sales_id = sale.id and event.actor_sales_id = sale.id
    from public.crm_match_queue item
    join public.crm_activity_events event on event.id = item.event_id
    join public.sales sale on sale.user_id = '00000000-0000-4000-8000-000000004401'
    order by item.source_event_id$$,
  $$values
    ('person', -4402::bigint, null::bigint, null::bigint, 'Confirmed by phone', '00000000-0000-4000-8000-000000004401'::uuid, true),
    ('practice', null, -4401, null, 'Confirmed by phone', '00000000-0000-4000-8000-000000004401', true)$$,
  'each resolution stores its reason and resolver, and one event for its target'
);

create temporary table resolved_before as select * from public.crm_match_queue;
create temporary table events_before as select * from public.crm_activity_events;
select is(
  pg_temp.as_member(pg_temp.resolve_sql('person', contact_id, company_id, 'Second reason')), expected, label
)
from (values
  ('a repeat returns the first event', -4402::bigint, null::bigint,
    (select jsonb_build_object('event_id', event_id, 'replayed', true) from resolved_before where source_event_id = 'person')),
  ('another person is refused', -4401, null, '{"error": "23505", "hint": "crm_match_conflict"}'),
  ('a practice is refused', null, -4401, '{"error": "23505", "hint": "crm_match_conflict"}')
) as repeated(label, contact_id, company_id, expected);
select set_eq('select * from public.crm_match_queue', 'select * from resolved_before', 'repeats change no item');
select set_eq('select * from public.crm_activity_events', 'select * from events_before', 'repeats move and add no event');

select * from finish();

rollback;

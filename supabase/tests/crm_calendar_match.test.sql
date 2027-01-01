begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(27);

create function pg_temp.as_member(p_sql text)
returns jsonb
language plpgsql
as $$
declare
  v_result jsonb;
  v_hint text;
begin
  perform set_config('request.jwt.claims', '{"sub": "00000000-0000-4000-8000-000000009051", "role": "authenticated"}', true);
  set local role authenticated;
  execute p_sql into v_result;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return v_result;
exception when others then
  get stacked diagnostics v_hint = pg_exception_hint;
  return jsonb_build_object('error', sqlstate, 'hint', v_hint);
end;
$$;

create function pg_temp.resolve(p_source_event_id text, p_contact_id bigint, p_company_id bigint)
returns jsonb
language sql
as $$
  select pg_temp.as_member(format(
    'select to_jsonb(resolved) from public.resolve_crm_match(%s, %L, %L, ''Confirmed by phone'') as resolved',
    (select id from public.crm_match_queue where source_event_id = p_source_event_id), p_contact_id, p_company_id
  ));
$$;

create function pg_temp.held_locks()
returns text[]
language sql
as $$
  select coalesce(array_agg(name order by name), '{}')
  from unnest(array['crm_calendar_capture', 'crm_gmail_capture']) as name
  where exists (
    select 1
    from pg_locks
    where locktype = 'advisory'
      and pid = pg_backend_pid()
      and granted
      and objsubid = 1
      and (classid::bigint << 32) | objid::bigint = hashtext(name)::bigint
  );
$$;

create function pg_temp.queue_sql(p_source text, p_channel text, p_source_url text)
returns text
language sql
as $$
  select format(
    'insert into public.crm_match_queue (source, source_event_id, channel, direction, occurred_at, summary, source_url)
     values (%L, %L, %L, ''outbound'', ''2026-01-05T10:00:00Z'', ''Meeting accepted'', %L)',
    p_source, gen_random_uuid(), p_channel, p_source_url
  );
$$;

insert into auth.users (id, email, is_sso_user) values
  ('00000000-0000-4000-8000-000000009050', 'bootstrap@example.invalid', true),
  ('00000000-0000-4000-8000-000000009051', 'member@example.invalid', true);
insert into public.companies (id, name, logo) values (-9051, 'Test Shared Office', '{}');
insert into public.contacts (id, first_name, last_name, company_id) values
  (-9051, 'Test', 'Provider One', -9051),
  (-9052, 'Test', 'Provider Two', -9051);

select lives_ok(pg_temp.queue_sql(source, channel, source_url), format('the queue accepts a %s', label))
from (values
  ('calendar meeting', 'google_calendar', 'meeting', 'https://calendar.google.com/calendar/event?eid=c3ludGhldGlj_-9=='),
  ('Gmail email', 'gmail', 'email', 'https://mail.google.com/mail/u/0/#all/18c0')
) as valid(label, source, channel, source_url);
select throws_ok(pg_temp.queue_sql(source, channel, source_url), '23514', null, format('the queue refuses %s', label))
from (values
  ('a Gmail meeting', 'gmail', 'meeting', null),
  ('a calendar email', 'google_calendar', 'email', null),
  ('another source', 'outlook', 'meeting', null),
  ('a calendar row with a Gmail link', 'google_calendar', 'meeting', 'https://mail.google.com/mail/u/0/#all/18c0'),
  ('a Gmail row with a Calendar link', 'gmail', 'email', 'https://calendar.google.com/calendar/event?eid=c3ludGhldGlj'),
  ('a Calendar link with more than the event id', 'google_calendar', 'meeting', 'https://calendar.google.com/calendar/event?eid=c3lu&key=1')
) as invalid(label, source, channel, source_url);

insert into public.crm_match_queue (source, source_event_id, channel, direction, occurred_at, summary, source_url)
select 'google_calendar', source_event_id, 'meeting', 'outbound', '2026-01-05T10:00:00Z',
  'Meeting accepted: 2026-03-05 (all day, last date excluded)', 'https://calendar.google.com/calendar/event?eid=c3lu'
from unnest(array['first.series.account.a', 'second.series.account.a', 'own.other.account.a', 'retitled.third.account.a']) as source_event_id;
insert into public.crm_match_queue (source, source_event_id, channel, direction, occurred_at, summary)
values ('gmail', 'calendar-match-email', 'email', 'inbound', '2026-01-05T10:00:00Z', 'Received a sales email');
insert into crm_private.calendar_held_meetings
  (item_id, meeting_key, account_key, interest, guest_responses, participant_ids)
select item.id, split_part(item.source_event_id, '.', 1), 'account', 'meeting_accepted', '[]',
  jsonb_build_array(
    jsonb_build_object('kind', 'contact', 'id', -9051),
    jsonb_build_object('kind', 'contact', 'id', -9059),
    jsonb_build_object('kind', 'sale', 'id', (select id from public.sales where user_id = '00000000-0000-4000-8000-000000009051'))
  )
from public.crm_match_queue as item
where item.source = 'google_calendar' and item.source_event_id like '%.account.a';

select throws_ok(
  $$insert into crm_private.calendar_held_meetings (item_id, meeting_key, account_key, guest_responses, participant_ids)
    select id, 'first', 'account', '[]', '[]' from public.crm_match_queue where source_event_id = 'calendar-match-email'$$,
  '23505', null, 'a meeting has one item'
);

select is(
  pg_temp.resolve('first.series.account.a', null, -9051), '{"error": "22023", "hint": "crm_match_invalid"}',
  'a meeting does not resolve to a practice'
);
select is(pg_temp.held_locks(), '{}', 'a refused target takes no capture lock');
savepoint email;
select is(
  pg_temp.resolve('calendar-match-email', null, -9051) -> 'replayed', 'false', 'an email still resolves to a practice'
);
select is(pg_temp.held_locks(), array['crm_gmail_capture'], 'resolving an email takes the Gmail lock only');
rollback to email;
select is(pg_temp.resolve('first.series.account.a', -9052, null) -> 'replayed', 'false', 'a meeting resolves to a person');
select is(
  pg_temp.held_locks(), array['crm_calendar_capture', 'crm_gmail_capture'],
  'resolving a meeting takes the lock of both captures'
);
select is(
  pg_temp.resolve('second.series.account.a', -9052, null) -> 'replayed', 'false',
  'another meeting of the series resolves to the same person'
);
select results_eq(
  $$select item.source_event_id, event.source, event.channel, event.contact_id, event.interest
    from public.crm_match_queue as item
    join public.crm_activity_events as event on event.id = item.event_id
    where item.source_event_id in ('first.series.account.a', 'second.series.account.a')
    order by item.source_event_id$$,
  $$values
    ('first.series.account.a', 'google_calendar', 'meeting', -9052::bigint, 'meeting_accepted'),
    ('second.series.account.a', 'google_calendar', 'meeting', -9052, null)$$,
  'each meeting logs one activity, and the series counts as interest once'
);
select results_eq(
  $$select participant.contact_id, sale.user_id
    from public.crm_activity_participants as participant
    join public.crm_match_queue as item on item.event_id = participant.event_id
    left join public.sales as sale on sale.id = participant.sales_id
    where item.source_event_id = 'first.series.account.a'
    order by participant.contact_id$$,
  $$values (-9052::bigint, null::uuid), (null, '00000000-0000-4000-8000-000000009051')$$,
  'the activity names the chosen person and the teammates, but no other guest'
);

insert into public.crm_activity_events
  (source, source_event_id, channel, direction, occurred_at, summary, contact_id, actor_type, actor_id)
values ('google_calendar', 'own.other.account.b', 'meeting', 'outbound', '2026-01-05T10:00:00Z',
  'Meeting accepted: 2026-03-05 (all day, last date excluded)', -9051, 'system', 'test');
select is(
  pg_temp.resolve('own.other.account.a', -9051, null) -> 'event_id',
  (select to_jsonb(id) from public.crm_activity_events where source_event_id = 'own.other.account.b'),
  'a meeting that the person already has resolves to their own activity'
);
select is(
  (select count(*) from public.crm_activity_events where source_event_id like 'own.%'), 1::bigint,
  'and logs no second one'
);
select is(
  (select interest from public.crm_activity_events where source_event_id = 'own.other.account.b'), 'meeting_accepted',
  'and records the interest on it'
);

insert into public.crm_activity_events
  (source, source_event_id, channel, direction, occurred_at, summary, contact_id, actor_type, actor_id)
values ('google_calendar', 'retitled.third.account.b', 'meeting', 'outbound', '2026-01-04T10:00:00Z',
  'Meeting accepted: 2026-03-05 (all day, last date excluded)', -9051, 'system', 'test');
select is(
  pg_temp.resolve('retitled.third.account.a', -9051, null) -> 'event_id',
  (select to_jsonb(id) from public.crm_activity_events where source_event_id = 'retitled.third.account.b'),
  'a newer version with the same state resolves to the older activity'
);
select is(
  (select count(*) from public.crm_activity_events where source_event_id like 'retitled.%'), 1::bigint,
  'and logs no second one either'
);

select is(
  has_table_privilege(role_name, 'crm_private.calendar_held_meetings', 'select, insert, update, delete, truncate')
    or has_any_column_privilege(role_name, 'crm_private.calendar_held_meetings', 'select, insert, update')
    or has_table_privilege(role_name, 'crm_private.calendar_guest_lists', 'select, insert, update, delete, truncate')
    or has_any_column_privilege(role_name, 'crm_private.calendar_guest_lists', 'select, insert, update')
    or has_function_privilege(role_name, 'crm_private.log_held_meeting(jsonb, bigint, text, jsonb)', 'execute'),
  false, format('%s cannot reach held meeting details or guest lists, or log a held meeting directly', role_name)
)
from unnest(array['anon', 'authenticated', 'service_role']) as role_name;
select is(
  (
    select bool_and(relrowsecurity)
    from pg_class
    where oid in ('crm_private.calendar_held_meetings'::regclass, 'crm_private.calendar_guest_lists'::regclass)
  ), true,
  'held meeting details and guest lists have row level security'
);

select * from finish();

rollback;

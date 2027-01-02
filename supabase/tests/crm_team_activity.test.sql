begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(49);

create function pg_temp.member(p_name text)
returns uuid
language sql
as $$
  select ('00000000-0000-4000-8000-0000000012' || case p_name
    when 'alpha' then '61' when 'beta' then '62' when 'volume' then '63' when 'disabled' then '64'
  end)::uuid;
$$;

create function pg_temp.sales_id(p_name text)
returns bigint
language sql
as $$ select id from public.sales where user_id = pg_temp.member(p_name); $$;

create function pg_temp.run_as(p_role text, p_name text, p_sql text)
returns jsonb
language plpgsql
as $$
declare
  v_result jsonb;
begin
  perform set_config(
    'request.jwt.claims', jsonb_build_object('sub', pg_temp.member(p_name), 'role', p_role)::text, true
  );
  execute format('set local role %I', p_role);
  execute p_sql into v_result;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return v_result;
exception when others then
  return to_jsonb(sqlstate);
end;
$$;

create function pg_temp.seen_by(p_name text, p_sql text)
returns jsonb
language sql
as $$ select pg_temp.run_as('authenticated', p_name, p_sql); $$;

create function pg_temp.quiet_for(p_name text)
returns jsonb
language sql
as $$ select pg_temp.seen_by(p_name, 'select jsonb_agg(quiet.name) from public.quiet_deals as quiet'); $$;

create function pg_temp.days_ago(p_days integer)
returns timestamptz
language sql
as $$ select now() - p_days * interval '1 day'; $$;

insert into public.fixture_runs (run_id) values ('team-alpha'), ('team-beta'), ('team-volume');
insert into auth.users (id, email, is_sso_user)
select pg_temp.member(name), name || '@example.invalid', true
from unnest(array['alpha', 'beta', 'volume', 'disabled']) as name;
update public.sales set fixture_run_id = 'team-' || split_part(email::text, '@', 1)
where user_id in (pg_temp.member('alpha'), pg_temp.member('beta'), pg_temp.member('volume'));
update public.sales set fixture_run_id = 'team-alpha', disabled = true where user_id = pg_temp.member('disabled');

insert into public.companies (id, name, logo, fixture_run_id) values (262000001, 'Test Practice', '{}', 'team-alpha');
insert into public.contacts (id, first_name, last_name, avatar, first_seen, fixture_run_id)
select 262000000 + n, 'Test', 'Provider ' || n, '{}'::jsonb, pg_temp.days_ago(60), 'team-alpha' from generate_series(1, 20) as n
union all
select 262000100, 'Test', 'Beta Provider', '{}'::jsonb, pg_temp.days_ago(60), 'team-beta'
union all
select 262000200, 'Test', 'Volume Provider', '{}'::jsonb, pg_temp.days_ago(90), 'team-volume';

insert into public.deals (id, name, stage, contact_ids, created_at, fixture_run_id) values
  (262000001, 'quiet since created', 'initial', '{262000001}', pg_temp.days_ago(20), 'team-alpha'),
  (262000002, 'quiet since its event', 'in-discussion', '{262000002}', pg_temp.days_ago(40), 'team-alpha'),
  (262000003, 'quiet longest', 'initial', '{262000003}', pg_temp.days_ago(30), 'team-alpha'),
  (262000004, 'event on deal', 'initial', '{262000004}', pg_temp.days_ago(40), 'team-alpha'),
  (262000005, 'event with contact', 'initial', '{262000005}', pg_temp.days_ago(40), 'team-alpha'),
  (262000006, 'event with participant', 'initial', '{262000006}', pg_temp.days_ago(40), 'team-alpha'),
  (262000007, 'deal note', 'initial', '{262000007}', pg_temp.days_ago(40), 'team-alpha'),
  (262000008, 'contact note', 'initial', '{262000008}', pg_temp.days_ago(40), 'team-alpha'),
  (262000009, 'shared contact', 'initial', '{262000004}', pg_temp.days_ago(17), 'team-alpha'),
  (262000010, 'overdue follow-up', 'initial', '{262000010}', pg_temp.days_ago(16), 'team-alpha'),
  (262000011, 'done follow-up', 'initial', '{262000011}', pg_temp.days_ago(15), 'team-alpha'),
  (262000012, 'new', 'initial', '{262000012}', pg_temp.days_ago(13), 'team-alpha'),
  (262000100, 'beta quiet', 'initial', '{262000100}', pg_temp.days_ago(25), 'team-beta');
insert into public.deals (
  id, name, stage, contact_ids, created_at, fixture_run_id, signed_on, signature_evidence, lost_reason, archived_at
) values
  (262000013, 'won', 'won', '{262000013}', pg_temp.days_ago(40), 'team-alpha', current_date, 'Countersigned agreement', null, null),
  (262000014, 'lost', 'lost', '{262000013}', pg_temp.days_ago(40), 'team-alpha', null, null, 'Chose another vendor', null),
  (262000015, 'archived', 'initial', '{262000013}', pg_temp.days_ago(40), 'team-alpha', null, null, null, now());

insert into public.crm_activity_events (
  source, source_event_id, channel, direction, occurred_at, recorded_at, summary,
  contact_id, deal_id, actor_type, actor_id, fixture_run_id
) values
  ('manual', 'deal-old', 'call', 'outbound', pg_temp.days_ago(18), now(), 'Called', 262000002, 262000002, 'human', 'test', 'team-alpha'),
  ('manual', 'deal-new', 'call', 'outbound', pg_temp.days_ago(3), now(), 'Called', 262000004, 262000004, 'human', 'test', 'team-alpha'),
  ('manual', 'contact-new', 'call', 'outbound', pg_temp.days_ago(3), now(), 'Called', 262000005, null, 'human', 'test', 'team-alpha'),
  ('manual', 'participant-new', 'call', 'outbound', pg_temp.days_ago(3), now(), 'Called', 262000020, null, 'human', 'test', 'team-alpha');
insert into public.crm_activity_participants (event_id, contact_id)
select id, 262000006 from public.crm_activity_events where source_event_id = 'participant-new' and fixture_run_id = 'team-alpha';
insert into public.deal_notes (deal_id, text, date, fixture_run_id) values (262000007, 'Noted', pg_temp.days_ago(3), 'team-alpha');
insert into public.contact_notes (id, contact_id, text, date, sales_id, fixture_run_id)
values (262000001, 262000008, 'Noted', pg_temp.days_ago(3), pg_temp.sales_id('alpha'), 'team-alpha');
insert into public.tasks (contact_id, deal_id, text, due_date, done_date, fixture_run_id) values
  (262000010, 262000010, 'Abandoned', pg_temp.days_ago(30), null, 'team-alpha'),
  (262000011, 262000011, 'Finished', now(), now(), 'team-alpha');

select is(
  pg_temp.quiet_for('alpha'),
  '["quiet longest", "quiet since created", "quiet since its event", "shared contact", "overdue follow-up", "done follow-up"]',
  'open deals with no activity or planned follow-up in 14 days are listed oldest first'
);
select is(
  pg_temp.seen_by('alpha', $$
    select jsonb_object_agg(quiet.id, extract(day from now() - quiet.last_activity_at))
    from public.quiet_deals as quiet where quiet.id in (262000001, 262000002)
  $$),
  '{"262000001": 20, "262000002": 18}',
  'a quiet deal reports its last activity, or its creation when it has none'
);
select is(pg_temp.quiet_for('beta'), '["beta quiet"]', 'a member sees only the quiet deals of their own run');
select is(pg_temp.quiet_for('disabled'), null, 'a disabled member sees no quiet deals');

select isnt(
  pg_temp.seen_by('alpha', $$
    with task as (
      insert into public.tasks (contact_id, deal_id, text, due_date)
      values (262000003, 262000003, 'Send the agreement', now() + interval '3 days') returning id
    ) select to_jsonb(id) from task
  $$),
  '"42501"',
  'a member plans a follow-up on a quiet deal'
);
select is(
  pg_temp.seen_by('alpha', $$
    with task as (
      insert into public.tasks (contact_id, text, due_date)
      values (262000001, 'Call back', now() + interval '3 days') returning deal_id
    ) select to_jsonb(deal_id is null) from task
  $$),
  'true',
  'a member plans a follow-up with the contact of another quiet deal'
);
select is(
  pg_temp.quiet_for('alpha'),
  '["quiet since its event", "shared contact", "overdue follow-up", "done follow-up"]',
  'a deal leaves the list once a follow-up is saved for it or for its contact'
);

insert into public.crm_activity_events (
  source, source_event_id, channel, direction, occurred_at, summary, subject, outcome,
  contact_id, company_id, actor_type, actor_id, actor_sales_id, fixture_run_id
) values
  ('gmail', 'group-email', 'email', 'outbound', now() - interval '1 hour', 'Sent the offer', 'The offer', null,
    262000017, null, 'human', 'test', pg_temp.sales_id('alpha'), 'team-alpha'),
  ('manual', 'company-call', 'call', 'inbound', now() - interval '2 hours', 'Front desk called', null, 'spoke',
    null, 262000001, 'human', 'test', pg_temp.sales_id('alpha'), 'team-alpha'),
  ('google_calendar', 'later-meeting', 'meeting', 'outbound', now() + interval '2 hours', 'Review the offer', null, null,
    262000016, null, 'system', 'test', null, 'team-alpha'),
  ('google_calendar', 'missed-meeting', 'meeting', 'outbound', now() - interval '3 hours', 'Review the offer', null, 'did_not_show',
    262000016, null, 'system', 'test', null, 'team-alpha'),
  ('mcp', 'agent-text', 'text', 'outbound', now() - interval '4 hours', 'Texted the office', null, null,
    262000016, null, 'agent', 'test', pg_temp.sales_id('alpha'), 'team-alpha'),
  ('manual', 'beta-call', 'call', 'outbound', now() - interval '1 hour', 'Called', null, null,
    262000100, null, 'human', 'test', pg_temp.sales_id('beta'), 'team-beta');
insert into public.crm_activity_participants (event_id, contact_id, sales_id)
select event.id, person.contact_id, person.sales_id
from public.crm_activity_events as event,
  (values (262000018, null), (262000016, null), (262000017, null), (null, pg_temp.sales_id('alpha'))) as person(contact_id, sales_id)
where event.source_event_id = 'group-email' and event.fixture_run_id = 'team-alpha';

select is(
  pg_temp.seen_by('alpha', $$
    select jsonb_agg(jsonb_build_array(entry.id = 'event.' || event.id, entry.contact_ids, entry.subject))
    from public.team_activity as entry join public.crm_activity_events as event on event.id = entry.event_id
    where event.source_event_id = 'group-email'
  $$),
  '[[true, [262000017, 262000016, 262000018], "The offer"]]',
  'an email with three contacts is one row, with the primary contact first and then the participants'
);
select is(
  pg_temp.seen_by('alpha', $$
    select to_jsonb(count(*)) from public.contact_timeline as entry
    join public.crm_activity_events as event on event.id = entry.event_id where event.source_event_id = 'group-email'
  $$),
  '3',
  'the contact timeline still has a row for each of the three contacts'
);
select is(
  pg_temp.seen_by('alpha', $$
    select jsonb_agg(jsonb_build_array(entry.contact_ids, entry.company_id, entry.outcome))
    from public.team_activity as entry join public.crm_activity_events as event on event.id = entry.event_id
    where event.source_event_id = 'company-call'
  $$),
  '[[[], 262000001, "spoke"]]',
  'a call that names only a company is one row without contacts'
);
select is(
  pg_temp.seen_by('alpha', $$
    select jsonb_build_array(count(*), count(distinct event_id), (select count(*) from public.crm_activity_events))
    from public.team_activity where event_id is not null
  $$),
  '[9, 9, 9]',
  'every activity event is exactly one row'
);
select is(
  pg_temp.seen_by('alpha', $$
    select jsonb_object_agg(event.source_event_id, array[entry.origin, entry.actor_kind])
    from public.team_activity as entry join public.crm_activity_events as event on event.id = entry.event_id
    where event.source_event_id in ('group-email', 'company-call', 'later-meeting', 'agent-text')
  $$),
  '{"group-email": ["gmail", "person"], "company-call": ["manual", "person"],
    "later-meeting": ["calendar", null], "agent-text": ["agent", "agent"]}',
  'each event tells where it came from and who did it'
);

select pg_temp.seen_by('alpha', $$
  select to_jsonb(created) from public.create_outreach_draft(jsonb_build_object('recipients', jsonb_build_array(
    jsonb_build_object('contact_id', 262000019, 'recipient_address', 'a@example.invalid', 'subject', 'First offer', 'body', 'Hello'),
    jsonb_build_object('contact_id', 262000020, 'recipient_address', 'b@example.invalid', 'subject', 'First offer', 'body', 'Hello')
  ))) as created
$$);
select pg_temp.seen_by('alpha', $$
  select to_jsonb(revised) from public.crm_outreach_drafts as draft, public.revise_outreach_draft(
    draft.id, draft.current_revision_id, jsonb_build_array(
      jsonb_build_object('contact_id', 262000019, 'recipient_address', 'a@example.invalid', 'subject', 'Second offer', 'body', 'Hello')
    )
  ) as revised
$$);
select is(
  pg_temp.seen_by('alpha', $$
    select jsonb_agg(jsonb_build_array(entry.contact_ids, entry.summary, entry.actor_kind))
    from public.team_activity as entry where entry.entry_kind = 'draft'
  $$),
  '[[[262000019, 262000020], "First offer", "person"]]',
  'a revised draft is one row, as it was first prepared'
);
select is(
  pg_temp.seen_by('alpha', $$
    select jsonb_agg(jsonb_build_array(entry.id, entry.contact_ids, entry.actor_kind, entry.actor_sales_id is not null))
    from public.team_activity as entry where entry.id in ('contact_note.262000001', 'contact.262000001')
  $$),
  '[["contact_note.262000001", [262000008], "person", true], ["contact.262000001", [262000001], null, false]]',
  'a note and an added contact are one row each, with the actor the contact timeline gives them'
);
select is(
  pg_temp.seen_by('alpha', $$
    with saved as (
      insert into public.deals (id, name, stage, contact_ids, company_id)
      values (262000016, 'Two contacts', 'initial', '{262000018, 262000016, 262000018}', 262000001) returning id
    ) select to_jsonb(id) from saved
  $$),
  '262000016',
  'a member adds a deal with two contacts'
);
select is(
  pg_temp.seen_by('alpha', $$
    select jsonb_agg(jsonb_build_array(
      entry.entry_kind, entry.summary, entry.contact_ids, entry.company_id, entry.actor_kind, entry.origin
    ))
    from public.team_activity as entry where entry.id = 'deal.262000016'
  $$),
  '[["deal_added", "Two contacts", [262000018, 262000016], 262000001, "person", "manual"]]',
  'the added deal is one row with its contacts in their listed order'
);
select is(
  pg_temp.seen_by('alpha', $$
    select jsonb_agg(distinct timeline.id)
    from public.contact_timeline as timeline
    left join public.team_activity as entry
      on entry.id = regexp_replace(timeline.id, '\.\d+$', '') and timeline.contact_id = any(entry.contact_ids)
    where (entry.occurred_at, entry.entry_kind, entry.entry_group, entry.actor_kind, entry.actor_sales_id, entry.summary)
      is distinct from (
        timeline.occurred_at, timeline.entry_kind, timeline.entry_group, timeline.actor_kind, timeline.actor_sales_id, timeline.summary
      )
  $$),
  null,
  'every contact timeline row has its team activity row, with the same time, kind, actor and summary'
);
select is(
  pg_temp.seen_by('beta', 'select jsonb_agg(entry.entry_kind order by entry.entry_kind) from public.team_activity as entry'),
  '["call", "contact_added", "deal_added"]',
  'a member sees only the activity of their own run'
);
select is(
  pg_temp.seen_by('disabled', 'select to_jsonb(count(*)) from public.team_activity'), '0',
  'a disabled member sees no activity'
);

select is(
  pg_temp.seen_by('alpha', $$
    select to_jsonb(counted) from public.team_activity_counts(now() - interval '1 day') as counted
  $$),
  '{"total": 7, "emails_sent": 1, "replies": 0, "interested_replies": 0, "calls_and_texts": 2, "conversations": 1,
    "meetings_held": 0, "meetings_accepted": 0}',
  'an upcoming or missed meeting is activity but was not held'
);

insert into public.crm_activity_events (
  source, source_event_id, channel, direction, occurred_at, summary, contact_id, interest, outcome,
  actor_type, actor_id, actor_sales_id, fixture_run_id
)
select
  case when n % 5 = 0 and n % 3 > 0 then 'gmail' when n % 5 = 3 then 'google_calendar' else 'manual' end,
  n::text,
  (array['email', 'call', 'text', 'meeting', 'note'])[n % 5 + 1],
  case n % 2 when 0 then 'inbound' else 'outbound' end,
  now() - n * interval '17 minutes',
  'Synthetic activity',
  262000200,
  case when n % 20 = 0 then 'expressed' when n % 50 = 3 then 'meeting_accepted' end,
  case n % 10 when 1 then 'spoke' when 6 then 'no_answer' when 3 then 'went_well' when 8 then 'did_not_show' end,
  case n % 4 when 0 then 'agent' else 'human' end,
  'test',
  pg_temp.sales_id('volume'),
  'team-volume'
from generate_series(1, 5000) as n;
analyze public.crm_activity_events;

select is(
  pg_temp.seen_by('volume', $$
    select jsonb_agg(event.source_event_id::integer) from (
      select event_id from public.team_activity order by occurred_at desc, id desc limit 25
    ) as page join public.crm_activity_events as event on event.id = page.event_id
  $$),
  (select jsonb_agg(n) from generate_series(1, 25) as n),
  'the first page holds the 25 newest of 5,000 events'
);
select is(
  pg_temp.seen_by('volume', $$
    explain (format json) select * from public.team_activity order by occurred_at desc, id desc limit 25
  $$) #>> '{0,Plan,Node Type}',
  'Limit',
  'the database bounds the page'
);
select is(
  pg_temp.seen_by('volume', $$
    select jsonb_agg(counted) from public.team_activity_counts(now() - interval '90 days') as counted
  $$),
  '[{"total": 5000, "emails_sent": 500, "replies": 500, "interested_replies": 250, "calls_and_texts": 2000,
     "conversations": 500, "meetings_held": 500, "meetings_accepted": 100}]',
  'the database counts 5,000 events into one row'
);
select is(
  pg_temp.seen_by('volume', format(
    $$select to_jsonb(counted.total) from public.team_activity_counts(now() - interval '30 days', %s) as counted$$, arguments
  )),
  pg_temp.seen_by('volume', format(
    $$
      select to_jsonb(count(*)) from public.team_activity
      where entry_kind <> 'contact_added' and occurred_at >= now() - interval '30 days' and %s
    $$, list_filter
  )),
  format('the total matches the list filtered by %s', label)
)
from (values
  ('type', $$p_entry_kinds => '{call,text}'$$, $$entry_kind in ('call', 'text')$$),
  ('direction', $$p_direction => 'inbound'$$, $$direction = 'inbound'$$),
  ('agent and origin', $$p_actor_kind => 'agent', p_origins => '{gmail,calendar}'$$,
    $$actor_kind = 'agent' and origin in ('gmail', 'calendar')$$),
  ('person', format('p_actor_kind => ''person'', p_actor_sales_id => %s', pg_temp.sales_id('volume')),
    format('actor_kind = ''person'' and actor_sales_id = %s', pg_temp.sales_id('volume'))),
  ('end of period', $$p_until => now() - interval '7 days'$$, $$occurred_at < now() - interval '7 days'$$)
) as filters(label, arguments, list_filter);
select is(
  pg_temp.seen_by('volume', $$
    select to_jsonb(counted) from public.team_activity_counts(
      now() - interval '90 days', p_entry_kinds => '{call,text}', p_direction => 'inbound'
    ) as counted
  $$),
  '{"total": 1000, "emails_sent": 0, "replies": 0, "interested_replies": 0, "calls_and_texts": 1000, "conversations": 0,
    "meetings_held": 0, "meetings_accepted": 0}',
  'filters combine and apply to every number'
);
select is(
  pg_temp.seen_by('beta', $$
    select to_jsonb(counted.total) from public.team_activity_counts(now() - interval '90 days') as counted
  $$),
  '2',
  'a member counts only the activity of their own run'
);

select ok(
  (select reloptions @> '{security_invoker=on}' from pg_class where oid = ('public.' || name)::regclass),
  format('%s applies the row rules of its caller', name)
) from unnest(array['team_activity', 'quiet_deals']) as name;
select ok(has_table_privilege(role, 'public.' || name, 'select'), format('%s reads %s', role, name))
from unnest(array['team_activity', 'quiet_deals']) as name, unnest(array['authenticated', 'service_role']) as role;
select ok(
  not has_table_privilege(role, 'public.' || name, 'insert, update, delete, truncate'), format('%s cannot write %s', role, name)
)
from unnest(array['team_activity', 'quiet_deals']) as name, unnest(array['anon', 'authenticated', 'service_role']) as role;
select is(pg_temp.run_as('anon', 'alpha', sql), '"42501"', format('a visitor is refused %s', name))
from (values
  ('team_activity', 'select to_jsonb(count(*)) from public.team_activity'),
  ('quiet_deals', 'select to_jsonb(count(*)) from public.quiet_deals'),
  ('team_activity_counts', 'select to_jsonb(counted) from public.team_activity_counts(now()) as counted')
) as reads(name, sql);
select is(
  (select array[provolatile::text, prosecdef::text] from pg_proc where oid = 'public.team_activity_counts'::regproc),
  array['s', 'false'],
  'the counts are read-only and run as their caller'
);
select has_index('public', 'crm_activity_events', 'crm_activity_events_recent_idx', array['occurred_at', 'id']);
select has_index('public', 'contact_notes', 'contact_notes_recent_idx', array['date', 'id']);
select has_index('public', 'deals', 'deals_recent_idx', array['created_at', 'id']);

select * from finish();
rollback;

begin;

create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
set local search_path = public, extensions;

select no_plan();

create function pg_temp.message(p_contact_id bigint, p_fields jsonb default '{}')
returns jsonb
language sql
as $$
  select jsonb_build_object(
    'contact_id', p_contact_id, 'recipient_address', 'test@example.invalid', 'subject', 'Test', 'body', 'Test note'
  ) || p_fields;
$$;

-- Only this schema's own hints are reported, because the platform adds others to a missing grant.
create function pg_temp.outcome(p_sql text)
returns text
language plpgsql
as $$
declare
  v_hint text;
begin
  execute p_sql;
  return 'accepted';
exception when others then
  get stacked diagnostics v_hint = pg_exception_hint;
  return concat_ws('|', sqlstate, sqlerrm, substring(v_hint from '^crm_.*'));
end;
$$;

create temporary table race_people (name text primary key, user_id uuid, app_metadata jsonb);
insert into race_people values
  ('member', '00000000-0000-4000-8000-000000003401', '{}'),
  ('approver', '00000000-0000-4000-8000-000000003402', '{"crm_role": "approver"}'),
  ('second approver', '00000000-0000-4000-8000-000000003403', '{"crm_role": "approver"}');

create function pg_temp.remove_race_rows()
returns void
language plpgsql
as $$
begin
  perform dblink_exec('other', format($sql$
    create temporary table race_users on commit drop as select unnest(%L::uuid[]) as user_id;
    create temporary table race_sales on commit drop as
    select id from public.sales where user_id in (select user_id from race_users);
    create temporary table race_drafts on commit drop as
    select id from public.crm_outreach_drafts where created_by_sales_id in (select id from race_sales);

    alter table public.crm_outreach_approval_decisions disable trigger user;
    alter table public.crm_outreach_draft_recipients disable trigger user;
    alter table public.crm_outreach_draft_revisions disable trigger user;
    alter table public.crm_outreach_drafts disable trigger user;
    delete from public.crm_outreach_approval_decisions where draft_id in (select id from race_drafts);
    delete from public.crm_outreach_draft_recipients where revision_id in (
      select id from public.crm_outreach_draft_revisions where draft_id in (select id from race_drafts)
    );
    update public.crm_outreach_drafts set current_revision_id = null, current_revision_number = 0
    where id in (select id from race_drafts);
    delete from public.crm_outreach_draft_revisions where draft_id in (select id from race_drafts);
    delete from public.crm_outreach_drafts where id in (select id from race_drafts);
    alter table public.crm_outreach_approval_decisions enable trigger user;
    alter table public.crm_outreach_draft_recipients enable trigger user;
    alter table public.crm_outreach_draft_revisions enable trigger user;
    alter table public.crm_outreach_drafts enable trigger user;

    delete from public.contacts where id = -95;
    alter table public.sales disable trigger crm_audit_sales;
    delete from public.sales where id in (select id from race_sales);
    alter table public.sales enable trigger crm_audit_sales;
    delete from auth.users where id in (select user_id from race_users);
    delete from public.crm_audit_events
    where (entity_type = 'contacts' and entity_id = -95)
      or (entity_type = 'sales' and entity_id in (select id from race_sales));
  $sql$, (select array_agg(user_id) from race_people)));
end;
$$;

create function pg_temp.abandon_race()
returns void
language plpgsql
as $$
begin
  perform dblink_disconnect(name) from race_people;
  perform pg_temp.remove_race_rows();
end;
$$;

create function pg_temp.commit_race_draft()
returns public.crm_outreach_draft_revisions
language plpgsql
as $$
declare
  v_revision_id bigint;
begin
  perform pg_temp.remove_race_rows();
  perform dblink_exec('other', format(
    'insert into auth.users (id, email, is_sso_user, raw_app_meta_data) values (%L, %L, true, %L)',
    user_id, format('race%s@example.invalid', right(user_id::text, 4)), app_metadata
  )) from race_people;
  perform dblink_exec('other', $sql$ insert into public.contacts (id, first_name, avatar) values (-95, 'Race', '{}') $sql$);
  select revision_id into v_revision_id
  from dblink('member', format(
    'select revision_id from public.create_outreach_draft(%L)',
    jsonb_build_object('recipients', jsonb_build_array(pg_temp.message(-95)))
  )) as created(revision_id bigint);
  return (select revision from public.crm_outreach_draft_revisions as revision where id = v_revision_id);
end;
$$;

create function pg_temp.approve_sql(p_revision public.crm_outreach_draft_revisions)
returns text
language sql
as $$
  select format(
    'select to_jsonb(decided) from public.decide_outreach_draft(%s, %s, %L, %L, %L) as decided',
    p_revision.draft_id, p_revision.id, p_revision.content_hash, 'approved', 'Checked the note'
  );
$$;

create function pg_temp.wait_until_blocked(p_session text, p_blocking_session text)
returns void
language plpgsql
as $$
declare
  v_pid constant integer := (select pid from dblink_pids where session_name = p_session);
  v_blocking_pid constant integer := (select pid from dblink_pids where session_name = p_blocking_session);
begin
  for attempt in 1..200 loop
    if v_blocking_pid = any(pg_blocking_pids(v_pid)) then
      return;
    end if;
    perform pg_sleep(0.05);
  end loop;
  raise exception 'the % never waited for the %', p_session, p_blocking_session;
end;
$$;

create function pg_temp.race_to_approve(p_first text, p_second text, p_first_ending text)
returns table (second_outcome text, decisions text[])
language plpgsql
as $$
declare
  v_revision constant public.crm_outreach_draft_revisions := pg_temp.commit_race_draft();
begin
  perform dblink_exec(p_first, 'begin');
  perform dblink_exec(p_second, 'begin');
  perform * from dblink(p_first, case p_first
    when 'member' then format(
      'select to_jsonb(revised) from public.revise_outreach_draft(%s, %s, %L) as revised',
      v_revision.draft_id, v_revision.id, jsonb_build_array(pg_temp.message(-95, '{"body": "Edited note"}'))
    )
    else pg_temp.approve_sql(v_revision)
  end) as written(result jsonb);
  perform dblink_send_query(p_second, pg_temp.approve_sql(v_revision));
  perform pg_temp.wait_until_blocked(p_second, p_first);
  perform dblink_exec(p_first, p_first_ending);

  second_outcome := pg_temp.outcome(format('select * from dblink_get_result(%L) as decided(result jsonb)', p_second));
  perform * from dblink_get_result(p_second) as drained(result jsonb);
  perform dblink_exec(p_second, 'commit');

  decisions := array(
    select concat_ws('|', revision.revision_number, race_people.name, decision.decision)
    from public.crm_outreach_approval_decisions as decision
    join public.crm_outreach_draft_revisions as revision on revision.id = decision.revision_id
    join race_people on race_people.user_id = decision.decider_user_id
    where decision.draft_id = v_revision.draft_id
    order by decision.id
  );
  perform pg_temp.remove_race_rows();
  return next;
exception when others then
  perform pg_temp.abandon_race();
  raise;
end;
$$;

create function pg_temp.retry_committed_approval()
returns table (revision_id bigint, stored_before jsonb, retried jsonb, stored_after jsonb)
language plpgsql
as $$
declare
  v_revision constant public.crm_outreach_draft_revisions := pg_temp.commit_race_draft();
  v_read_stored constant text := format(
    'select jsonb_agg(to_jsonb(stored)) from public.crm_outreach_approval_decisions as stored where draft_id = %s',
    v_revision.draft_id
  );
begin
  revision_id := v_revision.id;
  perform * from dblink('approver', pg_temp.approve_sql(v_revision)) as decided(result jsonb);
  select result into stored_before from dblink('other', v_read_stored) as stored(result jsonb);
  select result into retried from dblink('approver', pg_temp.approve_sql(v_revision)) as decided(result jsonb);
  select result into stored_after from dblink('other', v_read_stored) as stored(result jsonb);
  perform pg_temp.remove_race_rows();
  return next;
exception when others then
  perform pg_temp.abandon_race();
  raise;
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
from (select 'other' as session_name union all select name from race_people) as sessions;
create temporary table dblink_pids as
select name as session_name, pid from race_people, dblink(name, 'select pg_backend_pid()') as session(pid integer);
select dblink_exec(name, format(
  'set request.jwt.claims = %L; set role authenticated',
  jsonb_build_object('sub', user_id, 'role', 'authenticated', 'app_metadata', app_metadata)
))
from race_people;

-- The cleanup needs table locks that this transaction would block after its own first write to
-- sales or a draft, so every race runs before the fixtures below.
select results_eq(
  format('select * from pg_temp.race_to_approve(%L, %L, %L)', first_person, second_person, ending),
  format('values (%L::text, %L::text[])', second_outcome, decisions),
  name
)
from (values
  (
    'an approval that waited for a committed edit is refused as stale and leaves no decision',
    'member', 'approver', 'commit', '40001|stale draft revision|crm_draft_stale_revision', '{}'::text[]
  ),
  (
    'an approval that waited for a rolled back edit is accepted',
    'member', 'approver', 'rollback', 'accepted', '{1|approver|approved}'
  ),
  (
    'an approval that waited for a committed approval is refused, so the revision keeps one decision',
    'approver', 'second approver', 'commit',
    '23505|this draft revision already has a decision|crm_decision_conflict', '{1|approver|approved}'
  ),
  (
    'an approval that waited for a rolled back approval becomes the one decision',
    'approver', 'second approver', 'rollback', 'accepted', '{1|second approver|approved}'
  )
) as races(name, first_person, second_person, ending, second_outcome, decisions);

create temporary table committed_retry as select * from pg_temp.retry_committed_approval();
select results_eq(
  $$
    select decision ->> 'decider_user_id', decision ->> 'revision_id', decision ->> 'decided_at'
    from committed_retry, jsonb_array_elements(stored_after) as decision
  $$,
  $$
    select user_id::text, revision_id::text, stored_before -> 0 ->> 'decided_at'
    from committed_retry, race_people where name = 'approver'
  $$,
  'after a committed retry, another connection reads one decision with the same decider, revision and time'
);
select results_eq(
  'select retried, stored_after from committed_retry', 'select stored_before -> 0, stored_before from committed_retry',
  'a committed retry returns the stored decision and changes nothing in it'
);

select dblink_disconnect(session_name)
from (select 'other' as session_name union all select name from race_people) as sessions;

create temporary table people (name text primary key, user_id uuid, stored jsonb, claimed jsonb);
insert into people
select name, ('00000000-0000-4000-8000-0000000003' || lpad(position::text, 2, '0'))::uuid, stored, claimed
from (values
  (1, 'bootstrap', '{}'::jsonb, '{}'::jsonb),
  (2, 'teammate', '{}', '{}'),
  (3, 'approver', '{"crm_role": "approver"}', '{"crm_role": "approver"}'),
  (4, 'second approver', '{"crm_role": "approver"}', '{"crm_role": "approver"}'),
  (5, 'approver who prepared revision 1', '{"crm_role": "approver"}', '{"crm_role": "approver"}'),
  (6, 'disabled approver', '{"crm_role": "approver"}', '{"crm_role": "approver"}'),
  (7, 'banned approver', '{"crm_role": "approver"}', '{"crm_role": "approver"}'),
  (8, 'deleted approver', '{"crm_role": "approver"}', '{"crm_role": "approver"}'),
  (9, 'member who claims approver', '{}', '{"crm_role": "approver"}'),
  (10, 'agent that prepared the revision', '{"crm_role": "agent"}', '{"actor_type": "agent"}'),
  (11, 'agent', '{"crm_role": "agent"}', '{"actor_type": "agent"}'),
  (12, 'agent that claims approver', '{"crm_role": "agent"}', '{"actor_type": "agent", "crm_role": "approver"}'),
  (13, 'agent session of an approver', '{"crm_role": "approver"}', '{"actor_type": "agent", "crm_role": "approver"}'),
  (14, 'approver session with an agent role', '{"crm_role": "approver"}', '{"crm_role": "agent"}'),
  (15, 'approver account marked as an agent', '{"crm_role": "approver", "actor_type": "agent"}', '{"crm_role": "approver"}'),
  (16, 'approver in another fixture run', '{"crm_role": "approver"}', '{"crm_role": "approver"}'),
  (17, 'uninvited user', '{}', '{"crm_role": "approver"}')
) as listed(position, name, stored, claimed);

insert into public.user_invitations (user_id)
select user_id from people where name not in ('bootstrap', 'uninvited user');
insert into auth.users (id, email, is_sso_user, raw_app_meta_data, raw_user_meta_data, banned_until, deleted_at)
select
  user_id, format('person%s@example.invalid', right(user_id::text, 2)), false, stored, claimed,
  case when name = 'banned approver' then now() + interval '1 day' end,
  case when name = 'deleted approver' then now() end
from people where name <> 'uninvited user' order by user_id;

insert into public.fixture_runs (run_id) values ('approval-decision-test');
update public.sales set disabled = true
where user_id = (select user_id from people where name = 'disabled approver');
update public.sales set fixture_run_id = 'approval-decision-test'
where user_id = (select user_id from people where name = 'approver in another fixture run');

insert into public.contacts (id, first_name, avatar) values (-91, 'One', '{}'), (-92, 'Two', '{}');

create function pg_temp.become(p_person text, p_role text)
returns void
language sql
as $$
  select set_config('request.jwt.claims', jsonb_build_object(
    'sub', user_id, 'role', p_role, 'app_metadata', claimed
  )::text, true)
  from people where name = p_person;
  select set_config('crm.audit_actor_type', 'agent', true);
  select set_config('role', p_role, true);
$$;

create function pg_temp.create_draft(p_person text, p_recipients jsonb)
returns bigint
language plpgsql
as $$
declare
  v_draft_id bigint;
begin
  perform pg_temp.become(p_person, 'authenticated');
  select draft_id into v_draft_id
  from public.create_outreach_draft(jsonb_build_object('recipients', p_recipients));
  perform set_config('role', 'none', true);
  return v_draft_id;
end;
$$;

create function pg_temp.revise_draft(p_person text, p_draft_id bigint, p_recipients jsonb)
returns void
language plpgsql
as $$
declare
  v_current constant bigint := (select current_revision_id from public.crm_outreach_drafts where id = p_draft_id);
begin
  perform pg_temp.become(p_person, 'authenticated');
  perform public.revise_outreach_draft(p_draft_id, v_current, p_recipients);
  perform set_config('role', 'none', true);
end;
$$;

create function pg_temp.decide(
  p_person text, p_revision_id bigint, p_decision text, p_reason text default null, p_role text default 'authenticated'
)
returns public.crm_outreach_approval_decisions
language plpgsql
as $$
declare
  v_revision constant public.crm_outreach_draft_revisions := (
    select revision from public.crm_outreach_draft_revisions as revision where id = p_revision_id
  );
  v_decision public.crm_outreach_approval_decisions;
begin
  perform pg_temp.become(p_person, p_role);
  select * into v_decision
  from public.decide_outreach_draft(v_revision.draft_id, v_revision.id, v_revision.content_hash, p_decision, p_reason);
  perform set_config('role', 'none', true);
  return v_decision;
end;
$$;

create function pg_temp.outcome_as(p_person text, p_role text, p_sql text)
returns text
language plpgsql
as $$
declare
  v_outcome text;
begin
  perform pg_temp.become(p_person, p_role);
  v_outcome := pg_temp.outcome(p_sql);
  perform set_config('role', 'none', true);
  return v_outcome;
end;
$$;

create function pg_temp.insert_sql(p_revision_id bigint, p_decider text, p_changes jsonb default '{}')
returns text
language sql
as $$
  select format(
    'insert into public.crm_outreach_approval_decisions (%1$s) select %1$s from jsonb_populate_record(null::public.crm_outreach_approval_decisions, %2$L)',
    'draft_id, revision_id, content_hash, recipient_count, decision, decided_at, decider_user_id, decider_sales_id, fixture_run_id, is_self_approval',
    jsonb_build_object(
      'draft_id', revision.draft_id, 'revision_id', revision.id, 'content_hash', revision.content_hash,
      'recipient_count', revision.recipient_count, 'decision', 'approved', 'decided_at', '2001-01-01',
      'decider_user_id', people.user_id, 'decider_sales_id', coalesce(sales.id, -1),
      'is_self_approval', false
    ) || p_changes
  )
  from public.crm_outreach_draft_revisions as revision, people left join public.sales using (user_id)
  where revision.id = p_revision_id and people.name = p_decider;
$$;

create function pg_temp.insert_as_owner(p_sql text)
returns void
language plpgsql
security definer
as $$
begin
  execute p_sql;
end;
$$;

grant execute on function pg_temp.outcome(text), pg_temp.insert_as_owner(text)
to anon, authenticated, service_role;

create function pg_temp.head(p_draft_id bigint)
returns bigint
language sql
as $$ select current_revision_id from public.crm_outreach_drafts where id = p_draft_id $$;

create temporary table drafts (name text primary key, draft_id bigint);
insert into drafts values ('first', pg_temp.create_draft(
  'approver who prepared revision 1', jsonb_build_array(pg_temp.message(-91), pg_temp.message(-92))
));
select pg_temp.revise_draft('agent that prepared the revision', draft_id, jsonb_build_array(
  pg_temp.message(-91, '{"body": "Personal note"}'), pg_temp.message(-92)
)) from drafts;
create temporary table reviewed as
select revision.*
from drafts join public.crm_outreach_draft_revisions as revision on revision.id = pg_temp.head(drafts.draft_id);

create function pg_temp.forbidden()
returns text
language sql
as $$ select '42501|only a designated human who did not prepare the draft can decide it|crm_approval_forbidden' $$;

create temporary table refused_people (name text, expected text);
insert into refused_people
select name, case when name in ('uninvited user', 'disabled approver') then '42501|unauthorized caller' else pg_temp.forbidden() end
from people where name not in ('bootstrap', 'approver', 'second approver', 'approver in another fixture run');

select is(
  pg_temp.outcome(format('select pg_temp.decide(%L, %s, %L)', name, reviewed.id, decision)),
  expected, format('the RPC refuses the %s: %s', name, decision)
)
from refused_people, reviewed, unnest(array['approved', 'rejected']) as decision;

select is(
  pg_temp.outcome_as(name, 'authenticated', format(
    'select pg_temp.insert_as_owner(%L)', pg_temp.insert_sql(reviewed.id, name)
  )),
  expected, format('an insert that skips the RPC refuses the %s', name)
)
from refused_people, reviewed;

select is(
  pg_temp.outcome(format('select pg_temp.decide(%L, %s, %L, null, %L)', 'approver', reviewed.id, 'approved', role_name)),
  '42501|permission denied for function decide_outreach_draft',
  format('%s cannot run the RPC, even with the claims of an approver', role_name)
)
from reviewed, unnest(array['anon', 'service_role']) as role_name;

select is(
  pg_temp.outcome_as('approver', role_name, pg_temp.insert_sql(reviewed.id, 'approver')),
  '42501|permission denied for table crm_outreach_approval_decisions',
  format('%s cannot insert a decision, even with the claims of an approver', role_name)
)
from reviewed, unnest(array['anon', 'authenticated', 'service_role']) as role_name;

select is(
  pg_temp.outcome_as('approver', 'none', pg_temp.insert_sql(reviewed.id, 'approver')),
  pg_temp.forbidden(), 'the table owner cannot insert a decision in the name of an approver'
)
from reviewed;
select is(
  pg_temp.outcome_as('approver', 'service_role', format(
    'select pg_temp.insert_as_owner(%L)', pg_temp.insert_sql(reviewed.id, 'approver')
  )),
  pg_temp.forbidden(), 'a service agent cannot insert a decision in the name of an approver'
)
from reviewed;

select is(
  pg_temp.outcome_as('approver', 'authenticated', format(
    'select pg_temp.insert_as_owner(%L)', pg_temp.insert_sql(reviewed.id, 'approver', changes)
  )),
  '42501|a decision must match its decider and the current draft revision|crm_approval_forbidden',
  format('an insert that skips the RPC cannot record %s', name)
)
from reviewed, lateral (values
  ('an earlier revision', jsonb_build_object('revision_id', reviewed.parent_revision_id)),
  ('other content', jsonb_build_object('content_hash', repeat('0', 64))),
  ('another recipient count', '{"recipient_count": 1}'),
  ('another decider', (select jsonb_build_object('decider_user_id', user_id) from people where name = 'second approver')),
  ('another fixture run', '{"fixture_run_id": "approval-decision-test"}')
) as forged(name, changes);

select is(
  pg_temp.outcome_as('approver', 'authenticated', format(
    'select public.decide_outreach_draft(%s, %s, %L, %L, %L)', draft_id, revision_id, content_hash, decision, reason
  )),
  expected, format('the approver cannot decide with %s', name)
)
from (
  select refused.*
  from reviewed, lateral (values
    ('no hash', reviewed.draft_id, reviewed.id, null, 'approved', null, '22023|invalid outreach decision|crm_decision_invalid'),
    ('an unknown decision', draft_id, id, content_hash, 'maybe', null, '22023|invalid outreach decision|crm_decision_invalid'),
    ('no decision', draft_id, id, content_hash, null, null, '22023|invalid outreach decision|crm_decision_invalid'),
    ('a blank reason', draft_id, id, content_hash, 'approved', ' ', '22023|invalid outreach decision|crm_decision_invalid'),
    ('a long reason', draft_id, id, content_hash, 'approved', repeat('a ', 251), '22023|invalid outreach decision|crm_decision_invalid'),
    ('a patient label in the reason', draft_id, id, content_hash, 'approved', 'Patient ID: MARKER', '22023|invalid outreach decision|crm_decision_invalid'),
    ('the hash of other content', draft_id, id, repeat('0', 64), 'approved', null, '40001|decision content mismatch|crm_decision_content_mismatch'),
    ('an earlier revision', draft_id, parent_revision_id, content_hash, 'approved', null, '40001|stale draft revision|crm_draft_stale_revision'),
    ('a draft that does not exist', -1, id, content_hash, 'approved', null, 'P0002|outreach draft not found|crm_draft_not_found')
  ) as refused(name, draft_id, revision_id, content_hash, decision, reason, expected)
) as attempts;

select is(
  pg_temp.outcome(format('select pg_temp.decide(%L, %s, %L)', 'approver in another fixture run', id, 'approved')),
  'P0002|outreach draft not found|crm_draft_not_found', 'an approver in another fixture run cannot find the draft'
)
from reviewed;

create temporary table unguarded_attempts as
select name, pg_temp.insert_sql(revision_id, name) as sql
from reviewed, lateral (values ('agent', reviewed.id), ('teammate', reviewed.parent_revision_id)) as attempts(name, revision_id);

savepoint unguarded;
alter table public.crm_outreach_approval_decisions disable trigger enforce_outreach_decision_insert;
select is(
  pg_temp.outcome_as(name, 'authenticated', format('select pg_temp.insert_as_owner(%L)', sql)),
  'accepted', format('negative control: without the insert trigger, the %s can record a decision', name)
)
from unguarded_attempts;
rollback to savepoint unguarded;
select is(
  pg_temp.outcome_as(name, 'authenticated', format('select pg_temp.insert_as_owner(%L)', sql)),
  pg_temp.forbidden(), format('negative control: with the insert trigger restored, the %s is refused', name)
)
from unguarded_attempts;

select is_empty(
  'select * from public.crm_outreach_approval_decisions', 'no refused attempt leaves a decision'
);

create temporary table approval as
select decision.* from reviewed, pg_temp.decide('approver', reviewed.id, 'approved', 'Checked both notes') as decision;

select pg_temp.become('teammate', 'authenticated');
create temporary table read_decisions as select * from public.crm_outreach_approval_decisions;
create temporary table read_states as select * from public.crm_outreach_approval_state;
reset role;

select results_eq(
  $$
    select draft_id, revision_id, content_hash, recipient_count, decision, reason, decider_user_id, decider_sales_id,
      decided_at between transaction_timestamp() and clock_timestamp()
    from read_decisions
  $$,
  $$
    select reviewed.draft_id, reviewed.id, reviewed.content_hash, 2, 'approved', 'Checked both notes', user_id, sales.id, true
    from reviewed, people join public.sales using (user_id) where name = 'approver'
  $$,
  'a member reads who approved which exact revision, when and why'
);
select results_eq(
  $$
    select draft_id, current_revision_id, current_content_hash, decision_id, decision, decided_at, decider_user_id, is_approved
    from read_states
  $$,
  $$
    select draft_id, revision_id, content_hash, id, 'approved', decided_at, decider_user_id, true from approval
  $$,
  'a member reads the draft as approved'
);

select pg_temp.become('uninvited user', 'authenticated');
create temporary table uninvited_reads as
select id from public.crm_outreach_approval_decisions union all select draft_id from public.crm_outreach_approval_state;
reset role;
select pg_temp.become('approver in another fixture run', 'authenticated');
create temporary table outside_reads as
select id from public.crm_outreach_approval_decisions union all select draft_id from public.crm_outreach_approval_state;
reset role;
select is_empty('select * from uninvited_reads', 'an uninvited user reads no decision and no approval state');
select is_empty('select * from outside_reads', 'a member of another fixture run reads no decision and no approval state');

select is(
  pg_temp.outcome_as('approver', role_name, sql),
  case role_name
    when 'none' then '42501|outreach decisions are immutable'
    else '42501|permission denied for table crm_outreach_approval_decisions'
  end,
  format('%s cannot %s a decision', case role_name when 'none' then 'the table owner' else role_name end, operation)
)
from unnest(array['none', 'anon', 'authenticated', 'service_role']) as role_name, (values
  ('update', 'update public.crm_outreach_approval_decisions set decision = ''rejected'''),
  ('delete', 'delete from public.crm_outreach_approval_decisions'),
  ('truncate', 'truncate public.crm_outreach_approval_decisions')
) as mutations(operation, sql);

select table_privs_are(
  'public', table_name, role_name, privileges, format('%s has only %s on %s', role_name, privileges, table_name)
)
from unnest(array['crm_outreach_approval_decisions', 'crm_outreach_approval_state']) as table_name, (values
  ('anon', '{}'::text[]), ('authenticated', '{SELECT}'), ('service_role', '{SELECT}')
) as roles(role_name, privileges);
select function_privs_are(
  'public', 'decide_outreach_draft', array['bigint', 'bigint', 'text', 'text', 'text'], role_name, privileges,
  format('%s has only %s on the RPC', role_name, privileges)
)
from (values
  ('anon', '{}'::text[]), ('authenticated', '{EXECUTE}'), ('service_role', '{}')
) as roles(role_name, privileges);

select results_eq(
  $$ select retried.* from approval, pg_temp.decide('approver', revision_id, 'approved', 'Checked both notes') as retried $$,
  'select * from approval', 'an identical retry returns the stored decision, with its first timestamp and decider'
);
select is(
  pg_temp.outcome(format('select pg_temp.decide(%L, %s, %L, %L)', person, revision_id, conflicts.decision, conflicts.reason)),
  '23505|this draft revision already has a decision|crm_decision_conflict', name
)
from approval, (values
  ('the approver cannot reject what they approved', 'approver', 'rejected', 'Checked both notes'),
  ('a retry cannot change the reason', 'approver', 'approved', 'Another reason'),
  ('a second approver cannot replace the decision', 'second approver', 'approved', 'Checked both notes')
) as conflicts(name, person, decision, reason);
select results_eq(
  'select * from public.crm_outreach_approval_decisions', 'select * from approval',
  'the retries and refused changes leave the one decision as it was'
);

create temporary table steps (position integer generated always as identity, name text, is_approved boolean, decision text);
create function pg_temp.record_step(p_name text, p_draft_id bigint)
returns void
language sql
as $$
  insert into steps (name, is_approved, decision)
  select p_name, is_approved, decision from public.crm_outreach_approval_state where draft_id = p_draft_id;
$$;

select pg_temp.record_step('approved', draft_id) from drafts;
select pg_temp.revise_draft('teammate', draft_id, jsonb_build_array(
  pg_temp.message(-91, '{"body": "Edited note"}'), pg_temp.message(-92)
)) from drafts;
select pg_temp.record_step('body edited', draft_id) from drafts;
select is(
  pg_temp.outcome(format('select pg_temp.decide(%L, %s, %L, %L)', person, revision_id, 'approved', 'Checked both notes')),
  '40001|stale draft revision|crm_draft_stale_revision', format('the %s cannot approve the revision before the edit', person)
)
from approval, unnest(array['approver', 'second approver']) as person;

select pg_temp.decide('approver', pg_temp.head(draft_id), 'approved') from drafts;
select pg_temp.record_step('edited body approved', draft_id) from drafts;
select pg_temp.revise_draft('teammate', draft_id, jsonb_build_array(
  pg_temp.message(-91, '{"body": "Edited note", "recipient_address": "other@example.invalid"}'), pg_temp.message(-92)
)) from drafts;
select pg_temp.record_step('address edited', draft_id) from drafts;

select pg_temp.decide('approver', pg_temp.head(draft_id), 'approved') from drafts;
select pg_temp.record_step('edited address approved', draft_id) from drafts;
select pg_temp.revise_draft('teammate', draft_id, jsonb_build_array(pg_temp.message(-91))) from drafts;
select pg_temp.record_step('recipient removed', draft_id) from drafts;

select pg_temp.decide('approver', pg_temp.head(draft_id), 'rejected', 'Too generic') from drafts;
select pg_temp.record_step('one recipient rejected', draft_id) from drafts;
select pg_temp.revise_draft('teammate', draft_id, jsonb_build_array(pg_temp.message(-91), pg_temp.message(-92))) from drafts;
select pg_temp.record_step('recipient added', draft_id) from drafts;
select pg_temp.decide('approver', pg_temp.head(draft_id), 'approved') from drafts;
select pg_temp.record_step('new batch approved', draft_id) from drafts;

insert into drafts values ('follow-up', pg_temp.create_draft(
  'teammate', jsonb_build_array(pg_temp.message(-91), pg_temp.message(-92))
));
select pg_temp.record_step('identical follow-up', draft_id) from drafts where name = 'follow-up';
select results_eq(
  $$
    select count(distinct current_content_hash), count(distinct current_revision_id)
    from public.crm_outreach_approval_state join drafts using (draft_id)
  $$,
  'values (1::bigint, 2::bigint)', 'the follow-up has the approved content in a revision of its own'
);
select pg_temp.decide('approver', pg_temp.head(draft_id), 'approved') from drafts where name = 'follow-up';
select pg_temp.record_step('follow-up approved', draft_id) from drafts where name = 'follow-up';

select results_eq(
  'select name, is_approved, decision from steps order by position',
  $$ values
    ('approved', true, 'approved'),
    ('body edited', false, null),
    ('edited body approved', true, 'approved'),
    ('address edited', false, null),
    ('edited address approved', true, 'approved'),
    ('recipient removed', false, null),
    ('one recipient rejected', false, 'rejected'),
    ('recipient added', false, null),
    ('new batch approved', true, 'approved'),
    ('identical follow-up', false, null),
    ('follow-up approved', true, 'approved')
  $$,
  'each content edit, recipient edit and follow-up needs its own decision'
);
select results_eq(
  'select decision.* from public.crm_outreach_approval_decisions as decision join approval using (id)',
  'select * from approval', 'the first decision is unchanged after every later edit and decision'
);

insert into public.contacts (id, first_name, avatar) values (-93, 'Restricted', '{}');
insert into public.contact_restrictions (contact_id, source, reason_code) values (-93, 'manual', 'requested');
create temporary table restricted_drafts (name text primary key, draft_id bigint);
insert into restricted_drafts values
  ('a do-not-contact recipient', pg_temp.create_draft('teammate', jsonb_build_array(pg_temp.message(-93)))),
  ('one do-not-contact recipient in a batch', pg_temp.create_draft(
    'teammate', jsonb_build_array(pg_temp.message(-91), pg_temp.message(-93))
  ));

create function pg_temp.recipient_restricted()
returns text
language sql
as $$
  select '42501|cannot approve an outreach draft for a do-not-contact recipient|crm_approval_recipient_restricted'
$$;

select is(
  pg_temp.outcome(format('select pg_temp.decide(%L, %s, %L)', 'approver', pg_temp.head(draft_id), 'approved')),
  pg_temp.recipient_restricted(), format('the RPC refuses to approve %s', name)
)
from restricted_drafts;
select is(
  pg_temp.outcome_as('approver', 'authenticated', format(
    'select pg_temp.insert_as_owner(%L)', pg_temp.insert_sql(pg_temp.head(draft_id), 'approver')
  )),
  pg_temp.recipient_restricted(), format('an insert that skips the RPC cannot approve %s', name)
)
from restricted_drafts;
select results_eq(
  $$
    select decision_id, is_approved
    from public.crm_outreach_approval_state join restricted_drafts using (draft_id)
  $$,
  'values (null::bigint, false), (null, false)', 'a refused approval records no decision'
);

select is(
  (pg_temp.decide('approver', pg_temp.head(draft_id), 'rejected', 'Do not contact')).decision,
  'rejected', 'the approver can still reject a draft to a do-not-contact recipient'
)
from restricted_drafts where name = 'a do-not-contact recipient';
select pg_temp.revise_draft('teammate', draft_id, jsonb_build_array(pg_temp.message(-91)))
from restricted_drafts where name = 'one do-not-contact recipient in a batch';
select is(
  (pg_temp.decide('approver', pg_temp.head(draft_id), 'approved')).decision,
  'approved', 'the batch can be approved once the do-not-contact recipient is removed'
)
from restricted_drafts where name = 'one do-not-contact recipient in a batch';

insert into public.contact_restrictions (contact_id, source, reason_code) values (-92, 'manual', 'requested');
select is(
  (pg_temp.decide('approver', current_revision_id, 'approved')).id, decision_id,
  'a retry of an approval from before the restriction returns the stored decision'
)
from public.crm_outreach_approval_state join drafts using (draft_id) where name = 'follow-up';

create temporary table inboxes as
select name, encode(sha256(convert_to(replace(name, ' ', '-') || '@example.invalid', 'UTF8')), 'hex') as account_id,
  owner, status, scope
from (values
  ('approver inbox', 'approver', 'connected', 'gmail.send'),
  ('approver other inbox', 'approver', 'connected', 'gmail.send'),
  ('approver disconnected inbox', 'approver', 'disconnected', null),
  ('approver expired inbox', 'approver', 'reconnect_needed', null),
  ('approver calendar inbox', 'approver', 'connected', 'calendar.events'),
  ('approver rescoped inbox', 'approver', 'connected', 'gmail.send'),
  ('second approver inbox', 'second approver', 'connected', 'gmail.send'),
  ('teammate inbox', 'teammate', 'connected', 'gmail.send'),
  ('agent inbox', 'agent', 'connected', 'gmail.send'),
  ('marked agent inbox', 'approver account marked as an agent', 'connected', 'gmail.send'),
  ('agent session inbox', 'agent session of an approver', 'connected', 'gmail.send')
) as listed(name, owner, status, scope);
insert into public.crm_google_accounts (
  account_id, account_email, owner_sales_id, capabilities, status, connected_at, disconnected_at
)
select
  account_id, replace(inboxes.name, ' ', '-') || '@example.invalid', sales.id,
  array_remove(array['https://www.googleapis.com/auth/' || scope], null), status, now(),
  case when status = 'disconnected' then now() end
from inboxes join people on people.name = owner join public.sales using (user_id);

create function pg_temp.inbox(p_name text)
returns text
language sql
as $$ select account_id from inboxes where name = p_name $$;

create function pg_temp.draft_from(p_person text, p_inbox text)
returns bigint
language plpgsql
as $$
declare
  v_draft_id bigint;
  v_draft constant jsonb := jsonb_build_object(
    'recipients', jsonb_build_array(pg_temp.message(-91)), 'sender_account_id', pg_temp.inbox(p_inbox)
  );
begin
  perform pg_temp.become(p_person, 'authenticated');
  select draft_id into v_draft_id from public.create_outreach_draft(v_draft);
  perform set_config('role', 'none', true);
  return v_draft_id;
end;
$$;

create function pg_temp.revise_from(p_person text, p_draft_id bigint, p_inbox text, p_role text default 'authenticated')
returns bigint
language plpgsql
as $$
declare
  v_current constant bigint := pg_temp.head(p_draft_id);
  v_inbox constant text := pg_temp.inbox(p_inbox);
  v_recipients constant jsonb := jsonb_build_array(pg_temp.message(-91, '{"body": "Revised note"}'));
begin
  perform pg_temp.become(p_person, p_role);
  perform set_config('crm.audit_actor_type', 'system', true);
  perform public.revise_outreach_draft(p_draft_id, v_current, v_recipients, v_inbox);
  perform set_config('role', 'none', true);
  return p_draft_id;
end;
$$;

create function pg_temp.access_as(p_person text, p_draft_id bigint)
returns jsonb
language plpgsql
as $$
declare
  v_access jsonb;
begin
  perform pg_temp.become(p_person, 'authenticated');
  select jsonb_agg(to_jsonb(access)) into v_access from public.get_outreach_decision_access(p_draft_id) as access;
  perform set_config('role', 'none', true);
  return v_access;
end;
$$;

create function pg_temp.access(
  p_draft_id bigint, p_can_decide boolean, p_is_preparer boolean, p_is_self_approval boolean, p_denial_reason text
)
returns jsonb
language sql
as $$
  select jsonb_build_array(jsonb_build_object(
    'can_decide', p_can_decide, 'is_preparer', p_is_preparer, 'is_self_approval', p_is_self_approval,
    'denial_reason', p_denial_reason, 'revision_id', pg_temp.head(p_draft_id)
  ));
$$;

create temporary table own_drafts (name text primary key, draft_id bigint);
insert into own_drafts values
  ('a draft only they prepared', pg_temp.draft_from('approver', 'approver inbox')),
  ('a draft an agent revised', pg_temp.revise_from(
    'agent', pg_temp.draft_from('approver', 'approver inbox'), 'approver inbox'
  )),
  ('an agent draft they revised', pg_temp.revise_from(
    'approver', pg_temp.draft_from('agent', 'approver inbox'), 'approver inbox'
  )),
  ('a draft another approver revised', pg_temp.revise_from(
    'second approver', pg_temp.draft_from('approver', 'approver inbox'), 'approver inbox'
  ));

select is(
  pg_temp.access_as('approver', draft_id), pg_temp.access(draft_id, true, true, true, null),
  format('the server offers an approver with their own inbox the decision on %s', name)
)
from own_drafts;
select is(
  pg_temp.access_as('second approver', draft_id), pg_temp.access(draft_id, true, false, false, null),
  format('the server offers another approver a plain decision on %s', name)
)
from own_drafts where name <> 'a draft another approver revised';

savepoint undecided;
select results_eq(
  format('select decision, is_self_approval from pg_temp.decide(%L, %s, %L)', person, pg_temp.head(draft_id), decision),
  format('values (%L::text, %L::boolean)', decision, is_self_approval),
  format('%s: %s by the %s', name, decision, person)
)
from own_drafts
join (values
  ('approver', 'approved', 'a draft only they prepared', true),
  ('approver', 'approved', 'a draft an agent revised', true),
  ('approver', 'approved', 'a draft another approver revised', true),
  ('approver', 'rejected', 'an agent draft they revised', false)
) as decisions(person, decision, name, is_self_approval) using (name);
select is(
  (pg_temp.decide('approver', pg_temp.head(draft_id), 'approved')).is_self_approval, true,
  'a retry of a self-approval returns the stored decision'
)
from own_drafts where name = 'a draft only they prepared';
rollback to savepoint undecided;

select is(
  (pg_temp.decide('second approver', pg_temp.head(draft_id), 'approved')).is_self_approval, false,
  'an approval by someone who did not prepare the draft is not a self-approval'
)
from own_drafts where name = 'a draft only they prepared';
rollback to savepoint undecided;

select is(
  pg_temp.outcome_as(person, 'authenticated', format(
    'select pg_temp.insert_as_owner(%L)',
    pg_temp.insert_sql(pg_temp.head(draft_id), person, jsonb_build_object('is_self_approval', claimed))
  )),
  'accepted', format('an insert by the %s can claim is_self_approval = %s', person, claimed)
)
from own_drafts
join (values
  ('a draft only they prepared', 'second approver', true), ('a draft an agent revised', 'approver', false)
) as forged(name, person, claimed) using (name);
select results_eq(
  $$
    select own_drafts.name, decision.is_self_approval
    from public.crm_outreach_approval_decisions as decision join own_drafts using (draft_id) order by 1
  $$,
  $$ values ('a draft an agent revised', true), ('a draft only they prepared', false) $$,
  'the stored value comes from the rule and not from the insert'
);
rollback to savepoint undecided;

create temporary table refused_drafts (name text primary key, draft_id bigint, denial_reason text);
insert into refused_drafts values
  ('sends from another person''s inbox', pg_temp.draft_from('approver', 'second approver inbox'), 'other_approver_inbox'),
  ('has no chosen inbox', pg_temp.draft_from('approver', null), 'other_approver_inbox'),
  ('sends from a disconnected inbox', pg_temp.draft_from('approver', 'approver disconnected inbox'), 'other_approver_inbox'),
  ('sends from an inbox to reconnect', pg_temp.draft_from('approver', 'approver expired inbox'), 'other_approver_inbox'),
  ('sends from an inbox that cannot send', pg_temp.draft_from('approver', 'approver calendar inbox'), 'other_approver_inbox'),
  ('sends from an inbox of another fixture run', pg_temp.draft_from('approver', 'approver rescoped inbox'), 'other_approver_inbox'),
  ('moved from their inbox to another one', pg_temp.revise_from(
    'approver', pg_temp.draft_from('approver', 'approver inbox'), 'teammate inbox'
  ), 'other_approver_inbox'),
  ('was revised by a teammate', pg_temp.revise_from(
    'teammate', pg_temp.draft_from('approver', 'approver inbox'), 'approver inbox'
  ), 'other_approver_collaborator'),
  ('was started by a teammate', pg_temp.revise_from(
    'approver', pg_temp.draft_from('teammate', 'approver inbox'), 'approver inbox'
  ), 'other_approver_collaborator'),
  ('was revised by the system', pg_temp.revise_from(
    'approver', pg_temp.draft_from('approver', 'approver inbox'), 'approver inbox', 'service_role'
  ), 'other_approver_collaborator');
update public.crm_google_accounts set fixture_run_id = 'approval-decision-test'
where account_id = pg_temp.inbox('approver rescoped inbox');

select pg_temp.become('approver', 'authenticated');
create temporary table text_draft as
select * from public.create_outreach_draft(
  '{"channel": "text", "recipients": [{"contact_id": -91, "recipient_address": "+1 555 010 0191", "body": "Test note"}]}'
);
reset role;
insert into refused_drafts select 'is a text', draft_id, 'other_approver_inbox' from text_draft;

select is(
  pg_temp.access_as('approver', draft_id), pg_temp.access(draft_id, false, true, false, denial_reason),
  format('the server does not offer an approver the decision on their draft that %s', name)
)
from refused_drafts;
select is(
  pg_temp.outcome(format('select pg_temp.decide(%L, %s, %L)', 'approver', pg_temp.head(draft_id), decision)),
  pg_temp.forbidden(), format('the RPC refuses an approver their own draft that %s: %s', name, decision)
)
from refused_drafts, unnest(array['approved', 'rejected']) as decision;
select is(
  pg_temp.outcome_as('approver', 'authenticated', format(
    'select pg_temp.insert_as_owner(%L)', pg_temp.insert_sql(pg_temp.head(draft_id), 'approver')
  )),
  pg_temp.forbidden(), format('an insert that skips the RPC refuses an approver their own draft that %s', name)
)
from refused_drafts;
select is(
  (pg_temp.decide('second approver', pg_temp.head(draft_id), 'approved')).is_self_approval, false,
  format('a different approver can still approve a draft that %s', name)
)
from refused_drafts;

savepoint approver_lost_role;
update auth.users set raw_app_meta_data = '{}'
where id = (select user_id from people where name = 'second approver');
select is(
  pg_temp.access_as('approver', draft_id), pg_temp.access(draft_id, false, true, false, 'other_approver_collaborator'),
  'a reviser who is no longer an approver blocks the self-approval'
)
from own_drafts where name = 'a draft another approver revised';
rollback to savepoint approver_lost_role;

create temporary table unauthorized_drafts as
select owner as person, pg_temp.draft_from(owner, name) as draft_id
from inboxes
where owner in ('teammate', 'agent', 'agent session of an approver', 'approver account marked as an agent');
select is(
  pg_temp.access_as(person, draft_id), pg_temp.access(draft_id, false, true, false, 'not_approver'),
  format('the server does not offer the %s the decision on a draft from their own inbox', person)
)
from unauthorized_drafts;
select is(
  pg_temp.outcome(format('select pg_temp.decide(%L, %s, %L)', person, pg_temp.head(draft_id), 'approved')),
  pg_temp.forbidden(), format('the RPC refuses the %s a draft from their own inbox', person)
)
from unauthorized_drafts;
select is(
  pg_temp.outcome_as(person, 'authenticated', format(
    'select pg_temp.insert_as_owner(%L)', pg_temp.insert_sql(pg_temp.head(draft_id), person)
  )),
  pg_temp.forbidden(), format('an insert that skips the RPC refuses the %s a draft from their own inbox', person)
)
from unauthorized_drafts;

select is(
  pg_temp.outcome(format('select pg_temp.access_as(%L, %s)', person, draft_id)), expected,
  format('the %s cannot read the decision access of %s', person, name)
)
from (
  select person, draft_id, 'a draft outside their scope' as name, expected
  from own_drafts, (values
    ('approver in another fixture run', 'P0002|outreach draft not found|crm_draft_not_found'),
    ('uninvited user', '42501|unauthorized caller')
  ) as outsiders(person, expected)
  where own_drafts.name = 'a draft only they prepared'
  union all
  values
    ('approver', -1, 'a draft that does not exist', 'P0002|outreach draft not found|crm_draft_not_found'),
    ('uninvited user', -1, 'a draft that does not exist', '42501|unauthorized caller')
) as attempts;
select function_privs_are(
  'public', 'get_outreach_decision_access', array['bigint'], role_name, privileges,
  format('%s has only %s on the decision access', role_name, privileges)
)
from (values
  ('anon', '{}'::text[]), ('authenticated', '{EXECUTE}'), ('service_role', '{}')
) as roles(role_name, privileges);
select function_privs_are(
  'crm_private', function_name, array['bigint'], role_name, '{}'::text[],
  format('%s cannot run %s', role_name, function_name)
)
from unnest(array['anon', 'authenticated', 'service_role']) as role_name,
  unnest(array['is_active_outreach_approver', 'evaluate_outreach_decider', 'assert_outreach_decider']) as function_name;

create temporary table moved as
select decision.* from own_drafts, pg_temp.decide('approver', pg_temp.head(draft_id), 'approved') as decision
where name = 'a draft only they prepared';
create function pg_temp.moved_state()
returns table (is_approved boolean, decision_id bigint, old_revision_claim text)
language sql
as $$
  select state.is_approved, state.decision_id, pg_temp.outcome_as('approver', 'service_role', format(
    'select public.claim_delivery_attempt(%s, %s, %L)', moved.draft_id, moved.revision_id, moved.content_hash
  ))
  from moved join public.crm_outreach_approval_state as state using (draft_id);
$$;
savepoint claimed;
select results_eq(
  'select * from pg_temp.moved_state()', $$ select true, id, 'accepted' from moved $$,
  'a self-approved draft can be delivered'
);
rollback to savepoint claimed;

select pg_temp.revise_from('approver', draft_id, 'approver other inbox') from moved;
select results_eq(
  'select * from pg_temp.moved_state()',
  $$ values (false, null::bigint, '42501|only the approved current draft revision can be delivered|crm_delivery_not_approved') $$,
  'a change to another inbox of the same person withdraws the self-approval'
);
select is(
  (pg_temp.decide('approver', pg_temp.head(draft_id), 'approved')).is_self_approval, true,
  'the author can approve again from their other inbox'
)
from moved;

select pg_temp.revise_from('approver', draft_id, 'teammate inbox') from moved;
select results_eq(
  'select is_approved, decision_id from pg_temp.moved_state()', 'values (false, null::bigint)',
  'a change to the inbox of another person withdraws the self-approval'
);
select is(
  pg_temp.outcome(format('select pg_temp.decide(%L, %s, %L)', 'approver', pg_temp.head(draft_id), 'approved')),
  pg_temp.forbidden(), 'the author cannot approve once the draft sends from another inbox'
)
from moved;
select is(
  (pg_temp.decide('second approver', pg_temp.head(draft_id), 'approved')).is_self_approval, false,
  'a different approver decides once the draft sends from another inbox'
)
from moved;

select * from finish();

rollback;

begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select no_plan();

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

create function pg_temp.message(p_contact_id bigint, p_fields jsonb default '{}')
returns jsonb
language sql
as $$
  select jsonb_build_object(
    'contact_id', p_contact_id, 'recipient_address', 'test@example.invalid', 'subject', 'Test', 'body', 'Test note'
  ) || p_fields;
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
    'draft_id, revision_id, content_hash, recipient_count, decision, decided_at, decider_user_id, decider_sales_id, fixture_run_id',
    jsonb_build_object(
      'draft_id', revision.draft_id, 'revision_id', revision.id, 'content_hash', revision.content_hash,
      'recipient_count', revision.recipient_count, 'decision', 'approved', 'decided_at', '2001-01-01',
      'decider_user_id', people.user_id, 'decider_sales_id', coalesce(sales.id, -1)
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

select * from finish();

rollback;

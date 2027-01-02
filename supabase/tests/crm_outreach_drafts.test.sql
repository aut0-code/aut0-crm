begin;

create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
set local search_path = public, extensions;

select plan(75);

create function pg_temp.message(p_contact_id bigint, p_body text)
returns jsonb
language sql
as $$
  select jsonb_build_object(
    'contact_id', p_contact_id,
    'recipient_address', format('person%s@example.invalid', p_contact_id),
    'subject', format('Subject for %s', p_contact_id),
    'body', p_body
  );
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

grant execute on function pg_temp.message(bigint, text), pg_temp.outcome(text) to anon, authenticated;

create function pg_temp.remove_race_rows()
returns void
language plpgsql
as $$
begin
  perform dblink_exec('other', $sql$
    create temporary table race_drafts on commit drop as
    select distinct revision.draft_id
    from public.crm_outreach_draft_revisions as revision
    join public.crm_outreach_draft_recipients as recipient on recipient.revision_id = revision.id
    where recipient.contact_id in (-81, -82);

    alter table public.crm_outreach_draft_recipients disable trigger user;
    alter table public.crm_outreach_draft_revisions disable trigger user;
    alter table public.crm_outreach_drafts disable trigger user;
    delete from public.crm_outreach_draft_recipients where revision_id in (
      select id from public.crm_outreach_draft_revisions where draft_id in (select draft_id from race_drafts)
    );
    update public.crm_outreach_drafts set current_revision_id = null, current_revision_number = 0
    where id in (select draft_id from race_drafts);
    delete from public.crm_outreach_draft_revisions where draft_id in (select draft_id from race_drafts);
    delete from public.crm_outreach_drafts where id in (select draft_id from race_drafts);
    alter table public.crm_outreach_draft_recipients enable trigger user;
    alter table public.crm_outreach_draft_revisions enable trigger user;
    alter table public.crm_outreach_drafts enable trigger user;

    delete from public.contacts where id in (-81, -82);
    delete from public.crm_audit_events where entity_type = 'contacts' and entity_id in (-81, -82);
  $sql$);
end;
$$;

create function pg_temp.wait_until_blocked(p_pid integer)
returns void
language plpgsql
as $$
begin
  for attempt in 1..200 loop
    if cardinality(pg_blocking_pids(p_pid)) > 0 then
      return;
    end if;
    perform pg_sleep(0.05);
  end loop;
  raise exception 'the second edit never waited for the first';
end;
$$;

create function pg_temp.race(p_first_writer_ending text)
returns table (second_writer text, revisions text[])
language plpgsql
as $$
declare
  v_revise constant text := 'select revision_id from public.revise_outreach_draft(%s, %s, %L)';
  v_first record;
  v_waiting_pid integer;
begin
  perform pg_temp.remove_race_rows();
  perform dblink_exec('other', $sql$
    insert into public.contacts (id, first_name, avatar) values (-81, 'Race one', '{}'), (-82, 'Race two', '{}');
  $sql$);
  select * into v_first
  from dblink('other', format('select draft_id, revision_id from public.create_outreach_draft(%L)', jsonb_build_object(
    'recipients', jsonb_build_array(pg_temp.message(-82, 'Original two'), pg_temp.message(-81, 'Original one'))
  ))) as created(draft_id bigint, revision_id bigint);
  select pid into v_waiting_pid from dblink('writer_b', 'select pg_backend_pid()') as writer(pid integer);

  perform dblink_exec('writer_a', 'begin');
  perform * from dblink('writer_a', format(v_revise, v_first.draft_id, v_first.revision_id, jsonb_build_array(
    pg_temp.message(-82, 'Original two'), pg_temp.message(-81, 'Edit by a')
  ))) as revised(revision_id bigint);
  perform dblink_send_query('writer_b', format(v_revise, v_first.draft_id, v_first.revision_id, jsonb_build_array(
    pg_temp.message(-82, 'Original two'), pg_temp.message(-81, 'Edit by b')
  )));
  perform pg_temp.wait_until_blocked(v_waiting_pid);
  perform dblink_exec('writer_a', p_first_writer_ending);

  second_writer := pg_temp.outcome($sql$ select * from dblink_get_result('writer_b') as revised(revision_id bigint) $sql$);
  perform * from dblink_get_result('writer_b') as drained(revision_id bigint);

  revisions := array(
    select concat_ws('|',
      revision.revision_number, revision.actor_type, revision.actor_id,
      case when revision.id = draft.current_revision_id then 'current' else 'earlier' end,
      (
        select string_agg(recipient.body, ', ' order by recipient.contact_id desc)
        from public.crm_outreach_draft_recipients as recipient where recipient.revision_id = revision.id
      )
    )
    from public.crm_outreach_draft_revisions as revision
    join public.crm_outreach_drafts as draft on draft.id = revision.draft_id
    where draft.id = v_first.draft_id
    order by revision.revision_number
  );

  perform pg_temp.remove_race_rows();
  return next;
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
from unnest(array['other', 'writer_a', 'writer_b']) as session_name;

select dblink_exec(session_name, format(
  'set crm.audit_actor_type = %L; set crm.audit_actor_id = %L', 'agent', actor_id
))
from (values ('other', 'agent-setup'), ('writer_a', 'agent-a'), ('writer_b', 'agent-b')) as actors(session_name, actor_id);

-- The cleanup needs a table lock that this transaction would block after its own first write to a
-- draft, so every race runs before the fixtures below.
select results_eq(
  format('select * from pg_temp.race(%L)', ending),
  format('values (%L::text, %L::text[])', second_writer, revisions),
  name
)
from (values
  (
    'an edit that waited for a committed edit is refused as stale and overwrites nothing',
    'commit',
    '40001|stale draft revision|crm_draft_stale_revision',
    array['1|agent|agent-setup|earlier|Original one, Original two', '2|agent|agent-a|current|Edit by a, Original two']
  ),
  (
    'an edit that waited for a rolled back edit becomes revision 2',
    'rollback',
    'accepted',
    array['1|agent|agent-setup|earlier|Original one, Original two', '2|agent|agent-b|current|Edit by b, Original two']
  )
) as races(name, ending, second_writer, revisions);

select dblink_disconnect(session_name) from unnest(array['other', 'writer_a', 'writer_b']) as session_name;

create temporary table people (name text, user_id uuid);
insert into people values
  ('bootstrap', '00000000-0000-4000-8000-000000000008'),
  ('teammate', '00000000-0000-4000-8000-000000000009'),
  ('agent', '00000000-0000-4000-8000-000000000010'),
  ('outsider', '00000000-0000-4000-8000-000000000011');
insert into public.user_invitations (user_id) select user_id from people where name <> 'bootstrap';
insert into auth.users (id, email, is_sso_user)
select user_id, name || '@example.invalid', false from people order by user_id;
insert into public.fixture_runs (run_id) values ('outreach-draft-test');
update public.sales set fixture_run_id = 'outreach-draft-test' where email = 'outsider@example.invalid';

insert into public.contacts (id, first_name, avatar, email_jsonb)
select id, 'Person', '{}', jsonb_build_array(jsonb_build_object(
  'email', format('person%s@example.invalid', id), 'type', 'Work'
))
from unnest(array[-61, -62, -63]) as id;

create function pg_temp.sign_in(p_name text)
returns void
language sql
as $$
  select set_config('request.jwt.claims', jsonb_build_object(
    'sub', user_id, 'role', 'authenticated',
    'app_metadata', case when name = 'agent' then '{"actor_type": "agent"}' else '{}' end::jsonb
  )::text, true)
  from people where name = p_name;
$$;

create function pg_temp.table_writes()
returns table (table_name text, writes bigint)
language sql
as $$
  select format('%s.%s', schemaname, relname), n_tup_ins + n_tup_upd + n_tup_del
  from pg_stat_xact_user_tables where schemaname !~ '^pg_temp';
$$;

create function pg_temp.permissions()
returns setof jsonb
language sql
as $$
  select to_jsonb(sales) from public.sales
  union all
  select to_jsonb(eligibility) from public.contact_outreach_eligibility as eligibility
  where contact_id in (-61, -62, -63);
$$;

create temporary table writes_before as select * from pg_temp.table_writes();
create temporary table permissions_before as select * from pg_temp.permissions() as permission;

select pg_temp.sign_in('teammate');
set local role authenticated;
create temporary table first_revision as
select * from public.create_outreach_draft(jsonb_build_object('recipients', jsonb_build_array(
  pg_temp.message(-61, 'First note for one'), pg_temp.message(-62, 'First note for two')
)));
reset role;

select pg_temp.sign_in('agent');
set local role authenticated;
create temporary table second_revision as
select revised.*
from first_revision, public.revise_outreach_draft(
  first_revision.draft_id, first_revision.revision_id,
  jsonb_build_array(pg_temp.message(-62, 'Edited note for two'), pg_temp.message(-63, 'First note for three'))
) as revised;
reset role;

create temporary table writes_after as select * from pg_temp.table_writes();
create temporary table permissions_after as select * from pg_temp.permissions() as permission;

select pg_temp.sign_in('teammate');
set local role authenticated;
create temporary table read_drafts as select * from public.crm_outreach_drafts;
create temporary table read_revisions as select * from public.crm_outreach_draft_revisions;
create temporary table read_recipients as select * from public.crm_outreach_draft_recipients;
reset role;

select results_eq(
  $$
    select revision_number, id, parent_revision_id, recipient_count, actor_type, actor_id, actor_sales_id
    from read_revisions order by revision_number
  $$,
  $$
    select 1, first_revision.revision_id, null::bigint, 2, 'human', user_id::text, sales.id
    from first_revision, people join public.sales using (user_id) where name = 'teammate'
    union all
    select 2, second_revision.revision_id, first_revision.revision_id, 2, 'agent', user_id::text, sales.id
    from first_revision, second_revision, people join public.sales using (user_id) where name = 'agent'
  $$,
  'a member reads both revisions with the teammate or agent that prepared each one'
);
select results_eq(
  $$
    select revision_number, contact_id, recipient_address, subject, body
    from read_recipients join read_revisions on read_revisions.id = revision_id
    order by revision_number, contact_id desc
  $$,
  $$ values
    (1, -61::bigint, 'person-61@example.invalid', 'Subject for -61', 'First note for one'),
    (1, -62::bigint, 'person-62@example.invalid', 'Subject for -62', 'First note for two'),
    (2, -62::bigint, 'person-62@example.invalid', 'Subject for -62', 'Edited note for two'),
    (2, -63::bigint, 'person-63@example.invalid', 'Subject for -63', 'First note for three')
  $$,
  'an edit keeps the complete first batch beside the complete second one'
);
select is(
  (select array[count(distinct id), count(distinct revision_id)] from read_recipients),
  array[4, 2]::bigint[], 'every message has its own ID across two revision IDs'
);
select is(
  (select count(distinct content_hash) from read_revisions), 2::bigint, 'each revision has its own content hash'
);
select results_eq(
  'select id, current_revision_id, current_revision_number from read_drafts',
  'select draft_id, revision_id, 2 from second_revision',
  'the draft points at the second revision'
);

select set_eq(
  $$
    select table_name from writes_after left join writes_before using (table_name)
    where writes_after.writes > coalesce(writes_before.writes, 0)
  $$,
  array['public.crm_outreach_drafts', 'public.crm_outreach_draft_revisions', 'public.crm_outreach_draft_recipients'],
  'creating and editing a draft writes nothing outside the draft, so nothing is queued or delivered'
);
select is(
  (select count(*) from permissions_before where permission ->> 'is_eligible' = 'true'), 3::bigint,
  'all three people start eligible'
);
select bag_eq(
  'select permission from permissions_after', 'select permission from permissions_before',
  'preparing a draft changes no member access and no outreach eligibility'
);
select is_empty(
  $$
    select attrelid::regclass, attname from pg_attribute
    where attrelid in (
      'public.crm_outreach_drafts'::regclass, 'public.crm_outreach_draft_revisions'::regclass,
      'public.crm_outreach_draft_recipients'::regclass
    ) and attnum > 0 and not attisdropped and attname ~ 'approv|status|sent|deliver|schedul'
  $$,
  'a draft has no approval or delivery state'
);
select table_privs_are(
  'public', table_name, role_name, privileges, format('%s has only %s on %s', role_name, privileges, table_name)
)
from unnest(array['crm_outreach_drafts', 'crm_outreach_draft_revisions', 'crm_outreach_draft_recipients']) as table_name,
  (values
    ('anon', '{}'::text[]), ('authenticated', '{SELECT}'), ('service_role', '{SELECT}')
  ) as roles(role_name, privileges);

create function pg_temp.outcome_as(p_role text, p_name text, p_sql text)
returns text
language plpgsql
as $$
declare
  v_outcome text;
begin
  perform pg_temp.sign_in(p_name);
  perform set_config('role', p_role, true);
  v_outcome := pg_temp.outcome(p_sql);
  perform set_config('role', 'none', true);
  return v_outcome;
end;
$$;

create temporary table attempts (name text, role_name text, person text, sql text, expected text);

insert into attempts
select format('%s: %s', person, name), role_name, person, format(
  'select public.revise_outreach_draft(%s, %s, %L)', second_revision.draft_id,
  case when is_stale then first_revision.revision_id else second_revision.revision_id end,
  jsonb_build_array(pg_temp.message(-62, body), pg_temp.message(-63, 'First note for three'))
), expected
from first_revision, second_revision, (values
  ('an edit of revision 1 after revision 2 is stale', 'authenticated', 'teammate', true, 'Late note for two',
   '40001|stale draft revision|crm_draft_stale_revision'),
  ('an edit that changes nothing is refused', 'authenticated', 'teammate', false, 'Edited note for two',
   '22023|outreach draft is unchanged|crm_draft_unchanged'),
  ('a member of another fixture run cannot edit', 'authenticated', 'outsider', false, 'Outside note for two',
   'P0002|outreach draft not found|crm_draft_not_found'),
  ('an anonymous caller cannot edit', 'anon', 'teammate', false, 'Anonymous note for two',
   '42501|permission denied for function revise_outreach_draft')
) as edits(name, role_name, person, is_stale, body, expected);

insert into attempts
select 'an anonymous caller cannot create a draft', 'anon', 'teammate', format(
  'select public.create_outreach_draft(%L)', jsonb_build_object('recipients', jsonb_build_array(pg_temp.message(-61, 'Note')))
), '42501|permission denied for function create_outreach_draft';

insert into attempts
select format('the author cannot %s %s', operation, table_name), 'authenticated', 'teammate', format(sql, table_name),
  format('42501|permission denied for table %s', table_name)
from unnest(array['crm_outreach_drafts', 'crm_outreach_draft_revisions', 'crm_outreach_draft_recipients']) as table_name,
  (values
    ('insert into', 'insert into public.%I default values'),
    ('update', 'update public.%I set fixture_run_id = null'),
    ('delete from', 'delete from public.%I')
  ) as operations(operation, sql);

insert into attempts
select format('the table owner cannot %s', name), 'none', 'teammate', format(sql, first_revision.revision_id), expected
from first_revision, (values
  ('update a revision', 'update public.crm_outreach_draft_revisions set actor_id = ''other'' where id = %s',
   '42501|outreach draft revisions are immutable'),
  ('delete a revision', 'delete from public.crm_outreach_draft_revisions where id = %s',
   '42501|outreach draft revisions are immutable'),
  ('update a recipient', 'update public.crm_outreach_draft_recipients set body = ''Other'' where revision_id = %s',
   '42501|outreach draft revisions are immutable'),
  ('delete a recipient', 'delete from public.crm_outreach_draft_recipients where revision_id = %s',
   '42501|outreach draft revisions are immutable'),
  ('move the draft back to revision 1',
   'update public.crm_outreach_drafts set current_revision_id = %s, current_revision_number = 1',
   '42501|an outreach draft can only advance to its next complete revision')
) as owner_writes(name, sql, expected);

select is(pg_temp.outcome_as(role_name, person, sql), expected, name) from attempts;

select bag_eq(
  'select to_jsonb(revision) from public.crm_outreach_draft_revisions as revision',
  'select to_jsonb(revision) from read_revisions as revision', 'the refused attempts leave exactly the two revisions'
);
select bag_eq(
  'select to_jsonb(recipient) from public.crm_outreach_draft_recipients as recipient',
  'select to_jsonb(recipient) from read_recipients as recipient', 'the refused attempts leave every message as it was'
);

insert into public.user_invitations (user_id) values ('00000000-0000-4000-8000-000000000012');
insert into auth.users (id, email, is_sso_user, raw_app_meta_data)
values ('00000000-0000-4000-8000-000000000012', 'approver@example.invalid', false, '{"crm_role": "approver"}');
insert into people values ('approver', '00000000-0000-4000-8000-000000000012');

create temporary table inboxes as
select name, encode(sha256(convert_to(name || '@example.invalid', 'UTF8')), 'hex') as account_id, owner, run_id
from (values
  ('first-inbox', 'teammate', null), ('second-inbox', 'teammate', null), ('run-inbox', 'outsider', 'outreach-draft-test')
) as listed(name, owner, run_id);
insert into public.crm_google_accounts (
  account_id, account_email, owner_sales_id, capabilities, status, connected_at, fixture_run_id
)
select account_id, inboxes.name || '@example.invalid', sales.id, '{https://www.googleapis.com/auth/gmail.send}',
  'connected', now(), run_id
from inboxes join people on people.name = owner join public.sales using (user_id);

create function pg_temp.inbox(p_name text)
returns text
language sql
as $$ select account_id from inboxes where name = p_name $$;

create function pg_temp.draft(p_sender_account_id text, p_body text default 'First note for one')
returns jsonb
language sql
as $$
  select jsonb_build_object(
    'recipients', jsonb_build_array(pg_temp.message(-61, p_body)), 'sender_account_id', p_sender_account_id
  );
$$;

-- These hashes were computed before a draft could name its inbox.
select is(
  (select content_hash from crm_private.parse_outreach_recipients(channel, jsonb_build_array(recipient))),
  expected, format('a %s draft that names no inbox keeps the content hash it always had', channel)
)
from (values
  ('email', pg_temp.message(-61, 'First note for one'), 'f1b12ff8b9d9484cd74dd85ceae009e54e186321251b9f17e184382b5a292a03'),
  (
    'text', '{"contact_id": -61, "recipient_address": "+1 555 010 0161", "body": "First note for one"}',
    'b2d2820e397ded1bb3619ac3e5891581c791f2f8f32b56b07c45b9afa5403f69'
  )
) as drafts(channel, recipient, expected);

create temporary table approvals (step integer, was_approved boolean, is_still_approved boolean);
create temporary table inbox_steps (step integer, draft_id bigint, revision_id bigint, content_hash text);
create function pg_temp.revise_inbox(p_step integer, p_body text, p_sender_account_id text)
returns void
language plpgsql
as $$
declare
  v_previous constant inbox_steps := (select inbox_steps from inbox_steps order by step desc limit 1);
  v_recipients constant jsonb := jsonb_build_array(pg_temp.message(-61, p_body));
begin
  perform pg_temp.sign_in('approver');
  set local role authenticated;
  perform public.decide_outreach_draft(
    v_previous.draft_id, v_previous.revision_id, v_previous.content_hash, 'approved'
  );
  reset role;
  perform pg_temp.sign_in('teammate');
  if p_sender_account_id is null then
    insert into inbox_steps
    select p_step, draft_id, revision_id, content_hash
    from public.revise_outreach_draft(v_previous.draft_id, v_previous.revision_id, v_recipients);
  else
    insert into inbox_steps
    select p_step, draft_id, revision_id, content_hash
    from public.revise_outreach_draft(v_previous.draft_id, v_previous.revision_id, v_recipients, p_sender_account_id);
  end if;
  insert into approvals
  select p_step - 1, v_previous.revision_id = approved_revision.revision_id, state.is_approved
  from public.crm_outreach_approval_state as state,
    (select revision_id from public.crm_outreach_approval_decisions where decision = 'approved' order by id desc limit 1)
      as approved_revision
  where state.draft_id = v_previous.draft_id;
end;
$$;

select pg_temp.sign_in('teammate');
insert into inbox_steps
select 1, draft_id, revision_id, content_hash from public.create_outreach_draft(pg_temp.draft(null));
select pg_temp.revise_inbox(2, 'First note for one', pg_temp.inbox('first-inbox'));
select pg_temp.revise_inbox(3, 'First note for one', pg_temp.inbox('second-inbox'));
select pg_temp.revise_inbox(4, 'Edited note for one', null);

select results_eq(
  $$
    select step, inboxes.name, revision.revision_number
    from inbox_steps join public.crm_outreach_draft_revisions as revision on revision.id = revision_id
    left join inboxes on inboxes.account_id = revision.sender_account_id order by step
  $$,
  $$ values (1, null::text, 1), (2, 'first-inbox', 2), (3, 'second-inbox', 3), (4, 'second-inbox', 4) $$,
  'choosing or changing the inbox makes a new revision, and an edit that names no inbox keeps the chosen one'
);
select is(
  (select count(distinct content_hash) from inbox_steps), 4::bigint,
  'choosing an inbox, changing it and editing the text each change the content hash'
);
select results_eq(
  'select * from approvals order by step', 'values (1, true, false), (2, true, false), (3, true, false)',
  'choosing or changing the inbox of an approved draft takes its approval away'
);
select is(
  (select content_hash from inbox_steps where step = 1),
  'f1b12ff8b9d9484cd74dd85ceae009e54e186321251b9f17e184382b5a292a03',
  'a draft created with a null inbox has the hash of one that names none'
);
select is(pg_temp.outcome_as('none', 'teammate', sql), expected, name)
from inbox_steps, lateral (values
  (
    'repeating the chosen inbox with the same message changes nothing',
    format('select public.revise_outreach_draft(%s, %s, %L, %L)', draft_id, revision_id,
      pg_temp.draft(null, 'Edited note for one') -> 'recipients', pg_temp.inbox('second-inbox')),
    '22023|outreach draft is unchanged|crm_draft_unchanged'
  ),
  (
    'a draft cannot name an inbox that was never connected',
    format('select public.create_outreach_draft(%L)', pg_temp.draft(repeat('0', 64))),
    '23503|Missing parent reference to public.crm_google_accounts'
  ),
  (
    'a draft cannot name an inbox of another fixture run',
    format('select public.create_outreach_draft(%L)', pg_temp.draft(pg_temp.inbox('run-inbox'))),
    '42501|Cross-scope reference to public.crm_google_accounts'
  ),
  (
    'a draft cannot name an inbox by its address',
    format('select public.create_outreach_draft(%L)', pg_temp.draft('first-inbox@example.invalid')),
    '22023|invalid outreach draft|crm_draft_invalid'
  ),
  (
    'a draft cannot name an inbox with a number',
    format('select public.create_outreach_draft(%L)', pg_temp.draft(null) || '{"sender_account_id": 1}'),
    '22023|invalid outreach draft|crm_draft_invalid'
  ),
  (
    'a text draft cannot name an inbox',
    format('select public.create_outreach_draft(%L)', jsonb_build_object(
      'channel', 'text', 'sender_account_id', pg_temp.inbox('first-inbox'),
      'recipients', '[{"contact_id": -61, "recipient_address": "+1 555 010 0161", "body": "Note"}]'::jsonb
    )),
    '22023|invalid outreach draft|crm_draft_invalid'
  )
) as refused(name, sql, expected)
where step = 4;

insert into public.crm_outreach_drafts (channel, created_by_actor_type, created_by_actor_id) values ('text', 'system', 'owner');
select is(
  pg_temp.outcome(format(
    $$
      insert into public.crm_outreach_draft_revisions (
        draft_id, revision_number, content_hash, recipient_count, actor_type, actor_id, sender_account_id
      )
      select id, 1, repeat('0', 64), 1, 'system', 'owner', %L
      from public.crm_outreach_drafts where channel = 'text'
    $$, pg_temp.inbox('first-inbox')
  )),
  '22023|invalid outreach draft|crm_draft_invalid', 'the table owner cannot give a text draft an inbox either'
);
select is(
  (select count(*) from pg_proc where oid::regproc::text in (
    'crm_private.parse_outreach_recipients', 'crm_private.append_outreach_revision', 'revise_outreach_draft'
  )),
  3::bigint, 'each function that gained the inbox has one signature'
);

select is(
  array[crm_private.is_sales_summary(content), crm_private.is_safe_outreach_text(content)],
  array[not is_refused, not is_refused],
  format('%s is %s', name, case when is_refused then 'refused' else 'accepted' end)
)
from (
  select format('a reply line with %s', blank), format(E'On%sTue, Example%swrote:', blank_char, blank_char), true
  from (values
    ('U+0020', ' '), ('U+0085', E'\u0085'), ('U+00A0', E'\u00a0'), ('U+200B', E'\u200b'), ('U+202F', E'\u202f'),
    ('U+2800', E'\u2800'), ('U+3000', E'\u3000')
  ) as blanks(blank, blank_char)
  union all
  select format('a quote after %s', blank), format(E'Noted%s> Synthetic quote', blank_chars), true
  from (values
    ('a newline', E'\n'), ('a carriage return', E'\r'), ('U+2028', E'\u2028'), ('U+2029', E'\u2029'),
    ('a newline and U+00A0', E'\n\u00a0'), ('a newline and U+200B', E'\n\u200b'),
    ('a newline and U+200F', E'\n\u200f'), ('a newline and U+3000', E'\n\u3000')
  ) as blanks(blank, blank_chars)
  union all values
    ('a reply line with U+00A0 after On only', E'On\u00a0Tue, Example wrote:', true),
    ('a quote that starts with U+00A0', E'\u00a0> Synthetic quote', true),
    ('a comparison', E'Costs\u00a0> 5% of awards', false),
    ('prose about a call', E'On\u00a0call, they wrote back quickly', false),
    ('a word that contains on', E'Common\u00a0ground, as Example wrote: agreed', false)
) as texts(name, content, is_refused);

select * from finish();

rollback;

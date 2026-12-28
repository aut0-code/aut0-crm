begin;

create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
set local search_path = public, extensions;

select plan(41);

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

select * from finish();

rollback;

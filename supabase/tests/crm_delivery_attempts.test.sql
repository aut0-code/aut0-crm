begin;

create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
set local search_path = public, extensions;

select no_plan();

create function pg_temp.recipients(p_contact_id bigint, p_body text default 'Test note')
returns jsonb
language sql
as $$
  select jsonb_build_array(jsonb_build_object(
    'contact_id', p_contact_id, 'recipient_address', 'test@example.invalid', 'subject', 'Test', 'body', p_body
  ));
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

create function pg_temp.not_approved()
returns text
language sql
as $$ select '42501|only the approved current draft revision can be delivered|crm_delivery_not_approved' $$;

create function pg_temp.immutable()
returns text
language sql
as $$ select '42501|a delivery attempt can only be settled once|crm_delivery_attempt_immutable' $$;

create temporary table race_sessions (name text primary key, role_name text, user_id uuid, app_metadata jsonb);
insert into race_sessions values
  ('member', 'authenticated', '00000000-0000-4000-8000-000000034901', '{}'),
  ('approver', 'authenticated', '00000000-0000-4000-8000-000000034902', '{"crm_role": "approver"}'),
  ('first sender', 'service_role', null, null),
  ('second sender', 'service_role', null, null);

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

    alter table public.crm_delivery_attempts disable trigger user;
    alter table public.crm_outreach_approval_decisions disable trigger user;
    alter table public.crm_outreach_draft_recipients disable trigger user;
    alter table public.crm_outreach_draft_revisions disable trigger user;
    alter table public.crm_outreach_drafts disable trigger user;
    delete from public.crm_delivery_attempts where draft_id in (select id from race_drafts);
    delete from public.crm_outreach_approval_decisions where draft_id in (select id from race_drafts);
    delete from public.crm_outreach_draft_recipients where revision_id in (
      select id from public.crm_outreach_draft_revisions where draft_id in (select id from race_drafts)
    );
    update public.crm_outreach_drafts set current_revision_id = null, current_revision_number = 0
    where id in (select id from race_drafts);
    delete from public.crm_outreach_draft_revisions where draft_id in (select id from race_drafts);
    delete from public.crm_outreach_drafts where id in (select id from race_drafts);
    alter table public.crm_delivery_attempts enable trigger user;
    alter table public.crm_outreach_approval_decisions enable trigger user;
    alter table public.crm_outreach_draft_recipients enable trigger user;
    alter table public.crm_outreach_draft_revisions enable trigger user;
    alter table public.crm_outreach_drafts enable trigger user;

    delete from public.contacts where id = -3490;
    alter table public.sales disable trigger crm_audit_sales;
    delete from public.sales where id in (select id from race_sales);
    alter table public.sales enable trigger crm_audit_sales;
    delete from auth.users where id in (select user_id from race_users);
    delete from public.crm_audit_events
    where (entity_type = 'contacts' and entity_id = -3490)
      or (entity_type = 'sales' and entity_id in (select id from race_sales));
  $sql$, (select array_agg(user_id) from race_sessions where user_id is not null)));
end;
$$;

create function pg_temp.commit_approved_draft()
returns public.crm_outreach_draft_revisions
language plpgsql
as $$
declare
  v_revision_id bigint;
  v_revision public.crm_outreach_draft_revisions;
begin
  perform pg_temp.remove_race_rows();
  perform dblink_exec('other', format(
    'insert into auth.users (id, email, is_sso_user, raw_app_meta_data) values (%L, %L, true, %L)',
    user_id, format('race%s@example.invalid', right(user_id::text, 5)), app_metadata
  )) from race_sessions where user_id is not null;
  perform dblink_exec('other', $sql$ insert into public.contacts (id, first_name, avatar) values (-3490, 'Race', '{}') $sql$);
  select revision_id into v_revision_id
  from dblink('member', format(
    'select revision_id from public.create_outreach_draft(%L)',
    jsonb_build_object('recipients', pg_temp.recipients(-3490))
  )) as created(revision_id bigint);
  select * into v_revision from public.crm_outreach_draft_revisions where id = v_revision_id;
  perform * from dblink('approver', format(
    'select id from public.decide_outreach_draft(%s, %s, %L, %L)',
    v_revision.draft_id, v_revision.id, v_revision.content_hash, 'approved'
  )) as decided(id bigint);
  return v_revision;
end;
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

create function pg_temp.race_to_claim(p_first text, p_ending text, p_isolation text)
returns table (new_claims integer, second_outcome text, live_attempts integer, attempts integer)
language plpgsql
as $$
declare
  v_revision public.crm_outreach_draft_revisions;
  v_claim_sql text;
  v_first jsonb;
  v_second jsonb;
begin
  v_revision := pg_temp.commit_approved_draft();
  v_claim_sql := format(
    'select to_jsonb(claimed) from public.claim_delivery_attempt(%s, %s, %L) as claimed',
    v_revision.draft_id, v_revision.id, v_revision.content_hash
  );
  perform dblink_exec(p_first, 'begin');
  select result into v_first from dblink(p_first, case p_first
    when 'member' then format(
      'select to_jsonb(revised) from public.revise_outreach_draft(%s, %s, %L) as revised',
      v_revision.draft_id, v_revision.id, pg_temp.recipients(-3490, 'Edited note')
    )
    else v_claim_sql
  end) as written(result jsonb);
  perform dblink_exec('second sender', 'begin isolation level ' || p_isolation);
  perform dblink_send_query('second sender', v_claim_sql);
  perform pg_temp.wait_until_blocked('second sender', p_first);
  perform dblink_exec(p_first, p_ending);

  begin
    select result into v_second from dblink_get_result('second sender') as claimed(result jsonb);
    second_outcome := concat_ws(' ', v_second ->> 'state', case
      when (v_second ->> 'is_new')::boolean then 'new'
      when v_second -> 'attempt_id' = v_first -> 'attempt_id' then 'first'
    end);
  exception when insufficient_privilege or unique_violation then
    second_outcome := sqlerrm;
  end;
  perform * from dblink_get_result('second sender') as drained(result jsonb);
  perform dblink_exec('second sender', 'commit');

  new_claims := (p_ending = 'commit' and coalesce((v_first ->> 'is_new')::boolean, false))::integer
    + coalesce((v_second ->> 'is_new')::boolean, false)::integer;
  select count(*) filter (where stored.state <> 'failed'), count(*) into live_attempts, attempts
  from public.crm_delivery_attempts as stored where stored.revision_id = v_revision.id;
  perform pg_temp.remove_race_rows();
  return next;
exception when others then
  perform dblink_disconnect(name) from race_sessions;
  perform pg_temp.remove_race_rows();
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
from (select 'other' as session_name union all select name from race_sessions) as sessions;
create temporary table dblink_pids as
select name as session_name, pid from race_sessions, dblink(name, 'select pg_backend_pid()') as session(pid integer);
select dblink_exec(name, format(
  'set request.jwt.claims = %L; set role %I',
  jsonb_strip_nulls(jsonb_build_object('sub', user_id, 'role', role_name, 'app_metadata', app_metadata)), role_name
))
from race_sessions;

-- The cleanup needs table locks that this transaction would block after its own first write, so
-- every race runs before the fixtures below.
select results_eq(
  format('select * from pg_temp.race_to_claim(%L, %L, %L)', first_session, ending, isolation),
  format('values (%s, %L::text, %s, %s)', new_claims, second_outcome, live_attempts, live_attempts),
  name
)
from (values
  (
    'a claim that waited for a committed claim returns that attempt and adds none',
    'first sender', 'commit', 'read committed', 1, 'claimed first', 1
  ),
  (
    'a claim that waited for a rolled back claim becomes the one attempt',
    'first sender', 'rollback', 'read committed', 1, 'claimed new', 1
  ),
  (
    'a claim whose snapshot cannot show the attempt that blocked it fails and adds none',
    'first sender', 'commit', 'repeatable read', 1,
    'duplicate key value violates unique constraint "crm_delivery_attempts_live_key"', 1
  ),
  (
    'a claim that waited for a committed edit is refused and adds no attempt',
    'member', 'commit', 'read committed', 0, 'only the approved current draft revision can be delivered', 0
  ),
  (
    'a claim that waited for a rolled back edit is accepted',
    'member', 'rollback', 'read committed', 1, 'claimed new', 1
  )
) as races(name, first_session, ending, isolation, new_claims, second_outcome, live_attempts);

select dblink_disconnect(session_name)
from (select 'other' as session_name union all select name from race_sessions) as sessions;

create temporary table people (name text primary key, user_id uuid, app_metadata jsonb, run_id text);
insert into people
select name, ('00000000-0000-4000-8000-0000000349' || (10 + position)::text)::uuid, app_metadata, run_id
from (values
  (1, 'bootstrap', '{}'::jsonb, null),
  (2, 'member', '{}', null),
  (3, 'approver', '{"crm_role": "approver"}', null),
  (4, 'run member', '{}', 'delivery-attempt-test'),
  (5, 'run approver', '{"crm_role": "approver"}', 'delivery-attempt-test'),
  (6, 'member of another run', '{}', 'delivery-attempt-other'),
  (7, 'uninvited user', '{}', null)
) as listed(position, name, app_metadata, run_id);

insert into public.fixture_runs (run_id) values ('delivery-attempt-test'), ('delivery-attempt-other');
insert into public.user_invitations (user_id)
select user_id from people where name not in ('bootstrap', 'uninvited user');
insert into auth.users (id, email, is_sso_user, raw_app_meta_data)
select user_id, format('person%s@example.invalid', right(user_id::text, 5)), false, app_metadata
from people where name <> 'uninvited user' order by user_id;
update public.sales set fixture_run_id = people.run_id
from people where people.user_id = sales.user_id and people.run_id is not null;
insert into public.contacts (id, first_name, avatar, fixture_run_id) values
  (-3491, 'Ordinary', '{}', null), (-3492, 'Run', '{}', 'delivery-attempt-test'),
  (-3493, 'First', '{}', null), (-3494, 'Second', '{}', null), (-3495, 'Third', '{}', null);

create function pg_temp.become(p_person text, p_role text)
returns void
language sql
as $$
  select set_config('request.jwt.claims', jsonb_build_object(
    'sub', user_id, 'role', p_role, 'app_metadata', app_metadata
  )::text, true)
  from people where name = p_person;
  select set_config('role', p_role, true);
$$;

create function pg_temp.outcome_as(p_role text, p_sql text)
returns text
language plpgsql
as $$
declare
  v_outcome text;
begin
  perform pg_temp.become('approver', p_role);
  v_outcome := pg_temp.outcome(p_sql);
  perform set_config('role', 'none', true);
  return v_outcome;
end;
$$;
grant execute on function pg_temp.outcome(text), pg_temp.recipients(bigint, text) to anon, authenticated, service_role;

create temporary table prepared (name text primary key, draft_id bigint, revision_id bigint, content_hash text);
create function pg_temp.prepare(
  p_name text, p_decision text, p_member text default 'member', p_approver text default 'approver',
  p_recipients jsonb default pg_temp.recipients(-3491)
)
returns void
language plpgsql
as $$
declare
  v_draft record;
begin
  perform pg_temp.become(p_member, 'authenticated');
  select * into v_draft
  from public.create_outreach_draft(jsonb_build_object('recipients', p_recipients));
  perform set_config('role', 'none', true);
  if p_decision is not null then
    perform pg_temp.become(p_approver, 'authenticated');
    perform public.decide_outreach_draft(v_draft.draft_id, v_draft.revision_id, v_draft.content_hash, p_decision);
    perform set_config('role', 'none', true);
  end if;
  insert into prepared values (p_name, v_draft.draft_id, v_draft.revision_id, v_draft.content_hash);
end;
$$;

create function pg_temp.claim_sql(p_draft_id bigint, p_revision_id bigint, p_content_hash text)
returns text
language sql
as $$
  select format('select * from public.claim_delivery_attempt(%L, %L, %L)', p_draft_id, p_revision_id, p_content_hash);
$$;

create function pg_temp.claim(p_name text, p_contact_id bigint)
returns table (attempt_id bigint, state text, is_new boolean)
language plpgsql
as $$
declare
  v_draft constant prepared := (select prepared from prepared where name = p_name);
begin
  perform set_config('role', 'service_role', true);
  return query select * from public.claim_delivery_attempt(
    v_draft.draft_id, v_draft.revision_id, v_draft.content_hash, p_contact_id
  );
  perform set_config('role', 'none', true);
end;
$$;

create function pg_temp.claim(p_name text)
returns table (attempt_id bigint, state text, is_new boolean)
language plpgsql
as $$
declare
  v_sql constant text := (select pg_temp.claim_sql(draft_id, revision_id, content_hash) from prepared where name = p_name);
begin
  perform set_config('role', 'service_role', true);
  return query execute v_sql;
  perform set_config('role', 'none', true);
end;
$$;

create function pg_temp.settle(p_attempt_id bigint, p_state text, p_failure_code text default null)
returns public.crm_delivery_attempts
language plpgsql
as $$
declare
  v_attempt public.crm_delivery_attempts;
begin
  perform set_config('role', 'service_role', true);
  v_attempt := public.settle_delivery_attempt(p_attempt_id, p_state, p_failure_code);
  perform set_config('role', 'none', true);
  return v_attempt;
end;
$$;

select pg_temp.prepare(name, decision)
from (values
  ('undecided', null), ('rejected', 'rejected'), ('edited', 'approved'), ('claimed', 'approved'), ('sent', 'approved'),
  ('failed', 'approved'), ('reconciling', 'approved'), ('unguarded', 'approved')
) as drafts(name, decision);
select pg_temp.prepare('run', 'approved', 'run member', 'run approver', pg_temp.recipients(-3492));
select pg_temp.prepare(
  'group', 'approved',
  p_recipients => pg_temp.recipients(-3493) || pg_temp.recipients(-3494) || pg_temp.recipients(-3495)
);

grant select on prepared to authenticated;
select pg_temp.become('member', 'authenticated');
create temporary table edited as
select revised.*
from prepared, public.revise_outreach_draft(draft_id, revision_id, pg_temp.recipients(-3491, 'Edited note')) as revised
where name = 'edited';
reset role;

select is(
  pg_temp.outcome_as('service_role', pg_temp.claim_sql(refused.draft_id, refused.revision_id, refused.content_hash)),
  pg_temp.not_approved(), format('%s cannot be claimed', refused.name)
)
from (
  select 'an undecided revision' as name, draft_id, revision_id, content_hash from prepared where name = 'undecided'
  union all select 'a rejected revision', draft_id, revision_id, content_hash from prepared where name = 'rejected'
  union all select 'an approved revision that an edit replaced', draft_id, revision_id, content_hash from prepared where name = 'edited'
  union all select 'the unapproved edit of an approved revision', draft_id, revision_id, content_hash from edited
  union all select 'an approved revision with a stale hash', draft_id, revision_id, repeat('0', 64) from prepared where name = 'claimed'
  union all select 'an approved revision with no hash', draft_id, revision_id, null from prepared where name = 'claimed'
  union all select 'an approved draft with no revision', draft_id, null, content_hash from prepared where name = 'claimed'
  union all select 'a draft that does not exist', -1, revision_id, content_hash from prepared where name = 'claimed'
) as refused;
select is(
  pg_temp.outcome_as('service_role', format(
    'select * from public.claim_delivery_attempt(%s, %s, %L, %L)', draft_id, revision_id, content_hash, contact_id
  )),
  expected, format('a claim of the %s draft is refused for %s', prepared.name, refused.name)
)
from prepared join (values
  ('group', 'no named recipient', null::bigint,
   '22023|name the recipient of a draft with more than one|crm_delivery_recipient_required'),
  ('group', 'a contact who is not a recipient', -3491,
   '22023|the contact is not a recipient of this revision|crm_delivery_recipient_not_found'),
  ('claimed', 'a contact who is not its sole recipient', -3493,
   '22023|the contact is not a recipient of this revision|crm_delivery_recipient_not_found')
) as refused(draft, name, contact_id, expected) on refused.draft = prepared.name;
select is_empty('select * from public.crm_delivery_attempts', 'no refused claim leaves an attempt');

create temporary table claims as
select prepared.name, claimed.*
from prepared, pg_temp.claim(prepared.name) as claimed
where prepared.name in ('claimed', 'sent', 'failed', 'reconciling', 'run');
select results_eq(
  $$
    select name, claims.state, is_new, attempt.draft_id, attempt.revision_id, attempt.contact_id, attempt.content_hash, attempt.state,
      failure_code, claimed_at, settled_at, fixture_run_id
    from claims join public.crm_delivery_attempts as attempt on attempt.id = attempt_id order by name
  $$,
  $$
    select name, 'claimed', true, draft_id, revision_id, case when name = 'run' then -3492 else -3491 end::bigint, content_hash, 'claimed',
      null::text, now(), null::timestamptz, case when name = 'run' then 'delivery-attempt-test' end
    from prepared where name in ('claimed', 'sent', 'failed', 'reconciling', 'run') order by name
  $$,
  'the first claim of an approved current revision records one attempt for its sole recipient'
);

select results_eq(
  format('select draft_id, state, failure_code, settled_at from pg_temp.settle(%s, %L, %L)', attempt_id, claims.name, failure_code),
  format('select draft_id, %L::text, %L::text, now() from prepared where name = %L', claims.name, failure_code, claims.name),
  format('a claimed attempt can be settled as %s', claims.name)
)
from claims join (values
  ('sent', null), ('failed', 'transport_rejected'), ('reconciling', 'acceptance_unknown')
) as settled(name, failure_code) using (name);
create temporary table settled_attempts as select * from public.crm_delivery_attempts;

select results_eq(
  format('select * from pg_temp.claim(%L)', name),
  format('values (%s::bigint, %L::text, false)', attempt_id, name),
  format('a later claim returns the %s attempt', name)
)
from claims where name in ('claimed', 'sent', 'reconciling');
select results_eq(
  'select * from public.crm_delivery_attempts order by id', 'select * from settled_attempts order by id',
  'a later claim of a live attempt adds no row and changes none'
);

create temporary table reclaimed as select * from pg_temp.claim('failed');
select results_eq(
  $$ select reclaimed.state, reclaimed.is_new, reclaimed.attempt_id <> claims.attempt_id from reclaimed, claims where name = 'failed' $$,
  $$ values ('claimed'::text, true, true) $$, 'a claim after a failed attempt starts a new attempt'
);
select results_eq(
  $$
    select * from public.crm_delivery_attempts as attempt
    where not exists (select 1 from reclaimed where attempt_id = attempt.id) order by id
  $$,
  'select * from settled_attempts order by id', 'the new attempt leaves the failed one unchanged'
);
select results_eq(
  $$
    select attempt.state from public.crm_delivery_attempts as attempt join prepared using (revision_id)
    where prepared.name = 'failed' order by attempt.id
  $$,
  $$ values ('failed'::text), ('claimed') $$, 'the revision has its failed attempt and one live attempt'
);

create temporary table stored_attempts as select * from public.crm_delivery_attempts;
select is(
  pg_temp.outcome_as(writer.role_name, format(writer.sql, attempt_id, target, failure_code)),
  pg_temp.immutable(), format('%s cannot move a %s attempt to %s', writer.name, claims.name, target)
)
from claims,
  (values ('claimed', null), ('sent', null), ('failed', 'retry_code'), ('reconciling', 'retry_code')) as targets(target, failure_code),
  (values
    ('the RPC', 'service_role', 'select public.settle_delivery_attempt(%s, %L, %L)'),
    (
      'the table owner', 'none',
      'update public.crm_delivery_attempts set state = %2$L, failure_code = %3$L, settled_at = case when %2$L <> ''claimed'' then now() end where id = %1$s'
    )
  ) as writer(name, role_name, sql)
where claims.name in ('sent', 'failed') or (claims.name = 'reconciling' and target <> 'sent');

select is(
  pg_temp.outcome_as('service_role', format('select public.settle_delivery_attempt(%s, %L, %L)', attempt_id, target, failure_code)),
  expected, format('a claimed attempt cannot be settled with %s', refused.name)
)
from claims, (values
  ('the claimed state', 'claimed', null, pg_temp.immutable()),
  ('an unknown state', 'delivered', null, pg_temp.immutable()),
  ('no state', null, null, pg_temp.immutable())
) as refused(name, target, failure_code, expected)
where claims.name = 'claimed';
select throws_ok(
  format('select pg_temp.settle(%s, %L, %L)', attempt_id, target, failure_code), '23514', null,
  format('a claimed attempt cannot be settled as %s', refused.name)
)
from claims, (values
  ('failed with no code', 'failed', null), ('reconciling with no code', 'reconciling', null),
  ('sent with a failure code', 'sent', 'transport_rejected'), ('failed with free text', 'failed', 'Rejected test@example.invalid')
) as refused(name, target, failure_code)
where claims.name = 'claimed';
select is(
  pg_temp.outcome_as('service_role', $$ select public.settle_delivery_attempt(-1, 'sent') $$),
  'P0002|delivery attempt not found|crm_delivery_attempt_not_found', 'an attempt that does not exist cannot be settled'
);

select is(
  pg_temp.outcome(format(
    'update public.crm_delivery_attempts set state = ''sent'', failure_code = null, settled_at = now(), %s where id = %s',
    change, attempt_id
  )),
  pg_temp.immutable(), format('settling a %s attempt as sent cannot also set %s', claims.name, change)
)
from claims, prepared as other, unnest(array[
  'id = default', format('draft_id = %s', other.draft_id), format('revision_id = %s', other.revision_id),
  'contact_id = -3493', format('content_hash = %L', repeat('0', 64)), 'claimed_at = ''2001-01-01''',
  'fixture_run_id = ''delivery-attempt-test'''
]) as change
where claims.name in ('claimed', 'reconciling') and other.name = 'undecided';
select is(pg_temp.outcome(sql), pg_temp.immutable(), format('the table owner cannot run: %s', sql))
from unnest(array['delete from public.crm_delivery_attempts', 'truncate public.crm_delivery_attempts']) as sql;

select is(
  pg_temp.outcome_as(role_name, sql), format('42501|permission denied for %s', target), format('%s cannot run: %s', role_name, sql)
)
from unnest(array['anon', 'authenticated', 'service_role']) as role_name, (values
  ('function claim_delivery_attempt', 'select public.claim_delivery_attempt(1, 1, ''hash'')'),
  ('function settle_delivery_attempt', 'select public.settle_delivery_attempt(1, ''sent'')'),
  (
    'table crm_delivery_attempts',
    'insert into public.crm_delivery_attempts (draft_id, revision_id, content_hash, state) values (1, 1, ''hash'', ''claimed'')'
  ),
  ('table crm_delivery_attempts', 'update public.crm_delivery_attempts set state = ''sent'''),
  ('table crm_delivery_attempts', 'delete from public.crm_delivery_attempts'),
  ('table crm_delivery_attempts', 'truncate public.crm_delivery_attempts')
) as denied(target, sql)
where role_name <> 'service_role' or target like 'table %';
select results_eq(
  'select * from public.crm_delivery_attempts order by id', 'select * from stored_attempts order by id',
  'the refused writes leave every attempt as it was'
);

select table_privs_are(
  'public', 'crm_delivery_attempts', role_name, privileges, format('%s has only %s on the table', role_name, privileges)
)
from (values ('anon', '{}'::text[]), ('authenticated', '{SELECT}'), ('service_role', '{SELECT}')) as roles(role_name, privileges);
select function_privs_are(
  'public', function_name, arguments, role_name, privileges, format('%s has only %s on %s', role_name, privileges, function_name)
)
from (values
  ('claim_delivery_attempt', array['bigint', 'bigint', 'text', 'bigint']), ('settle_delivery_attempt', array['bigint', 'text', 'text'])
) as functions(function_name, arguments),
(values ('anon', '{}'::text[]), ('authenticated', '{}'), ('service_role', '{EXECUTE}')) as roles(role_name, privileges);
select hasnt_function(
  'public', 'claim_delivery_attempt', array['bigint', 'bigint', 'text'], 'a revision can no longer be claimed as a whole'
);
select columns_are('public', 'crm_delivery_attempts', array[
  'id', 'draft_id', 'revision_id', 'contact_id', 'content_hash', 'state', 'failure_code', 'claimed_at', 'settled_at',
  'fixture_run_id'
], 'an attempt has no address, subject or body');

create temporary table reads (name text, attempt_id bigint);
grant insert on reads to authenticated;
create function pg_temp.read_as(p_person text)
returns void
language plpgsql
as $$
begin
  perform pg_temp.become(p_person, 'authenticated');
  insert into reads select p_person, id from public.crm_delivery_attempts;
  perform set_config('role', 'none', true);
end;
$$;
select pg_temp.read_as(name) from people where name in ('member', 'run member', 'member of another run', 'uninvited user');
select results_eq(
  'select name, attempt_id from reads order by name, attempt_id',
  $$
    select case when fixture_run_id is null then 'member' else 'run member' end as name, id
    from public.crm_delivery_attempts order by name, id
  $$,
  'a member reads only the attempts of their own scope; another run and an uninvited user read none'
);

create temporary table unguarded_claims (step text, attempt_id bigint, state text, is_new boolean);
savepoint unguarded;
drop index public.crm_delivery_attempts_live_key;
insert into unguarded_claims select 'first', * from pg_temp.claim('unguarded');
insert into unguarded_claims select 'second', * from pg_temp.claim('unguarded');
select results_eq(
  'select step, is_new from unguarded_claims order by step', $$ values ('first'::text, true), ('second', true) $$,
  'negative control: without the live index, two claims of one revision are both new'
);
select results_eq(
  $$
    select count(*)::integer, count(distinct attempt.id)::integer
    from public.crm_delivery_attempts as attempt join prepared using (revision_id)
    where prepared.name = 'unguarded' and attempt.state <> 'failed'
  $$,
  'values (2, 2)', 'negative control: without the live index, the revision has two live attempts'
);
rollback to savepoint unguarded;
insert into unguarded_claims select 'first', * from pg_temp.claim('unguarded');
insert into unguarded_claims select 'second', * from pg_temp.claim('unguarded');
select results_eq(
  'select step, is_new, attempt_id = min(attempt_id) over () from unguarded_claims order by step',
  $$ values ('first'::text, true, true), ('second', false, true) $$,
  'negative control: with the live index restored, a duplicate claim returns the first attempt'
);

select throws_ok(
  format('select pg_temp.settle(%s, ''sent'', ''acceptance_unknown'')', attempt_id), '23514', null,
  'a reconciling attempt cannot be settled as sent with a failure code'
)
from claims where name = 'reconciling';
select results_eq(
  format('select state, failure_code, settled_at from pg_temp.settle(%s, ''sent'')', attempt_id),
  $$ values ('sent'::text, null::text, now()) $$,
  'a reconciling attempt can be settled as sent, which clears its failure code'
)
from claims where name = 'reconciling';
select is(
  pg_temp.outcome_as('service_role', format('select public.settle_delivery_attempt(%s, %L, %L)', attempt_id, target, failure_code)),
  pg_temp.immutable(), format('an attempt reconciled as sent cannot move to %s', target)
)
from claims, (values
  ('claimed', null), ('sent', null), ('failed', 'retry_code'), ('reconciling', 'retry_code')
) as targets(target, failure_code)
where claims.name = 'reconciling';

create function pg_temp.group_attempts()
returns table (contact_id bigint, states text[])
language sql
as $$
  select attempt.contact_id, array_agg(attempt.state order by attempt.id)
  from public.crm_delivery_attempts as attempt join prepared using (revision_id)
  where prepared.name = 'group' group by attempt.contact_id order by attempt.contact_id desc;
$$;

create temporary table group_claims as
select contact_id, claimed.*
from unnest(array[-3493, -3494, -3495]::bigint[]) as contact_id, pg_temp.claim('group', contact_id) as claimed;
select results_eq(
  'select contact_id, state, is_new from group_claims order by contact_id desc',
  $$ values (-3493::bigint, 'claimed'::text, true), (-3494, 'claimed', true), (-3495, 'claimed', true) $$,
  'each recipient of one approved revision gets an attempt of their own'
);
select pg_temp.settle(
  attempt_id, case contact_id when -3494 then 'failed' else 'sent' end,
  case contact_id when -3494 then 'transport_rejected' end
)
from group_claims;
select results_eq(
  $$
    select contact_id, claimed.state, claimed.is_new, claimed.attempt_id = group_claims.attempt_id
    from group_claims, pg_temp.claim('group', contact_id) as claimed order by contact_id desc
  $$,
  $$ values (-3493::bigint, 'sent'::text, false, true), (-3494, 'claimed', true, false), (-3495, 'sent', false, true) $$,
  'after two sends and a failure, only the failed recipient can be claimed again'
);
select results_eq(
  'select * from pg_temp.group_attempts()',
  $$ values (-3493::bigint, array['sent']), (-3494, array['failed', 'claimed']), (-3495, array['sent']) $$,
  'the retry adds one attempt for the failed recipient and leaves the sent ones alone'
);
select throws_ok(
  $$
    insert into public.crm_delivery_attempts (draft_id, revision_id, contact_id, content_hash, state)
    select draft_id, revision_id, -3493, content_hash, 'claimed' from prepared where name = 'group'
  $$,
  '23505', 'duplicate key value violates unique constraint "crm_delivery_attempts_live_key"',
  'the live index itself refuses a second live attempt for a recipient'
);
select throws_ok(
  $$
    insert into public.crm_delivery_attempts (draft_id, revision_id, contact_id, content_hash, state)
    select draft_id, revision_id, -3491, content_hash, 'claimed' from prepared where name = 'group'
  $$,
  '23503', null, 'an attempt must name a recipient of its revision'
);

select * from finish();
rollback;

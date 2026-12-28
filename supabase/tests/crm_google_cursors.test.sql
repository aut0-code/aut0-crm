begin;

create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
set local search_path = public, extensions;

select plan(109);

insert into public.user_invitations (user_id) values
  ('00000000-0000-4000-8000-000000000002'),
  ('00000000-0000-4000-8000-000000000003');

insert into auth.users (id, email, is_sso_user) values
  ('00000000-0000-4000-8000-000000000001', 'bootstrap@example.test', false),
  ('00000000-0000-4000-8000-000000000002', 'member@example.test', false),
  ('00000000-0000-4000-8000-000000000003', 'disabled@example.test', false);

update public.sales set disabled = true where user_id = '00000000-0000-4000-8000-000000000003';

create function pg_temp.result_or_error_as(p_role text, p_uid uuid, p_sql text)
returns jsonb
language plpgsql
as $$
declare
  v_result jsonb;
  v_hint text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', p_role)::text, true);
  execute format('set local role %I', p_role);
  execute p_sql into v_result;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return v_result;
exception when others then
  get stacked diagnostics v_hint = pg_exception_hint;
  return jsonb_strip_nulls(jsonb_build_object('error', sqlstate, 'hint', substring(v_hint from '^crm_[a-z_]+$')));
end;
$$;

create function pg_temp.account(p_letter text)
returns text
language sql
as $$ select repeat(p_letter, 64) $$;

create function pg_temp.claim(p_letter text, p_source text, p_lease_seconds int default 300)
returns jsonb
language sql
as $$
  select pg_temp.result_or_error_as('service_role', null, format(
    'select to_jsonb(claimed) from crm_private.claim_google_sync_stream(%L, %L, %L) as claimed',
    pg_temp.account(p_letter), p_source, p_lease_seconds
  ));
$$;

create function pg_temp.advance(
  p_letter text, p_source text, p_lease_id text, p_page_token text, p_checkpoint text, p_is_run_complete boolean
)
returns jsonb
language sql
as $$
  select pg_temp.result_or_error_as('service_role', null, format(
    'select to_jsonb(%L::text) from crm_private.advance_google_sync_cursor(%L, %L, %L, %L, %L, %L)',
    'done', pg_temp.account(p_letter), p_source, p_lease_id, p_page_token, p_checkpoint, p_is_run_complete
  ));
$$;

create function pg_temp.fail(
  p_letter text, p_source text, p_lease_id text, p_error_code text,
  p_retry_after_seconds int default 120, p_should_reset_cursor boolean default false
)
returns jsonb
language sql
as $$
  select pg_temp.result_or_error_as('service_role', null, format(
    'select to_jsonb(%L::text) from crm_private.fail_google_sync_stream(%L, %L, %L, %L, %L, %L)',
    'done', pg_temp.account(p_letter), p_source, p_lease_id, p_error_code, p_retry_after_seconds, p_should_reset_cursor
  ));
$$;

create function pg_temp.stream(p_letter text, p_source text)
returns jsonb
language sql
as $$
  select to_jsonb(cursors) from public.crm_google_sync_cursors as cursors
  where account_id = pg_temp.account(p_letter) and source = p_source;
$$;

create function pg_temp.lease_of(p_letter text, p_source text)
returns text
language sql
as $$ select pg_temp.stream(p_letter, p_source) ->> 'lease_id' $$;

create function pg_temp.other_streams(p_letter text, p_source text)
returns jsonb
language sql
as $$
  select jsonb_agg(to_jsonb(cursors) order by account_id, source)
  from public.crm_google_sync_cursors as cursors
  where (account_id, source) <> (pg_temp.account(p_letter), p_source);
$$;

create function pg_temp.minutes_from_now(p_time timestamptz)
returns numeric
language sql
as $$ select round(extract(epoch from p_time - clock_timestamp()) / 60) $$;

-- Times are in whole minutes from now, because the clock moves between a call and its check.
create function pg_temp.timed_stream(p_letter text, p_source text)
returns jsonb
language sql
as $$
  select to_jsonb(cursors) || jsonb_build_object(
    'next_attempt_at', pg_temp.minutes_from_now(next_attempt_at),
    'lease_expires_at', pg_temp.minutes_from_now(lease_expires_at),
    'last_synced_at', pg_temp.minutes_from_now(last_synced_at),
    'updated_at', pg_temp.minutes_from_now(updated_at)
  )
  from public.crm_google_sync_cursors as cursors
  where account_id = pg_temp.account(p_letter) and source = p_source;
$$;

-- Long waits are skipped by backdating a row.
create function pg_temp.let_time_pass(p_letter text, p_source text, p_elapsed interval)
returns void
language sql
as $$
  update public.crm_google_sync_cursors set
    lease_expires_at = lease_expires_at - p_elapsed,
    next_attempt_at = next_attempt_at - p_elapsed,
    updated_at = updated_at - p_elapsed
  where account_id = pg_temp.account(p_letter) and source = p_source;
$$;

create temporary table saved (name text primary key, value jsonb);

create function pg_temp.save(p_name text, p_value jsonb)
returns void
language sql
as $$
  insert into saved values (p_name, p_value)
  on conflict (name) do update set value = excluded.value;
$$;

create function pg_temp.saved(p_name text)
returns jsonb
language sql
as $$ select value from saved where name = p_name $$;

select columns_are(
  'public', 'crm_google_sync_cursors',
  array[
    'account_id', 'source', 'checkpoint', 'page_token', 'status', 'failure_count', 'next_attempt_at',
    'last_error_code', 'lease_id', 'lease_expires_at', 'last_synced_at', 'updated_at'
  ],
  'the table has no column for item data or an address'
);

select is(
  (select count(distinct pg_temp.claim(letter, source) ->> 'lease_id')
   from unnest(array['a', 'b']) as letter cross join unnest(array['gmail', 'calendar']) as source),
  4::bigint, 'each of two accounts and both sources gets its own lease'
);
select is(
  (select jsonb_agg(jsonb_build_array(left(account_id, 1), source, status, checkpoint, page_token) order by account_id, source)
   from public.crm_google_sync_cursors),
  '[["a", "calendar", "running", null, null], ["a", "gmail", "running", null, null],
    ["b", "calendar", "running", null, null], ["b", "gmail", "running", null, null]]'::jsonb,
  'four streams across two accounts and both sources hold independent rows'
);

select pg_temp.let_time_pass(letter, source, interval '100 seconds')
from unnest(array['a', 'b']) as letter cross join unnest(array['gmail', 'calendar']) as source;
select pg_temp.save('others', pg_temp.other_streams('a', 'gmail'));
select pg_temp.save('first lease', to_jsonb(pg_temp.lease_of('a', 'gmail')));

select is(
  pg_temp.advance('a', 'gmail', pg_temp.lease_of('a', 'gmail'), 'page-2', 'history-midrun', false),
  '"done"', 'a live lease advances its stream by one page'
);
select is(
  pg_temp.timed_stream('a', 'gmail') - array['account_id', 'source', 'last_error_code'],
  jsonb_build_object(
    'checkpoint', null, 'page_token', 'page-2', 'status', 'running', 'failure_count', 0, 'next_attempt_at', null,
    'lease_id', pg_temp.saved('first lease'), 'lease_expires_at', 5,
    'last_synced_at', null, 'updated_at', 0
  ),
  'a page moves only the page token and renews the lease for its original length'
);
select is(pg_temp.other_streams('a', 'gmail'), pg_temp.saved('others'), 'advancing one page leaves the other three streams unchanged');

select is(
  pg_temp.advance('a', 'gmail', pg_temp.lease_of('a', 'gmail'), null, 'history-100', true),
  '"done"', 'a live lease completes its run'
);
select is(
  pg_temp.timed_stream('a', 'gmail') - array['account_id', 'source', 'last_error_code'],
  jsonb_build_object(
    'checkpoint', 'history-100', 'page_token', null, 'status', 'idle', 'failure_count', 0, 'next_attempt_at', null,
    'lease_id', null, 'lease_expires_at', null, 'last_synced_at', 0, 'updated_at', 0
  ),
  'completing a run commits the checkpoint and releases the lease'
);
select is(pg_temp.other_streams('a', 'gmail'), pg_temp.saved('others'), 'completing a run leaves the other three streams unchanged');

select pg_temp.save('all', pg_temp.other_streams('', ''));
select is(
  pg_temp.advance('a', 'gmail', pg_temp.saved('first lease') #>> '{}', 'page-9', null, false),
  '{"error": "42501", "hint": "crm_sync_lease_lost"}', 'advance with a released lease is rejected'
);
select is(pg_temp.other_streams('', ''), pg_temp.saved('all'), 'the released lease changes nothing');

select pg_temp.save('second claim', pg_temp.claim('a', 'gmail'));
select is(
  pg_temp.saved('second claim') - 'lease_id', '{"checkpoint": "history-100", "page_token": null}',
  'the next claim resumes from the committed checkpoint'
);
select pg_temp.save('all', pg_temp.other_streams('', ''));
select is(
  pg_temp.advance('a', 'gmail', lease_id, 'page-9', null, false),
  '{"error": "42501", "hint": "crm_sync_lease_lost"}', 'advance with ' || label || ' lease is rejected'
)
from (values
  ('a stale', pg_temp.saved('first lease') #>> '{}'),
  ('another account''s', pg_temp.lease_of('b', 'gmail')),
  ('the other source''s', pg_temp.lease_of('a', 'calendar')),
  ('an unknown', '00000000-0000-4000-8000-0000000000ff'),
  ('no', null)
) as attempt (label, lease_id);
select is(
  pg_temp.fail('a', 'gmail', pg_temp.lease_of('b', 'gmail'), 'rate_limited'),
  '{"error": "42501", "hint": "crm_sync_lease_lost"}', 'fail with a foreign lease is rejected'
);
select is(pg_temp.other_streams('', ''), pg_temp.saved('all'), 'the rejected leases change nothing on any stream');

select is(
  pg_temp.advance('a', 'gmail', pg_temp.lease_of('a', 'gmail'), 'page-3', null, false),
  '"done"', 'the second run reaches page 3'
);
select is(pg_temp.claim('a', 'gmail'), null, 'a live lease blocks a second claim');
select pg_temp.let_time_pass('a', 'gmail', interval '300 seconds');
select pg_temp.save('all', pg_temp.other_streams('', ''));
select is(
  pg_temp.advance('a', 'gmail', pg_temp.saved('second claim') ->> 'lease_id', 'page-4', null, false),
  '{"error": "42501", "hint": "crm_sync_lease_lost"}', 'advance with an expired lease is rejected before any takeover'
);
select is(pg_temp.other_streams('', ''), pg_temp.saved('all'), 'the expired lease changes nothing');

select pg_temp.save('takeover', pg_temp.claim('a', 'gmail'));
select is(
  pg_temp.saved('takeover') - 'lease_id', '{"checkpoint": "history-100", "page_token": "page-3"}',
  'an expired lease can be taken over and resumes at the interrupted page'
);
select isnt(
  pg_temp.saved('takeover') ->> 'lease_id', pg_temp.saved('second claim') ->> 'lease_id',
  'the takeover has a new lease'
);
select pg_temp.save('all', pg_temp.other_streams('', ''));
select is(
  pg_temp.advance('a', 'gmail', pg_temp.saved('second claim') ->> 'lease_id', 'page-4', null, false),
  '{"error": "42501", "hint": "crm_sync_lease_lost"}', 'advance with an expired and taken-over lease is rejected'
);
select is(
  pg_temp.fail('a', 'gmail', pg_temp.saved('second claim') ->> 'lease_id', 'processing_failed'),
  '{"error": "42501", "hint": "crm_sync_lease_lost"}', 'fail with an expired and taken-over lease is rejected'
);
select is(pg_temp.other_streams('', ''), pg_temp.saved('all'), 'the taken-over lease changes nothing');

select pg_temp.save('others', pg_temp.other_streams('a', 'gmail'));
select is(
  pg_temp.fail('a', 'gmail', pg_temp.lease_of('a', 'gmail'), 'rate_limited', 120), '"done"', 'a live lease records a failure'
);
select is(
  pg_temp.timed_stream('a', 'gmail') - array['account_id', 'source', 'last_synced_at'],
  jsonb_build_object(
    'checkpoint', 'history-100', 'page_token', 'page-3', 'status', 'backoff', 'failure_count', 1,
    'next_attempt_at', 2, 'last_error_code', 'rate_limited',
    'lease_id', null, 'lease_expires_at', null, 'updated_at', 0
  ),
  'a failure keeps the cursor, sets the backoff and releases the lease'
);
select pg_temp.let_time_pass('a', 'gmail', interval '110 seconds');
select is(pg_temp.claim('a', 'gmail'), null, 'a claim before next_attempt_at returns no lease');
select pg_temp.let_time_pass('a', 'gmail', interval '10 seconds');
select is(
  pg_temp.claim('a', 'gmail') - 'lease_id', '{"checkpoint": "history-100", "page_token": "page-3"}',
  'a claim at next_attempt_at resumes at the failed page'
);
select is(
  pg_temp.fail('a', 'gmail', pg_temp.lease_of('a', 'gmail'), 'provider_unavailable'), '"done"', 'the retry fails too'
);
select is(pg_temp.stream('a', 'gmail') -> 'failure_count', '2', 'consecutive failures add up');
select is(pg_temp.other_streams('a', 'gmail'), pg_temp.saved('others'), 'failures on one stream leave the other three unchanged');

select pg_temp.let_time_pass('a', 'gmail', interval '1 hour');
select pg_temp.save('claimed', pg_temp.claim('a', 'gmail'));
select pg_temp.save('advanced', pg_temp.advance('a', 'gmail', pg_temp.lease_of('a', 'gmail'), 'page-4', null, false));
select is(
  pg_temp.stream('a', 'gmail') - array['account_id', 'source', 'checkpoint', 'lease_id', 'lease_expires_at', 'last_synced_at', 'updated_at'],
  '{"page_token": "page-4", "status": "running", "failure_count": 0, "next_attempt_at": null, "last_error_code": null}',
  'progress clears the failure state'
);

select is(
  pg_temp.advance(letter, source, pg_temp.lease_of(letter, source), null, 'checkpoint-' || letter, true),
  '"done"', format('the %s stream of account %s gets a checkpoint', source, letter)
)
from (values ('a', 'calendar'), ('b', 'gmail'), ('b', 'calendar')) as stream (letter, source);
select pg_temp.save('claimed', pg_temp.claim(letter, source)),
  pg_temp.save('advanced', pg_temp.advance(letter, source, pg_temp.lease_of(letter, source), 'page-2', null, false))
from (values ('a', 'calendar'), ('b', 'gmail'), ('b', 'calendar')) as stream (letter, source);
select pg_temp.save('others', pg_temp.other_streams('a', 'gmail'));
select is(
  pg_temp.fail('a', 'gmail', pg_temp.lease_of('a', 'gmail'), 'cursor_expired', 1, true), '"done"', 'an expired provider cursor is reset'
);
select is(
  pg_temp.stream('a', 'gmail') - array['account_id', 'source', 'failure_count', 'next_attempt_at', 'last_synced_at', 'updated_at'],
  '{"checkpoint": null, "page_token": null, "status": "resync_required", "last_error_code": "cursor_expired", "lease_id": null, "lease_expires_at": null}',
  'should_reset_cursor nulls the checkpoint and page token of the affected stream'
);
select is(pg_temp.other_streams('a', 'gmail'), pg_temp.saved('others'), 'should_reset_cursor leaves the other three streams unchanged');

create function pg_temp.status_after_failure(p_error_code text)
returns text
language plpgsql
as $$
begin
  perform pg_temp.let_time_pass('a', 'gmail', interval '1 day');
  perform pg_temp.fail('a', 'gmail', pg_temp.claim('a', 'gmail') ->> 'lease_id', p_error_code);
  return pg_temp.stream('a', 'gmail') ->> 'status';
end;
$$;

select is(pg_temp.status_after_failure(error_code), status, error_code || ' sets ' || status)
from (values
  ('rate_limited', 'backoff'),
  ('provider_unavailable', 'backoff'),
  ('processing_failed', 'backoff'),
  ('cursor_expired', 'resync_required'),
  ('access_revoked', 'reconnect_required'),
  ('disconnected', 'reconnect_required')
) as expected (error_code, status);

create function pg_temp.backoff_after(p_retry_after_seconds int)
returns interval
language plpgsql
as $$
begin
  perform pg_temp.let_time_pass('a', 'gmail', interval '1 day');
  perform pg_temp.fail('a', 'gmail', pg_temp.claim('a', 'gmail') ->> 'lease_id', 'rate_limited', p_retry_after_seconds);
  return (select next_attempt_at - updated_at from public.crm_google_sync_cursors
    where account_id = pg_temp.account('a') and source = 'gmail');
end;
$$;

select is(
  pg_temp.backoff_after(requested), make_interval(secs => applied),
  format('retry after %s seconds waits %s seconds', coalesce(requested::text, 'null'), applied)
)
from (values (0, 1), (-5, 1), (3600, 3600), (999999, 3600), (null, 60)) as clamp (requested, applied);

create function pg_temp.lease_length_for(p_lease_seconds int)
returns interval
language plpgsql
as $$
begin
  perform pg_temp.let_time_pass('a', 'gmail', interval '1 day');
  perform pg_temp.claim('a', 'gmail', p_lease_seconds);
  return (select lease_expires_at - updated_at from public.crm_google_sync_cursors
    where account_id = pg_temp.account('a') and source = 'gmail');
end;
$$;

select is(
  pg_temp.lease_length_for(requested), make_interval(secs => applied),
  format('a lease of %s seconds lasts %s seconds', requested, applied)
)
from (values (0, 30), (300, 300), (999999, 900)) as clamp (requested, applied);

select pg_temp.save('all', pg_temp.other_streams('', ''));
select is(
  pg_temp.fail('a', 'gmail', pg_temp.lease_of('a', 'gmail'), error_code), '{"error": "22023"}',
  format('error code %s is rejected', coalesce(error_code, 'null'))
)
from unnest(array['timeout', 'member@example.test', null]) as error_code;
select is(
  pg_temp.advance('a', 'gmail', pg_temp.lease_of('a', 'gmail'), page_token, checkpoint, is_run_complete),
  '{"error": "22023"}', label || ' is rejected'
)
from (values
  ('an email address as the page token', 'member@example.test', null, false),
  ('an email address as the checkpoint', null, 'member@example.test', true),
  ('free text as the page token', 'Subject: hello', null, false),
  ('a checkpoint over 1024 characters', null, repeat('x', 1025), true),
  ('a next page without a page token', null, 'history-200', false),
  ('a completed run without a checkpoint', 'page-5', null, true),
  ('an unspecified completion', 'page-5', 'history-200', null)
) as attempt (label, page_token, checkpoint, is_run_complete);
select is(
  pg_temp.result_or_error_as('service_role', null, format(
    'select to_jsonb(claimed) from crm_private.claim_google_sync_stream(%L, %L, 300) as claimed', account_id, source
  )),
  '{"error": "22023"}', format('a claim for %s is rejected', label)
)
from (values
  ('an email address', 'member@example.test', 'gmail'),
  ('an uppercase account id', repeat('A', 64), 'gmail'),
  ('an unknown source', repeat('a', 64), 'drive'),
  ('a missing source', repeat('a', 64), null)
) as attempt (label, account_id, source);
select is(pg_temp.other_streams('', ''), pg_temp.saved('all'), 'the rejected inputs change nothing');

select is(
  pg_temp.result_or_error_as('authenticated', '00000000-0000-4000-8000-000000000002', $$
    select jsonb_agg(jsonb_build_array(left(account_id, 1), source, status) order by account_id, source)
    from (
      select account_id, source, status, failure_count, next_attempt_at, last_error_code, last_synced_at
      from public.crm_google_sync_cursors
    ) as visible
  $$),
  '[["a", "calendar", "running"], ["a", "gmail", "running"], ["b", "calendar", "running"], ["b", "gmail", "running"]]',
  'a member reads the status columns of every stream'
);
select is(
  pg_temp.result_or_error_as('authenticated', '00000000-0000-4000-8000-000000000003',
    'select to_jsonb(count(status)) from public.crm_google_sync_cursors'),
  '0', 'a disabled member reads no streams'
);

select is(
  pg_temp.result_or_error_as('authenticated', '00000000-0000-4000-8000-000000000002', statement),
  '{"error": "42501"}', 'a member cannot ' || label
)
from (values
  ('read the checkpoint', 'select to_jsonb(max(checkpoint)) from public.crm_google_sync_cursors'),
  ('read the page token', 'select to_jsonb(max(page_token)) from public.crm_google_sync_cursors'),
  ('insert a stream', $$insert into public.crm_google_sync_cursors (account_id, source) values (repeat('c', 64), 'gmail')$$),
  ('update a stream', $$update public.crm_google_sync_cursors set status = 'idle'$$),
  ('delete a stream', 'delete from public.crm_google_sync_cursors'),
  ('claim a stream', $$select to_jsonb(claimed) from crm_private.claim_google_sync_stream(repeat('c', 64), 'gmail', 300) as claimed$$),
  ('advance a stream', format('select to_jsonb(1) from crm_private.advance_google_sync_cursor(%L, %L, %L, %L, null, false)', pg_temp.account('a'), 'gmail', pg_temp.lease_of('a', 'gmail'), 'page-9')),
  ('fail a stream', format('select to_jsonb(1) from crm_private.fail_google_sync_stream(%L, %L, %L, %L, 60, true)', pg_temp.account('a'), 'gmail', pg_temp.lease_of('a', 'gmail'), 'rate_limited'))
) as attempt (label, statement);

select table_privs_are('public', 'crm_google_sync_cursors', api_role, array[]::text[], api_role || ' has no privilege on the whole table')
from unnest(array['anon', 'authenticated', 'service_role']) as api_role;
select is(
  (select array_agg(attname::text order by attnum) from pg_attribute
   where attrelid = 'public.crm_google_sync_cursors'::regclass and attnum > 0 and not attisdropped
     and has_column_privilege(api_role, attrelid, attnum, 'SELECT, INSERT, UPDATE, REFERENCES')),
  readable, api_role || ' has the expected column access'
)
from (values
  ('anon', null::text[]),
  ('service_role', null),
  ('authenticated', array['account_id', 'source', 'status', 'failure_count', 'next_attempt_at', 'last_error_code', 'last_synced_at'])
) as expected (api_role, readable);
select function_privs_are(
  'crm_private', function_name, arguments, api_role,
  case api_role when 'service_role' then array['EXECUTE'] else array[]::text[] end,
  format('%s has the expected access to %s', api_role, function_name)
)
from unnest(array['public', 'anon', 'authenticated', 'service_role']) as api_role
cross join (values
  ('claim_google_sync_stream', array['text', 'text', 'integer']),
  ('advance_google_sync_cursor', array['text', 'text', 'uuid', 'text', 'text', 'boolean']),
  ('fail_google_sync_stream', array['text', 'text', 'uuid', 'text', 'integer', 'boolean'])
) as functions (function_name, arguments);

-- now() stays at the start of this transaction, so these deadlines pass only on the real clock.
select pg_temp.save('late claim', pg_temp.claim('c', 'gmail', 30));
select pg_temp.let_time_pass('c', 'gmail', interval '28 seconds');
select is(pg_temp.claim('c', 'gmail'), null, 'a lease with two seconds left blocks a takeover');
select pg_sleep(2.1);
select is(
  pg_temp.advance('c', 'gmail', pg_temp.saved('late claim') ->> 'lease_id', null, 'history-late', true),
  '{"error": "42501", "hint": "crm_sync_lease_lost"}', 'advance is rejected once the lease runs out mid-transaction'
);
select is(
  pg_temp.fail('c', 'gmail', pg_temp.saved('late claim') ->> 'lease_id', 'rate_limited'),
  '{"error": "42501", "hint": "crm_sync_lease_lost"}', 'fail is rejected once the lease runs out mid-transaction'
);
select isnt(pg_temp.claim('c', 'gmail', 30), null, 'a lease that runs out mid-transaction can be taken over');
select is(
  pg_temp.fail('c', 'gmail', pg_temp.lease_of('c', 'gmail'), 'rate_limited', 2), '"done"', 'the takeover records a two-second backoff'
);
select cmp_ok(
  (pg_temp.stream('c', 'gmail') ->> 'next_attempt_at')::timestamptz, '>', clock_timestamp(),
  'a backoff recorded late in a transaction has not already run out'
);
select pg_sleep(2.1);
select isnt(pg_temp.claim('c', 'gmail', 30), null, 'a backoff that runs out mid-transaction allows a claim');

-- dblink refuses a server that asks for no password, unless the caller is a superuser.
select dblink_connect(
  session_name,
  format(
    'host=%s port=%s dbname=%s user=%s password=postgres',
    coalesce(host(inet_server_addr()), '127.0.0.1'), current_setting('port'), current_database(), current_user
  )
)
from unnest(array['holder', 'worker']) as session_name;

-- "worker" waits for a row that "holder" locks until the lease has run out. Only a committed row
-- can make another session wait, so the stream is removed before and after.
create function pg_temp.outcome_after_lock_wait(p_call text)
returns text
language plpgsql
as $$
declare
  v_remove constant text := format('delete from public.crm_google_sync_cursors where account_id = %L', pg_temp.account('d'));
  v_worker_pid integer;
  v_lease_id uuid;
  v_outcome text;
begin
  perform dblink_exec('holder', v_remove);
  select pid into v_worker_pid from dblink('worker', 'select pg_backend_pid()') as session(pid integer);
  select lease_id into v_lease_id from dblink('worker', format(
    'select lease_id from crm_private.claim_google_sync_stream(%L, %L, 30)', pg_temp.account('d'), 'gmail'
  )) as claimed(lease_id uuid);
  perform dblink_exec('holder', format(
    'update public.crm_google_sync_cursors set lease_expires_at = clock_timestamp() + interval %L where account_id = %L',
    '2 seconds', pg_temp.account('d')
  ));
  perform dblink_exec('holder', 'begin');
  perform * from dblink('holder', format(
    'select 1 from public.crm_google_sync_cursors where account_id = %L for update', pg_temp.account('d')
  )) as locked(is_locked integer);

  perform dblink_send_query('worker', format(p_call, pg_temp.account('d'), v_lease_id));
  for attempt in 1..30 loop
    exit when cardinality(pg_blocking_pids(v_worker_pid)) > 0;
    perform pg_sleep(0.05);
  end loop;
  if cardinality(pg_blocking_pids(v_worker_pid)) = 0 then
    v_outcome := 'the call never waited';
  end if;
  perform pg_sleep(2.1);
  perform dblink_exec('holder', 'rollback');

  select coalesce(v_outcome, outcome) into v_outcome from dblink_get_result('worker', false) as answer(outcome text);
  v_outcome := coalesce(v_outcome, substring(dblink_error_message('worker') from 'crm_[a-z_]+'), 'no lease');
  perform * from dblink_get_result('worker', false) as answer(outcome text);
  perform dblink_exec('holder', v_remove);
  return v_outcome;
end;
$$;

select is(pg_temp.outcome_after_lock_wait(call), outcome, label)
from (values
  (
    $$select 'accepted' from crm_private.advance_google_sync_cursor(%1$L, 'gmail', %2$L, null, 'history-late', true)$$,
    'crm_sync_lease_lost', 'advance is rejected when its lease runs out while it waits for the row'
  ),
  (
    $$select 'accepted' from crm_private.fail_google_sync_stream(%1$L, 'gmail', %2$L, 'rate_limited', 60, false)$$,
    'crm_sync_lease_lost', 'fail is rejected when its lease runs out while it waits for the row'
  ),
  (
    $$select 'taken over' from crm_private.claim_google_sync_stream(%1$L, 'gmail', 30)$$,
    'taken over', 'claim takes over a lease that runs out while it waits for the row'
  )
) as waits (call, outcome, label);
select dblink_disconnect(session_name) from unnest(array['holder', 'worker']) as session_name;

select * from finish();
rollback;

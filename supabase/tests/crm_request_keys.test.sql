begin;

create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
set local search_path = public, extensions;

select plan(51);

create function pg_temp.command_sql(p_request_key text, p_operation text, p_payload text)
returns text
language sql
as $$
  select format(
    'select to_jsonb(command) from public.execute_crm_command(%L, %L, %L) as command',
    p_request_key, p_operation, p_payload
  );
$$;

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

create function pg_temp.count_race_tables()
returns jsonb
language sql
volatile
as $$
  select jsonb_build_object(
    'users', (select count(*) from auth.users),
    'sales', (select count(*) from public.sales),
    'contacts', (select count(*) from public.contacts),
    'audit_events', (select count(*) from public.crm_audit_events),
    'pending_histories', (select count(*) from crm_private.pending_audit_histories),
    'request_keys', (select count(*) from public.crm_request_keys)
  );
$$;

create function pg_temp.remove_committed_race_rows()
returns void
language plpgsql
as $$
begin
  perform dblink_exec('first', $sql$
    do $do$
    declare
      v_user_id constant uuid := '00000000-0000-4000-8000-000000000239';
      v_sales_id bigint := (select id from public.sales where user_id = v_user_id);
      v_contact_ids bigint[] := array(select id from public.contacts where sales_id = v_sales_id);
    begin
      delete from public.crm_request_keys where principal_id = 'user:' || v_user_id;
      delete from public.contacts where id = any(v_contact_ids);
      delete from public.sales where id = v_sales_id;
      delete from auth.users where id = v_user_id;
      delete from public.crm_audit_events
      where (entity_type = 'sales' and entity_id = v_sales_id)
        or (entity_type = 'contacts' and entity_id = any(v_contact_ids));
    end;
    $do$
  $sql$);
end;
$$;

create function pg_temp.race_for_request_key()
returns table (waiting jsonb, outcome jsonb)
language plpgsql
as $$
declare
  v_user_id constant uuid := '00000000-0000-4000-8000-000000000239';
  v_begin_as_member constant text := format(
    'begin; set local request.jwt.claims = %L; set local role authenticated',
    json_build_object('sub', v_user_id, 'role', 'authenticated')
  );
  v_first_pid integer;
  v_second_pid integer;
  v_first jsonb;
  v_second jsonb;
begin
  perform dblink_exec('first', format(
    'insert into auth.users (id, email, is_sso_user) values (%L, %L, true)',
    v_user_id, 'request-keys-race@example.test'
  ));
  select pid into v_first_pid from dblink('first', 'select pg_backend_pid()') as session(pid integer);
  select pid into v_second_pid from dblink('second', 'select pg_backend_pid()') as session(pid integer);
  perform dblink_exec('first', v_begin_as_member);
  perform dblink_exec('second', v_begin_as_member);

  select result into v_first
  from dblink('first', pg_temp.command_sql(
    'req-race', 'create_contact', '{"first_name":"Race","last_name":"Example"}'
  )) as command(result jsonb);
  perform dblink_send_query('second', pg_temp.command_sql(
    'req-race', 'create_contact', '{"last_name":"Example","first_name":"Race"}'
  ));
  for attempt in 1..200 loop
    exit when cardinality(pg_blocking_pids(v_second_pid)) > 0 or dblink_is_busy('second') = 0;
    perform pg_sleep(0.05);
  end loop;
  waiting := jsonb_build_object(
    'lock', (select locktype from pg_locks where pid = v_second_pid and not granted),
    'is_blocked_by_first', v_first_pid = any(pg_blocking_pids(v_second_pid))
  );

  perform dblink_exec('first', 'commit');
  select result into v_second from dblink_get_result('second', false) as command(result jsonb);
  perform * from dblink_get_result('second', false) as command(result jsonb);
  perform dblink_exec('second', 'commit');

  outcome := jsonb_build_object(
    'first_replayed', v_first -> 'replayed',
    'second_replayed', v_second -> 'replayed',
    'same_result', v_first - 'replayed' = v_second - 'replayed',
    'contacts', (
      select count(*) from public.contacts
      where sales_id = (select id from public.sales where user_id = v_user_id)
    ),
    'audit_events', (select count(*) from public.crm_audit_events where actor_user_id = v_user_id),
    'request_keys', (select count(*) from public.crm_request_keys where principal_id = 'user:' || v_user_id)
  );
  perform pg_temp.remove_committed_race_rows();
  return next;
exception when others then
  perform dblink_disconnect('second');
  perform dblink_exec('first', 'rollback');
  perform pg_temp.remove_committed_race_rows();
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
from unnest(array['first', 'second']) as session_name;

select pg_temp.remove_committed_race_rows();
create temporary table race_baseline as select pg_temp.count_race_tables() as row_counts;
create temporary table race as select * from pg_temp.race_for_request_key();
select dblink_disconnect(session_name) from unnest(array['first', 'second']) as session_name;

select is(
  waiting,
  '{"lock": "advisory", "is_blocked_by_first": true}',
  'a concurrent duplicate waits for the first submission on the advisory lock'
)
from race;

select is(
  outcome,
  '{
    "first_replayed": false, "second_replayed": true, "same_result": true,
    "contacts": 1, "audit_events": 1, "request_keys": 1
  }',
  'a concurrent duplicate returns the first result and leaves one contact, one audit event and one key'
)
from race;

select is(pg_temp.count_race_tables(), row_counts, 'the race leaves no committed rows behind')
from race_baseline;

select ok(
  (select relrowsecurity from pg_class where oid = 'public.crm_request_keys'::regclass),
  'crm_request_keys has RLS enabled'
);

select col_is_pk(
  'public', 'crm_request_keys', array['principal_id', 'operation', 'request_key'],
  'a request key is unique per principal and operation'
);

select is(
  pg_get_indexdef(to_regclass('public.crm_request_keys_principal_created_idx')),
  'CREATE INDEX crm_request_keys_principal_created_idx ON public.crm_request_keys USING btree (principal_id, created_at DESC)',
  'request keys are indexed by principal and age'
);

select set_eq(
  $$
    select coalesce(nullif(grantee, 0)::regrole::text, 'public'), privilege_type
    from pg_class, aclexplode(relacl)
    where oid = 'public.crm_request_keys'::regclass and grantee <> relowner
  $$,
  $$ values ('authenticated', 'SELECT'), ('service_role', 'SELECT') $$,
  'API roles can only read crm_request_keys, and anon and public hold nothing'
);

select results_eq(
  $$
    select policyname, cmd, roles = '{authenticated}',
      position('is_crm_member()' in qual) > 0, position('principal_id = (''user:''' in qual) > 0
    from pg_policies
    where schemaname = 'public' and tablename = 'crm_request_keys'
  $$,
  $$ values ('Active members read own request keys'::name, 'SELECT', true, true, true) $$,
  'the only request key policy is an active-member read of their own keys'
);

select is(
  (
    select jsonb_build_object(
      'owner', proowner::regrole,
      'is_definer', prosecdef,
      'config', proconfig,
      'executors', (
        select jsonb_agg(coalesce(nullif(grantee, 0)::regrole::text, 'public') order by grantee::regrole::text)
        from aclexplode(coalesce(proacl, acldefault('f', proowner)))
        where grantee <> proowner and privilege_type = 'EXECUTE'
      )
    )
    from pg_proc
    where oid = to_regprocedure(signature)
  ),
  jsonb_build_object(
    'owner', 'postgres',
    'is_definer', is_definer,
    'config', array['search_path=""'],
    'executors', array['authenticated', 'service_role']
  ),
  format('%s has the expected owner, security mode, search_path and grants', signature)
)
from (values
  ('crm_private.current_request_principal()', false),
  ('crm_private.request_payload_hash(jsonb)', false),
  ('crm_private.claim_request_key(text, text, text)', true),
  ('crm_private.complete_request_key(text, text, text, text, bigint, uuid)', true),
  ('crm_private.assert_command_payload(text, jsonb)', false),
  ('public.execute_crm_command(text, text, jsonb)', false)
) as functions(signature, is_definer);

insert into auth.users (id, email, is_sso_user) values
  ('00000000-0000-4000-8000-000000000231', 'request-keys-admin@example.test', true);
insert into auth.users (id, email, is_sso_user) values
  ('00000000-0000-4000-8000-000000000232', 'request-keys-a@example.test', true),
  ('00000000-0000-4000-8000-000000000233', 'request-keys-b@example.test', true),
  ('00000000-0000-4000-8000-000000000234', 'request-keys-disabled@example.test', true);
update public.sales set disabled = true where user_id = '00000000-0000-4000-8000-000000000234';

select set_config('crm.audit_correlation_id', '00000000-0000-4000-8000-00000000c237', true),
  set_config('crm.audit_reason', 'import_sync', true);

create temporary table submissions (operation text, attempt integer, result jsonb);

insert into submissions
select 'create_contact', attempt, pg_temp.result_or_error_as(
  'authenticated', '00000000-0000-4000-8000-000000000232',
  pg_temp.command_sql('req-contact', 'create_contact', payload)
)
from (values
  (1, '{"first_name":"Alex","last_name":"Example","title":"Owner","status":"cold","background":"Synthetic"}'),
  (2, '{"background":"Synthetic","status":"cold","title":"Owner","last_name":"Example","first_name":"Alex"}')
) as payloads(attempt, payload);

insert into submissions
select operation, attempt, pg_temp.result_or_error_as(
  'authenticated', '00000000-0000-4000-8000-000000000232',
  pg_temp.command_sql(request_key, operation, replace(payload, '$contact', contact.id))
)
from (
  select result ->> 'result_entity_id' as id from submissions where operation = 'create_contact' and attempt = 1
) as contact
cross join (values
  ('req-task', 'create_task', 1,
    '{"contact_id":$contact,"text":"Call back","due_date":"2027-01-05T09:00:00Z","type":"call"}'),
  ('req-task', 'create_task', 2,
    '{"type":"call","due_date":"2027-01-05T09:00:00Z","text":"Call back","contact_id":$contact}'),
  ('req-update', 'update_contact', 1, '{"contact_id":$contact,"title":"Director","status":"warm"}'),
  ('req-update', 'update_contact', 2, '{"status":"warm","title":"Director","contact_id":$contact}')
) as payloads(request_key, operation, attempt, payload);

select is(
  jsonb_build_object(
    'first_replayed', first.result -> 'replayed',
    'second_replayed', second.result -> 'replayed',
    'same_result', first.result - 'replayed' = second.result - 'replayed',
    'entity_type', second.result -> 'result_entity_type',
    'request_keys', (
      select count(*) from public.crm_request_keys as keys
      where keys.operation = first.operation
        and principal_id = 'user:00000000-0000-4000-8000-000000000232'
    )
  ),
  jsonb_build_object(
    'first_replayed', false,
    'second_replayed', true,
    'same_result', true,
    'entity_type', entity_type,
    'request_keys', 1
  ),
  format('%s: a duplicate with reordered keys returns the first result', operation)
)
from submissions as first
join submissions as second using (operation)
join (values
  ('create_contact', 'contacts'), ('create_task', 'tasks'), ('update_contact', 'contacts')
) as expected(operation, entity_type) using (operation)
where first.attempt = 1 and second.attempt = 2;

select results_eq(
  $$
    select first_name, last_name, title, status, background from public.contacts
    where sales_id = (select id from public.sales where user_id = '00000000-0000-4000-8000-000000000232')
  $$,
  $$ values ('Alex', 'Example', 'Director', 'warm', 'Synthetic') $$,
  'the duplicates leave one contact, updated once'
);

select results_eq(
  $$
    select text, type, due_date from public.tasks
    where sales_id = (select id from public.sales where user_id = '00000000-0000-4000-8000-000000000232')
  $$,
  $$ values ('Call back', 'call', '2027-01-05T09:00:00Z'::timestamptz) $$,
  'the duplicates leave one task'
);

select results_eq(
  $$
    select submissions.operation, event.operation, reason, changed_fields
    from public.crm_audit_events as event
    left join submissions on attempt = 2
      and result ->> 'correlation_id' = correlation_id::text
      and result ->> 'result_entity_type' = entity_type
      and result ->> 'result_entity_id' = entity_id::text
    where actor_user_id = '00000000-0000-4000-8000-000000000232'
    order by event.id
  $$,
  $$
    values
      ('create_contact', 'insert', 'record_created', '{}'::text[]),
      ('create_task', 'insert', 'followup_scheduled', '{}'),
      ('update_contact', 'update', 'record_updated', '{status,title}')
  $$,
  'each duplicated command has one audit event, and its replayed result points to it'
);

select is(
  array[current_setting('crm.audit_correlation_id'), current_setting('crm.audit_reason')],
  array['00000000-0000-4000-8000-00000000c237', 'import_sync'],
  'a command restores the audit settings of its caller'
);

insert into public.crm_request_keys (
  principal_id, operation, request_key, request_hash, result_entity_type, result_entity_id, correlation_id
)
select 'user:' || user_id, 'create_contact', 'req-hidden-by-policy', repeat('a', 64), 'contacts', 1, gen_random_uuid()
from unnest(array[
  '00000000-0000-4000-8000-000000000233',
  '00000000-0000-4000-8000-000000000234',
  '00000000-0000-4000-8000-000000000235'
]) as user_id;

select is(
  pg_temp.result_or_error_as(role, user_id, 'select jsonb_agg(distinct principal_id) from public.crm_request_keys'),
  expected,
  format('%s of the request keys', behavior)
)
from (values
  ('member A reads only their own', 'authenticated', '00000000-0000-4000-8000-000000000232'::uuid,
    '["user:00000000-0000-4000-8000-000000000232"]'::jsonb),
  ('member B reads only their own', 'authenticated', '00000000-0000-4000-8000-000000000233',
    '["user:00000000-0000-4000-8000-000000000233"]'),
  ('a disabled member reads none', 'authenticated', '00000000-0000-4000-8000-000000000234', null),
  ('an uninvited user reads none', 'authenticated', '00000000-0000-4000-8000-000000000235', null),
  ('anon is refused a read', 'anon', null, '{"error": "42501"}')
) as readers(behavior, role, user_id, expected);

select is(
  pg_temp.result_or_error_as(role, '00000000-0000-4000-8000-000000000232', statement),
  '{"error": "42501"}',
  format('%s cannot %s request keys directly', role, split_part(statement, ' ', 1))
)
from unnest(array['authenticated', 'service_role']) as role
cross join unnest(array[
  $$insert into public.crm_request_keys (
    principal_id, operation, request_key, request_hash, result_entity_type, result_entity_id, correlation_id
  ) values (
    'user:00000000-0000-4000-8000-000000000232', 'create_contact', 'req-forged', repeat('a', 64),
    'contacts', 1, gen_random_uuid()
  ) returning to_jsonb(1)$$,
  'update public.crm_request_keys set result_entity_id = 1 returning to_jsonb(1)',
  'delete from public.crm_request_keys returning to_jsonb(1)'
]) as statement;

select is(
  pg_temp.result_or_error_as(role, user_id, pg_temp.command_sql('req-denied', 'create_contact', '{"first_name":"Denied"}')),
  '{"error": "42501"}',
  format('%s cannot submit a command', caller)
)
from (values
  ('a disabled member', 'authenticated', '00000000-0000-4000-8000-000000000234'::uuid),
  ('an uninvited user', 'authenticated', '00000000-0000-4000-8000-000000000235'),
  ('anon', 'anon', null)
) as callers(caller, role, user_id);

select is(
  (select count(*) from public.contacts where first_name = 'Denied')
    + (select count(*) from public.crm_request_keys where request_key = 'req-denied'),
  0::bigint,
  'a denied command writes no contact and no key'
);

create function pg_temp.crm_state()
returns jsonb
language sql
volatile
as $$
  select jsonb_build_object(
    'contacts', (select jsonb_agg(to_jsonb(contact) order by id) from public.contacts as contact),
    'tasks', (select jsonb_agg(to_jsonb(task) order by id) from public.tasks as task),
    'audit_events', (select jsonb_agg(to_jsonb(event) order by id) from public.crm_audit_events as event),
    'request_keys', (
      select jsonb_agg(to_jsonb(keys) order by principal_id, operation, request_key)
      from public.crm_request_keys as keys
    )
  );
$$;

create function pg_temp.submit_as(
  p_role text, p_uid uuid, p_actor_id text, p_request_key text, p_operation text, p_payload text
)
returns jsonb
language plpgsql
as $$
declare
  v_contact_id text := (
    select result ->> 'result_entity_id' from submissions where operation = 'create_contact' and attempt = 1
  );
begin
  perform set_config('crm.audit_actor_id', p_actor_id, true);
  return pg_temp.result_or_error_as(
    p_role, p_uid, pg_temp.command_sql(p_request_key, p_operation, replace(p_payload, '$contact', v_contact_id))
  );
end;
$$;

create function pg_temp.rejection_of(p_request_key text, p_operation text, p_payload text)
returns jsonb
language plpgsql
as $$
declare
  v_before jsonb := pg_temp.crm_state();
  v_outcome jsonb := pg_temp.submit_as(
    'authenticated', '00000000-0000-4000-8000-000000000232', '', p_request_key, p_operation, p_payload
  );
begin
  return v_outcome || jsonb_build_object('has_written', pg_temp.crm_state() is distinct from v_before);
end;
$$;

select is(
  pg_temp.rejection_of(request_key, operation, payload),
  '{"error": "23505", "hint": "crm_request_key_conflict", "has_written": false}',
  format('%s: a used key with different input is a conflict and writes nothing', operation)
)
from (values
  ('req-contact', 'create_contact', '{"first_name":"Changed","last_name":"Example"}'),
  ('req-task', 'create_task',
    '{"contact_id":$contact,"text":"Changed","due_date":"2027-01-05T09:00:00Z","type":"call"}'),
  ('req-update', 'update_contact', '{"contact_id":$contact,"title":"Changed","status":"warm"}')
) as conflicts(request_key, operation, payload);

select is(
  pg_temp.rejection_of(request_key, operation, payload),
  jsonb_build_object('error', expected_error, 'has_written', false),
  format('%s: a failed write leaves no record, audit event or key', operation)
)
from (values
  ('req-retry-task', 'create_task',
    '{"contact_id":238000000,"text":"Retry","due_date":"2027-01-06T09:00:00Z"}', '23503'),
  ('req-retry-update', 'update_contact', '{"contact_id":238000000,"title":"Manager"}', 'P0002')
) as failures(request_key, operation, payload, expected_error);

insert into public.contacts (id, first_name) values (238000000, 'Late');

create temporary table paired_submissions as
select behavior, operation, request_key, entity_type, attempt, pg_temp.submit_as(
  role, user_id, actor_id, request_key, operation, payload
) as result
from (
  select *
  from (values
    ('a failed key with corrected input', 'authenticated', '00000000-0000-4000-8000-000000000232'::uuid, '',
      'req-retry-task', 'create_task', 'tasks',
      '{"contact_id":$contact,"text":"Retry","due_date":"2027-01-06T09:00:00Z"}'),
    ('a failed key with the same input', 'authenticated', '00000000-0000-4000-8000-000000000232', '',
      'req-retry-update', 'update_contact', 'contacts', '{"contact_id":238000000,"title":"Manager"}'),
    ('a shared key from member A', 'authenticated', '00000000-0000-4000-8000-000000000232', '',
      'req-shared', 'create_contact', 'contacts', '{"first_name":"Shared"}'),
    ('a shared key from member A for another operation', 'authenticated', '00000000-0000-4000-8000-000000000232', '',
      'req-shared', 'create_task', 'tasks',
      '{"contact_id":$contact,"text":"Shared task","due_date":"2027-01-07T09:00:00Z"}'),
    ('a shared key from member B', 'authenticated', '00000000-0000-4000-8000-000000000233', '',
      'req-shared', 'create_contact', 'contacts', '{"first_name":"Shared by B"}'),
    ('a shared key from service actor importer-a', 'service_role', '00000000-0000-4000-8000-000000000232', 'importer-a',
      'req-shared', 'create_contact', 'contacts', '{"first_name":"Shared"}'),
    ('a shared key from service actor importer-b', 'service_role', '00000000-0000-4000-8000-000000000232', 'importer-b',
      'req-shared', 'create_contact', 'contacts', '{"first_name":"Shared"}')
  ) as commands(behavior, role, user_id, actor_id, request_key, operation, entity_type, payload)
  cross join generate_series(1, 2) as attempt
  order by attempt
) as ordered_commands;

select is(
  jsonb_build_object(
    'first_replayed', first.result -> 'replayed',
    'second_replayed', second.result -> 'replayed',
    'same_result', first.result - 'replayed' = second.result - 'replayed',
    'entity_type', first.result -> 'result_entity_type'
  ),
  jsonb_build_object(
    'first_replayed', false, 'second_replayed', true, 'same_result', true, 'entity_type', entity_type
  ),
  format('%s executes once, then replays its own result', behavior)
)
from paired_submissions as first
join paired_submissions as second using (behavior, entity_type)
where first.attempt = 1 and second.attempt = 2;

select is(
  (
    select count(distinct result ->> 'result_entity_id') from paired_submissions
    where request_key = 'req-shared' and operation = 'create_contact'
  ),
  4::bigint,
  'four principals sharing a key and operation get four different contacts'
);

select is(
  pg_temp.rejection_of(
    'req-retry-task', 'create_task', '{"contact_id":238000000,"text":"Retry","due_date":"2027-01-06T09:00:00Z"}'
  ),
  '{"error": "23505", "hint": "crm_request_key_conflict", "has_written": false}',
  'the input that failed is a conflict once a corrected retry has used the key'
);

select set_eq(
  $$
    select principal_id, operation, request_key,
      case result_entity_type
        when 'contacts' then (select concat_ws(', ', first_name, title) from public.contacts where id = result_entity_id)
        when 'tasks' then (select text from public.tasks where id = result_entity_id)
      end,
      array(
        select principal_id like '%:' || event.actor_id
          and event.entity_type = result_entity_type
          and event.entity_id = result_entity_id
        from public.crm_audit_events as event
        where event.correlation_id = keys.correlation_id
      )
    from public.crm_request_keys as keys
    where request_key in ('req-retry-task', 'req-retry-update', 'req-shared')
  $$,
  $$
    values
      ('user:00000000-0000-4000-8000-000000000232', 'create_task', 'req-retry-task', 'Retry', array[true]),
      ('user:00000000-0000-4000-8000-000000000232', 'update_contact', 'req-retry-update', 'Late, Manager', array[true]),
      ('user:00000000-0000-4000-8000-000000000232', 'create_contact', 'req-shared', 'Shared', array[true]),
      ('user:00000000-0000-4000-8000-000000000232', 'create_task', 'req-shared', 'Shared task', array[true]),
      ('user:00000000-0000-4000-8000-000000000233', 'create_contact', 'req-shared', 'Shared by B', array[true]),
      ('service:importer-a', 'create_contact', 'req-shared', 'Shared', array[true]),
      ('service:importer-b', 'create_contact', 'req-shared', 'Shared', array[true])
  $$,
  'each retried or shared key names its own record and the one audit event its principal caused'
);

select * from finish();

rollback;

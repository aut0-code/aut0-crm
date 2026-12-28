begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(229);

create function pg_temp.set_auth_jwt(p_uid uuid, p_app_metadata jsonb default '{}'::jsonb)
returns void
language plpgsql
as $$
begin
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config(
    'request.jwt.claims',
    json_build_object('sub', p_uid, 'role', 'authenticated', 'app_metadata', p_app_metadata)::text,
    true
  );
end;
$$;

create function pg_temp.clear_jwt()
returns void
language plpgsql
as $$
begin
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
end;
$$;

create function pg_temp.exec_as_auth(
  p_uid uuid,
  p_sql text,
  p_app_metadata jsonb default '{}'::jsonb
)
returns void
language plpgsql
as $$
begin
  perform pg_temp.set_auth_jwt(p_uid, p_app_metadata);
  set local role authenticated;
  execute p_sql;
  reset role;
  perform pg_temp.clear_jwt();
end;
$$;

create function pg_temp.query_bigint_as(p_uid uuid, p_sql text)
returns bigint
language plpgsql
as $$
declare
  v_val bigint;
begin
  perform pg_temp.set_auth_jwt(p_uid);
  set local role authenticated;
  execute p_sql into v_val;
  reset role;
  perform pg_temp.clear_jwt();
  return v_val;
end;
$$;

create function pg_temp.exec_as_role(p_role text, p_sql text)
returns void
language plpgsql
as $$
begin
  if p_role = 'authenticated' then
    perform pg_temp.exec_as_auth('00000000-0000-4000-8000-000000000002', p_sql);
    return;
  end if;
  execute format('set local role %I', p_role);
  execute p_sql;
  reset role;
end;
$$;

-- Includes detail, hint and context: any of them could leak the value.
create function pg_temp.error_text_as(p_uid uuid, p_sql text)
returns text
language plpgsql
as $$
declare
  v_detail text;
  v_hint text;
  v_context text;
begin
  perform pg_temp.exec_as_auth(p_uid, p_sql);
  return null;
exception when others then
  get stacked diagnostics
    v_detail = pg_exception_detail,
    v_hint = pg_exception_hint,
    v_context = pg_exception_context;
  return concat_ws(E'\n', sqlerrm, v_detail, v_hint, v_context);
end;
$$;

select set_eq(
  $$
    select tgrelid::regclass::text
    from pg_trigger
    where tgfoid = 'crm_private.record_crm_audit_event()'::regprocedure
      and tgtype = 29 -- row-level, after, insert + update + delete
      and tgenabled = 'O'
      and not tgisinternal
  $$,
  array[
    'companies', 'contacts', 'contact_notes', 'deals', 'deal_notes',
    'tasks', 'tags', 'sales', 'configuration'
  ],
  'the audit trigger covers exactly the nine CRM tables'
);

select set_eq(
  $$
    select tgrelid from pg_trigger
    where tgfoid = 'crm_private.reserve_audit_history()'::regprocedure
      and tgtype = 23 -- row-level, before, insert + update
      and tgattr = '' -- any column
      and tgenabled = 'O'
  $$,
  $$ select tgrelid from pg_trigger where tgfoid = 'crm_private.record_crm_audit_event()'::regprocedure $$,
  'every audited table checks its reserved history before each insert and update'
);

select is(
  has_function_privilege(role, 'crm_private.reserve_audit_history()', 'execute')
    or has_function_privilege(role, 'crm_private.current_audit_history(text, bigint, text)', 'execute')
    or has_table_privilege(
      role, 'crm_private.pending_audit_histories', 'select, insert, update, delete, truncate, references, trigger'
    ),
  false,
  format('%s has no access to pending audit histories', role)
)
from unnest(array['anon', 'authenticated', 'service_role']) as role;

select ok(
  (
    select prosecdef and 'search_path=""' = any(proconfig) and pg_get_userbyid(proowner) = 'postgres'
    from pg_proc
    where oid = 'crm_private.record_crm_audit_event()'::regprocedure
  ),
  'the audit trigger function is a postgres-owned definer with an empty search_path'
);

select is(
  has_function_privilege(role, fn, 'execute'),
  false,
  format('%s cannot execute %s', role, fn)
)
from (values
  ('public', 'crm_private.record_crm_audit_event()'),
  ('anon', 'crm_private.record_crm_audit_event()'),
  ('authenticated', 'crm_private.record_crm_audit_event()'),
  ('public', 'crm_private.is_valid_audit_reason(text)'),
  ('anon', 'crm_private.is_valid_audit_reason(text)')
) as fns(role, fn);

select ok(
  (select relrowsecurity from pg_class where oid = 'public.crm_audit_events'::regclass),
  'crm_audit_events has RLS enabled'
);

select is(
  has_table_privilege(role, 'public.crm_audit_events', privilege),
  privilege = 'SELECT' and role <> 'anon',
  format('%s %s on crm_audit_events', role, privilege)
)
from unnest(array['anon', 'authenticated', 'service_role']) as role
cross join unnest(array[
  'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'
]) as privilege;

select is(
  has_sequence_privilege(role, 'public.crm_audit_events_id_seq', 'USAGE, SELECT, UPDATE'),
  false,
  format('%s has no privilege on the audit identity sequence', role)
)
from unnest(array['anon', 'authenticated', 'service_role']) as role;

select results_eq(
  $$
    select cmd = 'SELECT', roles = '{authenticated}', position('is_crm_member' in qual) > 0,
      position('current_fixture_run_id' in qual) > 0
    from pg_policies
    where schemaname = 'public' and tablename = 'crm_audit_events'
  $$,
  $$ values (true, true, true, true) $$,
  'the only audit policy is an active-member read in the member''s own run'
);

-- The first signup bootstraps the administrator; A and the agent join by invitation.
insert into auth.users (
  id, instance_id, aud, role, email, raw_user_meta_data,
  created_at, updated_at, is_sso_user
) values (
  '00000000-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000',
  'authenticated', 'authenticated', 'admin@example.test',
  '{"first_name":"Admin","last_name":"Bootstrap"}'::jsonb,
  now(), now(), false
);

set local role service_role;
insert into public.user_invitations (user_id) values
  ('00000000-0000-4000-8000-000000000002'),
  ('00000000-0000-4000-8000-000000000003');
reset role;

insert into auth.users (
  id, instance_id, aud, role, email, raw_user_meta_data,
  created_at, updated_at, is_sso_user
) values (
  '00000000-0000-4000-8000-000000000002', '00000000-0000-0000-0000-000000000000',
  'authenticated', 'authenticated', 'teammate-a@example.test',
  '{"first_name":"Teammate","last_name":"Alpha"}'::jsonb,
  now(), now(), false
), (
  '00000000-0000-4000-8000-000000000003', '00000000-0000-0000-0000-000000000000',
  'authenticated', 'authenticated', 'agent@example.test',
  '{"first_name":"Synthetic","last_name":"Agent"}'::jsonb,
  now(), now(), false
);

select pg_temp.exec_as_auth(
  '00000000-0000-4000-8000-000000000002',
  $$
    insert into public.contacts (first_name, last_name, avatar, last_seen)
    values ('Alex', 'Rivera', '{}'::jsonb, '2020-01-01')
  $$
);

create temporary view contact_event as
select e.*, e.xmin::text as event_xmin, c.xmin::text as contact_xmin
from public.contacts c
join public.crm_audit_events e on e.entity_type = 'contacts' and e.entity_id = c.id
where c.first_name = 'Alex' and c.last_name = 'Rivera';

select is(
  pg_temp.query_bigint_as(
    '00000000-0000-4000-8000-000000000002',
    $$
      select count(*)
      from public.crm_audit_events e
      join public.contacts c on c.id = e.entity_id
      where e.entity_type = 'contacts' and c.first_name = 'Alex'
    $$
  ),
  1::bigint,
  'member A reads exactly one event for the contact they inserted'
);

select is((select count(*) from contact_event), 1::bigint, 'the insert appended exactly one event');
select is((select operation from contact_event), 'insert', 'event operation');
select is((select entity_type from contact_event), 'contacts', 'event entity');
select is((select actor_type from contact_event), 'human', 'event actor_type');
select is(
  (select actor_user_id from contact_event),
  '00000000-0000-4000-8000-000000000002'::uuid,
  'event actor_user_id is member A'
);
select is(
  (select actor_id from contact_event),
  '00000000-0000-4000-8000-000000000002',
  'event actor_id is member A'
);
select is(
  (select actor_sales_id from contact_event),
  (select id from public.sales where user_id = '00000000-0000-4000-8000-000000000002'),
  'event actor_sales_id is member A''s sales row'
);
select is((select reason from contact_event), 'record_created', 'event default reason');
select is((select changed_fields from contact_event), '{}'::text[], 'an insert lists no changed fields');
select is((select occurred_at from contact_event), now(), 'event carries the transaction time');
select isnt((select correlation_id from contact_event), null, 'event has a correlation_id');
select is(
  (select event_xmin from contact_event),
  (select contact_xmin from contact_event),
  'event and contact were written by the same transaction'
);

select is(
  pg_temp.query_bigint_as(
    '00000000-0000-4000-8000-000000000005',
    'select count(*) from public.crm_audit_events'
  ),
  0::bigint,
  'an uninvited user reads no events'
);

select throws_ok(
  $test$
    select pg_temp.exec_as_auth(
      '00000000-0000-4000-8000-000000000002',
      $$
        insert into public.crm_audit_events
          (actor_type, actor_id, operation, entity_type, entity_id, reason, correlation_id)
        values
          ('human', 'forged', 'insert', 'contacts', 1, 'record_created', gen_random_uuid())
      $$
    )
  $test$,
  '42501',
  null,
  'member A cannot insert an audit event directly'
);

create temporary table counts_before as
select
  (select count(*) from public.contacts) as contacts,
  (select count(*) from public.crm_audit_events) as events;

select set_config('crm.audit_reason', 'Synthetic Free Text 7f3a', true);

select throws_ok(
  $test$
    select pg_temp.exec_as_auth(
      '00000000-0000-4000-8000-000000000002',
      $$insert into public.contacts (first_name, avatar) values ('Rejected', '{}'::jsonb)$$
    )
  $test$,
  '22023',
  'invalid crm.audit_reason',
  'an invalid audit reason rejects the write'
);

select is(
  position('Synthetic Free Text 7f3a' in pg_temp.error_text_as(
    '00000000-0000-4000-8000-000000000002',
    $$insert into public.contacts (first_name, avatar) values ('Rejected', '{}'::jsonb)$$
  )),
  0,
  'no part of the error echoes the invalid reason'
);

select set_config('crm.audit_reason', '', true);

select results_eq(
  $$ select (select count(*) from public.contacts), (select count(*) from public.crm_audit_events) $$,
  $$ select contacts, events from counts_before $$,
  'a rejected write leaves neither a contact nor an event'
);

-- Each request below runs in its own savepoint: its rows then carry their own
-- subtransaction id as xmin, although the whole file is one transaction.
create function pg_temp.new_request()
returns void
language sql
as $$
  select
    set_config('crm.audit_reason', '', true),
    set_config('crm.audit_correlation_id', '', true),
    set_config('crm.audit_actor_type', '', true),
    set_config('crm.audit_actor_id', '', true),
    set_config(
      'test.last_event_id',
      (select coalesce(max(id), 0)::text from public.crm_audit_events),
      true
    );
$$;

create temporary view request_event as
select *, xmin::text as event_xmin
from public.crm_audit_events
where id > current_setting('test.last_event_id')::bigint;

-- Nulls become '<null>', so an expected null fails when there is no event.
create function pg_temp.request_event_is(p_request text, p_expected jsonb)
returns setof text
language sql
as $$
  select is(
    (
      select string_agg(coalesce(to_jsonb(e) ->> expected.key, '<null>'), ' | ')
      from request_event e
    ),
    coalesce(expected.value, '<null>'),
    format('attribution: %s records %s', p_request, expected.key)
  )
  from jsonb_each_text(p_expected) as expected;
$$;

savepoint request;
select pg_temp.new_request();
select set_config('crm.audit_reason', 'contact_qualification', true);
select set_config('crm.audit_correlation_id', '00000000-0000-4000-8000-0000000000a1', true);
select pg_temp.exec_as_auth(
  '00000000-0000-4000-8000-000000000003',
  $$update public.contacts set title = 'Synthetic Title 9c2e' where first_name = 'Alex'$$,
  '{"actor_type":"agent"}'
);
release savepoint request;

select pg_temp.request_event_is('agent update', jsonb_build_object(
  'actor_type', 'agent',
  'actor_user_id', '00000000-0000-4000-8000-000000000003',
  'actor_id', '00000000-0000-4000-8000-000000000003',
  'actor_sales_id', (select id from public.sales where email = 'agent@example.test'),
  'occurred_at', now(),
  'operation', 'update',
  'entity_type', 'contacts',
  'entity_id', (select id from public.contacts where first_name = 'Alex'),
  'reason', 'contact_qualification',
  'correlation_id', '00000000-0000-4000-8000-0000000000a1',
  'changed_fields', array['title'],
  'event_xmin', (select xmin::text from public.contacts where first_name = 'Alex')
));
select is(
  (select position('Synthetic Title 9c2e' in string_agg(e::text, ' ')) from request_event e),
  0,
  'attribution: agent update event does not store the new value'
);
select isnt(
  (select event_xmin from request_event),
  (select event_xmin from contact_event where operation = 'insert'),
  'attribution: agent update event was written apart from member A''s insert event'
);

savepoint request;
select pg_temp.new_request();
select set_config('crm.audit_actor_type', 'system', true);
select set_config('crm.audit_actor_id', 'spoofed-actor', true);
select pg_temp.exec_as_auth(
  '00000000-0000-4000-8000-000000000002',
  $$update public.contacts set background = 'Synthetic background' where first_name = 'Alex'$$
);
release savepoint request;

select pg_temp.request_event_is('human update with a spoofed actor', jsonb_build_object(
  'actor_type', 'human',
  'actor_user_id', '00000000-0000-4000-8000-000000000002',
  'actor_id', '00000000-0000-4000-8000-000000000002',
  'actor_sales_id', (select id from public.sales where email = 'teammate-a@example.test'),
  'occurred_at', now(),
  'operation', 'update',
  'entity_type', 'contacts',
  'entity_id', (select id from public.contacts where first_name = 'Alex'),
  'reason', 'record_updated',
  'changed_fields', array['background'],
  'event_xmin', (select xmin::text from public.contacts where first_name = 'Alex')
));
select is(
  (
    select count(*) from public.crm_audit_events
    where correlation_id in (select correlation_id from request_event)
  ),
  1::bigint,
  'attribution: human update has a correlation_id of its own'
);

savepoint request;
select pg_temp.new_request();
select set_config('crm.audit_actor_type', 'agent', true);
select set_config('crm.audit_actor_id', 'import-agent.synthetic', true);
select set_config('crm.audit_reason', 'import_sync', true);
select set_config('crm.audit_correlation_id', '00000000-0000-4000-8000-0000000000c1', true);
set local role service_role;
insert into public.contacts (first_name, avatar) values ('Imported', '{}'::jsonb);
reset role;
release savepoint request;

select pg_temp.request_event_is('agent insert without a JWT', jsonb_build_object(
  'actor_type', 'agent',
  'actor_user_id', null,
  'actor_id', 'import-agent.synthetic',
  'actor_sales_id', null,
  'occurred_at', now(),
  'operation', 'insert',
  'entity_type', 'contacts',
  'entity_id', (select id from public.contacts where first_name = 'Imported'),
  'reason', 'import_sync',
  'correlation_id', '00000000-0000-4000-8000-0000000000c1',
  'changed_fields', '{}'::text[],
  'event_xmin', (select xmin::text from public.contacts where first_name = 'Imported')
));

savepoint request;
select pg_temp.new_request();
update public.contacts set title = 'Synthetic title' where first_name = 'Imported';
release savepoint request;

select pg_temp.request_event_is('system update', jsonb_build_object(
  'actor_type', 'system',
  'actor_user_id', null,
  'actor_id', 'system',
  'actor_sales_id', null,
  'occurred_at', now(),
  'operation', 'update',
  'entity_type', 'contacts',
  'entity_id', (select id from public.contacts where first_name = 'Imported'),
  'reason', 'record_updated',
  'changed_fields', array['title'],
  'event_xmin', (select xmin::text from public.contacts where first_name = 'Imported')
));
select is(
  (
    select count(*) from public.crm_audit_events
    where correlation_id in (select correlation_id from request_event)
  ),
  1::bigint,
  'attribution: system update has a correlation_id of its own'
);

savepoint request;
select pg_temp.new_request();
select set_config('crm.audit_actor_type', 'human', true);
select throws_ok(
  $$insert into public.contacts (first_name, avatar) values ('Unattributed', '{}'::jsonb)$$,
  '22023',
  'invalid crm.audit_actor_type',
  'attribution: a write without a JWT cannot claim a human actor'
);
release savepoint request;

select results_eq(
  $$
    select
      (select count(*) from public.contacts where first_name = 'Unattributed'),
      (select count(*) from request_event)
  $$,
  $$ values (0::bigint, 0::bigint) $$,
  'attribution: the rejected human claim leaves neither a contact nor an event'
);

savepoint request;
select pg_temp.new_request();
select pg_temp.exec_as_auth(
  '00000000-0000-4000-8000-000000000003',
  $$
    insert into public.contact_notes (contact_id, text, date)
    select id, 'Synthetic note', now() from public.contacts where first_name = 'Alex'
  $$,
  '{"actor_type":"agent"}'
);
release savepoint request;

select results_eq(
  $$
    select entity_type, operation, changed_fields, actor_type, actor_id
    from public.crm_audit_events
    where correlation_id = (
      select correlation_id from request_event where entity_type = 'contact_notes'
    )
    order by entity_type
  $$,
  $$
    values
      ('contact_notes', 'insert', '{}'::text[], 'agent', '00000000-0000-4000-8000-000000000003'),
      ('contacts', 'update', '{last_seen}'::text[], 'agent', '00000000-0000-4000-8000-000000000003')
  $$,
  'attribution: a note and the contact update it triggers share one correlation_id'
);

create temporary view api_role_tables as
select role, tbl
from unnest(array['authenticated', 'service_role']) as role
cross join unnest(array[
  'companies', 'contacts', 'contact_notes', 'deals', 'deal_notes',
  'tasks', 'tags', 'sales', 'configuration'
]) as tbl;

select throws_ok(
  format('select pg_temp.exec_as_role(%L, %L)', role, format('truncate public.%I cascade', tbl)),
  '42501',
  format('permission denied for table %s', tbl),
  format('%s cannot truncate %s', role, tbl)
)
from api_role_tables;

select ok(
  (
    select bool_and(has_table_privilege(role, format('public.%I', tbl), privilege))
    from unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) as privilege
  ),
  format('%s keeps select, insert, update and delete on %s', role, tbl)
)
from api_role_tables;

select lives_ok(
  format(
    'select pg_temp.exec_as_role(%L, %L)',
    role,
    format(
      $$
        insert into public.tags (name, color) values (%1$L, 'red');
        update public.tags set color = 'blue' where name = %1$L;
        delete from public.tags where name = %1$L;
      $$,
      'tag of ' || role
    )
  ),
  format('%s inserts, updates and deletes a tag', role)
)
from unnest(array['authenticated', 'service_role']) as role;

select results_eq(
  format(
    $$
      select operation
      from public.crm_audit_events
      where entity_type = 'tags' and actor_type = %L
      order by id
    $$,
    actor_type
  ),
  array['insert', 'update', 'delete'],
  format('each %s tag write, including the delete, appended one event', role)
)
from (values ('authenticated', 'human'), ('service_role', 'system')) as actors(role, actor_type);

create function pg_temp.audited_insert_as(
  p_role text, p_claims jsonb, p_audit_actor_type text default ''
)
returns setof public.crm_audit_events
language plpgsql
as $$
declare
  v_contact_id bigint;
begin
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', p_claims::text, true);
  perform set_config('crm.audit_actor_type', p_audit_actor_type, true);
  execute format('set local role %I', p_role);
  insert into public.contacts (first_name, avatar) values ('Attributed', '{}') returning id into v_contact_id;
  reset role;
  perform set_config('crm.audit_actor_type', '', true);
  perform pg_temp.clear_jwt();
  return query
    select * from public.crm_audit_events where entity_type = 'contacts' and entity_id = v_contact_id;
end;
$$;

select results_eq(
  format(
    'select actor_type, actor_user_id, actor_sales_id, actor_id from pg_temp.audited_insert_as(%L, %L, %L)',
    role, claims, audit_actor_type
  ),
  format('values (%L::text, null::uuid, null::bigint, %L::text)', expected, 'system'),
  label
)
from (values
  ('service_role', '{"role":"service_role","sub":"00000000-0000-4000-8000-000000000002"}', '',
   'system', 'a service_role write that carries a sub is a system event naming no user'),
  ('service_role', '{"role":"service_role","sub":"00000000-0000-4000-8000-000000000002"}', 'agent',
   'agent', 'a service_role write that carries a sub honors crm.audit_actor_type'),
  ('service_role', '{"role":"authenticated","sub":"00000000-0000-4000-8000-000000000002"}', '',
   'system', 'a service_role write cannot claim a human through the role claim'),
  ('service_role', '{"role":"service_role"}', '',
   'system', 'a service_role write without a sub is a system event'),
  ('service_role', '{"role":"service_role"}', 'agent',
   'agent', 'a service_role write without a sub honors crm.audit_actor_type')
) as writes(role, claims, audit_actor_type, expected, label);

select results_eq(
  format(
    'select actor_type, actor_user_id, actor_id from pg_temp.audited_insert_as(%L, %L)',
    'authenticated', claims
  ),
  format(
    'values (%L::text, %L::uuid, %2$L::text)',
    expected, '00000000-0000-4000-8000-000000000002'
  ),
  label
)
from (values
  ('{"role":"authenticated","sub":"00000000-0000-4000-8000-000000000002"}',
   'human', 'an authenticated write is a human event'),
  ('{"sub":"00000000-0000-4000-8000-000000000002"}',
   'human', 'an authenticated write without a role claim is a human event'),
  ('{"role":"authenticated","sub":"00000000-0000-4000-8000-000000000002","app_metadata":{"actor_type":"agent"}}',
   'agent', 'an authenticated agent JWT is an agent event')
) as writes(claims, expected, label);

create function pg_temp.merge_writes_as(p_claims jsonb)
returns table (entity_type text, operation text, actor_type text, actor_user_id uuid)
language plpgsql
as $$
declare
  v_winner_id bigint;
  v_loser_id bigint;
  v_last_event_id bigint;
begin
  insert into public.contacts (first_name, avatar) values ('Winner', '{}') returning id into v_winner_id;
  insert into public.contacts (first_name, avatar) values ('Loser', '{}') returning id into v_loser_id;
  insert into public.tasks (contact_id, type, text, due_date) values (v_loser_id, 'call', 'Synthetic', now());
  select max(id) into v_last_event_id from public.crm_audit_events;

  set local role authenticated;
  perform set_config('request.jwt.claims', p_claims::text, true);
  update public.tasks set contact_id = v_winner_id where contact_id = v_loser_id;
  update public.contacts set title = 'Merged' where id = v_winner_id;
  delete from public.contacts where id = v_loser_id;
  reset role;
  perform pg_temp.clear_jwt();

  return query
    select e.entity_type, e.operation, e.actor_type, e.actor_user_id
    from public.crm_audit_events e
    where e.id > v_last_event_id
    order by e.id;
end;
$$;

select results_eq(
  format('select * from pg_temp.merge_writes_as(%L)', claims),
  format(
    $$
      values
        ('tasks', 'update', %1$L, %2$L::uuid),
        ('contacts', 'update', %1$L, %2$L::uuid),
        ('contacts', 'delete', %1$L, %2$L::uuid)
    $$,
    expected, '00000000-0000-4000-8000-000000000002'
  ),
  format('every contact merge write by the %s caller is a %1$s event', expected)
)
from (values
  ('{"role":"authenticated","sub":"00000000-0000-4000-8000-000000000002","app_metadata":{"actor_type":"agent"}}', 'agent'),
  ('{"role":"authenticated","sub":"00000000-0000-4000-8000-000000000002","app_metadata":{}}', 'human')
) as merges(claims, expected);

create function pg_temp.sales_events_from_auth_update(p_set text)
returns table (operation text, entity_id bigint, changed_fields text[])
language plpgsql
as $$
declare
  v_last_event_id bigint;
begin
  select max(id) into v_last_event_id from public.crm_audit_events;
  execute format(
    'update auth.users set %s where id = %L', p_set, '00000000-0000-4000-8000-000000000002'
  );
  return query
    select e.operation, e.entity_id, e.changed_fields
    from public.crm_audit_events e
    where e.id > v_last_event_id and e.entity_type = 'sales'
    order by e.id;
end;
$$;

select is_empty(
  $$ select * from pg_temp.sales_events_from_auth_update('last_sign_in_at = now()') $$,
  'a sign-in that changes no profile field appends no sales event'
);

select results_eq(
  format('select * from pg_temp.sales_events_from_auth_update(%L)', auth_update),
  format(
    $$
      select 'update', id, %L::text[]
      from public.sales
      where user_id = '00000000-0000-4000-8000-000000000002'
    $$,
    changed_fields
  ),
  label
)
from (values
  ($$email = 'teammate-a2@example.test'$$,
   '{email}', 'an email change appends one sales event'),
  ($$email = 'Teammate-A2@example.test'$$,
   '{email}', 'an email change in letter case only appends one sales event'),
  ($$raw_user_meta_data = '{"first_name":"Renamed","last_name":"Beta"}'$$,
   '{first_name,last_name}', 'a name change appends one sales event')
) as profile_changes(auth_update, changed_fields, label);

select results_eq(
  $$
    select first_name, last_name, email::text
    from public.sales
    where user_id = '00000000-0000-4000-8000-000000000002'
  $$,
  $$ values ('Renamed', 'Beta', 'Teammate-A2@example.test') $$,
  'the sales profile follows the auth profile'
);

-- new_request() runs before each savepoint, so its boundary outlives the
-- rollback and request_event would still show an event that escaped it.
select pg_temp.new_request();
savepoint attempt;
select pg_temp.exec_as_auth(
  '00000000-0000-4000-8000-000000000002',
  $$insert into public.contacts (first_name, avatar) values ('Rollback Probe', '{}')$$
);
select results_eq(
  'select entity_type, operation from request_event',
  $$ values ('contacts', 'insert') $$,
  'rollback: an insert has its event before it is rolled back'
);
rollback to savepoint attempt;

select results_eq(
  $$
    select
      (select count(*) from public.contacts where first_name = 'Rollback Probe'),
      (select count(*) from request_event)
  $$,
  $$ values (0::bigint, 0::bigint) $$,
  'rollback: no contact or event survives a rolled-back insert'
);

select pg_temp.new_request();
select pg_temp.exec_as_auth(
  '00000000-0000-4000-8000-000000000002',
  $$insert into public.contacts (first_name, avatar) values ('Rollback Probe', '{}')$$
);
release savepoint attempt;

select results_eq(
  $$
    select
      (select count(*) from public.contacts where first_name = 'Rollback Probe'),
      (select count(*) from request_event)
  $$,
  $$ values (1::bigint, 1::bigint) $$,
  'rollback: the same insert in a released savepoint keeps its contact and event'
);

select pg_temp.new_request();
select throws_ok(
  $test$
    select pg_temp.exec_as_auth(
      '00000000-0000-4000-8000-000000000002',
      $$
        update public.contacts set title = 'Rolled back title' where first_name = 'Rollback Probe';
        select set_config('crm.audit_reason', 'Synthetic Free Text 7f3a', true);
        insert into public.contacts (first_name, avatar) values ('Rejected', '{}');
      $$
    )
  $test$,
  '22023',
  'invalid crm.audit_reason',
  'rollback: a request fails after its first audited write succeeded'
);
select results_eq(
  $$
    select
      (select title from public.contacts where first_name = 'Rollback Probe'),
      (select count(*) from request_event)
  $$,
  $$ values (null::text, 0::bigint) $$,
  'rollback: no update or event survives a request that fails later'
);

insert into public.tags (name, color) values ('Rollback Tag', 'red');
select pg_temp.new_request();
savepoint attempt;
select pg_temp.exec_as_auth(
  '00000000-0000-4000-8000-000000000002',
  $$delete from public.tags where name = 'Rollback Tag'$$
);
select results_eq(
  'select entity_type, operation from request_event',
  $$ values ('tags', 'delete') $$,
  'rollback: a delete has its event before it is rolled back'
);
rollback to savepoint attempt;

select results_eq(
  $$
    select
      (select count(*) from public.tags where name = 'Rollback Tag'),
      (select count(*) from request_event)
  $$,
  $$ values (1::bigint, 0::bigint) $$,
  'rollback: a rolled-back delete restores the tag and leaves no event'
);

create temporary table audit_log_before as
select md5(string_agg(e::text, '|' order by id)) as digest from public.crm_audit_events e;

-- The message matters: an API role also lacks EXECUTE on the reason check, so
-- an UPDATE would raise 42501 even with a table grant and an open policy.
select throws_ok(
  format(caller.call, statement),
  '42501',
  'permission denied for table crm_audit_events',
  format('immutability: %s cannot %s the audit log', caller.name, split_part(statement, ' ', 1))
)
from (values
  ('member A', $$select pg_temp.exec_as_auth('00000000-0000-4000-8000-000000000002', %L)$$),
  ('an agent', $$select pg_temp.exec_as_auth('00000000-0000-4000-8000-000000000003', %L, '{"actor_type":"agent"}')$$),
  ('the administrator', $$select pg_temp.exec_as_auth('00000000-0000-4000-8000-000000000001', %L)$$),
  ('service_role', $$select pg_temp.exec_as_role('service_role', %L)$$),
  ('anon', $$select pg_temp.exec_as_role('anon', %L)$$)
) as caller(name, call)
cross join unnest(array[
  $$update public.crm_audit_events set reason = 'record_deleted'$$,
  'delete from public.crm_audit_events',
  'truncate public.crm_audit_events'
]) as statement;

select is(
  (select md5(string_agg(e::text, '|' order by id)) from public.crm_audit_events e),
  (select digest from audit_log_before),
  'immutability: the audit log is unchanged after every attempt'
);

select columns_are(
  'public', 'crm_audit_events',
  array[
    'id', 'occurred_at', 'actor_type', 'actor_user_id', 'actor_sales_id', 'actor_id',
    'operation', 'entity_type', 'entity_id', 'reason', 'correlation_id', 'changed_fields',
    'fixture_run_id', 'history_id'
  ],
  'exclusion: the audit log has only metadata columns'
);

select pg_temp.new_request();
select pg_temp.exec_as_auth(
  '00000000-0000-4000-8000-000000000002',
  $$
    insert into public.contact_notes (contact_id, text, date)
    select id, 'Synthetic Note Body 5b1e', now() from public.contacts where first_name = 'Alex';
    update public.contact_notes set text = 'Synthetic Note Edit 5b1e' where text = 'Synthetic Note Body 5b1e';
    delete from public.contact_notes where text = 'Synthetic Note Edit 5b1e';

    insert into public.tasks (contact_id, type, text, due_date)
    select id, 'call', 'Synthetic Task 5b1e', now() from public.contacts where first_name = 'Alex';
    delete from public.tasks where text = 'Synthetic Task 5b1e';

    insert into public.deals (name, stage, description)
    values ('Synthetic Deal', 'initial', 'Synthetic Description 5b1e');
    insert into public.deal_notes (deal_id, text)
    select id, 'Synthetic Deal Note 5b1e' from public.deals where name = 'Synthetic Deal';

    update public.contacts
    set
      background = 'Synthetic Background 5b1e',
      email_jsonb = '[{"email":"marker-5b1e@example.test","type":"Work"}]'
    where first_name = 'Alex';
  $$
);
select pg_temp.exec_as_auth(
  '00000000-0000-4000-8000-000000000001',
  $$update public.configuration set config = '{"synthetic_api_key":"Synthetic Key 5b1e"}'$$
);
update auth.users
set
  encrypted_password = crypt('Synthetic Password 5b1e', gen_salt('bf')),
  raw_user_meta_data = '{"first_name":"Synthetic Name 5b1e","last_name":"Beta","token":"Synthetic Token 5b1e"}'
where id = '00000000-0000-4000-8000-000000000002';

select results_eq(
  $$
    select entity_type, operation, changed_fields
    from request_event
    order by entity_type, operation, changed_fields
  $$,
  $$
    values
      ('configuration', 'update', '{config}'::text[]),
      ('contact_notes', 'delete', '{}'),
      ('contact_notes', 'insert', '{}'),
      ('contact_notes', 'update', '{text}'),
      ('contacts', 'update', '{background,email_jsonb}'),
      ('deal_notes', 'insert', '{}'),
      ('deals', 'insert', '{}'),
      ('sales', 'update', '{first_name}'),
      ('tasks', 'delete', '{}'),
      ('tasks', 'insert', '{}')
  $$,
  'exclusion: each sensitive write appended an event that names columns only'
);

select is(
  (select count(*) from public.crm_audit_events e where position(marker in e::text) > 0),
  0::bigint,
  format('exclusion: no event contains the %s', field)
)
from (values
  ('inserted note body', 'Synthetic Note Body 5b1e'),
  ('edited and deleted note body', 'Synthetic Note Edit 5b1e'),
  ('task text', 'Synthetic Task 5b1e'),
  ('deal description', 'Synthetic Description 5b1e'),
  ('deal note body', 'Synthetic Deal Note 5b1e'),
  ('contact background', 'Synthetic Background 5b1e'),
  ('contact email', 'marker-5b1e@example.test'),
  ('configuration API key', 'Synthetic Key 5b1e'),
  ('sales first name', 'Synthetic Name 5b1e'),
  ('sign-in metadata token', 'Synthetic Token 5b1e'),
  ('password hash', (
    select encrypted_password from auth.users where id = '00000000-0000-4000-8000-000000000002'
  ))
) as markers(field, marker);

insert into public.fixture_runs (run_id) values ('run-alpha');

set local role service_role;
insert into public.user_invitations (user_id) values ('00000000-0000-4000-8000-000000000006');
reset role;

insert into auth.users (id, email, is_sso_user) values
  ('00000000-0000-4000-8000-000000000006', 'alpha@example.test', false);

create temporary table fixture_member as
select id as original_sales_id
from public.sales
where user_id = '00000000-0000-4000-8000-000000000006';

update public.sales set id = -10 where user_id = '00000000-0000-4000-8000-000000000006';
update public.sales set fixture_run_id = 'run-alpha' where id = -10;

select results_eq(
  $$
    select operation, entity_id, changed_fields, fixture_run_id
    from public.crm_audit_events
    where history_id = (
      select history_id from public.crm_audit_events
      where entity_type = 'sales' and entity_id = -10
      order by id desc
      limit 1
    )
    order by id
  $$,
  $$
    select operation, coalesce(entity_id, original_sales_id), changed_fields, 'run-alpha'
    from fixture_member
    cross join (values
      (1, 'insert', null::bigint, '{}'::text[]),
      (2, 'update', -10, '{id}'),
      (3, 'update', -10, '{fixture_run_id}')
    ) as expected(position, operation, entity_id, changed_fields)
    order by position
  $$,
  'a sales id change and a later run assignment leave the insert and both updates in one history and run'
);

set local role service_role;
insert into public.user_invitations (user_id) values
  ('00000000-0000-4000-8000-000000000007'),
  ('00000000-0000-4000-8000-000000000008');
reset role;

insert into auth.users (id, email, is_sso_user) values
  ('00000000-0000-4000-8000-000000000007', 'beta@example.test', false),
  ('00000000-0000-4000-8000-000000000008', 'gamma@example.test', false);

create temporary table freed_sales_ids as
select 'a delete' as freed_by, id, '00000000-0000-4000-8000-000000000007'::uuid as next_user_id
from public.sales
where user_id = '00000000-0000-4000-8000-000000000007'
union all
select 'an id change', original_sales_id, '00000000-0000-4000-8000-000000000008'
from fixture_member;

delete from public.sales
where user_id in ('00000000-0000-4000-8000-000000000007', '00000000-0000-4000-8000-000000000008');

create temporary table earlier_events as
select id, entity_id, history_id, fixture_run_id
from public.crm_audit_events
where entity_type = 'sales' and entity_id in (select id from freed_sales_ids);

insert into public.fixture_runs (run_id) values ('run-beta');
insert into public.sales (id, email, administrator, user_id)
select id, 'reuse-' || next_user_id || '@example.test', false, next_user_id
from freed_sales_ids;
update public.sales set fixture_run_id = 'run-beta' where id in (select id from freed_sales_ids);

select results_eq(
  format(
    $$
      select array_agg(operation order by id), count(history_id), count(distinct history_id),
        bool_or(history_id in (select history_id from earlier_events)),
        array_agg(distinct fixture_run_id)
      from public.crm_audit_events
      where entity_type = 'sales' and entity_id = %s
        and id > (select max(id) from earlier_events)
    $$,
    id
  ),
  $$ values ('{insert,update}'::text[], 2::bigint, 1::bigint, false, '{run-beta}'::text[]) $$,
  format('a new row that reuses an id freed by %s gets a history of its own', freed_by)
)
from freed_sales_ids
order by freed_by;

select results_eq(
  format(
    $$
      select e.operation, e.fixture_run_id, e.history_id = earlier.history_id
      from public.crm_audit_events e
      join earlier_events earlier using (id)
      where e.entity_id = %s
      order by e.id
    $$,
    id
  ),
  case freed_by
    when 'a delete' then
      $$ values ('insert', null::text, true), ('delete', null, true) $$
    else $$ values ('insert', 'run-alpha', true) $$
  end,
  format('assigning a run to a row that reuses an id freed by %s leaves the earlier row''s events alone', freed_by)
)
from freed_sales_ids
order by freed_by;

-- The profile sync writes to the arriving sales row before that row's own audit trigger fires.
create function pg_temp.reuse_sales_id(p_prepare text, p_reuse text)
returns table (occupant text, events text[], runs text[])
language plpgsql
as $$
declare
  v_earlier_user uuid := gen_random_uuid();
  v_new_user uuid := gen_random_uuid();
  v_id bigint;
  v_earlier_history uuid;
  v_new_history uuid;
begin
  insert into auth.users (id, email, is_sso_user) values
    (v_earlier_user, v_earlier_user || '@example.test', true),
    (v_new_user, v_new_user || '@example.test', true);
  select id into v_id from public.sales where user_id = v_earlier_user;
  select history_id into v_earlier_history
  from public.crm_audit_events
  where entity_type = 'sales' and entity_id = v_id;

  execute format(p_prepare, v_id, v_new_user);
  execute format(
    $sql$
      with synced as (
        update auth.users set raw_user_meta_data = '{"first_name":"New"}' where id = %2$L returning id, email
      )
    $sql$ || p_reuse,
    v_id, v_new_user
  );
  update public.sales set fixture_run_id = 'run-beta' where user_id = v_earlier_user;
  update public.sales set administrator = true where user_id = v_new_user;
  select history_id into v_new_history
  from public.crm_audit_events
  where entity_type = 'sales' and entity_id = v_id
  order by id desc
  limit 1;

  return query
    select history.occupant,
      array_agg(e.operation || e.changed_fields::text order by e.operation, e.changed_fields),
      array_agg(distinct e.fixture_run_id)
    from (values ('earlier', v_earlier_history), ('new', v_new_history)) as history(occupant, id)
    join public.crm_audit_events e on e.history_id = history.id
    group by history.occupant
    order by history.occupant;
end;
$$;

select results_eq(
  format('select * from pg_temp.reuse_sales_id(%L, %L)', prepare, reuse),
  format(
    'values (%L, %L::text[], %L::text[]), (%L, %L, %L)',
    'earlier', earlier_events, earlier_runs, 'new', new_events, '{null}'
  ),
  format('a profile sync in the statement that reuses an id keeps both histories apart: %s', sequence)
)
from (values
  (
    'id change, then insert',
    'with freed as (update public.sales set id = -%1$s where id = %1$s) delete from public.sales where user_id = %2$L',
    $$
      insert into public.sales (id, user_id, email, administrator) select %1$s, id, email, false from synced
    $$,
    array['insert{}', 'update{fixture_run_id}', 'update{id}'], '{run-beta}',
    array['insert{}', 'update{administrator}', 'update{first_name}']
  ),
  (
    'delete, then insert',
    'delete from public.sales where id = %1$s or user_id = %2$L',
    $$
      insert into public.sales (id, user_id, email, administrator) select %1$s, id, email, false from synced
    $$,
    array['delete{}', 'insert{}'], '{null}',
    array['insert{}', 'update{administrator}', 'update{first_name}']
  ),
  (
    'id change and insert together',
    'delete from public.sales where user_id = %2$L',
    $$
      , freed as (
        update public.sales set id = -%1$s from synced where sales.id = %1$s returning synced.id, synced.email
      )
      insert into public.sales (id, user_id, email, administrator) select %1$s, id, email, false from freed
    $$,
    array['insert{}', 'update{fixture_run_id}', 'update{id}'], '{run-beta}',
    array['insert{}', 'update{administrator}', 'update{first_name}']
  ),
  (
    'delete and insert together',
    'delete from public.sales where user_id = %2$L',
    $$
      , freed as (
        delete from public.sales using synced where sales.id = %1$s returning synced.id, synced.email
      )
      insert into public.sales (id, user_id, email, administrator) select %1$s, id, email, false from freed
    $$,
    array['delete{}', 'insert{}'], '{null}',
    array['insert{}', 'update{administrator}', 'update{first_name}']
  ),
  (
    'id change, then another row''s id change',
    'update public.sales set id = -%1$s where id = %1$s',
    $$
      update public.sales set id = %1$s from synced where user_id = synced.id
    $$,
    array['insert{}', 'update{fixture_run_id}', 'update{id}'], '{run-beta}',
    array['insert{}', 'update{administrator}', 'update{first_name}', 'update{id}']
  )
) as reuses(sequence, prepare, reuse, earlier_events, earlier_runs, new_events);

insert into public.tags (id, name, color) values (-40, 'Kept', 'red');
insert into public.tags (id, name, color) values (-40, 'Skipped', 'red') on conflict do nothing;
update public.tags set color = 'blue' where id = -40;

select is(
  (
    select array_agg(operation order by id) || count(distinct history_id)::text
    from public.crm_audit_events
    where entity_type = 'tags' and entity_id = -40
  ),
  '{insert,update,1}'::text[],
  'an insert skipped by a conflict leaves the existing row in its own history'
);

-- RETURNING runs before the new row's own audit trigger, and each exception block is a subtransaction.
create function pg_temp.recolor_tag_in_subtransactions(p_id bigint)
returns void
language plpgsql
as $$
begin
  for shade in 1..2 loop
    begin
      update public.tags set color = 'shade-' || shade where id = p_id;
    exception when check_violation then
      raise;
    end;
  end loop;
end;
$$;

insert into public.tags (id, name, color) values (-41, 'Nested', 'red')
returning pg_temp.recolor_tag_in_subtransactions(id);

select is(
  (
    select array_agg(operation order by id) || count(distinct history_id)::text
    from public.crm_audit_events
    where entity_type = 'tags' and entity_id = -41
  ),
  '{update,update,insert,1}'::text[],
  'writes to a new row from separate subtransactions join the history of its insert'
);

create function pg_temp.contact_event_runs(p_uid uuid, p_contact_id bigint, p_seed_run text default null)
returns table (operation text, fixture_run_id text)
language plpgsql
as $$
declare
  v_update text := format('update public.contacts set title = %L where id = %s', 'Changed', p_contact_id);
  v_delete text := format('delete from public.contacts where id = %s', p_contact_id);
begin
  if p_uid is null then
    perform pg_temp.exec_as_role('service_role', format(
      'insert into public.contacts (id, first_name, avatar, fixture_run_id) values (%s, %L, %L, %L)',
      p_contact_id, 'Scoped', '{}', p_seed_run
    ));
    perform pg_temp.exec_as_role('service_role', v_update);
    perform pg_temp.exec_as_role('service_role', v_delete);
  else
    perform pg_temp.exec_as_auth(p_uid, format(
      'insert into public.contacts (id, first_name, avatar) values (%s, %L, %L)',
      p_contact_id, 'Scoped', '{}'
    ));
    perform pg_temp.exec_as_auth(p_uid, v_update);
    perform pg_temp.exec_as_auth(p_uid, v_delete);
  end if;

  return query
    select e.operation, e.fixture_run_id
    from public.crm_audit_events e
    where e.entity_type = 'contacts' and e.entity_id = p_contact_id
    order by e.id;
end;
$$;

select results_eq(
  format('select * from pg_temp.contact_event_runs(%L, %s, %L)', uid, contact_id, run),
  format($$ values ('insert', %1$L::text), ('update', %1$L), ('delete', %1$L) $$, run),
  format('%s writes to a %s row store %s', writer, scope, coalesce(run, 'no run'))
)
from (values
  ('fixture member', 'fixture-run', '00000000-0000-4000-8000-000000000006'::uuid, -30, 'run-alpha'),
  ('service_role', 'fixture-run', null, -31, 'run-alpha'),
  ('production member', 'production', '00000000-0000-4000-8000-000000000002', -32, null),
  ('service_role', 'production', null, -33, null)
) as writes(writer, scope, uid, contact_id, run);

select pg_temp.exec_as_auth(
  '00000000-0000-4000-8000-000000000007',
  $$insert into public.contacts (id, first_name, avatar) values (-34, 'Scoped', '{}')$$
);

create function pg_temp.operations_read_by(p_uid uuid, p_entity_type text, p_entity_id bigint)
returns text[]
language plpgsql
as $$
declare
  v_operations text[];
begin
  perform pg_temp.set_auth_jwt(p_uid);
  set local role authenticated;
  select coalesce(array_agg(distinct operation order by operation), '{}')
  into v_operations
  from public.crm_audit_events
  where entity_type = p_entity_type and entity_id = p_entity_id;
  reset role;
  perform pg_temp.clear_jwt();
  return v_operations;
end;
$$;

create temporary view audited_rows as
select label, entity_type, coalesce(entity_id, (select id from public.sales where user_id = uid)) as entity_id
from (values
  ('a production contact', 'contacts', -32::bigint, null::uuid),
  ('a production contact written by service_role', 'contacts', -33, null),
  ('a production member', 'sales', null, '00000000-0000-4000-8000-000000000002'),
  ('the configuration', 'configuration', 1, null),
  ('a contact in run-alpha', 'contacts', -30, null),
  ('a contact in run-alpha written by service_role', 'contacts', -31, null),
  ('a member of run-alpha', 'sales', null, '00000000-0000-4000-8000-000000000006'),
  ('a contact in run-beta', 'contacts', -34, null)
) as r(label, entity_type, entity_id, uid);

select is(
  pg_temp.operations_read_by(uid, entity_type, entity_id), expected,
  format('%s reads %s of %s', reader, expected, label)
)
from (values
  ('a fixture user', '00000000-0000-4000-8000-000000000006'::uuid, 'a production contact', '{}'::text[]),
  ('a fixture user', '00000000-0000-4000-8000-000000000006', 'a production contact written by service_role', '{}'),
  ('a fixture user', '00000000-0000-4000-8000-000000000006', 'a production member', '{}'),
  ('a fixture user', '00000000-0000-4000-8000-000000000006', 'the configuration', '{}'),
  ('a fixture user', '00000000-0000-4000-8000-000000000006', 'a contact in run-beta', '{}'),
  ('a fixture user', '00000000-0000-4000-8000-000000000006', 'a contact in run-alpha', '{delete,insert,update}'),
  ('a fixture user', '00000000-0000-4000-8000-000000000006', 'a contact in run-alpha written by service_role',
   '{delete,insert,update}'),
  ('a fixture user', '00000000-0000-4000-8000-000000000006', 'a member of run-alpha', '{update}'),
  ('a production member', '00000000-0000-4000-8000-000000000002', 'a contact in run-alpha', '{}'),
  ('a production member', '00000000-0000-4000-8000-000000000002', 'a contact in run-alpha written by service_role', '{}'),
  ('a production member', '00000000-0000-4000-8000-000000000002', 'a member of run-alpha', '{}'),
  ('a production member', '00000000-0000-4000-8000-000000000002', 'a production contact', '{delete,insert,update}'),
  ('a production member', '00000000-0000-4000-8000-000000000002', 'a production contact written by service_role',
   '{delete,insert,update}'),
  ('a production member', '00000000-0000-4000-8000-000000000002', 'the configuration', '{update}')
) as reads(reader, uid, label, expected)
join audited_rows using (label);

select * from finish();

rollback;

begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(120);

create function pg_temp.set_auth_jwt(p_uid uuid)
returns void
language plpgsql
as $$
begin
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config(
    'request.jwt.claims',
    json_build_object('sub', p_uid, 'role', 'authenticated')::text,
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

create function pg_temp.exec_as_auth(p_uid uuid, p_sql text)
returns void
language plpgsql
as $$
begin
  perform pg_temp.set_auth_jwt(p_uid);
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
    select cmd = 'SELECT', roles = '{authenticated}', position('is_crm_member' in qual) > 0
    from pg_policies
    where schemaname = 'public' and tablename = 'crm_audit_events'
  $$,
  $$ values (true, true, true) $$,
  'the only audit policy is an active-member read'
);

-- The first signup bootstraps the administrator; A joins by invitation.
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
insert into public.user_invitations (user_id) values ('00000000-0000-4000-8000-000000000002');
reset role;

insert into auth.users (
  id, instance_id, aud, role, email, raw_user_meta_data,
  created_at, updated_at, is_sso_user
) values (
  '00000000-0000-4000-8000-000000000002', '00000000-0000-0000-0000-000000000000',
  'authenticated', 'authenticated', 'teammate-a@example.test',
  '{"first_name":"Teammate","last_name":"Alpha"}'::jsonb,
  now(), now(), false
);

select pg_temp.exec_as_auth(
  '00000000-0000-4000-8000-000000000002',
  $$insert into public.contacts (first_name, last_name, avatar) values ('Alex', 'Rivera', '{}'::jsonb)$$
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

set local role service_role;
insert into public.user_invitations (user_id) values
  ('00000000-0000-4000-8000-000000000003'),
  ('00000000-0000-4000-8000-000000000004');
reset role;

insert into auth.users (id, email, is_sso_user) values
  ('00000000-0000-4000-8000-000000000003', 'alpha@example.test', false),
  ('00000000-0000-4000-8000-000000000004', 'beta@example.test', false);

insert into public.fixture_runs (run_id) values ('run-alpha'), ('run-beta');
update public.sales set fixture_run_id = 'run-alpha' where user_id = '00000000-0000-4000-8000-000000000003';
update public.sales set fixture_run_id = 'run-beta' where user_id = '00000000-0000-4000-8000-000000000004';

insert into public.configuration (id) values (1) on conflict do nothing;
update public.configuration set config = config where id = 1;

create temporary view members as
select member, uid, (select id from public.sales where user_id = uid) as sales_id
from (values
  ('production', '00000000-0000-4000-8000-000000000002'::uuid),
  ('alpha', '00000000-0000-4000-8000-000000000003'),
  ('beta', '00000000-0000-4000-8000-000000000004')
) as m(member, uid);

select pg_temp.exec_as_auth(uid, format(
  $$
    insert into public.contacts (id, first_name, avatar) values (%1$s, 'Scoped', '{}');
    update public.contacts set title = 'Changed' where id = %1$s;
    delete from public.contacts where id = %1$s;
  $$,
  contact_id
))
from members
join (values ('production', -1), ('alpha', -2), ('beta', -3)) as contacts(member, contact_id) using (member);

select pg_temp.exec_as_role(
  'service_role',
  $$
    insert into public.contacts (id, first_name, avatar, fixture_run_id)
    values (-4, 'Seeded', '{}', 'run-alpha')
  $$
);

create function pg_temp.operations_read_by(p_member text, p_entity_type text, p_entity_id bigint)
returns text[]
language plpgsql
as $$
declare
  v_operations text[];
begin
  perform pg_temp.set_auth_jwt((select uid from members where member = p_member));
  set local role authenticated;
  select coalesce(array_agg(operation order by id), '{}')
  into v_operations
  from public.crm_audit_events
  where entity_type = p_entity_type and entity_id = p_entity_id;
  reset role;
  perform pg_temp.clear_jwt();
  return v_operations;
end;
$$;

select is(
  pg_temp.operations_read_by(reader, entity_type, entity_id), '{}'::text[], label
)
from (values
  ('alpha', 'contacts', -1, 'a fixture user reads no production audit events: contact'),
  ('alpha', 'sales', (select sales_id from members where member = 'production'),
   'a fixture user reads no production audit events: sales'),
  ('alpha', 'configuration', 1, 'a fixture user reads no production audit events: configuration'),
  ('alpha', 'contacts', -3, 'a fixture user reads no events from another run: contact'),
  ('alpha', 'sales', (select sales_id from members where member = 'beta'),
   'a fixture user reads no events from another run: sales'),
  ('production', 'contacts', -2, 'a production member reads no fixture-run audit events: contact'),
  ('production', 'sales', (select sales_id from members where member = 'alpha'),
   'a production member reads no fixture-run audit events: sales row tagged after sign-up'),
  ('production', 'contacts', -4,
   'a production member reads no fixture-run audit events: contact written by service_role')
) as hidden(reader, entity_type, entity_id, label);

select is(
  pg_temp.operations_read_by(reader, entity_type, entity_id), expected, label
)
from (values
  ('alpha', 'contacts', -2, '{insert,update,delete}'::text[],
   'a fixture user reads their own run''s audit events: contact'),
  ('alpha', 'sales', (select sales_id from members where member = 'alpha'), '{insert,update}',
   'a fixture user reads their own run''s audit events: sales row tagged after sign-up'),
  ('alpha', 'contacts', -4, '{insert}',
   'a fixture user reads their own run''s audit events: contact written by service_role'),
  ('production', 'contacts', -1, '{insert,update,delete}',
   'a production member still reads production audit events: contact'),
  ('production', 'sales', (select sales_id from members where member = 'production'),
   (select array_agg(operation order by id) from public.crm_audit_events
    where entity_type = 'sales'
      and entity_id = (select sales_id from members where member = 'production')),
   'a production member still reads production audit events: sales'),
  ('production', 'configuration', 1,
   (select array_agg(operation order by id) from public.crm_audit_events
    where entity_type = 'configuration' and entity_id = 1),
   'a production member still reads production audit events: configuration')
) as shown(reader, entity_type, entity_id, expected, label);

select * from finish();

rollback;

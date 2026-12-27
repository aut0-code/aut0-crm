begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(87);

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

create function pg_temp.count_as(p_uid uuid, p_table text)
returns bigint
language plpgsql
as $$
declare
  v_count bigint;
begin
  perform pg_temp.set_auth_jwt(p_uid);
  set local role authenticated;
  execute format('select count(*) from public.%I', p_table) into v_count;
  reset role;
  perform pg_temp.clear_jwt();
  return v_count;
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

create function pg_temp.query_text_as(p_uid uuid, p_sql text)
returns text
language plpgsql
as $$
declare
  v_val text;
begin
  perform pg_temp.set_auth_jwt(p_uid);
  set local role authenticated;
  execute p_sql into v_val;
  reset role;
  perform pg_temp.clear_jwt();
  return v_val;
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

create function pg_temp.exec_as_anon(p_sql text)
returns void
language plpgsql
as $$
begin
  perform pg_temp.clear_jwt();
  set local role anon;
  execute p_sql;
  reset role;
end;
$$;

create function pg_temp.returning_count_as(
  p_uid uuid,
  p_dml text,
  p_rollback_on_hit boolean default false
)
returns bigint
language plpgsql
as $$
declare
  v_count bigint := 0;
begin
  perform pg_temp.set_auth_jwt(p_uid);
  if p_rollback_on_hit then
    begin
      set local role authenticated;
      execute format('with affected as (%s returning 1) select count(*) from affected', p_dml)
        into v_count;
      reset role;
      if v_count > 0 then
        raise exception using errcode = 'P0001';
      end if;
    exception
      when sqlstate 'P0001' then
        null;
    end;
  else
    set local role authenticated;
    execute format('with affected as (%s returning 1) select count(*) from affected', p_dml)
      into v_count;
    reset role;
  end if;
  perform pg_temp.clear_jwt();
  return v_count;
end;
$$;

do $$
declare
  v_admin_uid uuid := '00000000-0000-4000-8000-000000000001';
  v_a_uid uuid := '00000000-0000-4000-8000-000000000002';
  v_b_uid uuid := '00000000-0000-4000-8000-000000000003';
  v_d_uid uuid := '00000000-0000-4000-8000-000000000004';
  v_company_id bigint;
  v_contact_id bigint;
  v_deal_id bigint;
  v_contact_note_id bigint;
  v_deal_note_id bigint;
  v_tag_id bigint;
  v_task_id bigint;
begin
  insert into auth.users (
    id, instance_id, aud, role, email, raw_user_meta_data,
    created_at, updated_at, is_sso_user
  ) values (
    v_admin_uid, '00000000-0000-0000-0000-000000000000',
    'authenticated', 'authenticated', 'admin@example.test',
    '{"first_name":"Admin","last_name":"Bootstrap"}'::jsonb,
    now(), now(), false
  );

  insert into public.user_invitations (user_id)
  values (v_a_uid), (v_b_uid), (v_d_uid);

  insert into auth.users (
    id, instance_id, aud, role, email, raw_user_meta_data,
    created_at, updated_at, is_sso_user
  ) values
    (
      v_a_uid, '00000000-0000-0000-0000-000000000000',
      'authenticated', 'authenticated', 'teammate-a@example.test',
      '{"first_name":"Teammate","last_name":"Alpha"}'::jsonb,
      now(), now(), false
    ),
    (
      v_b_uid, '00000000-0000-0000-0000-000000000000',
      'authenticated', 'authenticated', 'teammate-b@example.test',
      '{"first_name":"Teammate","last_name":"Beta"}'::jsonb,
      now(), now(), false
    ),
    (
      v_d_uid, '00000000-0000-0000-0000-000000000000',
      'authenticated', 'authenticated', 'disabled-d@example.test',
      '{"first_name":"Disabled","last_name":"Delta"}'::jsonb,
      now(), now(), false
    );

  update public.sales set disabled = true where user_id = v_d_uid;

  perform pg_temp.set_auth_jwt(v_a_uid);
  set local role authenticated;

  insert into public.companies (name, logo)
  values ('Acme Clinic', '{}'::jsonb)
  returning id into v_company_id;

  insert into public.contacts (first_name, last_name, company_id, avatar)
  values ('Alex', 'Rivera', v_company_id, '{}'::jsonb)
  returning id into v_contact_id;

  insert into public.contact_notes (contact_id, text)
  values (v_contact_id, 'Initial contact note')
  returning id into v_contact_note_id;

  insert into public.deals (name, company_id, stage)
  values ('Acme Group Deal', v_company_id, 'opportunity')
  returning id into v_deal_id;

  insert into public.deal_notes (deal_id, text)
  values (v_deal_id, 'Initial deal note')
  returning id into v_deal_note_id;

  insert into public.tags (name, color)
  values ('Priority', '#1d4ed8')
  returning id into v_tag_id;

  reset role;
  perform pg_temp.clear_jwt();

  perform set_config('crm_test.company_id', v_company_id::text, true);
  perform set_config('crm_test.contact_id', v_contact_id::text, true);
  perform set_config('crm_test.contact_note_id', v_contact_note_id::text, true);
  perform set_config('crm_test.deal_id', v_deal_id::text, true);
  perform set_config('crm_test.deal_note_id', v_deal_note_id::text, true);
  perform set_config('crm_test.tag_id', v_tag_id::text, true);

  perform pg_temp.set_auth_jwt(v_b_uid);
  set local role authenticated;

  update public.deals
  set stage = 'in-discussion'
  where id = v_deal_id;

  insert into public.tasks (contact_id, type, text)
  values (v_contact_id, 'Call', 'Follow up with Acme')
  returning id into v_task_id;

  reset role;
  perform pg_temp.clear_jwt();

  perform set_config('crm_test.task_id', v_task_id::text, true);
end;
$$;

select throws_ok(
  $$
    insert into auth.users (
      id, instance_id, aud, role, email, raw_user_meta_data,
      created_at, updated_at, is_sso_user
    ) values (
      '00000000-0000-4000-8000-000000000006',
      '00000000-0000-0000-0000-000000000000',
      'authenticated', 'authenticated', 'uninvited@example.test',
      '{"first_name":"Uninvited","last_name":"User"}'::jsonb,
      now(), now(), false
    )
  $$,
  'P0001',
  'Sign up is not allowed',
  'uninvited auth.users insert raises Sign up is not allowed'
);

select results_eq(
  $$
    select
      pg_temp.count_as('00000000-0000-4000-8000-000000000003', 'companies'),
      pg_temp.count_as('00000000-0000-4000-8000-000000000003', 'contacts'),
      pg_temp.count_as('00000000-0000-4000-8000-000000000003', 'contact_notes'),
      pg_temp.count_as('00000000-0000-4000-8000-000000000003', 'deals'),
      pg_temp.count_as('00000000-0000-4000-8000-000000000003', 'deal_notes'),
      pg_temp.count_as('00000000-0000-4000-8000-000000000003', 'tags')
  $$,
  $$ values (1::bigint, 1::bigint, 1::bigint, 1::bigint, 1::bigint, 1::bigint) $$,
  'teammate B reads all pipeline rows inserted by teammate A'
);

select is(
  pg_temp.query_text_as(
    '00000000-0000-4000-8000-000000000002',
    format('select stage from public.deals where id = %s', current_setting('crm_test.deal_id'))
  ),
  'in-discussion'::text,
  'teammate A reads teammate B deal update'
);

select is(
  pg_temp.query_text_as(
    '00000000-0000-4000-8000-000000000002',
    format('select text from public.tasks where id = %s', current_setting('crm_test.task_id'))
  ),
  'Follow up with Acme'::text,
  'teammate A reads task inserted by teammate B'
);

select is(
  pg_temp.query_bigint_as(
    '00000000-0000-4000-8000-000000000002',
    $$select count(*) from public.sales where user_id = '00000000-0000-4000-8000-000000000003'$$
  ),
  1::bigint,
  'teammate A sees teammate B sales row'
);

select is(
  pg_temp.query_bigint_as(
    '00000000-0000-4000-8000-000000000003',
    $$select count(*) from public.sales where user_id = '00000000-0000-4000-8000-000000000002'$$
  ),
  1::bigint,
  'teammate B sees teammate A sales row'
);

select throws_ok(
  format('select pg_temp.exec_as_anon(%L)', stmt),
  '42501',
  null,
  descr
)
from (
  values
    ($$select count(*) from public.companies$$, 'anon cannot select companies'),
    ($$insert into public.companies (name, logo) values ('Anon Co', '{}'::jsonb)$$, 'anon cannot insert companies'),
    ($$select count(*) from public.contacts$$, 'anon cannot select contacts'),
    ($$insert into public.contacts (first_name, avatar) values ('Anon', '{}'::jsonb)$$, 'anon cannot insert contacts'),
    ($$select count(*) from public.deals$$, 'anon cannot select deals'),
    ($$insert into public.deals (name, stage) values ('Anon Deal', 'opportunity')$$, 'anon cannot insert deals')
) as anon_cases(stmt, descr);

select is(
  pg_temp.count_as(actor.uid, tbl.name),
  0::bigint,
  format('%s sees 0 %s', actor.label, tbl.name)
)
from (
  values
    ('disabled D', '00000000-0000-4000-8000-000000000004'::uuid),
    ('uninvited U', '00000000-0000-4000-8000-000000000005'::uuid)
) as actor(label, uid)
cross join (
  values
    ('companies'),
    ('contacts'),
    ('contact_notes'),
    ('deals'),
    ('deal_notes'),
    ('tasks'),
    ('tags')
) as tbl(name);

select is(
  pg_temp.count_as('00000000-0000-4000-8000-000000000004', 'sales'),
  1::bigint,
  'disabled D sees only 1 sales row'
);

select is(
  pg_temp.query_bigint_as(
    '00000000-0000-4000-8000-000000000004',
    $$select count(*) from public.sales where user_id <> '00000000-0000-4000-8000-000000000004'$$
  ),
  0::bigint,
  'disabled D sees no teammate sales rows'
);

select is(
  pg_temp.count_as('00000000-0000-4000-8000-000000000005', 'sales'),
  0::bigint,
  'uninvited U sees 0 sales'
);

select throws_ok(
  format('select pg_temp.exec_as_auth(%L::uuid, %L)', actor.uid, tbl.stmt),
  '42501',
  null,
  format('%s cannot insert %s', actor.label, tbl.name)
)
from (
  values
    ('disabled D', '00000000-0000-4000-8000-000000000004'::uuid),
    ('uninvited U', '00000000-0000-4000-8000-000000000005'::uuid)
) as actor(label, uid)
cross join lateral (
  values
    ('companies', $$insert into public.companies (name, logo) values ('Blocked Co', '{}'::jsonb)$$),
    ('contacts', $$insert into public.contacts (first_name, avatar) values ('Blocked', '{}'::jsonb)$$),
    ('contact_notes', format($$insert into public.contact_notes (contact_id, text) values (%s, 'Blocked note')$$, current_setting('crm_test.contact_id'))),
    ('deals', $$insert into public.deals (name, stage) values ('Blocked Deal', 'opportunity')$$),
    ('deal_notes', format($$insert into public.deal_notes (deal_id, text) values (%s, 'Blocked note')$$, current_setting('crm_test.deal_id'))),
    ('tasks', format($$insert into public.tasks (contact_id, text) values (%s, 'Blocked task')$$, current_setting('crm_test.contact_id'))),
    ('tags', $$insert into public.tags (name, color) values ('Blocked Tag', '#000000')$$),
    ('sales', format($$insert into public.sales (email, administrator, user_id) values ('blocked-%s@example.test', false, %L::uuid)$$, actor.uid, actor.uid))
) as tbl(name, stmt);

select is(
  pg_temp.returning_count_as(actor.uid, tbl.stmt, false),
  0::bigint,
  format('%s updates 0 %s', actor.label, tbl.name)
)
from (
  values
    ('disabled D', '00000000-0000-4000-8000-000000000004'::uuid),
    ('uninvited U', '00000000-0000-4000-8000-000000000005'::uuid)
) as actor(label, uid)
cross join (
  values
    ('companies', $$update public.companies set name = 'Tampered'$$),
    ('contacts', $$update public.contacts set first_name = 'Tampered'$$),
    ('contact_notes', $$update public.contact_notes set text = 'Tampered'$$),
    ('deals', $$update public.deals set stage = 'lost'$$),
    ('deal_notes', $$update public.deal_notes set text = 'Tampered'$$),
    ('tasks', $$update public.tasks set text = 'Tampered'$$),
    ('tags', $$update public.tags set name = 'Tampered'$$),
    ('sales', $$update public.sales set disabled = false$$)
) as tbl(name, stmt);

select is(
  pg_temp.returning_count_as(actor.uid, format('delete from public.%I', tbl.name), true),
  0::bigint,
  format('%s deletes 0 %s', actor.label, tbl.name)
)
from (
  values
    ('disabled D', '00000000-0000-4000-8000-000000000004'::uuid),
    ('uninvited U', '00000000-0000-4000-8000-000000000005'::uuid)
) as actor(label, uid)
cross join (
  values
    ('contact_notes'),
    ('deal_notes'),
    ('tasks'),
    ('deals'),
    ('contacts'),
    ('companies'),
    ('tags'),
    ('sales')
) as tbl(name);

reset role;
select results_eq(
  $$
    select
      (select count(*) from public.companies),
      (select name from public.companies where id = current_setting('crm_test.company_id')::bigint),
      (select first_name from public.contacts where id = current_setting('crm_test.contact_id')::bigint),
      (select text from public.contact_notes where id = current_setting('crm_test.contact_note_id')::bigint),
      (select stage from public.deals where id = current_setting('crm_test.deal_id')::bigint),
      (select text from public.deal_notes where id = current_setting('crm_test.deal_note_id')::bigint),
      (select text from public.tasks where id = current_setting('crm_test.task_id')::bigint),
      (select name from public.tags where id = current_setting('crm_test.tag_id')::bigint),
      (select disabled from public.sales where user_id = '00000000-0000-4000-8000-000000000004')
  $$,
  $$
    values (
      1::bigint,
      'Acme Clinic'::text,
      'Alex'::text,
      'Initial contact note'::text,
      'in-discussion'::text,
      'Initial deal note'::text,
      'Follow up with Acme'::text,
      'Priority'::text,
      true
    )
  $$,
  'postgres check confirms seeded pipeline rows are unchanged after denied writes'
);

select ok(
  (select p.prosecdef from pg_proc p where p.oid = 'crm_private.is_crm_member()'::regprocedure),
  'crm_private.is_crm_member() is SECURITY DEFINER'
);

select ok(
  (
    select 'search_path=""' = any(coalesce(p.proconfig, array[]::text[]))
    from pg_proc p
    where p.oid = 'crm_private.is_crm_member()'::regprocedure
  ),
  'crm_private.is_crm_member() sets search_path=""'
);

select is(
  (
    select pg_get_userbyid(p.proowner)::text
    from pg_proc p
    where p.oid = 'crm_private.is_crm_member()'::regprocedure
  ),
  'postgres'::text,
  'crm_private.is_crm_member() is owned by postgres'
);

select is(
  has_function_privilege('anon', 'crm_private.is_crm_member()', 'execute'),
  false,
  'anon cannot execute crm_private.is_crm_member()'
);

select is(
  has_function_privilege('public', 'crm_private.is_crm_member()', 'execute'),
  false,
  'public cannot execute crm_private.is_crm_member()'
);

select is(
  has_function_privilege('authenticated', 'crm_private.is_crm_member()', 'execute'),
  true,
  'authenticated can execute crm_private.is_crm_member()'
);

select is(
  has_schema_privilege('anon', 'crm_private', 'usage'),
  false,
  'anon has no USAGE privilege on crm_private'
);

select is_empty(
  $$
    select tablename, policyname, cmd, qual
    from pg_policies
    where schemaname = 'public'
      and tablename in (
        'companies', 'contacts', 'contact_notes', 'deals',
        'deal_notes', 'tasks', 'tags', 'sales'
      )
      and cmd in ('SELECT', 'ALL')
      and (
        qual is null
        or btrim(qual) = 'true'
        or position('is_crm_member' in qual) = 0
      )
  $$,
  'every pipeline SELECT/ALL policy requires is_crm_member'
);

select ok(
  not (
    'crm_private' = any(
      string_to_array(
        replace(coalesce(current_setting('pgrst.db_schemas', true), ''), ' ', ''),
        ','
      )
    )
  )
  and not exists (
    select 1
    from pg_db_role_setting s
    cross join lateral unnest(s.setconfig) as cfg
    where cfg like 'pgrst.db_schemas=%'
      and 'crm_private' = any(
        string_to_array(replace(split_part(cfg, '=', 2), ' ', ''), ',')
      )
  ),
  'crm_private is not in pgrst.db_schemas'
);

select * from finish();

rollback;

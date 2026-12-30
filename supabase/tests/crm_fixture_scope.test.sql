begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(480);

create function pg_temp.outcome_as(p_user text, p_sql text)
returns text
language plpgsql
as $$
declare
  v_count bigint;
begin
  perform set_config('request.jwt.claim.sub', (
    select id::text from auth.users where email = p_user || '@example.invalid'
  ), true);
  set local role authenticated;
  execute p_sql;
  get diagnostics v_count = row_count;
  reset role;
  return v_count || ' rows';
exception when others then
  return sqlstate || ' ' || sqlerrm;
end;
$$;

create function pg_temp.rows_of(p_table text)
returns setof jsonb
language plpgsql
as $$
begin
  return query execute format('select to_jsonb(t) from public.%I t', p_table);
end;
$$;

insert into public.user_invitations (user_id)
select ('00000000-0000-4000-8000-00000000000' || n)::uuid from generate_series(2, 5) as n;

insert into auth.users (id, email, is_sso_user) values
  ('00000000-0000-4000-8000-000000000001', 'bootstrap@example.invalid', false),
  ('00000000-0000-4000-8000-000000000002', 'ordinary@example.invalid', false),
  ('00000000-0000-4000-8000-000000000003', 'alpha@example.invalid', false),
  ('00000000-0000-4000-8000-000000000004', 'beta@example.invalid', false),
  ('00000000-0000-4000-8000-000000000005', 'disabled-alpha@example.invalid', false);

insert into public.fixture_runs (run_id) values ('run-alpha'), ('run-beta');
update public.sales set id = -8 where email = 'ordinary@example.invalid';
update public.sales set id = -18, fixture_run_id = 'run-alpha', administrator = true
where email = 'alpha@example.invalid';
update public.sales set id = -28, fixture_run_id = 'run-beta' where email = 'beta@example.invalid';
update public.sales set fixture_run_id = 'run-alpha', disabled = true
where email = 'disabled-alpha@example.invalid';

-- Row ids are scope_base - id_offset. Offset 8 is the scope's sales row and offset 9 is free for new rows.
create temporary table pipeline (id_offset int, name text, label text, insert_sql text);
insert into pipeline values
  (1, 'tags', 'name',
   'insert into public.tags (id, fixture_run_id, name, color) values (%s, %L, ''Added'', ''#%s'')'),
  (2, 'companies', 'name',
   'insert into public.companies (id, fixture_run_id, sales_id, name, logo) values (%s, %L, %s - 8, ''Added'', ''{}'')'),
  (3, 'contacts', 'first_name',
   'insert into public.contacts (id, fixture_run_id, sales_id, company_id, tags, avatar) values (%s, %L, %3$s - 8, %3$s - 2, array[%3$s - 1], ''{}'')'),
  (4, 'deals', 'name',
   'insert into public.deals (id, fixture_run_id, sales_id, company_id, contact_ids, name, stage) values (%s, %L, %3$s - 8, %3$s - 2, array[%3$s - 3], ''Added'', ''initial'')'),
  (5, 'contact_notes', 'text',
   'insert into public.contact_notes (id, fixture_run_id, sales_id, contact_id, date) values (%s, %L, %3$s - 8, %3$s - 3, ''2099-01-01'')'),
  (6, 'tasks', 'text',
   'insert into public.tasks (id, fixture_run_id, sales_id, contact_id) values (%s, %L, %3$s - 8, %3$s - 3)'),
  (7, 'deal_notes', 'text',
   'insert into public.deal_notes (id, fixture_run_id, sales_id, deal_id) values (%s, %L, %3$s - 8, %3$s - 4)');

do $$
declare
  v_sql text;
begin
  for v_sql in
    select format(insert_sql, scope_base - id_offset, run, scope_base)
    from pipeline, (values (null, 0), ('run-alpha', -10), ('run-beta', -20)) as scopes(run, scope_base)
    order by id_offset
  loop
    execute v_sql;
  end loop;
end;
$$;
update public.contacts set last_seen = '2020-01-01';
insert into public.configuration (id) values (1) on conflict do nothing;
insert into public.favicons_excluded_domains (id, domain) values (-1, 'ordinary.example.invalid');

create temporary table seeded as
select name, pg_temp.rows_of(name) as content from (table pipeline) as p
union all
select 'sales', pg_temp.rows_of('sales');

select is(
  pg_temp.outcome_as(actor, format(statement, name, scope_base - id_offset, label)), '0 rows',
  format('%s cannot %s %s row in %s', actor, verb, coalesce(run, 'ordinary'), name)
)
from pipeline,
  (values
    ('alpha', null, 0), ('alpha', 'run-beta', -20), ('ordinary', 'run-alpha', -10),
    ('disabled-alpha', 'run-alpha', -10), ('disabled-alpha', null, 0)
  ) as targets(actor, run, scope_base),
  (values
    (1, 'read', 'select 1 from public.%I where id = %s'),
    (2, 'update', 'update public.%I set %3$I = ''changed'' where id = %2$s'),
    (3, 'delete', 'delete from public.%I where id = %s')
  ) as statements(step, verb, statement)
order by step, id_offset desc;

select is(
  pg_temp.outcome_as(actor, format(insert_sql, scope_base - 9, run, scope_base)),
  format('42501 new row violates row-level security policy for table "%s"', name),
  format('%s cannot insert %s row in %s', actor, coalesce(run, 'ordinary'), name)
)
from pipeline,
  (values
    ('alpha', null, 0), ('alpha', 'run-beta', -20), ('ordinary', 'run-alpha', -10),
    ('disabled-alpha', 'run-alpha', -10), ('disabled-alpha', null, 0)
  ) as targets(actor, run, scope_base)
order by id_offset;

select is(
  pg_temp.outcome_as(actor, format('update public.%I set fixture_run_id = %L where id = %s', name, new_run, scope_base - id_offset)),
  expected,
  format('%s cannot re-tag %s row %s to %s', actor, name, scope_base - id_offset, coalesce(new_run, 'ordinary'))
)
from pipeline,
  (values
    ('alpha', -10, null, '42501 Cannot change fixture_run_id'),
    ('alpha', -10, 'run-beta', '42501 Cannot change fixture_run_id'),
    ('ordinary', 0, 'run-alpha', '42501 Cannot change fixture_run_id'),
    ('alpha', 0, 'run-alpha', '0 rows'),
    ('alpha', -20, 'run-alpha', '0 rows')
  ) as targets(actor, scope_base, new_run, expected);

select is(
  pg_temp.outcome_as(actor, format(
    'update public.%I set %I = ' || value || ' where id = %3$s', name, link, scope_base - id_offset, scope_base, foreign_base
  )),
  '42501 Cross-scope reference to public.' || parent,
  format('%s cannot point %s.%s at scope %s', actor, name, link, foreign_base)
)
from (values
    ('contacts', 'company_id', 'companies', '%5$s - 2'),
    ('contacts', 'tags', 'tags', 'array[%4$s - 1, %5$s - 1]'),
    ('deals', 'company_id', 'companies', '%5$s - 2'),
    ('deals', 'contact_ids', 'contacts', 'array[%4$s - 3, %5$s - 3]'),
    ('contact_notes', 'contact_id', 'contacts', '%5$s - 3'),
    ('tasks', 'contact_id', 'contacts', '%5$s - 3'),
    ('deal_notes', 'deal_id', 'deals', '%5$s - 4'),
    ('companies', 'sales_id', 'sales', '%5$s - 8'),
    ('contacts', 'sales_id', 'sales', '%5$s - 8'),
    ('deals', 'sales_id', 'sales', '%5$s - 8'),
    ('contact_notes', 'sales_id', 'sales', '%5$s - 8'),
    ('tasks', 'sales_id', 'sales', '%5$s - 8'),
    ('deal_notes', 'sales_id', 'sales', '%5$s - 8')
  ) as links(name, link, parent, value)
  join pipeline using (name),
  (values ('alpha', -10, 0), ('alpha', -10, -20), ('ordinary', 0, -10)) as targets(actor, scope_base, foreign_base);

select is(
  pg_temp.outcome_as(actor, format(statement, run, scope_base - 9, foreign_base)),
  '42501 Cross-scope reference to public.' || parent,
  format('%s cannot insert %s linked to scope %s', actor, name, foreign_base)
)
from (values
    ('contact with company', 'companies', 'insert into public.contacts (fixture_run_id, id, avatar, company_id) values (%L, %s, ''{}'', %s - 2)'),
    ('contact with tag', 'tags', 'insert into public.contacts (fixture_run_id, id, avatar, tags) values (%L, %s, ''{}'', array[%s - 1])'),
    ('deal with company', 'companies', 'insert into public.deals (fixture_run_id, id, name, stage, company_id) values (%L, %s, ''Added'', ''initial'', %s - 2)'),
    ('deal with contact', 'contacts', 'insert into public.deals (fixture_run_id, id, name, stage, contact_ids) values (%L, %s, ''Added'', ''initial'', array[%s - 3])'),
    ('contact note', 'contacts', 'insert into public.contact_notes (fixture_run_id, id, date, contact_id) values (%L, %s, ''2099-01-01'', %s - 3)'),
    ('task', 'contacts', 'insert into public.tasks (fixture_run_id, id, contact_id) values (%L, %s, %s - 3)'),
    ('deal note', 'deals', 'insert into public.deal_notes (fixture_run_id, id, deal_id) values (%L, %s, %s - 4)'),
    ('company with owner', 'sales', 'insert into public.companies (fixture_run_id, id, name, logo, sales_id) values (%L, %s, ''Added'', ''{}'', %s - 8)')
  ) as links(name, parent, statement),
  (values ('alpha', 'run-alpha', -10, 0), ('alpha', 'run-alpha', -10, -20), ('ordinary', null, 0, -10))
    as targets(actor, run, scope_base, foreign_base);

select is(pg_temp.outcome_as('alpha', statement), expected, 'run-alpha administrator is refused: ' || statement)
from (values
  ('select 1 from public.fixture_runs', '42501 permission denied for table fixture_runs'),
  ('insert into public.fixture_runs (run_id) values (''run-gamma'')', '42501 permission denied for table fixture_runs'),
  ('update public.fixture_runs set created_at = now()', '42501 permission denied for table fixture_runs'),
  ('delete from public.fixture_runs', '42501 permission denied for table fixture_runs'),
  ('insert into public.configuration (id) values (1)', '42501 new row violates row-level security policy for table "configuration"'),
  ('update public.configuration set config = ''{"title": "changed"}''', '0 rows'),
  ('insert into public.favicons_excluded_domains (domain) values (''alpha.example.invalid'')', '42501 new row violates row-level security policy for table "favicons_excluded_domains"'),
  ('update public.favicons_excluded_domains set domain = ''changed''', '0 rows'),
  ('delete from public.favicons_excluded_domains', '0 rows'),
  ('insert into storage.objects (bucket_id, name) values (''attachments'', ''alpha.txt'')', '42501 new row violates row-level security policy for table "objects"'),
  ('select 1 from public.sales where fixture_run_id is distinct from ''run-alpha''', '0 rows'),
  ('update public.sales set first_name = ''changed''', '0 rows'),
  ('update public.sales set fixture_run_id = null where id = -18', '0 rows'),
  ('select 1 where public.is_active_sale() or public.is_admin()', '0 rows')
) as statements(statement, expected);

select throws_ok(
  format('update public.%I set fixture_run_id = ''run-beta'' where id = %s', name, -10 - id_offset),
  '42501', 'Cannot change fixture_run_id', 'table owner cannot re-tag ' || name
)
from pipeline;

select throws_ok(statement, code, message, 'table owner is refused: ' || statement)
from (values
  ('insert into public.contact_notes (contact_id, date, fixture_run_id) values (-3, ''2099-01-01'', ''run-alpha'')',
   '42501', 'Cross-scope reference to public.contacts'),
  ('insert into public.fixture_runs (run_id) values (''Not A Run'')', '23514', null),
  ('insert into public.tags (name, color, fixture_run_id) values (''Added'', ''#fff'', ''run-unregistered'')', '23503', null)
) as statements(statement, code, message);

select is(
  (select last_seen from public.contacts where id = -3), '2020-01-01'::timestamptz,
  'refused notes leave the ordinary contact last_seen unchanged'
);
select bag_eq(
  format('select pg_temp.rows_of(%L)', name),
  format('select content from seeded where name = %L', name),
  'refused statements leave every row unchanged in ' || name
)
from (select name from pipeline union all select 'sales') as tables;

select is(
  array[
    pg_temp.outcome_as(actor, format(insert_sql, scope_base - 9, run, scope_base)),
    pg_temp.outcome_as(actor, format('select 1 from public.%I where id = %s', name, scope_base - 9)),
    pg_temp.outcome_as(actor, format('update public.%I set %I = ''changed'' where id = %s', name, label, scope_base - 9)),
    pg_temp.outcome_as(actor, format('delete from public.%I where id = %s', name, scope_base - 9))
  ],
  array['1 rows', '1 rows', '1 rows', '1 rows'],
  format('%s inserts, reads, updates and deletes linked rows of its own scope in %s', actor, name)
)
from pipeline, (values ('alpha', 'run-alpha', -10), ('ordinary', null, 0)) as actors(actor, run, scope_base)
order by id_offset;

select is(
  (select last_seen from public.contacts where id = -13), '2099-01-01'::timestamptz,
  'a permitted note still moves last_seen on its own run contact'
);

-- With no WHERE clause Postgres skips the SELECT policy, so only the UPDATE or DELETE policy limits these.
select is(
  pg_temp.outcome_as(actor, format(statement, name, label)), expected,
  format('unfiltered %s by %s touches only its own scope in %s', verb, actor, name)
)
from pipeline,
  (values (1, 'update', 'update public.%I set %I = ''swept'''), (2, 'delete', 'delete from public.%I'))
    as statements(step, verb, statement),
  (values ('alpha', '1 rows'), ('ordinary', '1 rows'), ('disabled-alpha', '0 rows')) as actors(actor, expected)
order by step, id_offset desc;

select is(pg_temp.outcome_as(actor, statement), '1 rows', actor || ' is allowed: ' || statement)
from (values
  ('bootstrap', 'update public.configuration set config = ''{"title": "changed"}'''),
  ('ordinary', 'insert into public.favicons_excluded_domains (domain) values (''added.example.invalid'')'),
  ('ordinary', 'insert into storage.objects (bucket_id, name) values (''attachments'', ''ordinary.txt'')')
) as statements(actor, statement);

select ok(
  prosecdef and proowner = 'postgres'::regrole and proconfig = array['search_path=""'],
  proname || ' runs as postgres with an empty search path'
)
from unnest(array[
  'crm_private.current_fixture_run_id()',
  'crm_private.assert_fixture_scope(regclass, bigint[], text)',
  'crm_private.enforce_fixture_scope()'
]::regprocedure[]) as f(id) join pg_proc on pg_proc.oid = f.id;

select ok(
  not has_function_privilege(role, function, 'execute'), format('%s cannot execute %s', role, function)
)
from (values
  ('public', 'crm_private.current_fixture_run_id()'),
  ('anon', 'crm_private.current_fixture_run_id()'),
  ('public', 'crm_private.assert_fixture_scope(regclass, bigint[], text)'),
  ('anon', 'crm_private.assert_fixture_scope(regclass, bigint[], text)'),
  ('authenticated', 'crm_private.assert_fixture_scope(regclass, bigint[], text)'),
  ('service_role', 'crm_private.assert_fixture_scope(regclass, bigint[], text)'),
  ('public', 'crm_private.enforce_fixture_scope()'),
  ('anon', 'crm_private.enforce_fixture_scope()'),
  ('authenticated', 'crm_private.enforce_fixture_scope()'),
  ('service_role', 'crm_private.enforce_fixture_scope()')
) as grants(role, function);

select ok(
  not has_table_privilege(role, 'public.fixture_runs', 'select, insert, update, delete, truncate, references, trigger'),
  role || ' holds no privilege on fixture_runs'
)
from (values ('anon'), ('authenticated')) as roles(role);

select ok(
  (select relrowsecurity from pg_class where oid = format('public.%I', name)::regclass),
  'row level security is enabled on ' || name
)
from (select name from pipeline union all values ('sales'), ('fixture_runs')) as tables;

select is(
  (select tgenabled::text || ' ' || pg_get_triggerdef(oid) from pg_trigger
   where tgrelid = format('public.%I', name)::regclass and tgname = 'zz_enforce_fixture_scope'),
  format('O CREATE TRIGGER zz_enforce_fixture_scope BEFORE INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION crm_private.enforce_fixture_scope()', name),
  'the scope trigger guards every insert and update on ' || name
)
from pipeline;

insert into public.user_invitations (user_id) values ('00000000-0000-4000-8000-000000000006');
insert into auth.users (id, email, is_sso_user) values
  ('00000000-0000-4000-8000-000000000006', 'disabled-ordinary@example.invalid', false);
update public.sales set disabled = true where email = 'disabled-ordinary@example.invalid';

delete from public.deal_notes;
delete from public.tasks;
delete from public.contact_notes;
delete from public.deals;
delete from public.contacts;
delete from public.companies;
delete from public.tags;

create function pg_temp.rows_or_error_as(p_actor text, p_sql text)
returns jsonb
language plpgsql
as $$
declare
  v_rows jsonb;
begin
  perform set_config('request.jwt.claim.sub', case
    when p_actor in ('anon', 'service_role') then ''
    when p_actor = 'uninvited' then '00000000-0000-4000-8000-000000000099'
    else (select id::text from auth.users where email = p_actor || '@example.invalid')
  end, true);
  perform set_config('role', case when p_actor in ('anon', 'service_role') then p_actor else 'authenticated' end, true);
  execute format('select coalesce(jsonb_agg(to_jsonb(r) order by to_jsonb(r)::text), ''[]'') from (%s) r', p_sql)
    into v_rows;
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  return v_rows;
exception when others then
  return to_jsonb(sqlstate || ' ' || sqlerrm);
end;
$$;

create function pg_temp.seed_scope(
  p_run text, p_sales_id bigint, p_companies int, p_contacts int, p_stages text[], p_amounts bigint[],
  p_contact_notes int, p_deal_notes int, p_open_tasks int, p_done_tasks int
)
returns void
language sql
as $$
  insert into public.companies (id, fixture_run_id, sales_id, name, logo)
  select p_sales_id * 1000 - n, p_run, p_sales_id, 'ScopeProbe', '{}' from generate_series(1, p_companies) n;
  insert into public.contacts (id, fixture_run_id, sales_id, company_id, first_name, avatar)
  select p_sales_id * 1000 - n, p_run, p_sales_id, p_sales_id * 1000 - 1, 'ScopeProbe', '{}' from generate_series(1, p_contacts) n;
  insert into public.deals (id, fixture_run_id, sales_id, company_id, name, stage, amount, signed_on, signature_evidence, lost_reason)
  select
    p_sales_id * 1000 - n, p_run, p_sales_id, p_sales_id * 1000 - 1, 'ScopeProbe', stage, amount,
    case stage when 'won' then date '2026-01-02' end,
    case stage when 'won' then 'Signed agreement on file' end,
    case stage when 'lost' then 'Chose another vendor' end
  from unnest(p_stages, p_amounts) with ordinality as d(stage, amount, n);
  insert into public.contact_notes (id, fixture_run_id, sales_id, contact_id, text)
  select p_sales_id * 1000 - n, p_run, p_sales_id, p_sales_id * 1000 - 1, 'ScopeProbe' from generate_series(1, p_contact_notes) n;
  insert into public.deal_notes (id, fixture_run_id, sales_id, deal_id, text)
  select p_sales_id * 1000 - n, p_run, p_sales_id, p_sales_id * 1000 - 1, 'ScopeProbe' from generate_series(1, p_deal_notes) n;
  insert into public.tasks (id, fixture_run_id, sales_id, contact_id, text, done_date)
  select p_sales_id * 1000 - n, p_run, p_sales_id, p_sales_id * 1000 - 1, 'ScopeProbe', case when n > p_open_tasks then now() end
  from generate_series(1, p_open_tasks + p_done_tasks) n;
$$;

create temporary table expected_report (
  report_mode, fixture_run_id, company_count, contact_count, deal_count, deal_amount, won_deal_count,
  won_deal_amount, contact_note_count, deal_note_count, task_count, open_task_count, activity_count
) as values
  ('default', null, 2, 3, 3, 2000, 1, 1200, 2, 1, 3, 2, 11),
  ('test', 'run-alpha', 1, 2, 3, 6100, 2, 5300, 4, 3, 3, 2, 13),
  ('test', 'run-beta', 3, 1, 1, 9900, 1, 9900, 0, 1, 1, 1, 6);

create temporary table surfaces (surface, statement) as values
  ('activity_log', 'select sales_id, count(*) as total from public.activity_log group by 1'),
  ('companies_summary', 'select sales_id, count(*) as total from public.companies_summary group by 1'),
  ('contacts_summary', 'select sales_id, count(*) as total from public.contacts_summary group by 1'),
  ('global_search', 'select record_id / 1000 as sales_id, count(*) as total from public.global_search(''ScopeProbe'') group by 1');

create function pg_temp.ordinary_reporting_holds(p_moment text)
returns setof text
language sql
as $$
  select is(
    pg_temp.rows_or_error_as(actor, 'select * from ' || source),
    (select jsonb_agg(to_jsonb(e)) from expected_report e where report_mode = 'default'),
    format('%s reads exact ordinary totals from %s %s', actor, source, p_moment)
  )
  from (values ('ordinary'), ('bootstrap'), ('service_role')) as actors(actor),
    (values ('public.sales_report'), ('public.get_sales_report()')) as sources(source)
  union all
  select is(
    pg_temp.rows_or_error_as('ordinary', statement),
    jsonb_build_array(jsonb_build_object('sales_id', -8, 'total', total)),
    format('ordinary sees only ordinary rows in %s %s', surface, p_moment)
  )
  from surfaces join (values
    ('activity_log', 11), ('companies_summary', 2), ('contacts_summary', 3), ('global_search', 13)
  ) as totals(surface, total) using (surface);
$$;

select pg_temp.seed_scope(null, -8, 2, 3, '{won,initial,lost}', '{1200,500,300}', 2, 1, 2, 1);
select pg_temp.ordinary_reporting_holds('before any fixture record exists');

select pg_temp.seed_scope('run-alpha', -18, 1, 2, '{won,initial}', '{4500,700}', 3, 2, 1, 1);
select pg_temp.seed_scope('run-beta', -28, 3, 1, '{won}', '{9900}', 0, 1, 1, 0);
select pg_temp.ordinary_reporting_holds('after both runs are seeded');

select is(pg_temp.outcome_as('alpha', statement), '1 rows', 'alpha changes its own run: ' || statement)
from (values
  ('insert into public.deals (id, fixture_run_id, sales_id, company_id, name, stage, amount, signed_on, signature_evidence) values (-18003, ''run-alpha'', -18, -18001, ''ScopeProbe'', ''won'', 800, ''2026-01-02'', ''Signed agreement on file'')'),
  ('insert into public.contact_notes (id, fixture_run_id, sales_id, contact_id, text) values (-18004, ''run-alpha'', -18, -18001, ''ScopeProbe'')'),
  ('insert into public.deal_notes (id, fixture_run_id, sales_id, deal_id, text) values (-18003, ''run-alpha'', -18, -18003, ''ScopeProbe'')'),
  ('insert into public.tasks (id, fixture_run_id, sales_id, contact_id, text) values (-18003, ''run-alpha'', -18, -18001, ''ScopeProbe'')'),
  ('update public.deals set amount = 800 where id = -18002')
) as statements(statement);
select pg_temp.ordinary_reporting_holds('after alpha changes its run');

select is(
  pg_temp.rows_or_error_as('alpha', statement),
  jsonb_build_array(jsonb_build_object('sales_id', -18, 'total', total)),
  'alpha sees only run-alpha rows in ' || surface
)
from surfaces join (values
  ('activity_log', 13), ('companies_summary', 1), ('contacts_summary', 2), ('global_search', 15)
) as totals(surface, total) using (surface);

select is(
  pg_temp.rows_or_error_as(actor, format('select * from public.get_sales_report(true, %L)', run)),
  (select jsonb_agg(to_jsonb(e)) from expected_report e where fixture_run_id = run),
  format('%s reads exactly the %s totals in test mode', actor, run)
)
from (values
  ('alpha', 'run-alpha'), ('beta', 'run-beta'),
  ('bootstrap', 'run-alpha'), ('bootstrap', 'run-beta'),
  ('service_role', 'run-alpha'), ('service_role', 'run-beta')
) as readers(actor, run);
select pg_temp.ordinary_reporting_holds('after test-mode reads');

select is(
  pg_temp.rows_or_error_as(actor, 'select * from public.sales_report'), expected,
  actor || ' gets no default totals from sales_report'
)
from (values
  ('alpha', '[]'::jsonb), ('beta', '[]'), ('disabled-alpha', '[]'), ('disabled-ordinary', '[]'), ('uninvited', '[]'),
  ('anon', '"42501 permission denied for view sales_report"')
) as readers(actor, expected);

select is(
  pg_temp.rows_or_error_as(actor, format('select * from public.get_sales_report(%s)', arguments)), to_jsonb(expected),
  format('%s is refused get_sales_report(%s)', actor, arguments)
)
from (values
  ('{alpha,beta,disabled-alpha,disabled-ordinary,uninvited}'::text[], '', '42501 Not allowed to read the sales report'),
  ('{beta,ordinary,disabled-alpha,disabled-ordinary,uninvited}', 'true, ''run-alpha''', '42501 Not allowed to read this fixture run'),
  ('{alpha}', 'true, ''run-beta''', '42501 Not allowed to read this fixture run'),
  ('{alpha,ordinary}', 'true, ''run-unknown''', '42501 Not allowed to read this fixture run'),
  ('{anon}', '', '42501 permission denied for function get_sales_report'),
  ('{anon}', 'true, ''run-alpha''', '42501 permission denied for function get_sales_report'),
  ('{bootstrap,service_role}', 'true, ''run-unknown''', '22023 Unknown fixture run'),
  ('{service_role}', 'true, null', '22023 Unknown fixture run'),
  ('{alpha,bootstrap}', 'true, null', '22023 A fixture run id is required'),
  ('{alpha,bootstrap}', 'true, ''''', '22023 A fixture run id is required'),
  ('{alpha,bootstrap}', 'true, ''   ''', '22023 A fixture run id is required'),
  ('{ordinary,alpha,service_role}', 'false, ''run-alpha''', '22023 A fixture run id requires test mode'),
  ('{ordinary,service_role}', 'null, null', '22023 Report mode is required')
) as refusals(actors, arguments, expected), unnest(actors) as actor;

select ok(
  (select reloptions && array['security_invoker=on', 'security_invoker=true'] from pg_class where oid = 'public.sales_report'::regclass),
  'sales_report reads with the privileges of its caller'
);

create temporary table report_functions (function, is_definer) as values
  ('crm_private.report_totals(text)', false),
  ('crm_private.sales_report_for_run(text)', true),
  ('public.get_sales_report(boolean, text)', false);

select ok(
  prosecdef = is_definer and proowner = 'postgres'::regrole and proconfig = array['search_path=""'],
  format('%s is security %s, owned by postgres, with an empty search path', function, case when is_definer then 'definer' else 'invoker' end)
)
from report_functions join pg_proc on pg_proc.oid = function::regprocedure;

select is(
  has_function_privilege(role, function, 'execute'), is_granted,
  format('%s %s execute %s', role, case when is_granted then 'can' else 'cannot' end, function)
)
from report_functions,
  (values ('public', false), ('anon', false), ('authenticated', true), ('service_role', true)) as roles(role, is_granted);

select is(
  has_table_privilege(role, 'public.sales_report', 'select'), is_granted,
  format('%s %s select sales_report', role, case when is_granted then 'can' else 'cannot' end)
)
from (values ('public', false), ('anon', false), ('authenticated', true), ('service_role', true)) as roles(role, is_granted);

select ok(
  prosecdef and proowner = 'postgres'::regrole and proconfig = array['search_path=""'],
  'has_fixture_sales is security definer, owned by postgres, with an empty search path'
)
from pg_proc where oid = 'public.has_fixture_sales()'::regprocedure;

select is(
  has_function_privilege(role, 'public.has_fixture_sales()', 'execute'), is_granted,
  format('%s %s execute has_fixture_sales', role, case when is_granted then 'can' else 'cannot' end)
)
from (values ('public', false), ('anon', true), ('authenticated', true), ('service_role', true)) as roles(role, is_granted);

create function pg_temp.anon_init_state()
returns text
language plpgsql
as $$
declare
  v_state text;
begin
  set local role anon;
  select concat_ws(' ', is_initialized, has_fixture_sales) into strict v_state from public.init_state;
  reset role;
  return v_state;
end;
$$;

select is(pg_temp.anon_init_state(), '1 t', 'anon sees real and fixture accounts reported apart');

update public.sales set fixture_run_id = 'run-alpha' where fixture_run_id is null;
select is(pg_temp.anon_init_state(), '0 t', 'fixture accounts alone never initialize the CRM');

update public.sales set fixture_run_id = null;
select is(pg_temp.anon_init_state(), '1 f', 'real accounts alone report no fixtures');

select * from finish();
rollback;

begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(49);

create function pg_temp.exec_as(p_actor text, p_sql text)
returns void
language plpgsql
as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce((
    select id::text from auth.users where email = p_actor || '@example.invalid'
  ), ''), true);
  execute format(
    'set local role %I', case p_actor when 'service_role' then 'service_role' else 'authenticated' end
  );
  execute p_sql;
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
end;
$$;

insert into public.user_invitations (user_id) values
  ('00000000-0000-4000-8000-000000000002'),
  ('00000000-0000-4000-8000-000000000003'),
  ('00000000-0000-4000-8000-000000000004');

insert into auth.users (id, email, is_sso_user) values
  ('00000000-0000-4000-8000-000000000001', 'bootstrap@example.invalid', false),
  ('00000000-0000-4000-8000-000000000002', 'ordinary@example.invalid', false),
  ('00000000-0000-4000-8000-000000000003', 'alpha@example.invalid', false),
  ('00000000-0000-4000-8000-000000000004', 'disabled-alpha@example.invalid', false);

insert into public.fixture_runs (run_id) values ('run-alpha'), ('run-beta');
update public.sales set fixture_run_id = 'run-alpha'
where email in ('alpha@example.invalid', 'disabled-alpha@example.invalid');
update public.sales set disabled = true where email = 'disabled-alpha@example.invalid';

create temporary table record_inserts (position int, name text, columns text, row_values text);
insert into record_inserts values
  (1, 'companies', 'id, name, logo', '%1$s, ''Practice'', ''{}'''),
  (2, 'tags', 'id, name, color', '%1$s, ''Priority'', ''#1d4ed8'''),
  (3, 'contacts', 'id, first_name, avatar, company_id, tags', '%1$s, ''Alex'', ''{}'', %2$s, ''{%2$s}'''),
  (4, 'contact_notes', 'id, text, contact_id', '%1$s, ''Contact note'', %2$s'),
  (5, 'deals', 'id, name, stage, company_id, contact_ids', '%1$s, ''Deal'', ''opportunity'', %2$s, ''{%2$s}'''),
  (6, 'deal_notes', 'id, text, deal_id', '%1$s, ''Deal note'', %2$s'),
  (7, 'tasks', 'id, type, text, contact_id', '%1$s, ''Call'', ''Follow up'', %2$s');

create temporary view stored_records as
  select 'companies' as name, id, fixture_run_id from public.companies
  union all select 'tags', id, fixture_run_id from public.tags
  union all select 'contacts', id, fixture_run_id from public.contacts
  union all select 'contact_notes', id, fixture_run_id from public.contact_notes
  union all select 'deals', id, fixture_run_id from public.deals
  union all select 'deal_notes', id, fixture_run_id from public.deal_notes
  union all select 'tasks', id, fixture_run_id from public.tasks;

select lives_ok(
  format(
    'select pg_temp.exec_as(%L, %L)', actor,
    format('insert into public.%I (%s) values (%s)', name, columns, format(row_values, id, id))
  ),
  format('%s adds to %s without fixture_run_id', actor, name)
)
from record_inserts, (values ('ordinary', -1), ('alpha', -2), ('service_role', -3)) as actors(actor, id)
order by id desc, position;

select bag_eq(
  format('select name, fixture_run_id from stored_records where id = %s', id),
  format('select name, %L::text from record_inserts', run_id),
  format('%s rows are stored with run %s', actor, coalesce(run_id, 'null'))
)
from (values
  ('ordinary', -1, null), ('alpha', -2, 'run-alpha'), ('service_role', -3, null)
) as actors(actor, id, run_id);

create temporary table records_before_denials as table stored_records;

select throws_ok(
  format(
    'select pg_temp.exec_as(%L, %L)', actor,
    format('insert into public.%I (%s, fixture_run_id) values (%s, %L)', name, columns, format(row_values, -9, own_id), run_id)
  ),
  '42501', null,
  format('%s cannot add to %s with run %s', actor, name, coalesce(run_id, 'null'))
)
from record_inserts, (values
  ('alpha', -2, null), ('alpha', -2, 'run-beta'), ('ordinary', -1, 'run-alpha')
) as writes(actor, own_id, run_id);

select throws_ok(
  format(
    'select pg_temp.exec_as(%L, %L)', actor,
    format('insert into public.contacts (id, first_name, avatar, company_id) values (-9, ''Alex'', ''{}'', %L)', company_id)
  ),
  '42501', null,
  format('%s cannot add a contact to company %s', actor, coalesce(company_id::text, 'null'))
)
from (values ('alpha', -1), ('ordinary', -2), ('disabled-alpha', null)) as writes(actor, company_id);

select bag_eq(
  'table stored_records', 'table records_before_denials',
  'denied inserts store nothing'
);

select * from finish();
rollback;

begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(17);

create function pg_temp.sign_in(p_actor text)
returns void
language plpgsql
as $$
begin
  reset role;
  perform set_config('request.jwt.claim.sub', coalesce((
    select id::text from auth.users where email = p_actor || '@example.invalid'
  ), ''), true);
  execute format(
    'set local role %I', case p_actor when 'service_role' then 'service_role' else 'authenticated' end
  );
end;
$$;

create function pg_temp.exec_as(p_actor text, p_sql text)
returns bigint
language plpgsql
as $$
declare
  affected bigint;
begin
  perform pg_temp.sign_in(p_actor);
  execute p_sql;
  get diagnostics affected = row_count;
  reset role;
  return affected;
end;
$$;

create function pg_temp.resolve_as(p_actor text, p_source_id text, out id bigint, out visible_name text)
language plpgsql
as $$
begin
  perform pg_temp.sign_in(p_actor);
  id := public.find_or_create_lead('workbook', p_source_id, 'Test', p_actor);
  select last_name into visible_name from public.contacts where contacts.id = resolve_as.id;
  reset role;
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
  ('00000000-0000-4000-8000-000000000004', 'beta@example.invalid', false);

insert into public.fixture_runs (run_id) values ('run-alpha'), ('run-beta');
update public.sales set fixture_run_id = 'run-alpha' where email = 'alpha@example.invalid';
update public.sales set fixture_run_id = 'run-beta' where email = 'beta@example.invalid';

create temporary table resolved (step int, actor text, source_id text, id bigint, visible_name text);

insert into resolved select 1, 'alpha', 'P-1', * from pg_temp.resolve_as('alpha', 'P-1');
insert into resolved select 2, 'ordinary', 'P-1', * from pg_temp.resolve_as('ordinary', 'P-1');
insert into resolved select 3, 'beta', 'P-1', * from pg_temp.resolve_as('beta', 'P-1');
insert into resolved select 4, 'ordinary', 'P-1', * from pg_temp.resolve_as('ordinary', 'P-1');
insert into resolved select 5, 'alpha', 'P-1', * from pg_temp.resolve_as('alpha', 'P-1');
insert into resolved select 6, 'ordinary', 'P-2', * from pg_temp.resolve_as('ordinary', 'P-2');
insert into resolved select 7, 'alpha', 'P-2', * from pg_temp.resolve_as('alpha', 'P-2');
insert into resolved select 8, 'alpha', 'P-3', * from pg_temp.resolve_as('alpha', 'P-3');
insert into resolved select 9, 'service_role', 'P-3', * from pg_temp.resolve_as('service_role', 'P-3');
insert into resolved select 10, 'ordinary', 'P-3', * from pg_temp.resolve_as('ordinary', 'P-3');

select is(visible_name, 'ordinary', 'after a fixture user claims a source ID, an ordinary member resolves it to a contact they can open')
from resolved where step = 2;

select is(id, (select id from resolved where step = 2), 'an ordinary replay returns the same contact')
from resolved where step = 4;

select is(visible_name, actor, format('%s opens their own contact for %s', actor, source_id))
from resolved where step in (1, 3, 7) order by step;

select is(id, (select id from resolved where step = 1), 'a fixture replay returns the same fixture contact')
from resolved where step = 5;

select is(visible_name, 'service_role', 'server-side writes resolve an ordinary contact after a fixture user claims the source ID')
from resolved where step = 9;

select is(id, (select id from resolved where step = 9), 'an ordinary member resolves the contact a server-side write created')
from resolved where step = 10;

select pg_temp.exec_as('alpha', $$
  insert into public.contacts (id, first_name, last_name, avatar) values (-2, 'Test', 'Direct', '{}')
$$);
select pg_temp.exec_as('ordinary', $$
  insert into public.contacts (id, first_name, last_name, avatar) values (-1, 'Test', 'Target', '{}')
$$);

select lives_ok(
  $$select pg_temp.exec_as('alpha', 'insert into public.contact_sources (source, source_id, contact_id) values (''workbook'', ''D-1'', -2)')$$,
  'a fixture user links a source ID directly to their own contact'
);

select is(
  (pg_temp.resolve_as('ordinary', 'D-1')).visible_name, 'ordinary',
  'a source ID linked directly by a fixture user stays usable for an ordinary member'
);

select throws_ok(
  format('select pg_temp.exec_as(%L, %L)', actor, format(
    'insert into public.contact_sources (source, source_id, contact_id, fixture_run_id) values (''workbook'', ''D-2'', %s, %L)',
    contact_id, run_id
  )),
  '42501', null,
  format('%s cannot link a source ID to contact %s with run %s', actor, contact_id, coalesce(run_id, 'null'))
)
from (values
  ('alpha', -1, null), ('alpha', -1, 'run-alpha'), ('ordinary', -2, null), ('beta', -2, 'run-beta')
) as writes(actor, contact_id, run_id);

select throws_ok(
  $$select pg_temp.exec_as('ordinary', 'update public.contact_sources set contact_id = -2 where source_id = ''P-1''')$$,
  '42501', null,
  'an ordinary source ID cannot move to a fixture contact'
);

select pg_temp.exec_as('alpha', 'update public.contact_sources set contact_id = -2 where source_id = ''P-2''');
select pg_temp.exec_as('alpha', 'delete from public.contact_sources where source_id = ''P-2''');

select is(
  (pg_temp.resolve_as('ordinary', 'P-2')).id, (select id from resolved where step = 6),
  'moving and deleting a source ID in a fixture run leaves the ordinary one unchanged'
);

select throws_ok(
  format(
    'select pg_temp.exec_as(''ordinary'', %L)',
    'insert into public.contact_sources (source, source_id, contact_id) values (''workbook'', ''P-1'', -1)'
  ),
  '23505', null,
  'an ordinary source ID still cannot point at a second contact'
);

select * from finish();
rollback;

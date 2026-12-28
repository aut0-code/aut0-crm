begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(52);

create function pg_temp.affected_as(p_user text, p_sql text)
returns bigint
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
  return v_count;
end;
$$;

create function pg_temp.denied_as(p_user text, p_sql text, p_description text)
returns text
language sql
as $$
  select throws_ok(
    format('select pg_temp.affected_as(%L, %L)', p_user, p_sql), '42501', null, p_description
  );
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

insert into public.companies (id, name, logo, fixture_run_id) values
  (-1, 'Ordinary Practice', '{}', null),
  (-2, 'Ordinary Second Practice', '{}', null),
  (-3, 'Ordinary RCM Firm', '{}', null),
  (-21, 'Alpha Practice', '{}', 'run-alpha'),
  (-22, 'Alpha Second Practice', '{}', 'run-alpha'),
  (-23, 'Alpha RCM Firm', '{}', 'run-alpha'),
  (-31, 'Beta Practice', '{}', 'run-beta'),
  (-32, 'Beta Second Practice', '{}', 'run-beta'),
  (-33, 'Beta RCM Firm', '{}', 'run-beta');

insert into public.contacts (id, first_name, avatar, fixture_run_id) values
  (-11, 'Ordinary', '{}', null),
  (-12, 'Alpha', '{}', 'run-alpha'),
  (-13, 'Beta', '{}', 'run-beta');

insert into public.contact_company_memberships (contact_id, company_id, role) values
  (-11, -1, 'doctor'),
  (-12, -21, 'doctor'),
  (-13, -31, 'doctor');

insert into public.rcm_practice_links (rcm_company_id, practice_company_id) values
  (-3, -1),
  (-23, -21),
  (-33, -31);

create temporary table seeded_memberships as table public.contact_company_memberships;
create temporary table seeded_links as table public.rcm_practice_links;

select is(
  pg_temp.affected_as(actor, 'select 1 from public.' || name), 1::bigint,
  actor || ' member reads only its own scope in ' || name
)
from (values ('ordinary'), ('alpha')) as actors(actor),
  (values ('contact_company_memberships'), ('rcm_practice_links')) as tables(name);

select is(
  pg_temp.affected_as(actor, format(statement, id)), 0::bigint,
  format('%s member affects no rows: %s', actor, format(statement, id))
)
from (values ('alpha', -1), ('alpha', -31), ('ordinary', -21)) as targets(actor, id),
  (values
    ('select 1 from public.contact_company_memberships where company_id = %s'),
    ('update public.contact_company_memberships set role = ''changed'' where company_id = %s'),
    ('delete from public.contact_company_memberships where company_id = %s'),
    ('select 1 from public.rcm_practice_links where practice_company_id = %s'),
    ('delete from public.rcm_practice_links where practice_company_id = %s')
  ) as statements(statement);

select pg_temp.denied_as(
  actor,
  format('insert into public.contact_company_memberships values (%s, %s, ''added'')', contact_id, company_id),
  format('%s member cannot add membership (%s, %s)', actor, contact_id, company_id)
)
from (values
  ('alpha', -11, -2), ('alpha', -11, -21), ('alpha', -12, -1), ('alpha', -13, -32),
  ('ordinary', -12, -22), ('ordinary', -11, -21), ('disabled-alpha', -12, -22)
) as pairs(actor, contact_id, company_id);

select pg_temp.denied_as(
  actor,
  format('insert into public.rcm_practice_links values (%s, %s)', rcm_id, practice_id),
  format('%s member cannot add RCM link (%s, %s)', actor, rcm_id, practice_id)
)
from (values
  ('alpha', -3, -2), ('alpha', -3, -21), ('alpha', -23, -1), ('alpha', -33, -32),
  ('ordinary', -23, -22), ('ordinary', -3, -21), ('disabled-alpha', -23, -22)
) as pairs(actor, rcm_id, practice_id);

select is(
  pg_temp.affected_as('disabled-alpha', 'select 1 from public.' || name), 0::bigint,
  'disabled fixture member reads nothing in ' || name
)
from (values ('contact_company_memberships'), ('rcm_practice_links')) as tables(name);

select bag_eq(
  'table public.contact_company_memberships', 'table seeded_memberships',
  'denied statements leave every membership unchanged'
);
select bag_eq(
  'table public.rcm_practice_links', 'table seeded_links',
  'denied statements leave every RCM link unchanged'
);

create function pg_temp.manages_own_links(
  p_user text, p_contact bigint, p_rcm bigint, p_practice bigint
)
returns bigint[]
language sql
as $$
  select array[
    pg_temp.affected_as(p_user, format('insert into public.contact_company_memberships values (%s, %s, ''added'')', p_contact, p_practice)),
    pg_temp.affected_as(p_user, format('update public.contact_company_memberships set role = ''changed'' where company_id = %s and role = ''added''', p_practice)),
    pg_temp.affected_as(p_user, format('select 1 from public.contact_company_memberships where company_id = %s and role = ''changed''', p_practice)),
    pg_temp.affected_as(p_user, format('delete from public.contact_company_memberships where company_id = %s', p_practice)),
    pg_temp.affected_as(p_user, format('insert into public.rcm_practice_links values (%s, %s)', p_rcm, p_practice)),
    pg_temp.affected_as(p_user, format('select 1 from public.rcm_practice_links where practice_company_id = %s', p_practice)),
    pg_temp.affected_as(p_user, format('delete from public.rcm_practice_links where practice_company_id = %s', p_practice))
  ];
$$;

select is(
  pg_temp.manages_own_links('ordinary', -11, -3, -2), array[1, 1, 1, 1, 1, 1, 1]::bigint[],
  'ordinary member adds, edits, reads and deletes ordinary memberships and RCM links'
);
select is(
  pg_temp.manages_own_links('alpha', -12, -23, -22), array[1, 1, 1, 1, 1, 1, 1]::bigint[],
  'fixture member adds, edits, reads and deletes memberships and RCM links in its own run'
);

set local role service_role;
select lives_ok(
  $$insert into public.contact_company_memberships values (-12, -22, 'doctor')$$,
  'service role adds a same-run membership'
);
select throws_ok(statement, '42501', message, 'service role is refused: ' || statement)
from (values
  ('insert into public.contact_company_memberships values (-12, -2, ''doctor'')',
   'Cross-scope account link in contact_company_memberships'),
  ('insert into public.contact_company_memberships values (-12, -32, ''doctor'')',
   'Cross-scope account link in contact_company_memberships'),
  ('insert into public.rcm_practice_links values (-23, -2)',
   'Cross-scope account link in rcm_practice_links'),
  ('insert into public.rcm_practice_links values (-23, -32)',
   'Cross-scope account link in rcm_practice_links')
) as writes(statement, message);
reset role;

select throws_ok(
  $$update public.contact_company_memberships set company_id = -2 where contact_id = -12 and company_id = -22$$,
  '42501', null, 'table owner cannot move a membership across scopes'
);
select throws_ok(
  $$update public.rcm_practice_links set practice_company_id = -2 where rcm_company_id = -23$$,
  '42501', null, 'table owner cannot move an RCM link across scopes'
);

update public.contacts set id = -14 where id = -12;
select is(
  (select count(*) from public.contact_company_memberships where contact_id = -14), 2::bigint,
  'renumbering a contact still cascades to its memberships'
);

select ok(
  prosecdef and proowner = 'postgres'::regrole and proconfig = array['search_path=""'],
  'scope trigger function runs as postgres with an empty search path'
)
from pg_proc where oid = 'crm_private.enforce_account_link_scope()'::regprocedure;

select ok(
  not has_function_privilege(role, 'crm_private.enforce_account_link_scope()', 'execute'),
  role || ' cannot execute the scope trigger function'
)
from (values ('public'), ('anon'), ('authenticated'), ('service_role')) as roles(role);

select * from finish();
rollback;

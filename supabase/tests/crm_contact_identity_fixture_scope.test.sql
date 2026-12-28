begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(45);

create function pg_temp.exec_as(p_actor text, p_sql text)
returns bigint
language plpgsql
as $$
declare
  affected bigint;
begin
  perform set_config('request.jwt.claim.sub', (
    select id::text from auth.users where email = p_actor || '@example.invalid'
  ), true);
  set local role authenticated;
  execute p_sql;
  get diagnostics affected = row_count;
  reset role;
  return affected;
end;
$$;

create function pg_temp.insert_sql(p_table text, p_contact bigint)
returns text
language sql
as $$
  select case p_table
    when 'contact_identifiers' then
      format('insert into public.contact_identifiers (contact_id, type, value) values (%s, ''research_profile'', ''R-added'')', p_contact)
    else
      format('insert into public.contact_sources (source, source_id, contact_id) values (''workbook'', ''S-added'', %s)', p_contact)
  end;
$$;

insert into public.user_invitations (user_id) values
  ('00000000-0000-4000-8000-000000000002'),
  ('00000000-0000-4000-8000-000000000003');

insert into auth.users (id, email, is_sso_user) values
  ('00000000-0000-4000-8000-000000000001', 'bootstrap@example.invalid', false),
  ('00000000-0000-4000-8000-000000000002', 'ordinary@example.invalid', false),
  ('00000000-0000-4000-8000-000000000003', 'alpha@example.invalid', false);

insert into public.fixture_runs (run_id) values ('run-alpha'), ('run-beta');
update public.sales set fixture_run_id = 'run-alpha' where email = 'alpha@example.invalid';

insert into public.contacts (id, first_name, avatar, fixture_run_id) values
  (-3, 'Ordinary', '{}', null),
  (-4, 'Ordinary Second', '{}', null),
  (-13, 'Alpha', '{}', 'run-alpha'),
  (-14, 'Alpha Second', '{}', 'run-alpha'),
  (-23, 'Beta', '{}', 'run-beta');

insert into public.contact_identifiers (contact_id, type, value) values
  (-3, 'research_profile', 'R-shared'), (-3, 'research_profile', 'R-3'),
  (-4, 'research_profile', 'R-shared'),
  (-13, 'research_profile', 'R-shared'), (-13, 'research_profile', 'R-13'),
  (-14, 'research_profile', 'R-shared'),
  (-23, 'research_profile', 'R-shared'), (-23, 'research_profile', 'R-23');

insert into public.contact_sources (source, source_id, contact_id) values
  ('workbook', 'S-3', -3), ('workbook', 'S-13', -13), ('workbook', 'S-23', -23);

create temporary table seeded_identifiers as table public.contact_identifiers;
create temporary table seeded_sources as table public.contact_sources;

create temporary view own_scope as
select actor, contact_id, name
from (values ('alpha', -13), ('ordinary', -3)) as pairs(actor, contact_id),
  (values ('contact_identifiers'), ('contact_sources')) as tables(name);

create temporary view cross_scope as
select actor, contact_id, name
from (values ('alpha', -3), ('alpha', -23), ('ordinary', -13)) as pairs(actor, contact_id),
  (values ('contact_identifiers'), ('contact_sources')) as tables(name);

select is(
  pg_temp.exec_as(actor, format('select 1 from public.%I where contact_id = %s', name, contact_id)),
  expected, format('%s reads its own %s on contact %s', actor, name, contact_id)
)
from (values
  ('alpha', -13, 'contact_identifiers', 2::bigint), ('alpha', -13, 'contact_sources', 1),
  ('ordinary', -3, 'contact_identifiers', 2), ('ordinary', -3, 'contact_sources', 1)
) as own(actor, contact_id, name, expected);

select is(
  pg_temp.exec_as(actor, format('select 1 from public.contact_identifier_conflicts where contact_ids = %L::bigint[]', visible)),
  1::bigint, format('%s sees an identifier conflict only between contacts in its own scope', actor)
)
from (values ('alpha', '{-14,-13}'), ('ordinary', '{-4,-3}')) as conflicts(actor, visible);

select lives_ok(
  format('select pg_temp.exec_as(%L, %L)', actor, pg_temp.insert_sql(name, contact_id)),
  format('%s inserts into %s on its own contact %s', actor, name, contact_id)
)
from own_scope;

select is(
  pg_temp.exec_as(actor, format('delete from public.%I where contact_id = %s and %I = %L', name, contact_id, key, added)),
  1::bigint, format('%s deletes the row it added to %s on contact %s', actor, name, contact_id)
)
from own_scope
join (values ('contact_identifiers', 'value', 'R-added'), ('contact_sources', 'source_id', 'S-added')) as keys(name, key, added)
  using (name);

select is(
  pg_temp.exec_as(actor, format('select 1 from public.%I where contact_id = %s', name, contact_id)),
  0::bigint, format('%s reads no %s on contact %s', actor, name, contact_id)
)
from cross_scope;

select throws_ok(
  format('select pg_temp.exec_as(%L, %L)', actor, pg_temp.insert_sql(name, contact_id)),
  '42501', null, format('%s cannot insert into %s on contact %s', actor, name, contact_id)
)
from cross_scope;

select is(
  pg_temp.exec_as(actor, format('delete from public.%I where contact_id = %s', name, contact_id)),
  0::bigint, format('%s deletes no %s on contact %s', actor, name, contact_id)
)
from cross_scope;

select bag_eq(
  format('select * from public.contact_identifiers where contact_id = %s', contact_id),
  format('select * from seeded_identifiers where contact_id = %s', contact_id),
  format('owner still sees the seeded identifiers on contact %s', contact_id)
)
from (values (-3), (-13), (-23)) as contacts(contact_id);

select bag_eq(
  format('select * from public.contact_sources where contact_id = %s', contact_id),
  format('select * from seeded_sources where contact_id = %s', contact_id),
  format('owner still sees the seeded source on contact %s', contact_id)
)
from (values (-3), (-13), (-23)) as contacts(contact_id);

select throws_ok(
  $$select pg_temp.exec_as('alpha', 'update public.contact_sources set contact_id = -3 where contact_id = -13')$$,
  '42501', null, 'alpha cannot move a source to an ordinary contact'
);

select is(
  pg_temp.exec_as('ordinary', format('delete from public.%I where contact_id = -3', name)),
  expected, format('ordinary deletes every seeded row in %s on ordinary contact -3', name)
)
from (values ('contact_identifiers', 2::bigint), ('contact_sources', 1)) as seeded(name, expected);

select bag_eq(
  format('select * from public.%I', name),
  format('select * from %I where contact_id <> -3', seed),
  format('owner sees %s gone from contact -3 and untouched elsewhere', name)
)
from (values ('contact_identifiers', 'seeded_identifiers'), ('contact_sources', 'seeded_sources')) as tables(name, seed);

select ok(
  qual like '%contacts c%' and with_check like '%contacts c%' and exists (
    select 1
    from pg_policy
    join pg_depend on classid = 'pg_policy'::regclass and objid = pg_policy.oid
    where polname = policyname
      and polrelid = format('%I.%I', schemaname, tablename)::regclass
      and refclassid = 'pg_class'::regclass
      and refobjid = 'public.contacts'::regclass
  ),
  format('%s policy "%s" checks public.contacts', tablename, policyname)
)
from pg_policies
where schemaname = 'public'
  and tablename in ('contact_identifiers', 'contact_sources');

select * from finish();
rollback;

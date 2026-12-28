begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(54);

insert into public.user_invitations (user_id)
values ('00000000-0000-4000-8000-000000000009');

insert into auth.users (id, email, is_sso_user) values
  ('00000000-0000-4000-8000-000000000008', 'bootstrap@example.invalid', false),
  ('00000000-0000-4000-8000-000000000009', 'teammate@example.invalid', false);

insert into public.fixture_runs (run_id) values ('suppression-test');
insert into public.contacts (id, first_name, last_name, fixture_run_id)
values (-8, 'Test', 'Other Scope', 'suppression-test');

set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000009';

create function pg_temp.run_as(p_role text, p_statement text)
returns bigint
language plpgsql
as $$
declare
  v_count bigint;
begin
  execute format('set local role %I', p_role);
  execute p_statement;
  get diagnostics v_count = row_count;
  reset role;
  return v_count;
end;
$$;

create function pg_temp.read_as_member(p_query text)
returns setof text
language plpgsql
as $$
begin
  set local role authenticated;
  return query execute format('select result::text from (%s) as result', p_query);
  reset role;
end;
$$;

insert into public.contacts (id, first_name, last_name, phone_jsonb) values
  (-1, 'Test', 'Provider Restricted', '[{"number": "555-010-0001", "type": "Work"}]'),
  (-2, 'Test', 'Provider Two', '[{"number": "555-010-0002", "type": "Work"}]'),
  (-3, 'Test', 'Provider Three', '[]'),
  (-4, 'Test', 'Provider Imported', '[]');

select is(
  pg_temp.run_as('authenticated', $$insert into public.contact_restrictions (contact_id, source, reason_code) values (-1, 'manual', 'requested')$$),
  1::bigint, 'a member flags a provider'
);

select set_eq(
  $$select pg_temp.read_as_member('select contact_id, source, reason_code, restricted_at is not null, restricted_by from public.contact_restrictions')$$,
  array['(-1,manual,requested,t,00000000-0000-4000-8000-000000000009)'],
  'the member reads back the source, reason, time and their own id'
);

create temporary table original as select * from public.contact_restrictions where contact_id = -1;

select throws_ok(
  format('select pg_temp.run_as(%L, %L)', api_role, attempt.statement),
  '42501', 'permission denied for table contact_restrictions',
  format('%s cannot %s', api_role, attempt.label)
)
from unnest(array['authenticated', 'service_role']) as api_role
cross join (values
  ('update the reason', $$update public.contact_restrictions set reason_code = 'legal'$$),
  ('backdate by update', $$update public.contact_restrictions set restricted_at = '2020-01-01'$$),
  ('overwrite by upsert', $$insert into public.contact_restrictions (contact_id, source, reason_code) values (-1, 'manual', 'requested') on conflict (contact_id, source, reason_code) do update set reason_code = 'dispute'$$),
  ('delete', 'delete from public.contact_restrictions'),
  ('truncate', 'truncate public.contact_restrictions'),
  ('backdate by insert', $$insert into public.contact_restrictions (contact_id, source, reason_code, restricted_at) values (-1, 'manual', 'legal', '2020-01-01')$$),
  ('name another actor', $$insert into public.contact_restrictions (contact_id, source, reason_code, restricted_by) values (-1, 'manual', 'legal', '00000000-0000-4000-8000-000000000008')$$)
) as attempt (label, statement);

select results_eq(
  'select * from public.contact_restrictions', 'select * from original',
  'the rejected changes leave the restriction as it was recorded'
);

select throws_ok(
  $$select pg_temp.run_as('authenticated', $q$insert into public.contact_restrictions (contact_id, source, reason_code) values (-1, 'rumour', 'requested')$q$)$$,
  '23514', null, 'an unknown source is rejected'
);

select throws_ok(
  $$select pg_temp.run_as('authenticated', $q$insert into public.contact_restrictions (contact_id, source, reason_code) values (-1, 'manual', 'because')$q$)$$,
  '23514', null, 'an unknown reason is rejected'
);

select table_privs_are('public', 'contact_restrictions', 'anon', array[]::text[], 'anon has no access');
select table_privs_are('public', 'contact_restrictions', api_role, array['SELECT'], api_role || ' has only SELECT on the whole table')
from unnest(array['authenticated', 'service_role']) as api_role;
select column_privs_are(
  'public', 'contact_restrictions', column_name, api_role,
  case when column_name in ('contact_id', 'source', 'reason_code') then array['INSERT', 'SELECT'] else array['SELECT'] end,
  format('%s has the expected access to %s', api_role, column_name)
)
from unnest(array['authenticated', 'service_role']) as api_role
cross join unnest(array['id', 'contact_id', 'source', 'reason_code', 'restricted_at', 'restricted_by']) as column_name;

select throws_ok(
  $$select pg_temp.run_as('authenticated', $q$insert into public.contact_restrictions (contact_id, source, reason_code) values (-8, 'manual', 'requested')$q$)$$,
  '42501', 'new row violates row-level security policy for table "contact_restrictions"',
  'a member cannot flag a contact in another fixture scope'
);

select cmp_ok(
  clock_timestamp(), '>', (select restricted_at from original),
  'a flag recorded now would get a later time than the first one'
);

select throws_ok(
  $$select pg_temp.run_as('authenticated', $q$insert into public.contact_restrictions (contact_id, source, reason_code) values (-1, 'manual', 'requested')$q$)$$,
  '23505', null, 'repeating the flag is rejected as a duplicate'
);

select is(
  pg_temp.run_as('authenticated', $$insert into public.contact_restrictions (contact_id, source, reason_code) values (-1, 'manual', 'requested') on conflict do nothing$$),
  0::bigint, 'replaying the flag with on conflict do nothing adds no row'
);

select is(
  pg_temp.run_as('authenticated', $$update public.contacts set first_name = 'Edited', phone_jsonb = '[{"number": "555-010-0009", "type": "Work"}]' where id = -1$$),
  1::bigint, format('contact update %s of 2 succeeds', attempt)
)
from generate_series(1, 2) as attempt;

select results_eq(
  'select * from public.contact_restrictions', 'select * from original',
  'replaying the flag and the contact update leaves one restriction with its original time'
);

select throws_ok(
  format('select pg_temp.run_as(%L, %L)', api_role, 'delete from public.contacts where id = -1'),
  '23503', null, format('%s cannot delete a restricted contact', api_role)
)
from unnest(array['authenticated', 'service_role']) as api_role;

create temporary table before_merge as select * from public.contacts where id in (-1, -2);

select throws_ok(
  $$select pg_temp.run_as('authenticated', 'select public.merge_contacts(-1, -2)')$$,
  '23503', null, 'a restricted contact cannot be the loser of a merge'
);

select set_eq(
  'select to_jsonb(c) from public.contacts c where id in (-1, -2)', 'select to_jsonb(b) from before_merge b',
  'the rejected merge leaves both contacts unchanged'
);

select results_eq(
  'select * from public.contact_restrictions', 'select * from original',
  'the rejected deletes and merge keep the restriction'
);

select is(
  pg_temp.run_as('authenticated', 'delete from public.contacts where id = -3'),
  1::bigint, 'a member deletes an unrestricted contact'
);

select lives_ok(
  $$select pg_temp.run_as('authenticated', 'select public.merge_contacts(-2, -1)')$$,
  'an unrestricted contact merges into a restricted one'
);

select is_empty('select 1 from public.contacts where id = -2', 'the merged contact is gone');

select results_eq(
  'select * from public.contact_restrictions', 'select * from original',
  'the winner keeps its one restriction'
);

update public.sales set disabled = true where user_id = '00000000-0000-4000-8000-000000000009';

select is_empty(
  $$select pg_temp.read_as_member('select id from public.contact_restrictions')$$,
  'a disabled member reads no restrictions'
);

select throws_ok(
  $$select pg_temp.run_as('authenticated', $q$insert into public.contact_restrictions (contact_id, source, reason_code) values (-1, 'manual', 'legal')$q$)$$,
  '42501', 'new row violates row-level security policy for table "contact_restrictions"',
  'a disabled member cannot flag a contact'
);

set local request.jwt.claim.sub = '';

select is(
  pg_temp.run_as('service_role', $$insert into public.contact_restrictions (contact_id, source, reason_code) values (-4, 'import', 'source_flag')$$),
  1::bigint, 'an import flags a provider'
);

select results_eq(
  'select source, reason_code, restricted_by from public.contact_restrictions where contact_id = -4',
  $$values ('import', 'source_flag', null::uuid)$$,
  'an import without a signed-in user records no actor'
);

select * from finish();

rollback;

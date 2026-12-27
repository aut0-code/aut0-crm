begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(16);

insert into public.user_invitations (user_id)
values ('00000000-0000-4000-8000-000000000009');

insert into auth.users (id, email, is_sso_user) values
  ('00000000-0000-4000-8000-000000000008', 'bootstrap@example.invalid', false),
  ('00000000-0000-4000-8000-000000000009', 'teammate@example.invalid', false);

set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000009';
set local role authenticated;

insert into public.companies (id, name, logo) values
  (-1, 'Test Surgical Group', '{}'),
  (-2, 'Test Solo Practice', '{}'),
  (-3, 'Test RCM Firm', '{}');

insert into public.contacts (id, first_name, company_id, avatar) values
  (-11, 'Doctor A', -1, '{}'),
  (-12, 'Doctor B', -1, '{}'),
  (-13, 'Practitioner C', -2, '{}'),
  (-14, 'Manager D', -3, '{}');

insert into public.contact_company_memberships (contact_id, company_id, role) values
  (-11, -1, 'doctor'),
  (-12, -1, 'doctor'),
  (-13, -2, 'doctor'),
  (-14, -1, 'rcm_manager'),
  (-14, -2, 'rcm_manager');

update public.contact_company_memberships set role = 'solo_practitioner'
where contact_id = -13 and company_id = -2;

insert into public.rcm_practice_links (rcm_company_id, practice_company_id)
values (-3, -1), (-3, -2);

create temporary table practice_roles as
select c.id, c.first_name, m.role, p.name
from public.contact_company_memberships m
join public.contacts c on c.id = m.contact_id
join public.companies p on p.id = m.company_id;

create temporary table firm_clients as
select c.id, f.name as firm, p.name as practice
from public.contacts c
join public.companies f on f.id = c.company_id
join public.rcm_practice_links l on l.rcm_company_id = f.id
join public.companies p on p.id = l.practice_company_id;

reset role;

select bag_eq(
  'table practice_roles',
  $$values
    (-11::bigint, 'Doctor A', 'doctor', 'Test Surgical Group'),
    (-12, 'Doctor B', 'doctor', 'Test Surgical Group'),
    (-13, 'Practitioner C', 'solo_practitioner', 'Test Solo Practice'),
    (-14, 'Manager D', 'rcm_manager', 'Test Surgical Group'),
    (-14, 'Manager D', 'rcm_manager', 'Test Solo Practice')$$,
  'four contacts hold five roles across the group and solo practice'
);

select bag_eq(
  'table firm_clients',
  $$values
    (-14::bigint, 'Test RCM Firm', 'Test Surgical Group'),
    (-14, 'Test RCM Firm', 'Test Solo Practice')$$,
  'the original company reference still joins the manager to the firm serving both practices'
);

select throws_ok(
  $$insert into public.contact_company_memberships values (-11, -1, 'doctor')$$,
  '23505', null, 'reject a duplicate membership'
);

select throws_ok(
  $$insert into public.contact_company_memberships values (-11, -1, 'partner')$$,
  '23505', null, 'a second role cannot duplicate a membership'
);

select throws_ok(
  $$insert into public.rcm_practice_links values (-3, -1)$$,
  '23505', null, 'reject a duplicate RCM link'
);

select throws_ok(
  $$insert into public.rcm_practice_links values (-3, -3)$$,
  '23514', null, 'reject an RCM self-link'
);

select throws_ok(
  $$insert into public.contact_company_memberships values (-11, -2, ' ')$$,
  '23514', null, 'reject a blank role'
);

select throws_ok(
  $$insert into public.contact_company_memberships values (-99, -1, 'doctor')$$,
  '23503', null, 'reject a missing contact'
);

select throws_ok(
  $$insert into public.rcm_practice_links values (-3, -99)$$,
  '23503', null, 'reject a missing practice'
);

select ok(
  not has_table_privilege('anon', name, 'select, insert, update, delete, truncate, references, trigger'),
  'anonymous users have no privileges on ' || name
)
from (values ('public.contact_company_memberships'), ('public.rcm_practice_links')) as tables(name);

select ok(
  not has_table_privilege('authenticated', name, 'update, truncate, references, trigger'),
  'no table-wide update or administrative grants for teammates on ' || name
)
from (values ('public.contact_company_memberships'), ('public.rcm_practice_links')) as tables(name);

update public.sales set disabled = true where user_id = auth.uid();
set local role authenticated;

create temporary table visible_links as
select company_id from public.contact_company_memberships
union all
select practice_company_id from public.rcm_practice_links;

reset role;
select is_empty('table visible_links', 'disabled member sees neither memberships nor RCM links');

select throws_ok(
  $$set local role authenticated;
    insert into public.contact_company_memberships values (-12, -2, 'doctor');
    reset role$$,
  '42501', null, 'disabled member cannot add a membership'
);

select throws_ok(
  $$set local role authenticated;
    insert into public.rcm_practice_links values (-1, -2);
    reset role$$,
  '42501', null, 'disabled member cannot add an RCM link'
);

select * from finish();
rollback;

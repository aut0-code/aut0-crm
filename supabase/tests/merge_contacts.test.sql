begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(12);

insert into public.user_invitations (user_id)
values ('00000000-0000-4000-8000-000000000009');

insert into auth.users (id, email, is_sso_user) values
  ('00000000-0000-4000-8000-000000000008', 'bootstrap@example.invalid', false),
  ('00000000-0000-4000-8000-000000000009', 'teammate@example.invalid', false);

set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000009';
set local role authenticated;

insert into public.companies (id, name, logo) values
  (-1, 'Test Shared Practice', '{}'),
  (-2, 'Test Loser Practice', '{}'),
  (-3, 'Test Winner Practice', '{}');

insert into public.contacts (id, first_name, avatar, gender) values
  (-11, 'Winner', '{}', 'male'),
  (-12, 'Loser', '{}', 'female'),
  (-13, 'Bystander', '{}', null);

insert into public.contact_company_memberships (contact_id, company_id, role) values
  (-11, -1, 'doctor'),
  (-11, -3, 'medical_director'),
  (-12, -1, 'partner'),
  (-12, -2, 'advisor'),
  (-13, -2, 'nurse');

insert into public.contact_sources (source, source_id, contact_id) values
  ('workbook', 'M-1', -11),
  ('workbook', 'M-2', -12),
  ('workbook', 'M-3', -13);

insert into public.contact_identifiers (contact_id, type, value) values
  (-11, 'research_profile', 'R-1'),
  (-12, 'research_profile', 'R-1'),
  (-12, 'npi', '1000000004'),
  (-13, 'npi', '1000000005');

insert into public.tasks (id, contact_id, type, text, due_date)
values (-21, -12, 'call', 'Test task', now());

insert into public.contact_notes (id, contact_id, text, date)
values (-31, -12, 'Test note', now());

insert into public.deals (id, name, stage, contact_ids)
values (-41, 'Test deal', 'initial', '{-12,-13}');

create temporary table cleared_gender as
select * from public.save_provider_edit(jsonb_build_object(
  'id', -11, 'expected_revision', public.get_provider_revision(-11), 'gender', ''
));

create temporary table merge_result as
select public.merge_contacts(-12, -11) as id;

reset role;

select results_eq(
  'table merge_result', 'values (-11::bigint)', 'an ordinary member can merge two contacts'
);

select results_eq(
  'select gender from public.contacts where id = -11', $$values ('female')$$,
  'a winner whose gender was cleared takes the gender of the loser'
);

select bag_eq(
  'select company_id, role from public.contact_company_memberships where contact_id = -11',
  $$values
    (-1::bigint, 'doctor'),
    (-2, 'advisor'),
    (-3, 'medical_director')$$,
  'the winner gains the loser-only membership and keeps its own role at the shared company'
);

select bag_eq(
  'select contact_id, role from public.contact_company_memberships
    where company_id = -2 and contact_id <> -11',
  $$values (-13::bigint, 'nurse')$$,
  'only the bystander keeps another membership at the loser company'
);

select bag_eq(
  'select source_id, contact_id from public.contact_sources',
  $$values ('M-1', -11::bigint), ('M-2', -11), ('M-3', -13)$$,
  'the source ID of the loser moves to the winner'
);

select bag_eq(
  'select contact_id, type, value from public.contact_identifiers',
  $$values
    (-11::bigint, 'research_profile', 'R-1'),
    (-11, 'npi', '1000000004'),
    (-13, 'npi', '1000000005')$$,
  'the winner keeps the identifiers of both contacts once each'
);

select results_eq(
  'select contact_id from public.tasks where id = -21', 'values (-11::bigint)',
  'the task moves to the winner'
);

select results_eq(
  'select contact_id from public.contact_notes where id = -31', 'values (-11::bigint)',
  'the note moves to the winner'
);

select bag_eq(
  'select unnest(contact_ids) from public.deals where id = -41', 'values (-11::bigint), (-13)',
  'the deal swaps the loser for the winner'
);

select is_empty('select 1 from public.contacts where id = -12', 'the loser is deleted');

select ok(
  has_function_privilege('authenticated', 'public.merge_contacts(bigint, bigint)', 'execute'),
  'teammates can merge contacts'
);

select ok(
  not has_function_privilege('anon', 'public.merge_contacts(bigint, bigint)', 'execute'),
  'anonymous users cannot merge contacts'
);

select * from finish();
rollback;

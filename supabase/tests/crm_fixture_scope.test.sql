begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(20);

insert into public.user_invitations (user_id) values
  ('00000000-0000-4000-8000-000000000012'),
  ('00000000-0000-4000-8000-000000000013');

insert into auth.users (id, email, is_sso_user) values
  ('00000000-0000-4000-8000-000000000011', 'bootstrap@example.invalid', false),
  ('00000000-0000-4000-8000-000000000012', 'member@example.invalid', false),
  ('00000000-0000-4000-8000-000000000013', 'fixture@example.invalid', false);

insert into public.fixture_runs (run_id) values ('run-alpha');
update public.sales set fixture_run_id = 'run-alpha'
where user_id = '00000000-0000-4000-8000-000000000013';

create function pg_temp.exec_as(p_uid uuid, p_sql text)
returns void
language plpgsql
as $$
begin
  perform set_config('request.jwt.claim.sub', p_uid::text, true);
  set local role authenticated;
  execute p_sql;
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
end;
$$;

create function pg_temp.as_member(p_sql text)
returns text
language sql
as $$
  select format('select pg_temp.exec_as(%L, %L)', '00000000-0000-4000-8000-000000000012', p_sql);
$$;

create function pg_temp.as_fixture(p_sql text)
returns text
language sql
as $$
  select format('select pg_temp.exec_as(%L, %L)', '00000000-0000-4000-8000-000000000013', p_sql);
$$;

select lives_ok(
  pg_temp.as_fixture($$
    insert into public.companies (id, name, logo, fixture_run_id) values (-1, 'Fixture Clinic', '{}', 'run-alpha');
    insert into public.tags (id, name, color, fixture_run_id) values (-1, 'Fixture', '#1d4ed8', 'run-alpha');
    insert into public.contacts (id, first_name, company_id, tags, avatar, fixture_run_id)
    values (-1, 'Fixture', -1, '{-1}', '{}', 'run-alpha');
    insert into public.contact_notes (contact_id, text, fixture_run_id) values (-1, 'Fixture note', 'run-alpha');
    insert into public.tasks (contact_id, text, fixture_run_id) values (-1, 'Fixture task', 'run-alpha');
    insert into public.deals (id, name, company_id, contact_ids, stage, fixture_run_id)
    values (-1, 'Fixture deal', -1, '{-1}', 'opportunity', 'run-alpha');
    insert into public.deal_notes (deal_id, text, fixture_run_id) values (-1, 'Fixture deal note', 'run-alpha')
  $$),
  'a fixture user can reference parents created earlier in the same run'
);

select lives_ok(
  pg_temp.as_fixture($$
    insert into public.contacts (id, first_name, company_id, tags, avatar, fixture_run_id)
    values (-2, 'No company', null, null, '{}', 'run-alpha')
  $$),
  'a fixture contact can omit its company and tags'
);

select lives_ok(
  pg_temp.as_fixture($$
    with new_contact as (
      insert into public.contacts (first_name, avatar, fixture_run_id)
      values ('Same statement', '{}', 'run-alpha') returning id
    )
    insert into public.contact_notes (contact_id, text, fixture_run_id)
    select id, 'Same statement note', 'run-alpha' from new_contact
  $$),
  'a fixture note can reference a contact created in the same statement'
);

select throws_ok(
  pg_temp.as_fixture(statement), '23503', 'Missing parent reference to ' || parent,
  'reject ' || description
)
from (values
  (
    $$insert into public.contacts (first_name, company_id, avatar, fixture_run_id)
      values ('Fixture', -99, '{}', 'run-alpha')$$,
    'public.companies', 'a fixture contact naming a missing company'
  ),
  (
    $$insert into public.contacts (first_name, tags, avatar, fixture_run_id)
      values ('Fixture', '{-1,-99}', '{}', 'run-alpha')$$,
    'public.tags', 'a fixture contact naming a missing tag'
  ),
  (
    $$insert into public.contact_notes (contact_id, text, fixture_run_id)
      values (-99, 'Fixture note', 'run-alpha')$$,
    'public.contacts', 'a fixture note naming a missing contact'
  ),
  (
    $$insert into public.tasks (contact_id, text, fixture_run_id)
      values (-99, 'Fixture task', 'run-alpha')$$,
    'public.contacts', 'a fixture task naming a missing contact'
  ),
  (
    $$insert into public.deals (name, contact_ids, stage, fixture_run_id)
      values ('Fixture deal', '{-1,-99}', 'opportunity', 'run-alpha')$$,
    'public.contacts', 'a fixture deal naming a missing contact'
  ),
  (
    $$insert into public.deal_notes (deal_id, text, fixture_run_id)
      values (-99, 'Fixture deal note', 'run-alpha')$$,
    'public.deals', 'a fixture deal note naming a missing deal'
  ),
  (
    $$update public.deals set contact_ids = '{-1,-99}' where id = -1$$,
    'public.contacts', 'a fixture deal update that adds a missing contact'
  ),
  (
    $$update public.contact_notes set contact_id = -99 where contact_id = -1$$,
    'public.contacts', 'a fixture note moved to a missing contact'
  )
) as missing(statement, parent, description);

select throws_ok(
  pg_temp.as_fixture($$
    insert into public.contact_notes (contact_id, text, date, fixture_run_id)
    values (-100, 'Early fixture note', '2099-01-01', 'run-alpha')
  $$),
  '23503', null, 'reject a fixture note written before its contact exists'
);

select lives_ok(
  pg_temp.as_member($$
    insert into public.contacts (id, first_name, last_seen, avatar)
    values (-100, 'Ordinary', '2020-01-01', '{}')
  $$),
  'a member can then create an ordinary contact with that id'
);

select results_eq(
  $$select last_seen, (select count(*) from public.contact_notes where contact_id = -100)
    from public.contacts where id = -100$$,
  $$values ('2020-01-01'::timestamptz, 0::bigint)$$,
  'the ordinary contact has no fixture note and keeps its last_seen'
);

select throws_ok(
  pg_temp.as_fixture($$
    insert into public.contact_notes (contact_id, text, fixture_run_id)
    values (-100, 'Fixture note', 'run-alpha')
  $$),
  '42501', 'Cross-scope reference to public.contacts',
  'reject a fixture note on an ordinary contact'
);

select lives_ok(
  pg_temp.as_member($$
    insert into public.contacts (id, first_name, avatar) values (-700, 'Reused id', '{}');
    insert into public.deals (id, name, contact_ids, stage) values
      (-701, 'Stale contact', '{-700}', 'opportunity'),
      (-702, 'No contact', '{}', 'opportunity');
    delete from public.contacts where id = -700
  $$),
  'an ordinary deal still lists its deleted contact'
);

select lives_ok(
  pg_temp.as_fixture($$
    insert into public.contacts (id, first_name, avatar, fixture_run_id)
    values (-700, 'Fixture', '{}', 'run-alpha')
  $$),
  'a fixture user recreates the deleted contact id'
);

select lives_ok(
  pg_temp.as_member($$update public.deals set stage = 'won' where id = -701$$),
  'a member can still change the stage of the ordinary deal'
);

select results_eq(
  'select stage from public.deals where id = -701',
  $$values ('won')$$,
  'the new stage is saved'
);

select throws_ok(
  pg_temp.as_member($$update public.deals set contact_ids = '{-700}' where id = -702$$),
  '42501', 'Cross-scope reference to public.contacts',
  'the reused id cannot be added to another ordinary deal'
);

select * from finish();
rollback;

begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(45);

create function pg_temp.write_as(p_user text, p_sql text)
returns void
language plpgsql
as $$
begin
  if p_user = 'service_role' then
    set local role service_role;
  else
    perform set_config('request.jwt.claim.sub', (
      select id::text from auth.users where email = p_user || '@example.invalid'
    ), true);
    set local role authenticated;
  end if;
  execute p_sql;
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
end;
$$;

create function pg_temp.operations_read_by(p_user text, p_entity_type text, p_entity_id bigint)
returns text[]
language plpgsql
as $$
declare
  v_operations text[];
begin
  perform set_config('request.jwt.claim.sub', (
    select id::text from auth.users where email = p_user || '@example.invalid'
  ), true);
  set local role authenticated;
  select coalesce(array_agg(operation order by id), '{}')
  into v_operations
  from public.crm_audit_events
  where entity_type = p_entity_type and entity_id = p_entity_id;
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  return v_operations;
end;
$$;

create function pg_temp.add_and_delete_tag(p_id bigint)
returns text
language sql
as $$
  select format(
    'insert into public.tags (id, name, color) values (%1$s, ''Gone'', ''#000''); delete from public.tags where id = %1$s',
    p_id
  );
$$;

create temporary table users (n int, name text);
insert into users values
  (1, 'bootstrap'), (2, 'ordinary'), (3, 'alpha'), (4, 'beta'), (5, 'alpha-peer'),
  (6, 'joins-alpha'), (7, 'leaves-alpha'), (8, 'renamed-twice'), (9, 'later-alpha');

insert into public.user_invitations (user_id)
select ('00000000-0000-4000-8000-00000000000' || n)::uuid from users;
insert into auth.users (id, email, is_sso_user)
select ('00000000-0000-4000-8000-00000000000' || n)::uuid, name || '@example.invalid', false
from users
order by n;

create temporary table original_ids as
select split_part(email::text, '@', 1) as name, id from public.sales;

insert into public.fixture_runs (run_id) values ('run-alpha'), ('run-beta');

-- Sales rows change id in a different order than they were created.
update public.sales set id = -28 where email = 'beta@example.invalid';
update public.sales set fixture_run_id = 'run-beta' where id = -28;
update public.sales set id = -18, fixture_run_id = 'run-alpha' where email = 'alpha@example.invalid';
update public.sales set id = -8 where email = 'ordinary@example.invalid';
update public.sales set id = -70 where email = 'renamed-twice@example.invalid';
update public.sales set id = -71, fixture_run_id = 'run-alpha' where id = -70;
update public.sales set fixture_run_id = 'run-alpha'
where email in ('alpha-peer@example.invalid', 'leaves-alpha@example.invalid');

select pg_temp.write_as('ordinary', pg_temp.add_and_delete_tag(601));
select pg_temp.write_as('alpha', $$insert into public.tags (id, name, color) values (601, 'Reused', '#000')$$);
select pg_temp.write_as('alpha', pg_temp.add_and_delete_tag(602));
select pg_temp.write_as('ordinary', $$insert into public.tags (id, name, color) values (602, 'Reused', '#000')$$);

select pg_temp.write_as('ordinary', $$insert into public.tags (id, name, color) values (603, 'Gone', '#000')$$);
select pg_temp.write_as('joins-alpha', 'delete from public.tags where id = 603');
update public.sales set fixture_run_id = 'run-alpha' where email = 'joins-alpha@example.invalid';
select pg_temp.write_as('joins-alpha', pg_temp.add_and_delete_tag(604));

select pg_temp.write_as('leaves-alpha', $$insert into public.tags (id, name, color) values (605, 'Kept', '#000')$$);
select pg_temp.write_as('leaves-alpha', pg_temp.add_and_delete_tag(606));
update public.sales set fixture_run_id = 'run-beta' where email = 'leaves-alpha@example.invalid';

select pg_temp.write_as('service_role',
  $$insert into public.tags (id, name, color, fixture_run_id) values (-901, 'Gone', '#000', 'run-alpha')$$);
select pg_temp.write_as('alpha', $$update public.tags set color = '#111' where id = -901$$);
select pg_temp.write_as('service_role', 'delete from public.tags where id = -901');
select pg_temp.write_as('service_role', $$
  insert into public.tags (id, name, color, fixture_run_id) values (-902, 'Gone', '#000', 'run-alpha');
  delete from public.tags where id = -902;
$$);

-- Put the log back to its shape before the migration, then run the migration.
alter policy "Active members read audit events" on public.crm_audit_events
  using ((select crm_private.is_crm_member()));
alter table public.crm_audit_events
  drop column if exists fixture_run_id,
  drop column if exists history_id;

-- `supabase test db` mounts only this directory, but the CLI records the SQL of each migration it applies.
select to_regclass('supabase_migrations.schema_migrations') is not null as is_cli_database \gset
\if :is_cli_database
do $$
declare
  v_statement text;
begin
  for v_statement in
    select unnest(statements) from supabase_migrations.schema_migrations where version = '20261227190200'
  loop
    execute v_statement;
  end loop;
end;
$$;
\else
\ir ../migrations/20261227190200_crm_audit_fixture_scope.sql
\endif

create function pg_temp.original_id(p_name text)
returns bigint
language sql
as $$ select id from original_ids where name = p_name $$;

create temporary view expected_reads (label, entity_type, entity_id, ordinary, alpha, alpha_peer, beta) as
values
  ('production tag deleted before a fixture tag reused its id',
   'tags', 601::bigint, '{insert,delete}'::text[], '{insert}'::text[], '{insert}'::text[], '{}'::text[]),
  ('fixture tag deleted before a production tag reused its id',
   'tags', 602, '{insert}', '{insert,delete}', '{insert,delete}', '{}'),
  ('production tag deleted by a member who later joined a run',
   'tags', 603, '{insert,delete}', '{}', '{}', '{}'),
  ('fixture tag deleted by a member after joining the run',
   'tags', 604, '{}', '{insert,delete}', '{insert,delete}', '{}'),
  ('fixture tag deleted by a member who later moved to another run',
   'tags', 606, '{}', '{insert,delete}', '{insert,delete}', '{}'),
  ('fixture tag created and deleted by service_role, updated by a run member',
   'tags', -901, '{}', '{insert,update,delete}', '{insert,update,delete}', '{}'),
  ('tag written only by service_role, so nothing records its run',
   'tags', -902, '{insert,delete}', '{}', '{}', '{}'),
  ('fixture user, original sales id, id and run changed together',
   'sales', pg_temp.original_id('alpha'), '{}', '{insert}', '{insert}', '{}'),
  ('fixture user, new sales id', 'sales', -18, '{}', '{update}', '{update}', '{}'),
  ('fixture user, original sales id, id changed before the run',
   'sales', pg_temp.original_id('beta'), '{}', '{}', '{}', '{insert}');

select is(
  pg_temp.operations_read_by(reader, entity_type, entity_id), expected,
  format('backfill: %s reads %s of %s', reader, expected, label)
)
from expected_reads
cross join lateral (values
  ('ordinary', ordinary), ('alpha', alpha), ('alpha-peer', alpha_peer), ('beta', beta)
) as reads(reader, expected);

select is(
  pg_temp.operations_read_by('ordinary', 'sales', pg_temp.original_id('ordinary')), '{insert}',
  'backfill: a production member keeps the insert under their original sales id'
);
select is(
  pg_temp.operations_read_by('alpha', 'sales', pg_temp.original_id('renamed-twice'))
    || pg_temp.operations_read_by('alpha', 'sales', -70)
    || pg_temp.operations_read_by('alpha', 'sales', -71),
  '{insert,update,update}',
  'backfill: a sales row that changed id twice keeps its whole history in its run'
);

update public.sales set id = -90 where email = 'later-alpha@example.invalid';
update public.sales set id = -91 where id = -90;
update public.sales set fixture_run_id = 'run-alpha' where id = -91;
select is(
  pg_temp.operations_read_by(reader, 'sales', pg_temp.original_id('later-alpha'))
    || pg_temp.operations_read_by(reader, 'sales', -90)
    || pg_temp.operations_read_by(reader, 'sales', -91),
  expected,
  format('trigger: %s reads %s of a sales row whose id changed before its run', reader, expected)
)
from (values ('ordinary', '{}'::text[]), ('alpha', '{insert,update,update,update}')) as reads(reader, expected);

insert into public.user_invitations (user_id) values ('00000000-0000-4000-8000-000000000010');
insert into auth.users (id, email, is_sso_user)
values ('00000000-0000-4000-8000-000000000010', 'reused@example.invalid', false);
delete from public.sales where email = 'reused@example.invalid';
insert into public.sales (id, email, user_id, administrator)
values (pg_temp.original_id('later-alpha'), 'reused@example.invalid', '00000000-0000-4000-8000-000000000010', false);
update public.sales set first_name = 'Changed' where email = 'reused@example.invalid';
select is(
  pg_temp.operations_read_by('ordinary', 'sales', pg_temp.original_id('later-alpha')), '{insert,update}',
  'trigger: a production sales row that reuses the freed id keeps its own history'
);

select * from finish();

rollback;

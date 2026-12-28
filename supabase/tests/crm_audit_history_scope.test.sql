begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(92);

create function pg_temp.sign_up_users(
  p_is_dated boolean,
  p_names text[] default array['bootstrap', 'ordinary', 'alpha', 'beta', 'disabled-alpha']
)
returns void
language plpgsql
as $$
declare
  v_name text;
  v_position int;
  v_user_id uuid;
begin
  for v_name, v_position in
    select * from unnest(p_names) with ordinality
  loop
    v_user_id := format('00000000-0000-4000-8000-%s',
      lpad((case when p_is_dated then 9 - v_position else v_position end)::text, 12, '0'));
    insert into public.user_invitations (user_id) select v_user_id where v_position > 1;
    insert into auth.users (id, email, is_sso_user, created_at) values (
      v_user_id, v_name || '@example.invalid', false,
      case when p_is_dated then timestamptz '2026-01-01' + v_position * interval '1 day' end
    );
  end loop;
  insert into public.fixture_runs (run_id) values ('run-alpha'), ('run-beta');
end;
$$;

create function pg_temp.move_users()
returns void
language sql
as $$
  update public.sales set id = -8 where email = 'ordinary@example.invalid';
  update public.sales set id = -18, fixture_run_id = 'run-alpha', administrator = true
  where email = 'alpha@example.invalid';
  update public.sales set id = -28, fixture_run_id = 'run-beta' where email = 'beta@example.invalid';
  update public.sales set fixture_run_id = 'run-alpha', disabled = true
  where email = 'disabled-alpha@example.invalid';
$$;

create function pg_temp.sign_in()
returns void
language sql
as $$ update auth.users set last_sign_in_at = now() where email = 'ordinary@example.invalid' $$;

create function pg_temp.make_log_untracked()
returns void
language sql
as $$ update public.crm_audit_events set history_id = null, fixture_run_id = null $$;

create function pg_temp.runs_at_sales_id(p_sales_id bigint)
returns text[]
language sql
as $$
  select array_agg(fixture_run_id order by id)
  from public.crm_audit_events
  where entity_type = 'sales' and entity_id = p_sales_id
$$;

create function pg_temp.moved_users_insert_owners()
returns text[]
language sql
as $$
  select array_agg(split_part(owner.email::text, '@', 1) order by e.id)
  from (
    select * from public.crm_audit_events
    where entity_type = 'sales' and operation = 'insert' order by id limit 3 offset 1
  ) e
  left join lateral (
    select s.email
    from public.sales s
    join public.crm_audit_events c on c.entity_type = 'sales' and c.entity_id = s.id
    where c.history_id = e.history_id
    limit 1
  ) owner on true;
$$;

create function pg_temp.history_numbers_in_log_order(p_entity_type text, p_entity_ids bigint[])
returns text
language sql
as $$
  with events as (
    select id, min(id) over (partition by history_id) as first_id
    from public.crm_audit_events
    where entity_type = p_entity_type and entity_id = any(p_entity_ids)
  ), numbered as (
    select id, dense_rank() over (order by first_id) as history from events
  )
  select string_agg(history::text, ',' order by id) from numbered;
$$;

-- `supabase test db` mounts only this directory, but the CLI records the SQL of each migration it applies.
select to_regclass('supabase_migrations.schema_migrations') is not null as is_cli_database \gset
create function pg_temp.replay_recorded_migration(p_version text default '20261228050000')
returns void
language plpgsql
as $$
declare
  v_statement text;
begin
  for v_statement in
    select unnest(statements) from supabase_migrations.schema_migrations where version = p_version
  loop
    execute v_statement;
  end loop;
end;
$$;

create function pg_temp.undo_audit_scope_migrations()
returns void
language sql
as $$
  alter policy "Active members read audit events" on public.crm_audit_events
    using ((select crm_private.is_crm_member()));
  alter table public.crm_audit_events drop column history_id, drop column fixture_run_id;
  drop table crm_private.pending_audit_histories;
$$;

create function pg_temp.write_as(p_name text, p_sql text)
returns void
language plpgsql
as $$
begin
  if p_name = 'service_role' then
    set local role service_role;
  else
    perform set_config('request.jwt.claim.sub', (
      select id::text from auth.users where email = p_name || '@example.invalid'
    ), true);
    set local role authenticated;
  end if;
  execute p_sql;
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
end;
$$;

create function pg_temp.operations_read_by(p_name text, p_entity_type text, p_entity_id bigint)
returns text[]
language plpgsql
as $$
declare
  v_operations text[];
begin
  perform set_config('request.jwt.claim.sub', (
    select id::text from auth.users where email = p_name || '@example.invalid'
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

create function pg_temp.readers_of_sales_insert(p_sales_id bigint)
returns text[]
language sql
as $$
  select array_agg(name order by position)
  from unnest(array['ordinary', 'alpha', 'beta']) with ordinality as readers(name, position)
  where 'insert' = any(pg_temp.operations_read_by(name, 'sales', p_sales_id));
$$;

create function pg_temp.reads(p_entity_type text, p_entity_id bigint)
returns text[]
language sql
as $$
  select array_agg(pg_temp.operations_read_by(name, p_entity_type, p_entity_id)::text order by position)
  from unnest(array['ordinary', 'alpha', 'beta']) with ordinality as readers(name, position);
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

create function pg_temp.sign_up_run_members()
returns void
language sql
as $$
  select pg_temp.sign_up_users(false, array[
    'bootstrap', 'ordinary', 'alpha', 'beta', 'gone-alpha', 'moved-alpha', 'joins-alpha', 'leaves-alpha',
    'renamed-alpha', 'returns-alpha'
  ]);
  select pg_temp.move_users();
  update public.sales set id = -48, fixture_run_id = 'run-alpha' where email = 'gone-alpha@example.invalid';
  update public.sales set id = -58, fixture_run_id = 'run-alpha' where email = 'moved-alpha@example.invalid';
  update public.sales set id = -68 where email = 'joins-alpha@example.invalid';
  update public.sales set id = -78, fixture_run_id = 'run-alpha' where email = 'leaves-alpha@example.invalid';
  update public.sales set id = -88, fixture_run_id = 'run-alpha' where email = 'renamed-alpha@example.invalid';
  update public.sales set id = -98, fixture_run_id = 'run-alpha' where email = 'returns-alpha@example.invalid';
$$;

create function pg_temp.recreate_in_production(p_name text, p_sales_id bigint)
returns void
language sql
as $$
  insert into public.sales (id, user_id, email, administrator)
  select p_sales_id, id, email, false from auth.users where email = p_name || '@example.invalid';
$$;

create function pg_temp.write_as_run_members()
returns void
language sql
as $$
  select pg_temp.write_as('alpha', $sql$insert into public.tags (id, name, color) values (701, 'Gone', '#000')$sql$),
    pg_temp.write_as('service_role', 'delete from public.tags where id = 701');

  select pg_temp.write_as('gone-alpha', $sql$insert into public.tags (id, name, color) values (702, 'Kept', '#000')$sql$);
  update public.sales set disabled = true where id = -48;
  delete from public.sales where id = -48;
  select pg_temp.recreate_in_production('gone-alpha', -48);
  select pg_temp.write_as('gone-alpha', pg_temp.add_and_delete_tag(703));

  select pg_temp.write_as('moved-alpha', $sql$insert into public.tags (id, name, color) values (704, 'Kept', '#000')$sql$);
  update public.sales set id = -59 where id = -58;
  delete from public.sales where id = -59;

  select pg_temp.write_as('joins-alpha', pg_temp.add_and_delete_tag(705));
  update public.sales set fixture_run_id = 'run-alpha' where id = -68;

  select pg_temp.write_as('leaves-alpha', $sql$insert into public.tags (id, name, color) values (706, 'Kept', '#000')$sql$),
    pg_temp.write_as('leaves-alpha', pg_temp.add_and_delete_tag(707));
  update public.sales set fixture_run_id = 'run-beta' where id = -78;

  select pg_temp.write_as('renamed-alpha', $sql$insert into public.tags (id, name, color) values (708, 'Kept', '#000')$sql$);
  update public.sales set first_name = 'Renamed' where id = -88;
  delete from public.sales where id = -88;
  select pg_temp.recreate_in_production('renamed-alpha', -88);

  select pg_temp.write_as('returns-alpha', $sql$insert into public.tags (id, name, color) values (709, 'Kept', '#000')$sql$);
  update public.sales set id = -99 where id = -98;
  delete from public.sales where id = -99;
  select pg_temp.recreate_in_production('returns-alpha', -98);
$$;

create function pg_temp.run_member_reads()
returns jsonb
language sql
as $$
  select jsonb_object_agg(entity_type || ' ' || entity_id, array[
    pg_temp.operations_read_by('ordinary', entity_type, entity_id)::text,
    pg_temp.operations_read_by('alpha', entity_type, entity_id)::text,
    pg_temp.operations_read_by('beta', entity_type, entity_id)::text
  ])
  from (values
    ('tags', 701), ('sales', -48), ('tags', 703), ('sales', -59), ('tags', 705), ('tags', 707), ('sales', -78),
    ('sales', -88), ('sales', -98), ('sales', -99)
  ) as histories(entity_type, entity_id);
$$;

alter table public.crm_audit_events alter column history_id drop not null;
savepoint before_scenario;

-- Each scenario keeps its results in psql variables, because the rollback would also undo pgTAP's count.
select pg_temp.sign_up_users(false), pg_temp.move_users(), pg_temp.sign_in(), pg_temp.make_log_untracked() \g /dev/null
\if :is_cli_database
select pg_temp.replay_recorded_migration();
\else
\ir ../migrations/20261228050000_crm_audit_history_backfill.sql
\endif
select pg_temp.moved_users_insert_owners() as signed_in_owners \gset
select attnotnull as is_history_required from pg_attribute
where attrelid = 'public.crm_audit_events'::regclass and attname = 'history_id' \gset
rollback to savepoint before_scenario;

select pg_temp.sign_up_users(false), pg_temp.move_users(), pg_temp.make_log_untracked() \g /dev/null
\if :is_cli_database
select pg_temp.replay_recorded_migration();
\else
\ir ../migrations/20261228050000_crm_audit_history_backfill.sql
\endif
select pg_temp.moved_users_insert_owners() as not_signed_in_owners \gset
rollback to savepoint before_scenario;

select pg_temp.sign_up_users(true) \g /dev/null
select id as alpha_original_id from public.sales where email = 'alpha@example.invalid' \gset
update public.sales set id = -28 where email = 'beta@example.invalid';
update public.sales set fixture_run_id = 'run-beta' where id = -28;
update public.sales set id = -8 where email = 'ordinary@example.invalid';
update public.sales set id = -17 where email = 'alpha@example.invalid';
select pg_temp.sign_in(), pg_temp.make_log_untracked() \g /dev/null
update public.sales set id = -18 where id = -17;
update public.sales set fixture_run_id = 'run-alpha' where id = -18;
\if :is_cli_database
select pg_temp.replay_recorded_migration();
\else
\ir ../migrations/20261228050000_crm_audit_history_backfill.sql
\endif
select pg_temp.moved_users_insert_owners() as separate_update_owners,
  pg_temp.history_numbers_in_log_order('sales', array[:alpha_original_id, -17, -18]) as alpha_histories \gset
rollback to savepoint before_scenario;

select pg_temp.sign_up_users(false) \g /dev/null
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000003', true) \g /dev/null
set local role authenticated;
insert into public.tags (id, name, color) values (600, 'Written by alpha', '#000');
reset role;
select set_config('request.jwt.claim.sub', '', true) \g /dev/null
select pg_temp.move_users() \g /dev/null
delete from public.sales where id = -28;
insert into public.tags (id, name, color)
select id, 'Legacy', '#000' from unnest(array[601, 602, 603, 604, 605]) as id;
delete from public.tags where id in (601, 603);
insert into public.tags (id, name, color) values (601, 'Reused', '#000');
update public.tags set id = 614 where id = 604;
update public.tags set id = 615 where id = 605;
insert into public.tags (id, name, color) values (606, 'Moved', '#000');
update public.tags set id = 616 where id = 606;
insert into public.tags (id, name, color) values (606, 'Reused', '#000'), (607, 'Moved later', '#000');
select pg_temp.make_log_untracked() \g /dev/null
update public.tags set color = '#111' where id in (602, 606);
update public.tags set id = 612 where id = 602;
insert into public.tags (id, name, color) values (603, 'Reused', '#000');
update public.tags set id = 617 where id = 607;
create temporary table recorded_events as
select id, history_id from public.crm_audit_events where history_id is not null;
\if :is_cli_database
select pg_temp.replay_recorded_migration();
\else
\ir ../migrations/20261228050000_crm_audit_history_backfill.sql
\endif
select pg_temp.moved_users_insert_owners() as deleted_user_owners,
  pg_temp.history_numbers_in_log_order('tags', '{601}') as reused_legacy,
  pg_temp.history_numbers_in_log_order('tags', '{602,612}') as updated_then_moved,
  pg_temp.history_numbers_in_log_order('tags', '{603}') as reused_later,
  pg_temp.history_numbers_in_log_order('tags', '{604,605,614,615}') as ambiguous_moves,
  pg_temp.history_numbers_in_log_order('tags', '{606,616}') as moved_then_reused,
  pg_temp.history_numbers_in_log_order('tags', '{607,617}') as moved_later,
  (select count(*) from recorded_events) as recorded_count,
  (select count(*) from recorded_events join public.crm_audit_events using (id, history_id)) as unchanged_count \gset
rollback to savepoint before_scenario;

-- The profile sync writes to the arriving sales row before that row's own audit trigger fires.
select pg_temp.sign_up_users(true) \g /dev/null
select id as bootstrap_id from public.sales where email = 'bootstrap@example.invalid' \gset
select id as alpha_id from public.sales where email = 'alpha@example.invalid' \gset
select id as disabled_id from public.sales where email = 'disabled-alpha@example.invalid' \gset
with freed as (update public.sales set id = -1 where id = :bootstrap_id)
delete from public.sales where email = 'ordinary@example.invalid';
with synced as (
  update auth.users set raw_user_meta_data = '{"first_name":"New"}'
  where email = 'ordinary@example.invalid' returning id, email
)
insert into public.sales (id, user_id, email, administrator) select :bootstrap_id, id, email, false from synced;
update public.sales set id = -3 where id = :alpha_id;
with synced as (
  update auth.users set raw_user_meta_data = '{"first_name":"New"}'
  where email = 'beta@example.invalid' returning id
)
update public.sales set id = :alpha_id from synced where user_id = synced.id;
with synced as (
  update auth.users set raw_user_meta_data = '{"first_name":"Newer"}'
  where email = 'ordinary@example.invalid' returning id
), freed as (
  update public.sales set id = -5 from synced where sales.id = :disabled_id returning synced.id
)
update public.sales set id = :disabled_id from freed where user_id = freed.id;
select pg_temp.make_log_untracked() \g /dev/null
\if :is_cli_database
select pg_temp.replay_recorded_migration();
\else
\ir ../migrations/20261228050000_crm_audit_history_backfill.sql
\endif
insert into public.fixture_runs (run_id) values ('run-old');
update public.sales set fixture_run_id = 'run-old' where id = -1;
select pg_temp.history_numbers_in_log_order('sales', array[:bootstrap_id]) as nested_in_insert,
  pg_temp.history_numbers_in_log_order('sales', array[:alpha_id]) as nested_in_move,
  pg_temp.history_numbers_in_log_order('sales', array[:disabled_id]) as nested_or_earlier,
  pg_temp.runs_at_sales_id(:bootstrap_id) as nested_in_insert_runs \gset
rollback to savepoint before_scenario;

insert into auth.users (id, email, is_sso_user, created_at) values
  ('00000000-0000-4000-8000-000000000001', 'first@example.invalid', false, '2026-01-01');
insert into public.user_invitations (user_id) values ('00000000-0000-4000-8000-000000000002');
insert into auth.users (id, email, is_sso_user, created_at) values
  ('00000000-0000-4000-8000-000000000002', 'second@example.invalid', false, '2026-01-02');
insert into public.fixture_runs (run_id) values ('run-second'), ('run-first');
select id as first_id from public.sales where email = 'first@example.invalid' \gset
select id as second_id from public.sales where email = 'second@example.invalid' \gset
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000001', true) \g /dev/null
set local role authenticated;
insert into public.tags (id, name, color) values (600, 'Written by first', '#000');
reset role;
select set_config('request.jwt.claim.sub', '', true) \g /dev/null
update public.sales set id = -1 where id = :first_id;
delete from public.sales where id = -1;
insert into public.sales (id, user_id, email, administrator)
values (:first_id, '00000000-0000-4000-8000-000000000001', 'first@example.invalid', true);
update public.sales set id = -2 where id = :second_id;
update public.sales set id = -3 where id = :first_id;
update public.sales set fixture_run_id = 'run-second' where id = -2;
select pg_temp.make_log_untracked() \g /dev/null
\if :is_cli_database
select pg_temp.replay_recorded_migration();
\else
\ir ../migrations/20261228050000_crm_audit_history_backfill.sql
\endif
update public.sales set fixture_run_id = 'run-first' where id = -3;
select pg_temp.history_numbers_in_log_order('sales', array[:first_id, :second_id, -1, -2, -3]) as replaced_user,
  pg_temp.runs_at_sales_id(-1) as replaced_user_runs \gset
rollback to savepoint before_scenario;

-- Triggers write only some fields, so the log shows that the moved row, not the one that took its id, got these updates.
insert into auth.users (id, email, is_sso_user, created_at) values
  ('00000000-0000-4000-8000-000000000001', 'first@example.invalid', false, '2026-01-01');
insert into public.user_invitations (user_id) values ('00000000-0000-4000-8000-000000000002');
insert into auth.users (id, email, is_sso_user, created_at) values
  ('00000000-0000-4000-8000-000000000002', 'second@example.invalid', false, '2026-01-02');
insert into public.fixture_runs (run_id) values ('run-new'), ('run-old');
select id as first_id from public.sales where email = 'first@example.invalid' \gset
select id as second_id from public.sales where email = 'second@example.invalid' \gset
update public.sales set id = -1 where id = :first_id;
update public.sales set fixture_run_id = 'run-new' where id = -1;
update public.sales set disabled = true where id = -1;
update public.sales set id = -2 where id = -1;
update public.sales set id = -1 where id = :second_id;
select pg_temp.make_log_untracked() \g /dev/null
\if :is_cli_database
select pg_temp.replay_recorded_migration();
\else
\ir ../migrations/20261228050000_crm_audit_history_backfill.sql
\endif
select pg_temp.history_numbers_in_log_order('sales', array[:first_id, :second_id, -1, -2]) as updated_between_moves \gset
update public.sales set fixture_run_id = 'run-old' where id = -2;
select pg_temp.runs_at_sales_id(-1) as updated_between_moves_runs \gset
rollback to savepoint before_scenario;

select pg_temp.sign_up_users(false) \g /dev/null
select id as ordinary_id from public.sales where email = 'ordinary@example.invalid' \gset
select id as alpha_id from public.sales where email = 'alpha@example.invalid' \gset
select id as beta_id from public.sales where email = 'beta@example.invalid' \gset
select pg_temp.move_users(), pg_temp.sign_in(), pg_temp.undo_audit_scope_migrations() \g /dev/null
\if :is_cli_database
select pg_temp.replay_recorded_migration(version)
from unnest(array['20261227190200', '20261228050000', '20261228155000']) as version;
\else
\ir ../migrations/20261227190200_crm_audit_row_history.sql
\ir ../migrations/20261228050000_crm_audit_history_backfill.sql
\ir ../migrations/20261228155000_crm_audit_fixture_scope.sql
\endif
select pg_temp.readers_of_sales_insert(:ordinary_id) as signed_in_ordinary_readers,
  pg_temp.readers_of_sales_insert(:alpha_id) as signed_in_alpha_readers,
  pg_temp.readers_of_sales_insert(:beta_id) as signed_in_beta_readers \gset
rollback to savepoint before_scenario;

select pg_temp.sign_up_users(false) \g /dev/null
select id as ordinary_id from public.sales where email = 'ordinary@example.invalid' \gset
select id as alpha_id from public.sales where email = 'alpha@example.invalid' \gset
select id as beta_id from public.sales where email = 'beta@example.invalid' \gset
select pg_temp.move_users(), pg_temp.undo_audit_scope_migrations() \g /dev/null
\if :is_cli_database
select pg_temp.replay_recorded_migration(version)
from unnest(array['20261227190200', '20261228050000', '20261228155000']) as version;
\else
\ir ../migrations/20261227190200_crm_audit_row_history.sql
\ir ../migrations/20261228050000_crm_audit_history_backfill.sql
\ir ../migrations/20261228155000_crm_audit_fixture_scope.sql
\endif
select pg_temp.readers_of_sales_insert(:ordinary_id) as not_signed_in_ordinary_readers,
  pg_temp.readers_of_sales_insert(:alpha_id) as not_signed_in_alpha_readers,
  pg_temp.readers_of_sales_insert(:beta_id) as not_signed_in_beta_readers \gset
rollback to savepoint before_scenario;

select pg_temp.sign_up_run_members() \g /dev/null
select pg_temp.write_as_run_members(), pg_temp.undo_audit_scope_migrations() \g /dev/null
\if :is_cli_database
select pg_temp.replay_recorded_migration(version)
from unnest(array['20261227190200', '20261228050000', '20261228155000']) as version;
\else
\ir ../migrations/20261227190200_crm_audit_row_history.sql
\ir ../migrations/20261228050000_crm_audit_history_backfill.sql
\ir ../migrations/20261228155000_crm_audit_fixture_scope.sql
\endif
select pg_temp.run_member_reads() as logged_member_reads \gset
rollback to savepoint before_scenario;

-- An empty log stands for members who signed up before audit capture was enabled.
select pg_temp.sign_up_run_members() \g /dev/null
delete from public.crm_audit_events;
select pg_temp.write_as_run_members(), pg_temp.undo_audit_scope_migrations() \g /dev/null
\if :is_cli_database
select pg_temp.replay_recorded_migration(version)
from unnest(array['20261227190200', '20261228050000', '20261228155000']) as version;
\else
\ir ../migrations/20261227190200_crm_audit_row_history.sql
\ir ../migrations/20261228050000_crm_audit_history_backfill.sql
\ir ../migrations/20261228155000_crm_audit_fixture_scope.sql
\endif
select pg_temp.run_member_reads() as unlogged_member_reads \gset
rollback to savepoint before_scenario;

-- Two moves in one stretch leave the replacement's own insert unlinked.
select pg_temp.sign_up_run_members() \g /dev/null
delete from public.crm_audit_events;
select pg_temp.write_as('ordinary', $$insert into public.tags (id, name, color) values (710, 'Gone', '#000')$$) \g /dev/null
delete from public.tags where id = 710;
delete from public.sales where id = -8;
insert into public.sales (id, user_id, email, administrator, fixture_run_id)
select -8, id, email, false, 'run-alpha' from auth.users where email = 'ordinary@example.invalid';
update public.sales set id = -69 where id = -68;
update public.sales set id = -9 where id = -8;
select pg_temp.undo_audit_scope_migrations() \g /dev/null
\if :is_cli_database
select pg_temp.replay_recorded_migration(version)
from unnest(array['20261227190200', '20261228050000', '20261228155000']) as version;
\else
\ir ../migrations/20261227190200_crm_audit_row_history.sql
\ir ../migrations/20261228050000_crm_audit_history_backfill.sql
\ir ../migrations/20261228155000_crm_audit_fixture_scope.sql
\endif
select pg_temp.operations_read_by('alpha', 'tags', 710) || pg_temp.operations_read_by('alpha', 'sales', -8)
    as rejoined_alpha_reads \gset
rollback to savepoint before_scenario;

select pg_temp.sign_up_run_members() \g /dev/null
delete from public.crm_audit_events;
select pg_temp.write_as('gone-alpha', $$insert into public.tags (id, name, color) values (711, 'Kept', '#000')$$),
  pg_temp.write_as('moved-alpha', $$insert into public.tags (id, name, color) values (712, 'Kept', '#000')$$) \g /dev/null
update public.sales set id = -49 where id = -48;
update public.sales set id = -59 where id = -58;
delete from public.sales where id in (-49, -59);
select pg_temp.recreate_in_production('gone-alpha', -48), pg_temp.recreate_in_production('moved-alpha', -58),
  pg_temp.undo_audit_scope_migrations() \g /dev/null
\if :is_cli_database
select pg_temp.replay_recorded_migration(version)
from unnest(array['20261227190200', '20261228050000', '20261228155000']) as version;
\else
\ir ../migrations/20261227190200_crm_audit_row_history.sql
\ir ../migrations/20261228050000_crm_audit_history_backfill.sql
\ir ../migrations/20261228155000_crm_audit_fixture_scope.sql
\endif
select pg_temp.operations_read_by('ordinary', 'sales', -49) || pg_temp.operations_read_by('ordinary', 'sales', -59)
    as interleaved_ordinary_reads,
  pg_temp.operations_read_by('alpha', 'sales', -49) || pg_temp.operations_read_by('alpha', 'sales', -59)
    as interleaved_alpha_reads \gset
rollback to savepoint before_scenario;

-- Moves in pairs leave each member's run change, or delete and insert, in a history that no user can be linked to.
select pg_temp.sign_up_run_members() \g /dev/null
select pg_temp.write_as('joins-alpha', pg_temp.add_and_delete_tag(713)),
  pg_temp.write_as('returns-alpha', pg_temp.add_and_delete_tag(714)),
  pg_temp.write_as('leaves-alpha', $$insert into public.tags (id, name, color) values (715, 'Kept', '#000')$$),
  pg_temp.write_as('leaves-alpha', pg_temp.add_and_delete_tag(716)),
  pg_temp.write_as('bootstrap', pg_temp.add_and_delete_tag(717)),
  pg_temp.write_as('alpha', pg_temp.add_and_delete_tag(718)) \g /dev/null
update public.sales set id = -69 where id = -68;
update public.sales set id = -79 where id = -78;
update public.sales set id = -99 where id = -98;
update public.sales set id = -1 where email = 'bootstrap@example.invalid';
update public.sales set fixture_run_id = 'run-alpha' where id = -69;
update public.sales set fixture_run_id = 'run-beta' where id in (-79, -99);
delete from public.sales where id = -1;
insert into public.sales (id, user_id, email, administrator, fixture_run_id)
select -2, id, email, false, 'run-alpha' from auth.users where email = 'bootstrap@example.invalid';
update public.sales set id = -70 where id = -69;
update public.sales set id = -80 where id = -79;
update public.sales set id = -100 where id = -99;
update public.sales set id = -3 where id = -2;
update public.sales set first_name = 'Stayed' where id = -18;
select pg_temp.undo_audit_scope_migrations() \g /dev/null
\if :is_cli_database
select pg_temp.replay_recorded_migration(version)
from unnest(array['20261227190200', '20261228050000', '20261228155000']) as version;
\else
\ir ../migrations/20261227190200_crm_audit_row_history.sql
\ir ../migrations/20261228050000_crm_audit_history_backfill.sql
\ir ../migrations/20261228155000_crm_audit_fixture_scope.sql
\endif
select pg_temp.reads('tags', 713) as joined_run_reads, pg_temp.reads('tags', 714) as changed_run_reads,
  pg_temp.reads('tags', 716) as changed_run_kept_tag_reads, pg_temp.reads('tags', 717) as recreated_in_run_reads,
  pg_temp.reads('tags', 718) as stayed_in_run_reads \gset
rollback to savepoint before_scenario;

-- Here the first and last moves are linked to joins-alpha, but not the one between them.
select pg_temp.sign_up_run_members() \g /dev/null
select pg_temp.write_as('joins-alpha', pg_temp.add_and_delete_tag(721)) \g /dev/null
update public.sales set id = -69 where id = -68;
update public.sales set id = -1 where email = 'bootstrap@example.invalid';
update public.sales set fixture_run_id = 'run-alpha' where id = -69;
update public.sales set id = -70 where id = -69;
update public.sales set id = -2 where id = -1;
select pg_temp.undo_audit_scope_migrations() \g /dev/null
\if :is_cli_database
select pg_temp.replay_recorded_migration(version)
from unnest(array['20261227190200', '20261228050000', '20261228155000']) as version;
\else
\ir ../migrations/20261227190200_crm_audit_row_history.sql
\ir ../migrations/20261228050000_crm_audit_history_backfill.sql
\ir ../migrations/20261228155000_crm_audit_fixture_scope.sql
\endif
select pg_temp.reads('tags', 721) as joined_run_in_gap_reads \gset
rollback to savepoint before_scenario;

-- The first move made while returns-alpha was away can't be theirs, because that row outlasts their next insert.
-- The two made while renamed-alpha was away both fit, because either row could have moved again and been deleted.
select pg_temp.sign_up_run_members() \g /dev/null
select pg_temp.write_as('returns-alpha', $$insert into public.tags (id, name, color) values (719, 'Kept', '#000')$$) \g /dev/null
update public.sales set id = -99 where id = -98;
update public.sales set id = -1 where email = 'bootstrap@example.invalid';
delete from public.sales where id = -99;
select pg_temp.recreate_in_production('returns-alpha', -98) \g /dev/null
delete from public.sales where id = -1;
select pg_temp.write_as('renamed-alpha', $$insert into public.tags (id, name, color) values (720, 'Kept', '#000')$$) \g /dev/null
update public.sales set id = -89 where id = -88;
update public.sales set id = -69 where id = -68;
delete from public.sales where id = -69;
update public.sales set id = -88 where id = -78;
update public.sales set id = -90 where id = -89;
update public.sales set id = -49 where id = -48;
delete from public.sales where id = -90;
select pg_temp.recreate_in_production('renamed-alpha', -101) \g /dev/null
select pg_temp.undo_audit_scope_migrations() \g /dev/null
\if :is_cli_database
select pg_temp.replay_recorded_migration(version)
from unnest(array['20261227190200', '20261228050000', '20261228155000']) as version;
\else
\ir ../migrations/20261227190200_crm_audit_row_history.sql
\ir ../migrations/20261228050000_crm_audit_history_backfill.sql
\ir ../migrations/20261228155000_crm_audit_fixture_scope.sql
\endif
select pg_temp.reads('sales', -99) as only_fitting_move_reads, pg_temp.reads('sales', -1) as outlasting_move_reads,
  pg_temp.reads('sales', -69) as other_user_move_reads \gset
rollback to savepoint before_scenario;

select is(:'signed_in_owners'::text[], '{ordinary,alpha,beta}',
  'after a sign-in, each original sales insert joins the history of its own user');
select is(:'not_signed_in_owners'::text[], '{ordinary,alpha,beta}',
  'without the sign-in, the links are the same');
select is(:'separate_update_owners'::text[], '{ordinary,alpha,beta}',
  'an id change and a run assignment in separate updates keep the original insert with its user');
select is(:'alpha_histories'::text, '1,1,1,1',
  'a sales row that moved before and after tracking began has one history');
select is(:'deleted_user_owners'::text[], array[null, 'alpha', null],
  'when a deleted user makes creation order unreliable, only the insert its user''s own write identifies is linked');
select is(:'reused_legacy'::text, '1,1,2', 'a legacy row that reused a deleted row''s id has its own history');
select is(:'updated_then_moved'::text, '1,1,1', 'a legacy insert joins the history recorded for the same row before it moved');
select is(:'reused_later'::text, '1,1,2', 'a recorded row that reused a legacy id does not share its history');
select is(:'ambiguous_moves'::text, '1,2,3,4', 'two rows that could have made the same moves are not joined');
select is(:'moved_then_reused'::text, '1,1,2,2', 'a row keeps its history after another row takes the id it left');
select is(:'moved_later'::text, '1,1', 'a legacy insert joins the history of an id change recorded later');
select is(:recorded_count, 5, 'the scenario records events before the backfill');
select is(:unchanged_count, :recorded_count, 'recorded histories are unchanged');
select is(:'nested_in_insert'::text, '1,2,2',
  'a write nested in the insert that reuses an id freed by a move belongs to the inserted row');
select is(:'nested_in_insert_runs'::text[], array['run-old', null, null],
  'assigning a run to the moved row leaves the events of the row that took its id alone');
select is(:'nested_in_move'::text, '1,2,2',
  'a write nested in the id change that reuses an id freed by a move belongs to the arriving row');
select is(:'nested_or_earlier'::text, '1,2,3',
  'a write that either the leaving or the arriving row could have made has its own history');
select is(:'replaced_user'::text, '1,2,1,1,3,2,3,2,3',
  'when a user''s sales row is deleted and inserted again, each move stays with its own insert');
select is(:'replaced_user_runs'::text[], array[null, null]::text[],
  'assigning a run to the replacement leaves the deleted row''s events alone');
select is(:'updated_between_moves'::text, '1,2,1,1,1,1,2',
  'a run assignment and another direct update between two id changes stay with the original insert');
select is(:'updated_between_moves_runs'::text[], array['run-old', 'run-old', 'run-old', null],
  'a later run assignment reaches the moved row''s earlier events, not those of the row that took its id');
select ok(:'is_history_required'::boolean, 'every event must have a history');

select is(
  array[:'signed_in_ordinary_readers', :'signed_in_alpha_readers', :'signed_in_beta_readers'],
  array['{ordinary}', '{alpha}', '{beta}'],
  'after a sign-in, only its own user reads each original sales insert'
);
select is(
  array[:'not_signed_in_ordinary_readers', :'not_signed_in_alpha_readers', :'not_signed_in_beta_readers'],
  array['{ordinary}', '{alpha}', '{beta}'],
  'without the sign-in, the readers are the same'
);

select pg_temp.sign_up_users(false, array[
  'bootstrap', 'ordinary', 'alpha', 'beta', 'joins-alpha', 'leaves-alpha', 'gone-alpha', 'later-alpha'
]) \g /dev/null
select id as ordinary_id from public.sales where email = 'ordinary@example.invalid' \gset
select id as alpha_id from public.sales where email = 'alpha@example.invalid' \gset
select id as beta_id from public.sales where email = 'beta@example.invalid' \gset
select id as gone_alpha_id from public.sales where email = 'gone-alpha@example.invalid' \gset
select id as later_alpha_id from public.sales where email = 'later-alpha@example.invalid' \gset

update public.sales set id = -28 where id = :beta_id;
update public.sales set fixture_run_id = 'run-beta' where id = -28;
update public.sales set id = -18, fixture_run_id = 'run-alpha' where id = :alpha_id;
update public.sales set id = -8 where id = :ordinary_id;
update public.sales set fixture_run_id = 'run-alpha'
where email in ('leaves-alpha@example.invalid', 'gone-alpha@example.invalid');

select pg_temp.write_as('ordinary', pg_temp.add_and_delete_tag(601)),
  pg_temp.write_as('alpha', $$insert into public.tags (id, name, color) values (601, 'Reused', '#000')$$),
  pg_temp.write_as('alpha', pg_temp.add_and_delete_tag(602)),
  pg_temp.write_as('ordinary', $$insert into public.tags (id, name, color) values (602, 'Reused', '#000')$$) \g /dev/null

select pg_temp.write_as('ordinary', $$insert into public.tags (id, name, color) values (603, 'Gone', '#000')$$),
  pg_temp.write_as('joins-alpha', 'delete from public.tags where id = 603') \g /dev/null
update public.sales set fixture_run_id = 'run-alpha' where email = 'joins-alpha@example.invalid';
select pg_temp.write_as('joins-alpha', pg_temp.add_and_delete_tag(604)) \g /dev/null

select pg_temp.write_as('leaves-alpha', $$insert into public.tags (id, name, color) values (605, 'Kept', '#000')$$),
  pg_temp.write_as('leaves-alpha', pg_temp.add_and_delete_tag(606)) \g /dev/null
update public.sales set fixture_run_id = 'run-beta' where email = 'leaves-alpha@example.invalid';

select pg_temp.write_as('gone-alpha', $$insert into public.tags (id, name, color) values (607, 'Kept', '#000')$$),
  pg_temp.write_as('gone-alpha', pg_temp.add_and_delete_tag(608)) \g /dev/null
delete from public.sales where id = :gone_alpha_id;

select pg_temp.write_as('service_role',
    $$insert into public.tags (id, name, color, fixture_run_id) values (609, 'Gone', '#000', 'run-alpha')$$),
  pg_temp.write_as('alpha', $$update public.tags set color = '#111' where id = 609$$),
  pg_temp.write_as('service_role', 'delete from public.tags where id = 609'),
  pg_temp.write_as('service_role', $$
    insert into public.tags (id, name, color, fixture_run_id) values (610, 'Gone', '#000', 'run-alpha');
    delete from public.tags where id = 610;
  $$) \g /dev/null

select pg_temp.undo_audit_scope_migrations() \g /dev/null
\if :is_cli_database
select pg_temp.replay_recorded_migration(version)
from unnest(array['20261227190200', '20261228050000', '20261228155000']) as version;
\else
\ir ../migrations/20261227190200_crm_audit_row_history.sql
\ir ../migrations/20261228050000_crm_audit_history_backfill.sql
\ir ../migrations/20261228155000_crm_audit_fixture_scope.sql
\endif

select is(
  pg_temp.operations_read_by(reader, entity_type, entity_id), expected,
  format('%s reads %s of %s', reader, expected, label)
)
from (values
  ('a production tag deleted before a fixture tag reused its id',
   'tags', 601::bigint, '{insert,delete}'::text[], '{insert}'::text[], '{}'::text[]),
  ('a fixture tag deleted before a production tag reused its id',
   'tags', 602, '{insert}', '{insert,delete}', '{}'),
  ('a production tag deleted by a member who later joined a run',
   'tags', 603, '{insert,delete}', '{}', '{}'),
  ('a fixture tag deleted by a member after joining the run',
   'tags', 604, '{}', '{insert,delete}', '{}'),
  ('a fixture tag deleted by a member who later moved to another run',
   'tags', 606, '{}', '{insert,delete}', '{}'),
  ('a fixture tag deleted by a user whose sales row is gone',
   'tags', 608, '{}', '{insert,delete}', '{}'),
  ('the deleted sales row of a fixture user',
   'sales', :gone_alpha_id, '{}', '{insert,update,delete}', '{}'),
  ('a fixture tag created and deleted by service_role but updated by a run member',
   'tags', 609, '{}', '{insert,update,delete}', '{}'),
  ('a tag written only by service_role, so nothing records its run',
   'tags', 610, '{insert,delete}', '{}', '{}'),
  ('the original insert of a sales row whose id changed before its run',
   'sales', :beta_id, '{}', '{}', '{insert}'),
  ('the later events of that sales row',
   'sales', -28, '{}', '{}', '{update,update}')
) as events(label, entity_type, entity_id, ordinary, alpha, beta)
cross join lateral (values ('ordinary', ordinary), ('alpha', alpha), ('beta', beta)) as reads(reader, expected);

update public.sales set id = -90 where id = :later_alpha_id;
update public.sales set id = -91 where id = -90;
update public.sales set fixture_run_id = 'run-alpha' where id = -91;
select is(
  pg_temp.operations_read_by(reader, 'sales', :later_alpha_id)
    || pg_temp.operations_read_by(reader, 'sales', -90)
    || pg_temp.operations_read_by(reader, 'sales', -91),
  expected,
  format('after the migration, %s reads %s of a sales row whose id changed before its run', reader, expected)
)
from (values
  ('ordinary', '{}'::text[]), ('alpha', '{insert,update,update,update}'), ('beta', '{}')
) as reads(reader, expected);

select is(
  reads -> history, to_jsonb(expected),
  format('when members sign up %s audit capture, ordinary, alpha and beta read %s of %s', timing, expected, label)
)
from (values
  ('after', :'logged_member_reads'::jsonb), ('before', :'unlogged_member_reads'::jsonb)
) as paths(timing, reads)
cross join lateral (values
  ('tags 701', 'a tag a run member added and service_role deleted', array['{}', '{insert,delete}', '{}']),
  ('sales -48', 'a deleted run member''s sales id that a production row reused',
    array['{insert}', case timing when 'after' then '{update,update,delete}' else '{update,delete}' end, '{}']),
  ('tags 703', 'a production tag deleted by the user of the reused id', array['{insert,delete}', '{}', '{}']),
  ('sales -59', 'a run member''s sales row that moved and was then deleted', array['{}', '{update,delete}', '{}']),
  ('tags 705', 'a production tag deleted by a member who later joined the run', array['{insert,delete}', '{}', '{}']),
  ('tags 707', 'a tag deleted by a member who later moved to another run', array['{}', '{insert,delete}', '{}']),
  ('sales -78', 'the sales row of that member',
    array['{}', '{}', case timing when 'after' then '{update,update}' else '{update}' end]),
  ('sales -88', 'a renamed and deleted run member''s sales id that a production row reused',
    array['{insert}', case timing when 'after' then '{update,update,delete}' else '{update,delete}' end, '{}']),
  ('sales -98', 'a sales id that a run member moved from and a production row for the same user reused',
    array['{insert}', case timing when 'after' then '{update}' else '{}' end, '{}']),
  ('sales -99', 'the sales id that run member moved to and was deleted from', array['{}', '{update,delete}', '{}'])
) as histories(history, label, expected);

select is(:'interleaved_ordinary_reads'::text[], '{}',
  'when two run members move and are deleted together, ordinary reads neither move nor delete');
select is(:'interleaved_alpha_reads'::text[], '{update,delete,update,delete}',
  'when two run members move and are deleted together, their run reads both histories');

select ok(not 'delete' = any(:'rejoined_alpha_reads'::text[]),
  'when a deleted production member is recreated in a run, that run does not read the member''s earlier events');

select is(reads::text[], expected, format('ordinary, alpha and beta read %s of %s', expected, label))
from (values
  ('a production tag whose writer joined a run after an unlinked move',
    :'joined_run_reads', array['{insert,delete}', '{}', '{}']),
  ('a production tag whose writer joined a run in a gap between linked moves',
    :'joined_run_in_gap_reads', array['{insert,delete}', '{}', '{}']),
  ('a run member''s tag whose writer changed run after an unlinked move, but kept a tag from the first run',
    :'changed_run_kept_tag_reads', array['{}', '{insert,delete}', '{}']),
  ('a production tag whose writer was deleted and recreated in a run between unlinked moves',
    :'recreated_in_run_reads', array['{insert,delete}', '{}', '{}']),
  ('a run member''s tag whose writer stayed at one sales id during those changes',
    :'stayed_in_run_reads', array['{}', '{insert,delete}', '{}']),
  ('the only move that fits a run member',
    :'only_fitting_move_reads', array['{}', '{update,delete}', '{}']),
  ('a production member''s move that outlasts that run member''s next insert',
    :'outlasting_move_reads', array['{update,delete}', '{}', '{}']),
  ('a production member''s move when a run member''s own move also fits',
    :'other_user_move_reads', array['{update,delete}', '{}', '{}'])
) as histories(label, reads, expected);
select is((:'changed_run_reads'::text[])[3], '{}',
  'a run does not read a tag that a member deleted in another run before an unlinked move');

select * from finish();

rollback;

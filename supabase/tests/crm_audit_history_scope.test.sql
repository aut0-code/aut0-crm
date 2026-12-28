begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(22);

create function pg_temp.sign_up_users(p_is_dated boolean)
returns void
language plpgsql
as $$
declare
  v_name text;
  v_position int;
  v_user_id uuid;
begin
  for v_name, v_position in
    select * from unnest(array['bootstrap', 'ordinary', 'alpha', 'beta', 'disabled-alpha']) with ordinality
  loop
    v_user_id := format('00000000-0000-4000-8000-00000000000%s', case when p_is_dated then 9 - v_position else v_position end);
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
create function pg_temp.replay_recorded_migration()
returns void
language plpgsql
as $$
declare
  v_statement text;
begin
  for v_statement in
    select unnest(statements) from supabase_migrations.schema_migrations where version = '20261228050000'
  loop
    execute v_statement;
  end loop;
end;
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

select * from finish();

rollback;

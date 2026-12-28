begin;

create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
set local search_path = public, extensions;

select plan(5);

-- Two sessions can only race over committed rows, so these are removed before and after each race.
create function pg_temp.remove_race_rows()
returns void
language plpgsql
as $$
begin
  perform dblink_exec('other', $sql$
    delete from public.crm_audit_events where entity_type = 'sales' and history_id in (
      select e.history_id from public.crm_audit_events e
      where e.entity_type = 'sales'
        and (e.entity_id in (-93, -94) or e.entity_id in (
          select id from public.sales where user_id in (
            '00000000-0000-4000-8000-000000000093', '00000000-0000-4000-8000-000000000094'
          )
        ))
    );
    alter table public.sales disable trigger crm_audit_sales;
    delete from public.sales where user_id in (
      '00000000-0000-4000-8000-000000000093', '00000000-0000-4000-8000-000000000094'
    );
    alter table public.sales enable trigger crm_audit_sales;
    delete from auth.users where id in (
      '00000000-0000-4000-8000-000000000093', '00000000-0000-4000-8000-000000000094'
    );
    delete from public.fixture_runs where run_id = 'run-race';
  $sql$);
end;
$$;

create function pg_temp.wait_until_blocked(p_pid integer)
returns void
language plpgsql
as $$
begin
  for attempt in 1..200 loop
    if cardinality(pg_blocking_pids(p_pid)) > 0 then
      return;
    end if;
    perform pg_sleep(0.05);
  end loop;
  raise exception 'the insert never waited for the other session';
end;
$$;

-- "other" moves a sales row to the unused id -93 while "writer" has its insert at that id skipped.
create function pg_temp.race_for_sales_id(p_skipped_insert text, p_later_writes text, p_is_insert_first boolean)
returns table (events text[], histories bigint, runs text[])
language plpgsql
as $$
declare
  v_id_change constant text :=
    $sql$update public.sales set id = -93 where user_id = '00000000-0000-4000-8000-000000000093'$sql$;
  v_writer_pid integer;
  v_original_id bigint;
begin
  perform pg_temp.remove_race_rows();
  perform dblink_exec('other', $sql$
    insert into public.fixture_runs (run_id) values ('run-race');
    insert into auth.users (id, email, is_sso_user) values
      ('00000000-0000-4000-8000-000000000093', 'race-93@example.test', true),
      ('00000000-0000-4000-8000-000000000094', 'race-94@example.test', true);
  $sql$);
  select id into v_original_id from public.sales where user_id = '00000000-0000-4000-8000-000000000093';
  select pid into v_writer_pid from dblink('writer', 'select pg_backend_pid()') as writer(pid integer);

  perform dblink_exec('writer', 'begin');
  if p_is_insert_first then
    perform dblink_exec('writer', p_skipped_insert);
    perform dblink_exec('other', v_id_change);
  else
    perform dblink_exec('other', 'begin');
    perform dblink_exec('other', v_id_change);
    perform dblink_send_query('writer', p_skipped_insert);
    perform pg_temp.wait_until_blocked(v_writer_pid);
    perform dblink_exec('other', 'commit');
    perform * from dblink_get_result('writer') as skipped(status text);
    perform * from dblink_get_result('writer') as skipped(status text);
  end if;
  if p_later_writes is not null then
    perform dblink_exec('writer', p_later_writes);
  end if;
  perform dblink_exec('writer', 'commit');

  return query
    select array_agg(e.operation || e.changed_fields::text order by e.operation, e.changed_fields),
      count(distinct e.history_id),
      array_agg(distinct e.fixture_run_id)
    from public.crm_audit_events e
    where e.entity_type = 'sales' and e.entity_id in (v_original_id, -93, -94);

  perform pg_temp.remove_race_rows();
end;
$$;

-- dblink refuses a server that asks for no password, unless the caller is a superuser.
select dblink_connect(
  session_name,
  format(
    'host=%s port=%s dbname=%s user=%s password=postgres',
    coalesce(host(inet_server_addr()), '127.0.0.1'), current_setting('port'), current_database(), current_user
  )
)
from unnest(array['other', 'writer']) as session_name;

select results_eq(
  format('select * from pg_temp.race_for_sales_id(%L, %L, %L)', skipped_insert, later_writes, is_insert_first),
  format('values (%L::text[], 1::bigint, %L::text[])', events, '{run-race}'),
  format('an insert that loses a race for its id leaves the existing row in one history and run: %s', sequence)
)
from (values
  (
    'do nothing, then a run assignment',
    $$
      insert into public.sales (id, user_id, email, administrator)
      values (-93, '00000000-0000-4000-8000-000000000093', 'race-93@example.test', false)
      on conflict (id) do nothing
    $$,
    $$ update public.sales set fixture_run_id = 'run-race' where id = -93 $$,
    false,
    array['insert{}', 'update{fixture_run_id}', 'update{id}']
  ),
  (
    'do update assigns the run',
    $$
      insert into public.sales (id, user_id, email, administrator, fixture_run_id)
      values (-93, '00000000-0000-4000-8000-000000000093', 'race-93@example.test', false, 'run-race')
      on conflict (id) do update set fixture_run_id = excluded.fixture_run_id
    $$,
    null,
    false,
    array['insert{}', 'update{fixture_run_id}', 'update{id}']
  ),
  (
    'do update with a profile sync in the same statement',
    $$
      with synced as (
        update auth.users set raw_user_meta_data = '{"first_name":"New"}'
        where id = '00000000-0000-4000-8000-000000000093' returning id, email
      )
      insert into public.sales (id, user_id, email, administrator, fixture_run_id)
      select -93, id, email, false, 'run-race' from synced
      on conflict (id) do update set fixture_run_id = excluded.fixture_run_id
    $$,
    null,
    false,
    array['insert{}', 'update{first_name}', 'update{fixture_run_id}', 'update{id}']
  ),
  (
    'do nothing, then another id change',
    $$
      insert into public.sales (id, user_id, email, administrator)
      values (-93, '00000000-0000-4000-8000-000000000093', 'race-93@example.test', false)
      on conflict (id) do nothing
    $$,
    $$
      update public.sales set id = -94 where id = -93;
      update public.sales set fixture_run_id = 'run-race' where id = -94
    $$,
    false,
    array['insert{}', 'update{fixture_run_id}', 'update{id}', 'update{id}']
  ),
  (
    'skipped on another column before the id is taken',
    $$
      insert into public.sales (id, user_id, email, administrator)
      values (-93, '00000000-0000-4000-8000-000000000094', 'race-94@example.test', false)
      on conflict (user_id) do nothing
    $$,
    $$ update public.sales set fixture_run_id = 'run-race' where id = -93 $$,
    true,
    array['insert{}', 'update{fixture_run_id}', 'update{id}']
  )
) as races(sequence, skipped_insert, later_writes, is_insert_first, events);

select dblink_disconnect(session_name) from unnest(array['other', 'writer']) as session_name;

select * from finish();

rollback;

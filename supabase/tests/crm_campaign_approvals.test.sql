begin;

create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
set local search_path = public, extensions;

select no_plan();

-- Only this schema's own hints are reported, because the platform adds others to a missing grant.
create function pg_temp.outcome(p_sql text)
returns text
language plpgsql
as $$
declare
  v_hint text;
  v_detail text;
begin
  execute p_sql;
  return 'accepted';
exception when others then
  get stacked diagnostics v_hint = pg_exception_hint, v_detail = pg_exception_detail;
  return concat_ws('|', sqlstate, substring(v_hint from '^crm_.*'), nullif(v_detail, ''));
end;
$$;

create temporary table race_people (name text primary key, user_id uuid, app_metadata jsonb);
insert into race_people values
  ('author', '00000000-0000-4000-8000-000000003501', '{}'),
  ('approver', '00000000-0000-4000-8000-000000003502', '{"crm_role": "approver"}'),
  ('second approver', '00000000-0000-4000-8000-000000003503', '{"crm_role": "approver"}');

create function pg_temp.remove_race_rows()
returns void
language plpgsql
as $$
begin
  perform dblink_exec('other', format($sql$
    create temporary table race_users on commit drop as select unnest(%L::uuid[]) as user_id;
    create temporary table race_sales on commit drop as
    select id from public.sales where user_id in (select user_id from race_users);
    create temporary table race_campaigns on commit drop as
    select id from public.crm_campaigns where owner_sales_id in (select id from race_sales);

    alter table public.crm_campaign_decisions disable trigger user;
    alter table public.crm_campaign_preparers disable trigger user;
    delete from public.crm_campaign_decisions where campaign_id in (select id from race_campaigns);
    delete from public.crm_campaign_preparers where campaign_id in (select id from race_campaigns);
    alter table public.crm_campaign_decisions enable trigger user;
    alter table public.crm_campaign_preparers enable trigger user;
    delete from public.crm_campaigns where id in (select id from race_campaigns);

    delete from public.contacts where id = -96;
    delete from public.crm_google_accounts where owner_sales_id in (select id from race_sales);
    alter table public.sales disable trigger crm_audit_sales;
    delete from public.sales where id in (select id from race_sales);
    alter table public.sales enable trigger crm_audit_sales;
    delete from auth.users where id in (select user_id from race_users);
    delete from public.crm_audit_events
    where (entity_type = 'contacts' and entity_id = -96)
      or (entity_type = 'sales' and entity_id in (select id from race_sales));
  $sql$, (select array_agg(user_id) from race_people)));
end;
$$;

create function pg_temp.abandon_race()
returns void
language plpgsql
as $$
begin
  perform dblink_disconnect(name) from race_people;
  perform pg_temp.remove_race_rows();
end;
$$;

create function pg_temp.submit_race_campaign(p_name text)
returns public.crm_campaigns
language plpgsql
as $$
declare
  v_campaign_id bigint;
  v_person_id bigint;
  v_step_id bigint;
begin
  select id into v_campaign_id from dblink('author', format('select public.save_campaign(%L)', jsonb_build_object(
    'name', p_name, 'audience_filter', '{}'::jsonb, 'start_date', '2027-02-01', 'daily_new_people', 20,
    'sending_start_hour', 9, 'sending_end_hour', 17, 'time_zone', 'America/New_York',
    'sending_account_ids', jsonb_build_array(encode(sha256('race@example.invalid'), 'hex')),
    'postal_address', '1 Synthetic Way', 'unsubscribe_line', 'Reply stop and we will not write again'
  ))) as saved(id bigint);
  select (built -> 'included' -> 0 ->> 'person_id')::bigint into v_person_id
  from dblink('author', format('select public.build_campaign_people(%s, %L)', v_campaign_id, '{-96}'))
    as result(built jsonb);
  select (steps -> 0 ->> 'step_id')::bigint into v_step_id
  from dblink('author', format(
    'select public.set_campaign_steps(%s, %L)', v_campaign_id, '[{"day_offset": 0, "purpose": "Introduce the service"}]'
  )) as result(steps jsonb);
  perform * from dblink('author', format(
    'select public.set_campaign_messages(%s, %L)::text', v_campaign_id, jsonb_build_array(jsonb_build_object(
      'person_id', v_person_id, 'step_id', v_step_id, 'subject', 'Hello', 'body', 'Would a short call help?'
    ))
  )) as done(result text);
  perform * from dblink('author', format('select public.submit_campaign(%s)::text', v_campaign_id)) as done(result text);
  return (select campaign from public.crm_campaigns as campaign where id = v_campaign_id);
end;
$$;

create function pg_temp.commit_race_fixtures()
returns void
language plpgsql
as $$
begin
  perform pg_temp.remove_race_rows();
  perform dblink_exec('other', format(
    'insert into auth.users (id, email, is_sso_user, raw_app_meta_data) values (%L, %L, true, %L)',
    user_id, format('race%s@example.invalid', right(user_id::text, 4)), app_metadata
  )) from race_people;
  perform dblink_exec('other', format($sql$
    insert into public.contacts (id, first_name, avatar, email_jsonb)
    values (-96, 'Race', '{}', '[{"email": "provider@example.invalid", "type": "Work"}]');
    insert into public.crm_google_accounts
      (account_id, account_email, owner_sales_id, capabilities, status, connected_at)
    select encode(sha256('race@example.invalid'), 'hex'), 'race@example.invalid', id,
      '{https://www.googleapis.com/auth/gmail.send}', 'connected', now()
    from public.sales where user_id = %L;
  $sql$, (select user_id from race_people where name = 'author')));
end;
$$;

create function pg_temp.approve_sql(p_campaign public.crm_campaigns)
returns text
language sql
as $$
  select format(
    'select to_jsonb(decided) from public.decide_campaign(%s, %s, %L, %L, %L) as decided',
    p_campaign.id, p_campaign.approval_round, p_campaign.content_hash, 'approved', 'Checked the messages'
  );
$$;

create function pg_temp.wait_until_blocked(p_session text, p_blocking_session text)
returns void
language plpgsql
as $$
declare
  v_pid constant integer := (select pid from dblink_pids where session_name = p_session);
  v_blocking_pid constant integer := (select pid from dblink_pids where session_name = p_blocking_session);
begin
  for attempt in 1..200 loop
    if v_blocking_pid = any(pg_blocking_pids(v_pid)) then
      return;
    end if;
    perform pg_sleep(0.05);
  end loop;
  raise exception 'the % never waited for the %', p_session, p_blocking_session;
end;
$$;

create function pg_temp.race_to_approve(
  p_first text,
  p_second text,
  p_first_ending text,
  p_second_campaign text default 'Race'
)
returns table (second_outcome text, decisions text[])
language plpgsql
as $$
declare
  v_campaign public.crm_campaigns;
  v_second_campaign public.crm_campaigns;
begin
  perform pg_temp.commit_race_fixtures();
  v_campaign := pg_temp.submit_race_campaign('Race');
  v_second_campaign := case p_second_campaign
    when 'Race' then v_campaign
    else pg_temp.submit_race_campaign(p_second_campaign)
  end;

  perform dblink_exec(p_first, 'begin');
  perform dblink_exec(p_second, 'begin');
  perform * from dblink(p_first, case p_first
    when 'author' then format(
      'select to_jsonb(public.save_campaign(%L))', jsonb_build_object('id', v_campaign.id, 'daily_new_people', 21)
    )
    else pg_temp.approve_sql(v_campaign)
  end) as written(result jsonb);
  perform dblink_send_query(p_second, pg_temp.approve_sql(v_second_campaign));
  perform pg_temp.wait_until_blocked(p_second, p_first);
  perform dblink_exec(p_first, p_first_ending);

  second_outcome := pg_temp.outcome(format('select * from dblink_get_result(%L) as decided(result jsonb)', p_second));
  perform * from dblink_get_result(p_second) as drained(result jsonb);
  perform dblink_exec(p_second, 'commit');

  decisions := array(
    select concat_ws('|', campaign.name, campaign.status, race_people.name, decision.decision)
    from public.crm_campaign_decisions as decision
    join public.crm_campaigns as campaign on campaign.id = decision.campaign_id
    join race_people on race_people.user_id = decision.decider_user_id
    where decision.campaign_id in (v_campaign.id, v_second_campaign.id)
    order by decision.id
  );
  perform pg_temp.remove_race_rows();
  return next;
exception when others then
  perform pg_temp.abandon_race();
  raise;
end;
$$;

create function pg_temp.retry_committed_approval()
returns table (stored_before jsonb, retried jsonb, stored_after jsonb)
language plpgsql
as $$
declare
  v_campaign public.crm_campaigns;
  v_read_stored text;
begin
  perform pg_temp.commit_race_fixtures();
  v_campaign := pg_temp.submit_race_campaign('Race');
  v_read_stored := format(
    'select jsonb_agg(to_jsonb(stored)) from public.crm_campaign_decisions as stored where campaign_id = %s',
    v_campaign.id
  );
  perform * from dblink('approver', pg_temp.approve_sql(v_campaign)) as decided(result jsonb);
  select result into stored_before from dblink('other', v_read_stored) as stored(result jsonb);
  select result into retried from dblink('approver', pg_temp.approve_sql(v_campaign)) as decided(result jsonb);
  select result into stored_after from dblink('other', v_read_stored) as stored(result jsonb);
  perform pg_temp.remove_race_rows();
  return next;
exception when others then
  perform pg_temp.abandon_race();
  raise;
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
from (select 'other' as session_name union all select name from race_people) as sessions;
create temporary table dblink_pids as
select name as session_name, pid from race_people, dblink(name, 'select pg_backend_pid()') as session(pid integer);
select dblink_exec(name, format(
  'set request.jwt.claims = %L; set role authenticated',
  jsonb_build_object('sub', user_id, 'role', 'authenticated', 'app_metadata', app_metadata)
))
from race_people;

select results_eq(
  format('select * from pg_temp.race_to_approve(%L, %L, %L, %L)', first_person, second_person, ending, second_campaign),
  format('values (%L::text, %L::text[])', second_outcome, decisions),
  name
)
from (values
  (
    'an approval that waited for a committed approval is refused, so the round keeps one decision',
    'approver', 'second approver', 'commit', 'Race',
    '23505|crm_campaign_decision_conflict', '{Race|approved|approver|approved}'::text[]
  ),
  (
    'an approval that waited for a rolled back approval becomes the one decision',
    'approver', 'second approver', 'rollback', 'Race', 'accepted', '{Race|approved|second approver|approved}'
  ),
  (
    'an approval that waited for a committed edit is refused as stale and leaves no decision',
    'author', 'approver', 'commit', 'Race', '40001|crm_campaign_stale', '{}'
  ),
  (
    'an approval that waited for a rolled back edit is accepted',
    'author', 'approver', 'rollback', 'Race', 'accepted', '{Race|approved|approver|approved}'
  ),
  (
    'an approval that waited for the approval of another campaign with the same contact is refused',
    'approver', 'second approver', 'commit', 'Other',
    '22023|crm_campaign_people_excluded|{"in_running_campaign": 1}', '{Race|approved|approver|approved}'
  )
) as races(name, first_person, second_person, ending, second_campaign, second_outcome, decisions);

create temporary table committed_retry as select * from pg_temp.retry_committed_approval();
select results_eq(
  'select jsonb_array_length(stored_after), retried, stored_after from committed_retry',
  'select 1, stored_before -> 0, stored_before from committed_retry',
  'a committed retry returns the one stored decision and changes nothing in it'
);

select dblink_disconnect(session_name)
from (select 'other' as session_name union all select name from race_people) as sessions;

select * from finish();
rollback;

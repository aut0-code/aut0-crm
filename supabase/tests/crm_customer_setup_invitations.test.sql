begin;

create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
set local search_path = public, extensions;

\ir fixtures/aut0_app_v1.psql

select plan(112);

create function pg_temp.attempt(p_role text, p_sql text, p_user_id uuid default null, p_app_metadata jsonb default '{}')
returns text
language plpgsql
as $$
declare
  v_result text;
  v_hint text;
begin
  perform set_config('request.jwt.claims', jsonb_build_object(
    'role', p_role, 'sub', p_user_id, 'app_metadata', p_app_metadata
  )::text, true);
  execute format('set local role %I', p_role);
  execute p_sql into v_result;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return coalesce(v_result, 'null');
exception when others then
  get stacked diagnostics v_hint = pg_exception_hint;
  return concat_ws(' ', sqlstate, nullif(v_hint, ''));
end;
$$;

create function pg_temp.remove_race_rows()
returns void
language sql
as $$
  select dblink_exec('mover', $sql$
    create temporary table race_sales on commit drop as
    select id from public.sales where user_id = '00000000-0000-4000-8000-000000059399';
    delete from public.crm_customer_setup_requests where setup_id = -9460;
    delete from crm_private.aut0_app_simulator where fixture_run_id = 'synthetic-retry-race';
    delete from public.crm_request_keys where principal_id = 'user:00000000-0000-4000-8000-000000059399';
    delete from public.crm_customer_setups where id = -9460;
    delete from public.crm_customers where id in (-9460, -9461);
    delete from public.deals where id = -9460;
    delete from public.contacts where id = -9460;
    delete from public.companies where id in (-9460, -9461);
    alter table public.sales disable trigger crm_audit_sales;
    delete from public.sales where id in (select id from race_sales);
    alter table public.sales enable trigger crm_audit_sales;
    delete from auth.users where id = '00000000-0000-4000-8000-000000059399';
    delete from public.crm_audit_events
    where (entity_type in ('companies', 'contacts', 'deals') and entity_id in (-9460, -9461))
      or (entity_type = 'sales' and entity_id in (select id from race_sales));
    delete from public.fixture_runs where run_id = 'synthetic-retry-race';
  $sql$);
$$;

-- "mover" moves the deal from customer -9460 to -9461 while "retrier" waits. One person's invitation failed for both.
create function pg_temp.race_to_retry(p_held_lock text, p_ending text, p_response jsonb)
returns text
language plpgsql
as $$
declare
  v_result text;
  v_hint text;
begin
  perform pg_temp.remove_race_rows();
  perform dblink_exec('mover', $sql$
    insert into public.fixture_runs (run_id) values ('synthetic-retry-race');
    insert into auth.users (id, email, is_sso_user, raw_app_meta_data)
    values ('00000000-0000-4000-8000-000000059399', 'retry-race@example.invalid', true, '{"crm_role": "approver"}');
    update public.sales set disabled = false, fixture_run_id = 'synthetic-retry-race'
    where user_id = '00000000-0000-4000-8000-000000059399';
    insert into public.companies (id, name, logo, fixture_run_id)
    select id, 'Synthetic Race Practice ' || id, '{}', 'synthetic-retry-race' from unnest(array[-9460, -9461]) as id;
    insert into public.contacts (id, first_name, last_name, avatar, company_id, fixture_run_id)
    values (-9460, 'Synthetic', 'Person', '{}', -9460, 'synthetic-retry-race');
    insert into public.crm_customers (id, company_id, name, app_org_id, app_linked_at, fixture_run_id)
    overriding system value
    select id, id, 'Synthetic Race Practice ' || id, 'org-synthetic-race' || id, now(), 'synthetic-retry-race'
    from unnest(array[-9460, -9461]) as id;
    insert into public.deals (id, name, company_id, stage, contact_ids, fixture_run_id)
    values (-9460, 'Synthetic Race Deal', -9460, 'in-discussion', '{-9460}', 'synthetic-retry-race');
    insert into public.crm_customer_setups (id, deal_id, company_id, customer_id, status, fixture_run_id)
    overriding system value values (-9460, -9460, -9460, -9460, 'open', 'synthetic-retry-race');
    update public.deals set stage = 'won', signed_on = current_date, signature_evidence = 'Synthetic signed agreement'
    where id = -9460;
    insert into public.crm_customer_setup_requests
      (setup_id, customer_id, kind, contact_id, attempt, state, failure_code, settled_at, fixture_run_id)
    values
      (-9460, -9461, 'invite', -9460, 1, 'failed', 'recipient_unavailable', now(), 'synthetic-retry-race'),
      (-9460, -9460, 'invite', -9460, 2, 'failed', 'recipient_unavailable', now(), 'synthetic-retry-race');
  $sql$);
  perform dblink_exec('mover', format(
    'insert into crm_private.aut0_app_simulator (fixture_run_id, operation, mode, response)
     values (''synthetic-retry-race'', ''invite'', ''immediate'', %L)', p_response
  ));

  perform dblink_exec('mover', 'begin; update public.deals set company_id = -9461 where id = -9460');
  if p_held_lock = 'request key' then
    perform * from dblink('mover', $sql$
      select pg_advisory_xact_lock(hashtextextended(jsonb_build_array(
        'crm_request_key', 'user:00000000-0000-4000-8000-000000059399', 'retry_customer_setup_invitation', 'race'
      )::text, 0))::text
    $sql$) as held(result text);
  end if;
  perform dblink_send_query('retrier', $sql$
    select state || ' #' || attempt from public.retry_customer_setup_invitation('race', -9460, -9460)
  $sql$);
  for attempt in 1..200 loop
    exit when (select pid from race_pids where name = 'mover')
      = any(pg_blocking_pids((select pid from race_pids where name = 'retrier')));
    if attempt = 200 then
      raise exception 'the retry never waited for the move';
    end if;
    perform pg_sleep(0.05);
  end loop;
  perform dblink_exec('mover', p_ending);
  begin
    select result into v_result from dblink_get_result('retrier') as retried(result text);
  exception when others then
    get stacked diagnostics v_hint = pg_exception_hint;
    v_result := concat_ws(' ', sqlstate, nullif(v_hint, ''));
  end;
  perform * from dblink_get_result('retrier') as drained(result text);

  select v_result || ': ' || string_agg(
    concat_ws(' ', request.customer_id, '#' || request.attempt, request.state, coalesce(script.calls, 0) || ' sent'), ', '
    order by request.attempt
  ) into v_result
  from public.crm_customer_setup_requests as request
  left join crm_private.aut0_app_simulator as script using (request_id)
  where request.setup_id = -9460;
  perform pg_temp.remove_race_rows();
  return v_result;
exception when others then
  perform dblink_disconnect('retrier');
  perform dblink_exec('mover', 'rollback');
  perform pg_temp.remove_race_rows();
  raise;
end;
$$;

-- dblink refuses a server that asks for no password, unless the caller is a superuser.
select dblink_connect(name, format(
  'host=%s port=%s dbname=%s user=%s password=postgres',
  coalesce(host(inet_server_addr()), '127.0.0.1'), current_setting('port'), current_database(), current_user
))
from unnest(array['mover', 'retrier']) as name;
create temporary table race_pids as
select name, pid
from unnest(array['mover', 'retrier']) as name, dblink(name, 'select pg_backend_pid()') as session(pid integer);
select dblink_exec('retrier', $$
  set request.jwt.claims = '{"role": "authenticated", "sub": "00000000-0000-4000-8000-000000059399"}';
  set role authenticated
$$);

-- The cleanup needs table locks that this transaction would block after its own first write, so
-- every race runs before the fixtures below.
select is(pg_temp.race_to_retry(held_lock, ending, :'aut0_app_v1_invite_sent'), expected, label)
from (values
  (1, 'setup', 'commit',
    '22023 crm_customer_setup_conflict: -9461 #1 failed 0 sent, -9460 #2 failed 0 sent',
    'a retry that waited while the setup moved to another customer is refused'),
  (2, 'request key', 'commit',
    '22023 crm_customer_setup_conflict: -9461 #1 failed 0 sent, -9460 #2 failed 0 sent',
    'a retry whose key was held while the setup moved to another customer is refused'),
  (3, 'setup', 'rollback',
    'succeeded #3: -9461 #1 failed 0 sent, -9460 #2 failed 0 sent, -9460 #3 succeeded 1 sent',
    'a retry that waited for a rolled back move stays with its customer')
) as race(position, held_lock, ending, expected, label)
order by position;

select dblink_disconnect(name) from unnest(array['mover', 'retrier']) as name;

insert into public.fixture_runs (run_id) values ('synthetic-invitations'), ('synthetic-invitations-other');
create temporary table people (name text primary key, user_id uuid, account jsonb, claims jsonb, run_id text, disabled boolean);
insert into people
select name, ('00000000-0000-4000-8000-0000000593' || lpad(position::text, 2, '0'))::uuid, account, claims, run_id, disabled
from (values
  (1, 'approver', '{"crm_role": "approver"}'::jsonb, '{"crm_role": "approver"}'::jsonb, 'synthetic-invitations', false),
  (2, 'approver of another run', '{"crm_role": "approver"}', '{}', 'synthetic-invitations-other', false),
  (3, 'approver outside any run', '{"crm_role": "approver"}', '{}', null, false),
  (4, 'member', '{}', '{}', 'synthetic-invitations', false),
  (5, 'revoked approver', '{}', '{"crm_role": "approver"}', 'synthetic-invitations', false),
  (6, 'agent token', '{"crm_role": "approver"}', '{"actor_type": "agent"}', 'synthetic-invitations', false),
  (7, 'agent role token', '{"crm_role": "approver"}', '{"crm_role": "agent"}', 'synthetic-invitations', false),
  (8, 'agent account', '{"crm_role": "approver", "actor_type": "agent"}', '{}', 'synthetic-invitations', false),
  (9, 'agent role account', '{"crm_role": "agent"}', '{}', 'synthetic-invitations', false),
  (10, 'disabled approver', '{"crm_role": "approver"}', '{}', 'synthetic-invitations', true),
  (11, 'banned approver', '{"crm_role": "approver"}', '{}', 'synthetic-invitations', false),
  (12, 'deleted approver', '{"crm_role": "approver"}', '{}', 'synthetic-invitations', false),
  (13, 'uninvited user', '{}', '{"crm_role": "approver"}', null, false)
) as listed(position, name, account, claims, run_id, disabled);
insert into auth.users (id, email, is_sso_user, raw_app_meta_data)
select user_id, format('person%s@example.invalid', right(user_id::text, 4)), true, account
from people where name <> 'uninvited user' order by user_id;
update public.sales set fixture_run_id = people.run_id, disabled = people.disabled
from people where people.user_id = sales.user_id;
update auth.users set banned_until = 'infinity' where id = (select user_id from people where name = 'banned approver');
update auth.users set deleted_at = now() where id = (select user_id from people where name = 'deleted approver');

create temporary table setup_case (id bigint primary key, customer_id bigint, status text, is_linked boolean, draft jsonb, run_id text);
insert into setup_case
select id, customer_id, status, is_linked, draft, case when id <> -19 then 'synthetic-invitations' end
from (values
  (-11, -11, 'open', true, '{"selected_contact_ids": [-111, -113, -112, -111]}'::jsonb),
  (-12, -12, 'open', true, '{"selected_contact_ids": [-121, -122, -123]}'),
  (-13, -13, 'open', true, '{"selected_contact_ids": [-131, -111]}'),
  (-14, -14, 'open', true, '{}'),
  (-15, -15, 'open', true, '{"selected_contact_ids": [-151]}'),
  (-16, -16, 'open', false, '{"selected_contact_ids": [-161]}'),
  (-17, -17, 'needs_confirmation', true, '{"selected_contact_ids": [-171]}'),
  (-18, null, 'pending_review', false, '{"selected_contact_ids": [-181]}'),
  (-19, -19, 'open', true, '{"selected_contact_ids": [-191]}'),
  (-20, -20, 'open', true, '{"selected_contact_ids": ["-201"]}'),
  (-21, -21, 'open', true, '{"selected_contact_ids": [-211, -212, -213]}'),
  (-22, -22, 'open', true, '{"selected_contact_ids": [-221, -222, -223]}'),
  (-23, -23, 'open', true, '{"selected_contact_ids": [-231, -232, -233]}'),
  (-24, -24, 'open', true, '{"selected_contact_ids": [-241]}')
) as listed(id, customer_id, status, is_linked, draft);
insert into public.companies (id, name, logo, fixture_run_id)
select id, 'Synthetic Practice ' || id, '{}', run_id from setup_case;
insert into public.contacts (id, first_name, last_name, avatar, company_id, fixture_run_id)
select setup_case.id * 10 - position, 'Synthetic', 'Person', '{}', setup_case.id, run_id
from setup_case, generate_series(1, 4) as position;
insert into public.deals (id, name, company_id, stage, fixture_run_id)
select id, 'Synthetic Deal ' || id, id, 'initial', run_id from setup_case;
insert into public.crm_customers (id, company_id, name, app_org_id, app_linked_at, fixture_run_id) overriding system value
select id, id, 'Synthetic Practice ' || id, case when is_linked then 'org-synthetic' || id end,
  case when is_linked then now() end, run_id
from setup_case where customer_id is not null;
insert into public.crm_customer_setups (id, deal_id, company_id, customer_id, status, version, draft, fixture_run_id)
overriding system value
select id, id, id, customer_id, status, 2, draft, run_id from setup_case;
insert into public.contact_restrictions (contact_id, source, reason_code) values
  (-121, 'manual', 'requested'), (-124, 'manual', 'legal');
insert into crm_private.contact_merges (loser_id, winner_id) values (-122, -124);

create function pg_temp.script(p_mode text, p_response jsonb)
returns void
language sql
as $$
  insert into crm_private.aut0_app_simulator (fixture_run_id, operation, mode, response)
  values ('synthetic-invitations', 'invite', p_mode, p_response);
$$;

create function pg_temp.send(p_key text, p_setup_id bigint, p_version integer default 2, p_person text default 'approver')
returns text
language sql
as $$
  select pg_temp.attempt('authenticated', format(
    'select string_agg(concat_ws('' '', sent.contact_id, sent.state, ''#'' || sent.attempt, sent.failure_code,
       case when sent.replayed then ''replayed'' end), '', '')
     from public.send_customer_setup_invitations(%L, %L, %L) as sent', p_key, p_setup_id, p_version
  ), user_id, claims)
  from people where name = p_person;
$$;

create function pg_temp.retry(p_key text, p_setup_id bigint, p_contact_id bigint, p_person text default 'approver')
returns text
language sql
as $$
  select pg_temp.attempt('authenticated', format(
    'select string_agg(concat_ws('' '', retried.contact_id, retried.state, ''#'' || retried.attempt, retried.failure_code,
       case when retried.replayed then ''replayed'' end), '', '')
     from public.retry_customer_setup_invitation(%L, %L, %L) as retried', p_key, p_setup_id, p_contact_id
  ), user_id, claims)
  from people where name = p_person;
$$;

create function pg_temp.summary(p_setup_id bigint)
returns jsonb
language sql
as $$
  select pg_temp.attempt('authenticated', format(
    'select invitations from public.crm_customer_setups_summary where id = %L', p_setup_id
  ), user_id, claims)::jsonb
  from people where name = 'approver';
$$;

create function pg_temp.entry(p_contact_id bigint, p_state text, p_failure_code text default null, p_settled_at timestamptz default now())
returns jsonb
language sql
as $$
  select jsonb_build_object(
    'contact_id', p_contact_id, 'state', p_state, 'attempt', case when p_state <> 'not_sent' then 1 end,
    'failure_code', p_failure_code, 'settled_at', case when p_state not in ('not_sent', 'pending') then p_settled_at end
  );
$$;

create function pg_temp.calls(p_setup_id bigint)
returns text
language sql
as $$
  select string_agg(concat_ws(' ', request.contact_id, request.state, coalesce(script.calls, 0) || ' sent'), ', '
    order by request.contact_id, request.attempt)
  from public.crm_customer_setup_requests as request
  left join crm_private.aut0_app_simulator as script using (request_id)
  where request.setup_id = p_setup_id;
$$;

create function pg_temp.outbound()
returns jsonb
language sql
as $$
  select jsonb_build_array(
    (select count(*) from public.user_invitations),
    (select count(*) from public.crm_delivery_attempts),
    (select count(*) from net.http_request_queue)
  );
$$;

create temporary table setups_before as select * from public.crm_customer_setups;
create temporary table customers_before as select * from public.crm_customers;
create temporary table outbound_before as select pg_temp.outbound() as counts;

select is(
  pg_temp.summary(-11),
  jsonb_build_array(pg_temp.entry(-113, 'not_sent'), pg_temp.entry(-112, 'not_sent'), pg_temp.entry(-111, 'not_sent')),
  'each selected person is listed once as not sent'
);
select is(pg_temp.summary(-14), '[]', 'a setup without a selection lists nobody');

select pg_temp.script('immediate', :'aut0_app_v1_invite_sent');
select is(pg_temp.send('refused', setup_id, version, person), expected, label)
from (values
  (1, -13, 2, 'approver', '22023 crm_setup_invitation_not_candidate', 'a person of another practice is refused'),
  (2, -14, 2, 'approver', '22023 crm_setup_invitation_none_selected', 'an empty selection is refused'),
  (3, -15, 1, 'approver', '22023 crm_customer_setup_conflict', 'an older version is refused'),
  (4, -15, 0, 'approver', '22023', 'an impossible version is refused'),
  (5, null, 2, 'approver', '22023', 'a missing setup is refused'),
  (6, -16, 2, 'approver', '22023 crm_setup_invitation_not_linked', 'an unlinked customer is refused'),
  (7, -17, 2, 'approver', '22023 crm_customer_setup_not_ready', 'an unconfirmed customer is refused'),
  (8, -18, 2, 'approver', '22023 crm_customer_setup_not_ready', 'a setup in review is refused'),
  (9, -20, 2, 'approver', '22023 crm_customer_setup_draft', 'a malformed selection is refused'),
  (10, -15, 2, 'approver of another run', '22023 crm_customer_setup_not_found', 'a setup of another run is refused'),
  (11, -19, 2, 'approver outside any run', '22023 crm_customer_setup_transport_unavailable', 'a real setup has no transport'),
  (12, -15, 2, 'member', '42501 crm_setup_invitation_forbidden', 'a member who is not an approver is refused'),
  (13, -15, 2, 'revoked approver', '42501 crm_setup_invitation_forbidden', 'a revoked approver with an old token is refused'),
  (14, -15, 2, 'agent token', '42501 crm_setup_invitation_forbidden', 'an agent token is refused'),
  (15, -15, 2, 'agent role token', '42501 crm_setup_invitation_forbidden', 'an agent role token is refused'),
  (16, -15, 2, 'agent account', '42501 crm_setup_invitation_forbidden', 'an agent account is refused'),
  (17, -15, 2, 'agent role account', '42501 crm_setup_invitation_forbidden', 'an agent role account is refused'),
  (18, -15, 2, 'disabled approver', '42501 crm_setup_invitation_forbidden', 'a disabled approver is refused'),
  (19, -15, 2, 'banned approver', '42501 crm_setup_invitation_forbidden', 'a banned approver is refused'),
  (20, -15, 2, 'deleted approver', '42501 crm_setup_invitation_forbidden', 'a deleted approver is refused'),
  (21, -15, 2, 'uninvited user', '42501 crm_setup_invitation_forbidden', 'an uninvited user is refused')
) as refusal(position, setup_id, version, person, expected, label)
order by position;
select is(
  pg_temp.attempt(role, 'select state from public.send_customer_setup_invitations(''refused'', -15, 2)'), '42501',
  role || ' cannot send invitations'
)
from unnest(array['anon', 'service_role']) as role;
select is_empty(
  $$select role, helper.oid::regprocedure
    from pg_proc as helper, unnest(array['anon', 'authenticated', 'service_role']) as role
    where helper.pronamespace = 'crm_private'::regnamespace
      and helper.proname in (
        'is_customer_setup_approver', 'deliver_customer_setup_invitation', 'invite_customer_setup_contact'
      )
      and has_function_privilege(role, helper.oid, 'execute')$$,
  'no API role can call the private helpers'
);
select is_empty(
  $$select id from public.crm_customer_setup_requests where setup_id between -20 and -11
    union all select result_entity_id from public.crm_request_keys where request_key = 'refused'$$,
  'a refusal records no invitation and no key'
);
select is(
  (select calls from crm_private.aut0_app_simulator where fixture_run_id = 'synthetic-invitations'), 0,
  'a refusal calls nothing'
);

select pg_temp.script('immediate', :'aut0_app_v1_invite_failed');
select pg_temp.script('delayed', :'aut0_app_v1_invite_sent');
select is(
  pg_temp.send('send-1', -11), '-113 succeeded #1, -112 failed #1 recipient_unavailable, -111 pending #1',
  'each selected person gets one outcome'
);
select is(
  pg_temp.summary(-11),
  jsonb_build_array(
    pg_temp.entry(-113, 'succeeded'), pg_temp.entry(-112, 'failed', 'recipient_unavailable'), pg_temp.entry(-111, 'pending')
  ),
  'the summary lists the three outcomes'
);
select is(
  pg_temp.calls(-11), '-113 succeeded 1 sent, -112 failed 1 sent, -111 pending 1 sent', 'three people have one request each'
);
select is(
  (select array_agg(distinct member.user_id) from public.crm_customer_setup_requests as request
    join public.sales as member on member.id = request.requested_by_sales_id where request.setup_id = -11),
  (select array[user_id] from people where name = 'approver'), 'each request names the approver who sent it'
);

-- now() is fixed inside this transaction, so only a backdated time shows a second write.
update public.crm_customer_setup_requests set settled_at = '2026-01-02' where setup_id = -11 and state <> 'pending';
create temporary table requests_before as select * from public.crm_customer_setup_requests;
select is(
  pg_temp.send('send-1', -11),
  '-113 succeeded #1 replayed, -112 failed #1 recipient_unavailable replayed, -111 pending #1 replayed',
  'the same key replays the outcomes'
);
select is(
  pg_temp.calls(-11), '-113 succeeded 1 sent, -112 failed 1 sent, -111 pending 1 sent', 'a replay sends nothing'
);
select is(pg_temp.send('send-1', -11, 3), '23505 crm_request_key_conflict', 'a key cannot carry another version');
select is(
  pg_temp.send('send-2', -11), '-113 succeeded #1, -112 failed #1 recipient_unavailable, -111 pending #1',
  'a second send returns the same outcomes'
);
select is(
  pg_temp.calls(-11), '-113 succeeded 1 sent, -112 failed 1 sent, -111 pending 2 sent',
  'a second send resends only the pending invitation'
);
select is(
  pg_temp.send('send-3', -11, 1), '-113 succeeded #1, -112 failed #1 recipient_unavailable, -111 pending #1',
  'a page with an older version resumes the pending invitation'
);
select set_eq(
  'select * from public.crm_customer_setup_requests', 'select * from requests_before',
  'replays and later sends add and change no request'
);

select is(
  (public.record_aut0_app_response(script.response)).state, 'succeeded', 'the delayed answer settles the pending invitation'
)
from crm_private.aut0_app_simulator as script
join public.crm_customer_setup_requests as request using (request_id)
where request.contact_id = -111;
select is(
  pg_temp.summary(-11),
  jsonb_build_array(
    pg_temp.entry(-113, 'succeeded', null, '2026-01-02'),
    pg_temp.entry(-112, 'failed', 'recipient_unavailable', '2026-01-02'), pg_temp.entry(-111, 'succeeded')
  ),
  'the late outcome replaces pending and leaves the others in place'
);
select is(
  pg_temp.send('send-1', -11),
  '-113 succeeded #1 replayed, -112 failed #1 recipient_unavailable replayed, -111 succeeded #1 replayed',
  'an earlier key replays the current outcomes'
);

select is(pg_temp.outbound(), counts, 'sending adds no user invitation, delivery or HTTP request') from outbound_before;
select set_eq('select * from public.crm_customer_setups', 'select * from setups_before', 'sending changes no setup');
select set_eq('select * from public.crm_customers', 'select * from customers_before', 'sending changes no customer');

update public.crm_customer_setups set draft = '{"selected_contact_ids": [-114, -113]}', version = 3 where id = -11;
select pg_temp.script('immediate', :'aut0_app_v1_invite_sent');
select is(pg_temp.send('added-1', -11), '22023 crm_customer_setup_conflict', 'adding a person needs the current version');
select is(
  pg_temp.send('added-2', -11, 3),
  '-114 succeeded #1, -113 succeeded #1, -112 failed #1 recipient_unavailable, -111 succeeded #1',
  'a person added later is invited, and earlier outcomes stay listed'
);

select pg_temp.script('immediate', :'aut0_app_v1_invite_sent');
select is(
  pg_temp.send('restricted-1', -12),
  '-123 succeeded #1, -122 blocked #1 contact_restricted, -121 blocked #1 contact_restricted',
  'a restricted person, or one merged into a restricted person, is blocked'
);
select is(
  pg_temp.summary(-12),
  jsonb_build_array(
    pg_temp.entry(-123, 'succeeded'), pg_temp.entry(-122, 'blocked', 'contact_restricted'),
    pg_temp.entry(-121, 'blocked', 'contact_restricted')
  ),
  'the summary lists the blocked people'
);
select is(
  pg_temp.send('restricted-2', -12),
  '-123 succeeded #1, -122 blocked #1 contact_restricted, -121 blocked #1 contact_restricted',
  'a second send leaves blocked people alone'
);
select is(
  pg_temp.calls(-12), '-123 succeeded 1 sent, -122 blocked 0 sent, -121 blocked 0 sent', 'a blocked person is never called'
);

select pg_temp.script('delayed', :'aut0_app_v1_invite_sent') from generate_series(1, 3);
select is(
  pg_temp.send('late-1', -21), '-213 pending #1, -212 pending #1, -211 pending #1', 'three unrestricted people are pending'
);
insert into crm_private.contact_merges (loser_id, winner_id) values (-212, -214);
insert into public.contact_restrictions (contact_id, source, reason_code) values
  (-211, 'manual', 'requested'), (-214, 'manual', 'legal');
select is(
  pg_temp.send('late-1', -21), '-213 pending #1 replayed, -212 pending #1 replayed, -211 pending #1 replayed',
  'a replay after a restriction changes nothing'
);
select is(
  pg_temp.send('late-2', -21), '-213 pending #1, -212 blocked #1 contact_restricted, -211 blocked #1 contact_restricted',
  'a pending person restricted since the last send, or merged into a restricted person, is blocked'
);
select is(
  pg_temp.calls(-21), '-213 pending 2 sent, -212 blocked 1 sent, -211 blocked 1 sent',
  'only the unrestricted pending invitation is resent'
);
select is(
  pg_temp.summary(-21),
  jsonb_build_array(
    pg_temp.entry(-213, 'pending'), pg_temp.entry(-212, 'blocked', 'contact_restricted'),
    pg_temp.entry(-211, 'blocked', 'contact_restricted')
  ),
  'the summary lists the people blocked while pending'
);

create function pg_temp.select_people(p_setup_id bigint, p_contact_ids bigint[])
returns void
language sql
as $$
  update public.crm_customer_setups
  set draft = jsonb_build_object('selected_contact_ids', p_contact_ids), version = 10
  where id = p_setup_id;
$$;

update public.deals set stage = 'in-discussion', contact_ids = '{-221, -222, -223, -224}' where id = -22;
update public.deals set stage = 'won', signed_on = current_date, signature_evidence = 'Synthetic signed agreement'
where id = -22;
select pg_temp.script('immediate', :'aut0_app_v1_invite_sent');
select pg_temp.script('immediate', :'aut0_app_v1_invite_failed');
select pg_temp.script('delayed', :'aut0_app_v1_invite_sent');
select is(
  pg_temp.send('moved-1', -22), '-223 succeeded #1, -222 failed #1 recipient_unavailable, -221 pending #1',
  'the first customer has three outcomes'
);
update public.deals set company_id = -14 where id = -22;
select is(
  (select array[customer_id::text, status] from public.crm_customer_setups where id = -22), '{-14,open}',
  'the deal moves to another confirmed customer'
);
select is(pg_temp.summary(-22), '[]', 'the next customer inherits no outcome');
select is(
  pg_temp.send('moved-1', -22), '22023 crm_customer_setup_conflict', 'a key does not replay for another customer'
);
select pg_temp.select_people(-22, '{-223, -222, -221}');
select is(
  pg_temp.summary(-22),
  jsonb_build_array(pg_temp.entry(-223, 'not_sent'), pg_temp.entry(-222, 'not_sent'), pg_temp.entry(-221, 'not_sent')),
  'people invited for the previous customer are not sent for the next one'
);
select pg_temp.select_people(-22, '{-224, -223}');
select is(
  pg_temp.send('moved-2', -22, 10), '22023 crm_setup_invitation_customer_changed',
  'a person already invited for the previous customer is refused'
);
select pg_temp.select_people(-22, '{-224, -221}');
select is(
  pg_temp.send('moved-2', -22, 10), '22023 crm_setup_invitation_customer_changed',
  'a person still pending for the previous customer is refused'
);
select pg_temp.select_people(-22, '{-222}');
select is(
  pg_temp.send('moved-2', -22, 2), '22023 crm_customer_setup_conflict',
  'an invitation for the previous customer does not excuse an older version'
);
select is(
  pg_temp.calls(-22), '-223 succeeded 1 sent, -222 failed 1 sent, -221 pending 1 sent',
  'refused sends add no request and resend nothing'
);
select pg_temp.select_people(-22, '{-224, -222}');
select pg_temp.script('immediate', :'aut0_app_v1_invite_sent') from generate_series(1, 2);
select is(
  pg_temp.send('moved-2', -22, 10), '-224 succeeded #1, -222 succeeded #2',
  'people without a live invitation are invited for the next customer'
);
select is(
  pg_temp.summary(-22),
  jsonb_build_array(pg_temp.entry(-224, 'succeeded'), pg_temp.entry(-222, 'succeeded') || '{"attempt": 2}'),
  'the summary lists only the outcomes of the next customer'
);
select is(
  (select string_agg(concat_ws(' ', contact_id, attempt, customer_id), ', ' order by contact_id, attempt)
    from public.crm_customer_setup_requests where setup_id = -22),
  '-224 1 -14, -223 1 -22, -222 1 -22, -222 2 -14, -221 1 -22', 'each request keeps the customer it was sent for'
);

update public.deals set company_id = -22 where id = -22;
select is(
  pg_temp.send('moved-1', -22),
  '-223 succeeded #1 replayed, -222 failed #1 recipient_unavailable replayed, -221 pending #1 replayed',
  'a key replays again once the deal is back with its customer'
);
select pg_temp.select_people(-22, '{-223, -222, -221}');
select is(
  pg_temp.send('moved-3', -22, 10), '-223 succeeded #1, -222 failed #1 recipient_unavailable, -221 pending #1',
  'a send for the returning customer resumes its own outcomes'
);
select is(
  pg_temp.calls(-22),
  '-224 succeeded 1 sent, -223 succeeded 1 sent, -222 failed 1 sent, -222 succeeded 1 sent, -221 pending 2 sent',
  'only the pending invitation of the returning customer is resent'
);

select pg_temp.script('immediate', :'aut0_app_v1_invite_sent');
select pg_temp.script('immediate', :'aut0_app_v1_invite_failed');
select pg_temp.script('delayed', :'aut0_app_v1_invite_sent');
select is(
  pg_temp.send('retry-send', -23), '-233 succeeded #1, -232 failed #1 recipient_unavailable, -231 pending #1',
  'three selected people have three outcomes before a retry'
);
update public.crm_customer_setup_requests set settled_at = '2026-01-02' where setup_id = -23 and state <> 'pending';
create temporary view retry_requests as
select request.*, script.calls
from public.crm_customer_setup_requests as request
left join crm_private.aut0_app_simulator as script using (request_id)
where request.setup_id in (-22, -23);
create temporary table retry_requests_before as select * from retry_requests;

select pg_temp.script('immediate', :'aut0_app_v1_invite_sent');
select is(pg_temp.retry('refused', setup_id, contact_id, person), expected, label)
from (values
  (1, -23, -233, 'approver', '22023 crm_setup_invitation_sent', 'retrying a succeeded invitation is refused'),
  (2, -23, -231, 'approver', '22023 crm_setup_invitation_pending', 'retrying a pending invitation is refused'),
  (3, -23, -234, 'approver', '22023 crm_setup_invitation_not_found', 'retrying a person nobody invited is refused'),
  (4, -23, null, 'approver', '22023', 'retrying a missing person is refused'),
  (5, -22, -222, 'approver', '22023 crm_setup_invitation_customer_changed',
    'retrying a person since invited for another customer of the setup is refused'),
  (6, -23, -232, 'approver of another run', '22023 crm_customer_setup_not_found', 'a retry from another run is refused'),
  (7, -23, -232, 'member', '42501 crm_setup_invitation_forbidden', 'a member who is not an approver cannot retry'),
  (8, -23, -232, 'revoked approver', '42501 crm_setup_invitation_forbidden', 'a revoked approver cannot retry'),
  (9, -23, -232, 'agent token', '42501 crm_setup_invitation_forbidden', 'an agent token cannot retry'),
  (10, -23, -232, 'agent account', '42501 crm_setup_invitation_forbidden', 'an agent account cannot retry')
) as refusal(position, setup_id, contact_id, person, expected, label)
order by position;
select is(
  pg_temp.attempt(role, 'select state from public.retry_customer_setup_invitation(''refused'', -23, -232)'), '42501',
  role || ' cannot retry an invitation'
)
from unnest(array['anon', 'service_role']) as role;
select set_eq(
  'select * from retry_requests', 'select * from retry_requests_before', 'a refused retry changes and calls nothing'
);
select is_empty(
  $$select request_key from public.crm_request_keys where operation = 'retry_customer_setup_invitation'$$,
  'a refused retry records no key'
);

select is(pg_temp.retry('retry-1', -23, -232), '-232 succeeded #2', 'a failed invitation is retried as the next attempt');
select is(
  pg_temp.calls(-23), '-233 succeeded 1 sent, -232 failed 1 sent, -232 succeeded 1 sent, -231 pending 1 sent',
  'a retry adds one request and sends it once'
);
select is(pg_temp.retry('retry-1', -23, -232), '-232 succeeded #2 replayed', 'the same key replays the retried attempt');
select is(pg_temp.retry('retry-1', -23, -233), '23505 crm_request_key_conflict', 'a retry key cannot carry another person');
select is(
  pg_temp.retry('retry-2', -23, -232), '22023 crm_setup_invitation_sent', 'a second key cannot retry a retried invitation'
);
select is(
  pg_temp.calls(-23), '-233 succeeded 1 sent, -232 failed 1 sent, -232 succeeded 1 sent, -231 pending 1 sent',
  'a replay or a second key adds and sends nothing'
);
select set_eq(
  'select * from retry_requests where (contact_id, attempt) <> (-232, 2)', 'select * from retry_requests_before',
  'a retry leaves every earlier request and its calls unchanged'
);
select is(
  pg_temp.summary(-23),
  jsonb_build_array(
    pg_temp.entry(-233, 'succeeded', null, '2026-01-02'), pg_temp.entry(-232, 'succeeded') || '{"attempt": 2}',
    pg_temp.entry(-231, 'pending')
  ),
  'the summary still lists three people, with the retried one succeeded'
);
update public.crm_customer_setups set customer_id = -24 where id = -23;
select is(
  pg_temp.retry('retry-1', -23, -232), '22023 crm_customer_setup_conflict', 'a retry key does not replay for another customer'
);

select pg_temp.script('immediate', :'aut0_app_v1_invite_failed') from generate_series(1, 2);
select is(
  pg_temp.send('retry-send-2', -24), '-241 failed #1 recipient_unavailable', 'the only selected person has a failed invitation'
);
select is(
  pg_temp.retry('retry-failed', -24, -241), '-241 failed #2 recipient_unavailable', 'a retry can fail again'
);
update public.crm_customer_setups set status = 'needs_confirmation' where id = -24;
select is(
  pg_temp.retry('retry-closed', -24, -241), '22023 crm_customer_setup_not_ready', 'a retry needs a confirmed customer'
);
update public.crm_customer_setups set status = 'open' where id = -24;
update public.crm_customers set app_org_id = null, app_linked_at = null where id = -24;
select is(
  pg_temp.retry('retry-closed', -24, -241), '22023 crm_setup_invitation_not_linked', 'a retry needs a linked customer'
);
update public.crm_customers set app_org_id = 'org-synthetic-24', app_linked_at = now() where id = -24;
insert into public.contact_restrictions (contact_id, source, reason_code) values (-241, 'manual', 'requested');
select is(
  pg_temp.retry('retry-restricted', -24, -241), '-241 blocked #3 contact_restricted',
  'a person restricted since the failure is blocked'
);
select is(
  pg_temp.retry('retry-blocked', -24, -241), '22023 crm_setup_invitation_blocked', 'retrying a blocked invitation is refused'
);
select is(
  pg_temp.calls(-24), '-241 failed 1 sent, -241 failed 1 sent, -241 blocked 0 sent', 'a blocked retry is never sent'
);

select pg_temp.script('immediate', :'aut0_app_v1_invite_failed');
select is(
  pg_temp.send('left-send', -15), '-151 failed #1 recipient_unavailable', 'a person has a failed invitation before leaving'
);
update public.contacts set company_id = -14 where id = -151;
select pg_temp.script('immediate', :'aut0_app_v1_invite_sent');
select is(
  pg_temp.retry('left-1', -15, -151), '22023 crm_setup_invitation_not_candidate',
  'retrying a person who left the practice is refused'
);
select is(pg_temp.calls(-15), '-151 failed 1 sent', 'a refused retry of a person who left sends nothing');
update public.contacts set company_id = -15 where id = -151;
select is(pg_temp.retry('left-1', -15, -151), '-151 succeeded #2', 'a person back at the practice can be retried');
update public.contacts set company_id = -14 where id = -151;
select is(
  pg_temp.retry('left-1', -15, -151), '-151 succeeded #2 replayed', 'a retry key still replays after the person left'
);
select is(
  pg_temp.calls(-15), '-151 failed 1 sent, -151 succeeded 1 sent', 'a replay for a person who left adds and sends nothing'
);

select is(pg_temp.outbound(), counts, 'retrying adds no user invitation, delivery or HTTP request') from outbound_before;

select * from finish();
rollback;

begin;

create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
set local search_path = public, extensions;

\ir fixtures/aut0_app_v1.psql

select plan(102);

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

create function pg_temp.deliver(p_response jsonb, p_role text default 'service_role')
returns text
language sql
as $$
  select pg_temp.attempt(p_role, format('select to_jsonb(public.record_aut0_app_response(%L))', p_response));
$$;

create function pg_temp.request(p_customer_id bigint)
returns jsonb
language sql
as $$
  select to_jsonb(request) from public.crm_customer_setup_requests as request
  where request.customer_id = p_customer_id and request.attempt = 1;
$$;

create function pg_temp.outcome(p_customer_id bigint)
returns jsonb
language sql
as $$
  select jsonb_build_array(
    request ->> 'state', request ->> 'org_status', request ->> 'app_org_id', request ->> 'failure_code',
    request ->> 'settled_at' is not null, customer.app_org_id, customer.app_linked_at is not null
  )
  from public.crm_customers as customer, pg_temp.request(customer.id) as request
  where customer.id = p_customer_id;
$$;

create function pg_temp.open_request(p_customer_id bigint, p_attempt integer)
returns text
language sql
as $$
  select pg_temp.attempt('postgres', format(
    'insert into public.crm_customer_setup_requests (setup_id, customer_id, kind, attempt, fixture_run_id)
     values (%1$s, %1$s, ''link_customer'', %2$s, ''synthetic-customer-link'') returning state',
    p_customer_id, p_attempt
  ));
$$;

create function pg_temp.script_sql(p_run text, p_mode text, p_response jsonb, p_org_id text)
returns text
language sql
as $$
  select format(
    'insert into crm_private.aut0_app_simulator (fixture_run_id, operation, mode, response) values (%L, %L, %L, %L)',
    p_run, 'link_customer', p_mode,
    case when p_org_id is null then p_response else p_response || jsonb_build_object('org_id', p_org_id) end
  );
$$;

create function pg_temp.remove_race_rows()
returns void
language sql
as $$
  select dblink_exec('other', $sql$
    create temporary table race_sales on commit drop as
    select id from public.sales where user_id = '00000000-0000-4000-8000-000000059450';
    delete from public.crm_customer_setup_requests where customer_id = -9450;
    delete from crm_private.aut0_app_simulator where fixture_run_id = 'synthetic-customer-race';
    delete from public.crm_request_keys where principal_id = 'user:00000000-0000-4000-8000-000000059450';
    delete from public.crm_customer_setups where id = -9450;
    delete from public.crm_customers where id = -9450;
    delete from public.deals where id = -9450;
    delete from public.companies where id = -9450;
    alter table public.sales disable trigger crm_audit_sales;
    delete from public.sales where id in (select id from race_sales);
    alter table public.sales enable trigger crm_audit_sales;
    delete from auth.users where id = '00000000-0000-4000-8000-000000059450';
    delete from public.crm_audit_events
    where (entity_type in ('companies', 'deals') and entity_id = -9450)
      or (entity_type = 'sales' and entity_id in (select id from race_sales));
    delete from public.fixture_runs where run_id = 'synthetic-customer-race';
  $sql$);
$$;

create function pg_temp.race_to_link(p_mode text, p_second_key text, p_ending text, p_response jsonb)
returns jsonb
language plpgsql
as $$
declare
  v_sql constant text := 'select to_jsonb(linked) from public.execute_customer_setup(%L, -9450, 1) as linked';
  v_first jsonb;
  v_second jsonb;
  v_result jsonb;
begin
  perform pg_temp.remove_race_rows();
  perform dblink_exec('other', $sql$
    insert into public.fixture_runs (run_id) values ('synthetic-customer-race');
    insert into auth.users (id, email, is_sso_user)
    values ('00000000-0000-4000-8000-000000059450', 'race@example.invalid', true);
    update public.sales set disabled = false, fixture_run_id = 'synthetic-customer-race'
    where user_id = '00000000-0000-4000-8000-000000059450';
    insert into public.companies (id, name, logo, fixture_run_id)
    values (-9450, 'Synthetic Race Practice', '{}', 'synthetic-customer-race');
    insert into public.deals (id, name, company_id, stage, fixture_run_id)
    values (-9450, 'Synthetic Race Deal', -9450, 'initial', 'synthetic-customer-race');
    insert into public.crm_customers (id, company_id, name, fixture_run_id) overriding system value
    values (-9450, -9450, 'Synthetic Race Practice', 'synthetic-customer-race');
    insert into public.crm_customer_setups (id, deal_id, company_id, customer_id, status, fixture_run_id)
    overriding system value values (-9450, -9450, -9450, -9450, 'open', 'synthetic-customer-race');
  $sql$);
  perform dblink_exec('other', pg_temp.script_sql('synthetic-customer-race', p_mode, p_response, 'org-synthetic-race-' || position))
  from generate_series(1, 2) as position;

  perform dblink_exec('first click', 'begin');
  select result into v_first from dblink('first click', format(v_sql, 'race-1')) as linked(result jsonb);
  perform dblink_send_query('second click', format(v_sql, p_second_key));
  for attempt in 1..200 loop
    exit when (select pid from click_pids where name = 'first click')
      = any(pg_blocking_pids((select pid from click_pids where name = 'second click')));
    if attempt = 200 then
      raise exception 'the second click never waited for the first';
    end if;
    perform pg_sleep(0.05);
  end loop;
  perform dblink_exec('first click', p_ending);
  select result into v_second from dblink_get_result('second click') as linked(result jsonb);
  perform * from dblink_get_result('second click') as drained(result jsonb);

  v_result := jsonb_build_object(
    'first', v_first -> 'link_state',
    'second', v_second -> 'link_state',
    'replayed', v_second -> 'replayed',
    'same_request', v_second -> 'request_id' = v_first -> 'request_id',
    'requests', (
      select jsonb_agg(jsonb_build_array(attempt, state, to_jsonb(request_id) = v_second -> 'request_id') order by attempt)
      from public.crm_customer_setup_requests where customer_id = -9450
    ),
    'org', (select app_org_id from public.crm_customers where id = -9450),
    'calls', (select jsonb_agg(calls order by id) from crm_private.aut0_app_simulator where fixture_run_id = 'synthetic-customer-race')
  );
  perform pg_temp.remove_race_rows();
  return v_result;
exception when others then
  perform dblink_disconnect(name) from click_pids;
  perform pg_temp.remove_race_rows();
  raise;
end;
$$;

-- dblink refuses a server that asks for no password, unless the caller is a superuser.
select dblink_connect(name, format(
  'host=%s port=%s dbname=%s user=%s password=postgres',
  coalesce(host(inet_server_addr()), '127.0.0.1'), current_setting('port'), current_database(), current_user
))
from unnest(array['other', 'first click', 'second click']) as name;
create temporary table click_pids as
select name, pid
from unnest(array['first click', 'second click']) as name, dblink(name, 'select pg_backend_pid()') as session(pid integer);
select dblink_exec(name, $$
  set request.jwt.claims = '{"role": "authenticated", "sub": "00000000-0000-4000-8000-000000059450"}';
  set role authenticated
$$)
from click_pids;

-- The cleanup needs table locks that this transaction would block after its own first write, so
-- every race runs before the fixtures below.
select is(pg_temp.race_to_link(mode, second_key, ending, :'aut0_app_v1_link_created'), expected, label)
from (values
  (1, 'immediate', 'race-2', 'commit', '{
    "first": "linked", "second": "linked", "replayed": false, "same_request": true,
    "requests": [[1, "succeeded", true]], "org": "org-synthetic-race-1", "calls": [1, 0]
  }'::jsonb, 'two keys in two sessions leave one link request and one org'),
  (2, 'delayed', 'race-2', 'commit', '{
    "first": "pending", "second": "pending", "replayed": false, "same_request": true,
    "requests": [[1, "pending", true]], "org": null, "calls": [2, 0]
  }', 'a second key that waited for a delayed link resends that request'),
  (3, 'immediate', 'race-1', 'commit', '{
    "first": "linked", "second": "linked", "replayed": true, "same_request": true,
    "requests": [[1, "succeeded", true]], "org": "org-synthetic-race-1", "calls": [1, 0]
  }', 'one key in two sessions replays without a second call'),
  (4, 'immediate', 'race-2', 'rollback', '{
    "first": "linked", "second": "linked", "replayed": false, "same_request": false,
    "requests": [[1, "succeeded", true]], "org": "org-synthetic-race-1", "calls": [1, 0]
  }', 'a click that waited for a rolled back link makes the one link')
) as race(position, mode, second_key, ending, expected, label)
order by position;

select dblink_disconnect(name) from unnest(array['other', 'first click', 'second click']) as name;

create temporary table example (name text primary key, response jsonb not null);
insert into example values
  ('created', :'aut0_app_v1_link_created'),
  ('existing', :'aut0_app_v1_link_existing'),
  ('failed', :'aut0_app_v1_link_failed'),
  ('v2', :'aut0_app_v2_link_created');
insert into example
select derived.name, response || jsonb_build_object('request_id', derived.request_id)
from (values
  ('second org', '00000000-0000-4000-8000-000000059004'),
  ('taken org', '00000000-0000-4000-8000-000000059005'),
  ('late success', '00000000-0000-4000-8000-000000059003'),
  ('unknown request', '00000000-0000-4000-8000-000000059009')
) as derived(name, request_id), example
where example.name = 'created';

insert into public.fixture_runs (run_id) values ('synthetic-customer-link'), ('synthetic-customer-link-other');
insert into auth.users (id, email, is_sso_user) values
  ('00000000-0000-4000-8000-000000059100', 'bootstrap@example.invalid', true),
  ('00000000-0000-4000-8000-000000059101', 'member@example.invalid', true),
  ('00000000-0000-4000-8000-000000059102', 'other@example.invalid', true);
update public.sales
set disabled = false,
  fixture_run_id = case when user_id::text like '%101' then 'synthetic-customer-link' else 'synthetic-customer-link-other' end
where user_id::text like '00000000-0000-4000-8000-00000005910_' and user_id::text not like '%100';

insert into public.companies (id, name, logo, fixture_run_id)
select id, 'Synthetic Practice ' || id, '{}', 'synthetic-customer-link' from generate_series(-5, -1) as id;
insert into public.deals (id, name, company_id, stage, fixture_run_id)
select id, 'Synthetic Deal ' || id, id, 'initial', 'synthetic-customer-link' from generate_series(-5, -1) as id;
insert into public.crm_customers (id, company_id, name, fixture_run_id) overriding system value
select id, id, 'Synthetic Practice ' || id, 'synthetic-customer-link' from generate_series(-5, -1) as id;
insert into public.crm_customer_setups (id, deal_id, company_id, customer_id, status, fixture_run_id) overriding system value
select id, id, id, id, 'open', 'synthetic-customer-link' from generate_series(-5, -1) as id;
insert into public.crm_customer_setup_requests (setup_id, customer_id, kind, attempt, request_id, fixture_run_id)
select -position, -position, 'link_customer', 1, ('00000000-0000-4000-8000-00000005900' || position)::uuid, 'synthetic-customer-link'
from generate_series(1, 5) as position;

create temporary table customers_before as select id from public.crm_customers;

select is(
  pg_temp.deliver(response), '22023 crm_aut0_app_contract', 'the v2 example is refused'
)
from example where name = 'v2';
select is(pg_temp.deliver(null), '22023 crm_aut0_app_contract', 'a missing response is refused');
select is(
  pg_temp.deliver(response - 'org_id'), '22023 crm_aut0_app_contract', 'a v1 response without its org is refused'
)
from example where name = 'created';
select is(
  pg_temp.deliver(response), '22023 crm_aut0_app_request_unknown', 'a response to an unknown request is refused'
)
from example where name = 'unknown request';
select is(
  (select count(*) from public.crm_customer_setup_requests
    where state = 'pending' and fixture_run_id = 'synthetic-customer-link'), 5::bigint,
  'refused responses settle nothing'
);

select is(
  pg_temp.deliver(response)::jsonb, pg_temp.request(customer_id), format('the %s example returns its request', name)
)
from (values (1, 'created', -1), (2, 'existing', -2), (3, 'failed', -3)) as delivery(position, name, customer_id)
join example using (name)
order by position;
select is(pg_temp.outcome(customer_id), expected, format('the %s example settles its request and customer', label))
from (values
  (-1, 'created', '["succeeded", "created", "org-synthetic-created", null, true, "org-synthetic-created", true]'::jsonb),
  (-2, 'existing', '["succeeded", "existing", "org-synthetic-existing", null, true, "org-synthetic-existing", true]'),
  (-3, 'failed', '["failed", null, null, "org_unavailable", true, null, false]')
) as settled(customer_id, label, expected)
order by customer_id desc;

-- now() is fixed inside this transaction, so only a backdated time shows a second write.
update public.crm_customer_setup_requests set settled_at = '2026-01-02' where state <> 'pending';
update public.crm_customers set app_linked_at = '2026-01-02', updated_at = '2026-01-02' where app_org_id is not null;
create temporary table requests_before as select * from public.crm_customer_setup_requests;
create temporary table linked_before as select * from public.crm_customers;

select is(
  pg_temp.deliver(response)::jsonb, to_jsonb(before), format('the %s example delivered again returns the settled row', name)
)
from (values (1, 'created', -1), (2, 'existing', -2), (3, 'failed', -3)) as delivery(position, name, customer_id)
join example using (name)
join requests_before as before using (customer_id)
order by position;
select is(
  pg_temp.deliver(response)::jsonb, to_jsonb(before), 'a different answer to a settled request returns the settled row'
)
from example, requests_before as before
where example.name = 'late success' and before.customer_id = -3;
select is(
  pg_temp.deliver(response || '{"org_id": "org-synthetic-other"}'), '22023 crm_aut0_app_org_conflict',
  'a second org for a settled success is refused'
)
from example where name = 'created';
select set_eq(
  'select * from public.crm_customer_setup_requests', 'select * from requests_before', 'delivering again changes no request'
);
select set_eq('select * from public.crm_customers', 'select * from linked_before', 'delivering again changes no customer');

select is(
  pg_temp.attempt('service_role', $$
    update public.crm_customers set app_org_id = 'org-synthetic-earlier', app_linked_at = '2026-01-02'
    where id = -4 returning app_org_id
  $$),
  'org-synthetic-earlier', 'a customer is linked before its answer arrives'
);
select is(
  pg_temp.deliver(response), '22023 crm_aut0_app_org_conflict', 'a second org for a linked customer is refused'
)
from example where name = 'second org';
select is(
  pg_temp.outcome(-4), '["pending", null, null, null, false, "org-synthetic-earlier", true]',
  'a refused second org leaves the request pending and the link in place'
);
select is(
  pg_temp.deliver(response || '{"org_id": "org-synthetic-earlier"}')::jsonb, pg_temp.request(-4),
  'an answer that names the linked org is accepted'
)
from example where name = 'second org';
select results_eq(
  $$select request.state, customer.app_linked_at from public.crm_customer_setup_requests as request
    join public.crm_customers as customer on customer.id = request.customer_id where customer.id = -4$$,
  $$values ('succeeded', '2026-01-02'::timestamptz)$$,
  'a confirmed link settles the request and keeps its first link date'
);
select is(
  pg_temp.deliver(response), '22023 crm_aut0_app_org_conflict', 'an org linked to another customer is refused'
)
from example where name = 'taken org';
select is(
  pg_temp.outcome(-5), '["pending", null, null, null, false, null, false]',
  'a refused shared org leaves the request pending and the customer unlinked'
);

update public.crm_customers set app_org_id = 'org-synthetic-relinked-' || -id, app_linked_at = '2026-01-02' where id in (-2, -3);
select is(
  pg_temp.deliver(response), '22023 crm_aut0_app_org_conflict',
  'a late second org for a failed request is refused once the customer is linked'
)
from example where name = 'late success';
select is(
  pg_temp.deliver(response)::jsonb, to_jsonb(before),
  format('the %s example delivered again after a later link returns the settled row', name)
)
from (values (1, 'existing', -2), (2, 'failed', -3)) as delivery(position, name, customer_id)
join example using (name)
join requests_before as before using (customer_id)
order by position;
select set_eq('select id from public.crm_customers', 'select id from customers_before', 'no response inserts a customer');

select is(pg_temp.open_request(-1, 2), '23505', 'a linked customer cannot get another live request');
select is(pg_temp.open_request(-5, 2), '23505', 'a customer with a pending request cannot get another');
select is(pg_temp.open_request(-3, 2), 'pending', 'a failed link can be requested again');
select is(
  pg_temp.attempt('postgres', $$update public.crm_customer_setup_requests
    set state = 'succeeded', settled_at = now() where customer_id = -5$$),
  '23514', 'a request cannot succeed without an org'
);

select is(pg_temp.deliver(response, role), '42501', role || ' cannot record a response')
from unnest(array['anon', 'authenticated']) as role, example
where example.name = 'created';
select table_privs_are(
  'public', 'crm_customer_setup_requests', role, privileges, role || ' ' || label
)
from (values
  ('anon', array[]::text[], 'has no access to requests'),
  ('authenticated', array['SELECT'], 'can only read requests'),
  ('service_role', array['SELECT'], 'can only read requests')
) as granted(role, privileges, label);
select is(
  pg_temp.attempt(
    'authenticated', 'select count(*) from public.crm_customer_setup_requests',
    ('00000000-0000-4000-8000-00000005910' || position)::uuid
  ),
  expected, label
)
from (values
  (1, '6', 'a member reads the requests of their own run'),
  (2, '0', 'a member of another run reads none')
) as reader(position, expected, label)
order by position;

insert into public.fixture_runs (run_id) values ('synthetic-customer-setup'), ('synthetic-customer-setup-other');
create temporary table people (name text primary key, user_id uuid, account jsonb, claims jsonb, run_id text, disabled boolean);
insert into people
select name, ('00000000-0000-4000-8000-0000000592' || lpad(position::text, 2, '0'))::uuid, account, claims, run_id, disabled
from (values
  (1, 'member', '{}'::jsonb, '{}'::jsonb, 'synthetic-customer-setup', false),
  (2, 'member of another run', '{}', '{}', 'synthetic-customer-setup-other', false),
  (3, 'member outside any run', '{}', '{}', null, false),
  (4, 'agent token', '{}', '{"actor_type": "agent"}', 'synthetic-customer-setup', false),
  (5, 'agent role token', '{}', '{"crm_role": "agent"}', 'synthetic-customer-setup', false),
  (6, 'agent account', '{"actor_type": "agent"}', '{}', 'synthetic-customer-setup', false),
  (7, 'agent role account', '{"crm_role": "agent"}', '{}', 'synthetic-customer-setup', false),
  (8, 'disabled member', '{}', '{}', 'synthetic-customer-setup', true),
  (9, 'banned member', '{}', '{}', 'synthetic-customer-setup', false),
  (10, 'deleted member', '{}', '{}', 'synthetic-customer-setup', false),
  (11, 'uninvited user', '{}', '{}', null, false)
) as listed(position, name, account, claims, run_id, disabled);
insert into auth.users (id, email, is_sso_user, raw_app_meta_data)
select user_id, format('person%s@example.invalid', right(user_id::text, 4)), true, account
from people where name <> 'uninvited user' order by user_id;
update public.sales set fixture_run_id = people.run_id, disabled = people.disabled
from people where people.user_id = sales.user_id;
update auth.users set banned_until = 'infinity' where id = (select user_id from people where name = 'banned member');
update auth.users set deleted_at = now() where id = (select user_id from people where name = 'deleted member');

create temporary table setup_case (id bigint primary key, customer_id bigint, status text, app_org_id text, run_id text);
insert into setup_case
select id, customer_id, status, app_org_id, case when id <> -19 then 'synthetic-customer-setup' end
from (values
  (-11, -11, 'open', null), (-12, -12, 'open', null), (-13, -13, 'open', null), (-14, -14, 'open', null),
  (-15, -15, 'open', 'org-synthetic-earlier-link'), (-16, -16, 'open', null), (-17, -17, 'needs_confirmation', null),
  (-18, null, 'pending_review', null), (-19, -19, 'open', null), (-20, -11, 'needs_confirmation', null),
  (-21, -21, 'open', null)
) as listed(id, customer_id, status, app_org_id);
insert into public.companies (id, name, logo, fixture_run_id)
select id, 'Synthetic Practice ' || id, '{}', run_id from setup_case;
insert into public.deals (id, name, company_id, stage, fixture_run_id)
select id, 'Synthetic Deal ' || id, id, 'initial', run_id from setup_case;
insert into public.crm_customers (id, company_id, name, app_org_id, app_linked_at, fixture_run_id) overriding system value
select id, id, 'Synthetic Practice ' || id, app_org_id, case when app_org_id is not null then now() end, run_id
from setup_case where id = customer_id;
insert into public.crm_customer_setups (id, deal_id, company_id, customer_id, status, version, fixture_run_id) overriding system value
select id, id, id, customer_id, status, 2, run_id from setup_case;

create function pg_temp.script(p_mode text, p_name text, p_org_id text default null)
returns void
language plpgsql
as $$
begin
  execute pg_temp.script_sql(
    'synthetic-customer-setup', p_mode, (select response from example where name = p_name), p_org_id
  );
end;
$$;

create function pg_temp.link(p_key text, p_setup_id bigint, p_version integer default 2, p_person text default 'member')
returns text
language plpgsql
as $$
declare
  v_result text;
  v_linked jsonb;
begin
  select pg_temp.attempt('authenticated', format(
    'select to_jsonb(linked) from public.execute_customer_setup(%L, %L, %L) as linked', p_key, p_setup_id, p_version
  ), user_id, claims) into v_result
  from people where name = p_person;
  if v_result !~ '^{' then
    return v_result;
  end if;
  v_linked := v_result;
  return concat_ws(' ', v_linked ->> 'link_state', v_linked ->> 'app_org_id', (
    select '#' || request.attempt from public.crm_customer_setup_requests as request
    where request.request_id = (v_linked ->> 'request_id')::uuid
      and request.customer_id = (v_linked ->> 'customer_id')::bigint
  ), case when (v_linked ->> 'replayed')::boolean then 'replayed' end);
end;
$$;

create function pg_temp.link_after_move(p_key text, p_setup_id bigint, p_customer_id bigint)
returns text
language sql
as $$
  update public.crm_customer_setups
  set customer_id = p_customer_id, version = version + 1,
    status = case when p_customer_id is null then 'pending_review' else 'open' end
  where id = p_setup_id;
  select pg_temp.link(p_key, p_setup_id);
$$;

create function pg_temp.recorded(p_customer_id bigint)
returns text
language sql
as $$
  select concat_ws(', ',
    (select string_agg(concat_ws(' ', '#' || request.attempt, request.state, request.org_status, script.calls || ' sent'), ', '
        order by request.attempt)
      from public.crm_customer_setup_requests as request
      left join crm_private.aut0_app_simulator as script using (request_id)
      where request.customer_id = p_customer_id),
    (select app_org_id from public.crm_customers where id = p_customer_id)
  );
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
create temporary table customer_ids_before as select id from public.crm_customers;
create temporary table outbound_before as select pg_temp.outbound() as counts;

select pg_temp.script('immediate', 'created', 'org-synthetic-new');
select is(pg_temp.link('new-1', -11), 'linked org-synthetic-new #1', 'a confirmed new customer is linked');
select is(pg_temp.link('new-1', -11), 'linked org-synthetic-new #1 replayed', 'the same request key replays');
select is(pg_temp.link('new-1', -11, 1), '23505 crm_request_key_conflict', 'a request key cannot carry another version');
select is(pg_temp.link('new-2', -20, 1), 'linked org-synthetic-new #1', 'another setup of a linked customer returns its link');
select is(pg_temp.recorded(-11), '#1 succeeded created 1 sent, org-synthetic-new', 'a new customer is recorded and sent once');
select is(
  (select member.user_id from public.crm_customer_setup_requests as request
    join public.sales as member on member.id = request.requested_by_sales_id where request.customer_id = -11),
  (select user_id from people where name = 'member'), 'the request names the teammate who made it'
);

select pg_temp.script('immediate', 'existing');
select is(pg_temp.link('existing-1', -13), 'linked org-synthetic-existing #1', 'a customer with an org is linked to it');
select is(
  pg_temp.recorded(-13), '#1 succeeded existing 1 sent, org-synthetic-existing', 'the existing org is recorded, not created'
);

select pg_temp.script('delayed', 'created', 'org-synthetic-late');
select pg_temp.script('immediate', 'created', 'org-synthetic-unused');
select is(pg_temp.link('late-1', -12), 'pending #1', 'a delayed response leaves the link pending');
select is(pg_temp.link('late-1', -12), 'pending #1 replayed', 'the same key replays a pending link');
select is(pg_temp.recorded(-12), '#1 pending 1 sent', 'a replay sends nothing');
select is(pg_temp.link('late-2', -12), 'pending #1', 'a new key resumes the pending link');
select is(pg_temp.link('late-3', -12, 1), 'pending #1', 'a page with an older version resumes the pending link');
select is(pg_temp.recorded(-12), '#1 pending 3 sent', 'a resumed link is resent under its own request');
create temporary table late_answer as
select script.response from crm_private.aut0_app_simulator as script
join public.crm_customer_setup_requests as request using (request_id) where request.customer_id = -12;
select is(pg_temp.deliver(response)::jsonb ->> 'state', 'succeeded', 'the delayed response settles the link') from late_answer;
update public.crm_customer_setup_requests set settled_at = '2026-01-02' where customer_id = -12;
select is(
  (pg_temp.deliver(response)::jsonb ->> 'settled_at')::timestamptz, '2026-01-02', 'the delayed response settles the link once'
) from late_answer;
select is(pg_temp.link('late-1', -12), 'linked org-synthetic-late #1 replayed', 'an earlier key then replays the link');
select is(pg_temp.link('late-4', -12), 'linked org-synthetic-late #1', 'a new key then returns the link');
select is(
  pg_temp.recorded(-12), '#1 succeeded created 3 sent, org-synthetic-late', 'a late link leaves one request and one org'
);
delete from crm_private.aut0_app_simulator where request_id is null and fixture_run_id = 'synthetic-customer-setup';

select pg_temp.script('immediate', 'failed');
select pg_temp.script('immediate', 'created', 'org-synthetic-retried');
select is(pg_temp.link('failed-1', -14), 'failed #1', 'a failed link is reported');
select is(pg_temp.link('failed-1', -14), 'failed #1 replayed', 'the same key replays the failure');
select is(pg_temp.link('failed-2', -14, 1), '22023 crm_customer_setup_conflict', 'a retry needs the current version');
select is(pg_temp.link('failed-2', -14), 'linked org-synthetic-retried #2', 'a new key retries a failed link');
select is(pg_temp.link('failed-1', -14), 'linked org-synthetic-retried #2 replayed', 'the failed key then replays the link');
select is(
  pg_temp.recorded(-14), '#1 failed 1 sent, #2 succeeded created 1 sent, org-synthetic-retried', 'a retry adds one request'
);
select is(
  pg_temp.link('linked-1', -15), 'linked org-synthetic-earlier-link', 'a customer linked without a request needs none'
);

select pg_temp.script('immediate', 'created', 'org-synthetic-new');
select is(pg_temp.link('refused', setup_id, version, person), expected, label)
from (values
  (1, -17, 2, 'member', '22023 crm_customer_setup_not_ready', 'an unconfirmed customer is refused'),
  (2, -18, 2, 'member', '22023 crm_customer_setup_not_ready', 'a setup in review is refused'),
  (3, -16, 1, 'member', '22023 crm_customer_setup_conflict', 'an older version is refused'),
  (4, -16, 0, 'member', '22023', 'an impossible version is refused'),
  (5, null, 2, 'member', '22023', 'a missing setup is refused'),
  (6, -16, 2, 'member of another run', '22023 crm_customer_setup_not_found', 'a setup of another run is refused'),
  (7, -19, 2, 'member outside any run', '22023 crm_customer_setup_transport_unavailable', 'a real setup has no transport'),
  (8, -16, 2, 'member', '22023 crm_aut0_app_org_conflict', 'the org of another customer is refused'),
  (9, -16, 2, 'agent token', '42501 crm_customer_setup_forbidden', 'an agent token is refused'),
  (10, -16, 2, 'agent role token', '42501 crm_customer_setup_forbidden', 'an agent role token is refused'),
  (11, -16, 2, 'agent account', '42501 crm_customer_setup_forbidden', 'an agent account is refused'),
  (12, -16, 2, 'agent role account', '42501 crm_customer_setup_forbidden', 'an agent role account is refused'),
  (13, -16, 2, 'disabled member', '42501 crm_customer_setup_forbidden', 'a disabled member is refused'),
  (14, -16, 2, 'banned member', '42501 crm_customer_setup_forbidden', 'a banned member is refused'),
  (15, -16, 2, 'deleted member', '42501 crm_customer_setup_forbidden', 'a deleted member is refused'),
  (16, -16, 2, 'uninvited user', '42501 crm_customer_setup_forbidden', 'an uninvited user is refused')
) as refusal(position, setup_id, version, person, expected, label)
order by position;
select is(
  pg_temp.attempt(role, 'select link_state from public.execute_customer_setup(''refused'', -16, 2)'), '42501',
  role || ' cannot link a customer'
)
from unnest(array['anon', 'service_role']) as role;
select is_empty(
  $$select id from public.crm_customer_setup_requests where setup_id between -19 and -16
    union all select result_entity_id from public.crm_request_keys where request_key = 'refused'$$,
  'a refusal records no request and no key'
);

select set_eq('select * from public.crm_customer_setups', 'select * from setups_before', 'linking changes no setup');
select set_eq('select id from public.crm_customers', 'select id from customer_ids_before', 'linking inserts no customer');
select is(pg_temp.outbound(), counts, 'linking sends no invitation, message or request') from outbound_before;

delete from crm_private.aut0_app_simulator where request_id is null and fixture_run_id = 'synthetic-customer-setup';
select pg_temp.script('delayed', 'created', 'org-synthetic-undelivered');
select is(pg_temp.link('moved-1', -21), 'pending #1', 'a customer waits for its link while its setup moves');
select is(pg_temp.link_after_move(key, setup_id, customer_id), expected, label)
from (values
  (1, 'moved-1', -21, -13, '22023 crm_customer_setup_conflict', 'a pending key does not replay another customer''s link'),
  (2, 'moved-1', -21, -16, '22023 crm_customer_setup_conflict', 'a pending key does not replay an unlinked customer'),
  (3, 'moved-1', -21, null, '22023 crm_customer_setup_conflict', 'a pending key does not replay a setup without a customer'),
  (4, 'moved-1', -21, -21, 'pending #1 replayed', 'a pending key replays at a later version of its customer''s setup'),
  (5, 'new-1', -11, -16, '22023 crm_customer_setup_conflict', 'a linked key does not replay an unlinked customer'),
  (6, 'new-1', -11, -13, '22023 crm_customer_setup_conflict', 'a linked key does not replay another customer''s link'),
  (7, 'linked-1', -15, -13, '22023 crm_customer_setup_conflict', 'a key without a request does not replay another customer''s link'),
  (8, 'linked-1', -15, -15, 'linked org-synthetic-earlier-link replayed', 'a key without a request replays its own customer''s link')
) as move(position, key, setup_id, customer_id, expected, label)
order by position;
select is(pg_temp.recorded(-21), '#1 pending 1 sent', 'replays around a move send nothing');

select * from finish();
rollback;

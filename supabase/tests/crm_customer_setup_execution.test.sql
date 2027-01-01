begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

\ir fixtures/aut0_app_v1.psql

select plan(40);

create function pg_temp.attempt(p_role text, p_sql text, p_user_id uuid default null)
returns text
language plpgsql
as $$
declare
  v_result text;
  v_hint text;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('role', p_role, 'sub', p_user_id)::text, true);
  execute format('set local role %I', p_role);
  execute p_sql into v_result;
  reset role;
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

select * from finish();
rollback;

begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

\ir fixtures/aut0_app_v1.psql

select plan(51);

create function pg_temp.attempt(p_sql text)
returns text
language plpgsql
as $$
declare
  v_result text;
  v_hint text;
  v_constraint text;
begin
  execute p_sql into v_result;
  return coalesce(v_result, 'null');
exception when others then
  get stacked diagnostics v_hint = pg_exception_hint, v_constraint = constraint_name;
  return concat_ws(' ', sqlstate, nullif(v_hint, ''), nullif(v_constraint, ''));
end;
$$;

create function pg_temp.validate(p_response jsonb)
returns text
language sql
as $$
  select pg_temp.attempt(format('select crm_private.is_aut0_app_response(%L)', p_response));
$$;

create function pg_temp.script(p_run text, p_mode text, p_response jsonb, p_operation text default 'invite')
returns text
language sql
as $$
  select pg_temp.attempt(format(
    'insert into crm_private.aut0_app_simulator (fixture_run_id, operation, mode, response)
     values (%L, %L, %L, %L) returning ''scripted''',
    p_run, p_operation, p_mode, p_response
  ));
$$;

create function pg_temp.call(p_run text, p_request_id uuid, p_operation text default 'invite')
returns text
language sql
as $$
  select pg_temp.attempt(format('select crm_private.call_aut0_app(%L, %L, %L)', p_operation, p_request_id, p_run));
$$;

create function pg_temp.request_id(p_number integer)
returns uuid
language sql
as $$
  select ('10000000-0000-4000-8000-' || lpad(p_number::text, 12, '0'))::uuid;
$$;

create function pg_temp.answer(p_response jsonb, p_request_id uuid)
returns jsonb
language sql
as $$
  select p_response || jsonb_build_object('request_id', p_request_id);
$$;

create function pg_temp.scripts(p_run text)
returns jsonb
language sql
as $$
  select jsonb_agg(jsonb_build_array(operation, request_id, calls) order by id)
  from crm_private.aut0_app_simulator where fixture_run_id = p_run;
$$;

create function pg_temp.open_request(
  p_customer_id bigint, p_kind text, p_contact_id bigint, p_attempt integer, p_request_id uuid default gen_random_uuid(),
  p_outcome jsonb default '{}'
)
returns text
language sql
as $$
  select pg_temp.attempt(format(
    'insert into public.crm_customer_setup_requests (
       setup_id, customer_id, kind, contact_id, attempt, request_id, state, settled_at, failure_code, app_org_id, org_status,
       fixture_run_id
     ) values (%1$L, %1$L, %2$L, %3$L, %4$L, %5$L, %6$L, %7$L, %8$L, %9$L, %10$L, ''synthetic-invites'') returning state',
    p_customer_id, p_kind, p_contact_id, p_attempt, p_request_id, coalesce(p_outcome ->> 'state', 'pending'),
    p_outcome ->> 'settled_at', p_outcome ->> 'failure_code', p_outcome ->> 'app_org_id', p_outcome ->> 'org_status'
  ));
$$;

create function pg_temp.deliver(p_response jsonb)
returns text
language sql
as $$
  select pg_temp.attempt(format('select to_jsonb(public.record_aut0_app_response(%L))', p_response));
$$;

create function pg_temp.outcome(p_request_id uuid)
returns jsonb
language sql
as $$
  select jsonb_build_array(state, settled_at is not null, failure_code, app_org_id, org_status)
  from public.crm_customer_setup_requests where request_id = p_request_id;
$$;

create temporary table example (name text primary key, response jsonb not null);
insert into example values
  ('sent', :'aut0_app_v1_invite_sent'),
  ('failed', :'aut0_app_v1_invite_failed'),
  ('link', :'aut0_app_v1_link_created'),
  ('v2 link', :'aut0_app_v2_link_created');

insert into public.fixture_runs (run_id) values ('synthetic-invites'), ('synthetic-invites-delayed'), ('synthetic-invites-other');

select is(pg_temp.validate(response), 'true', format('the contract accepts the v1 invite %s example', name))
from example where name in ('sent', 'failed') order by name;
select is(pg_temp.validate(example.response || malformed.change), 'false', 'the contract refuses ' || malformed.label)
from (values
  (1, 'sent', '{"org_id": "org-synthetic"}'::jsonb, 'a sent invite with an org id'),
  (2, 'sent', '{"org_status": "created"}', 'a sent invite with an org status'),
  (3, 'sent', '{"email": "member@example.invalid"}', 'a sent invite with an unknown field'),
  (4, 'sent', '{"failure_code": "recipient_unavailable"}', 'a sent invite with a failure code'),
  (5, 'failed', '{"org_id": "org-synthetic"}', 'a failed invite with an org id'),
  (6, 'link', '{"operation": "invite"}', 'a link answer relabelled as an invite'),
  (7, 'sent', '{"operation": "link_customer"}', 'an invite answer relabelled as a link')
) as malformed(position, name, change, label)
join example using (name)
order by malformed.position;
select is(pg_temp.validate(response - 'failure_code'), 'false', 'the contract refuses a failed invite without its code')
from example where name = 'failed';
select is(
  pg_temp.validate(response || '{"contract": "aut0-app/v2"}'), '22023 crm_aut0_app_contract', format('the contract refuses the %s example under v2', name)
)
from example where name in ('sent', 'v2 link') order by name;
select is(
  pg_temp.script('synthetic-invites', 'immediate', response || '{"org_id": "org-synthetic"}'),
  '23514 aut0_app_simulator_response_check', 'an invite with an org cannot be scripted'
)
from example where name = 'sent';
select is(
  pg_temp.script('synthetic-invites', 'immediate', response),
  '23514 aut0_app_simulator_response_operation_check', 'a link answer cannot be scripted for an invite'
)
from example where name = 'link';

select results_eq(
  $$select pg_temp.script('synthetic-invites', 'immediate', response, operation)
    from (values (1, 'sent', 'invite'), (2, 'failed', 'invite'), (3, 'link', 'link_customer')) as script(position, name, operation)
    join example using (name) order by position$$,
  $$select 'scripted' from generate_series(1, 3)$$,
  'invite and link answers can be scripted in one run'
);
select is(
  pg_temp.call('synthetic-invites', pg_temp.request_id(number))::jsonb, pg_temp.answer(response, pg_temp.request_id(number)), label
)
from (values
  (1, 1, 'sent', 'the first invite gets the oldest script under its own request id'),
  (2, 2, 'failed', 'the second invite gets the next script'),
  (3, 1, 'sent', 'a resent invite gets its original answer')
) as invite(position, number, name, label)
join example using (name)
order by position;
select is(
  pg_temp.scripts('synthetic-invites'),
  jsonb_build_array(
    jsonb_build_array('invite', pg_temp.request_id(1), 2),
    jsonb_build_array('invite', pg_temp.request_id(2), 1),
    '["link_customer", null, 0]'::jsonb
  ),
  'a resent invite adds one call, and no invite uses the link script'
);
select is(
  pg_temp.call(run_id, pg_temp.request_id(1), operation), '22023 crm_aut0_app_request_conflict', label
)
from (values
  (1, 'synthetic-invites-other', 'invite', 'another run cannot reuse an invite request id'),
  (2, 'synthetic-invites', 'link_customer', 'a link cannot reuse an invite request id')
) as reuse(position, run_id, operation, label)
order by position;

insert into public.companies (id, name, logo, fixture_run_id)
select id, 'Synthetic Practice ' || id, '{}', 'synthetic-invites' from generate_series(-2, -1) as id;
insert into public.deals (id, name, company_id, stage, fixture_run_id)
select id, 'Synthetic Deal ' || id, id, 'initial', 'synthetic-invites' from generate_series(-2, -1) as id;
insert into public.contacts (id, first_name, last_name, avatar, company_id, fixture_run_id)
select id, 'Synthetic', 'Person ' || id, '{}', company_id, 'synthetic-invites'
from (values (-11, -1), (-12, -1), (-21, -2), (-22, -2)) as person(id, company_id);
insert into public.crm_customers (id, company_id, name, app_org_id, app_linked_at, updated_at, fixture_run_id) overriding system value
values
  (-1, -1, 'Synthetic Practice -1', 'org-synthetic-linked', '2026-01-02', '2026-01-02', 'synthetic-invites'),
  (-2, -2, 'Synthetic Practice -2', null, null, '2026-01-02', 'synthetic-invites');
insert into public.crm_customer_setups (id, deal_id, company_id, customer_id, status, fixture_run_id) overriding system value
select id, id, id, id, 'open', 'synthetic-invites' from generate_series(-2, -1) as id;
create temporary table customers_before as select * from public.crm_customers;

select is(pg_temp.open_request(-1, kind, contact_id, 1, gen_random_uuid(), outcome), expected, label)
from (values
  (1, 'invite', null::bigint, '{}'::jsonb, '23514 crm_customer_setup_requests_contact_check', 'an invite needs a contact'),
  (2, 'link_customer', -11, '{}', '23514 crm_customer_setup_requests_contact_check', 'a link takes no contact'),
  (3, 'link_customer', null, '{"state": "blocked", "settled_at": "2026-01-02", "failure_code": "recipient_unavailable"}',
    '23514 crm_customer_setup_requests_outcome_check', 'a link cannot be blocked'),
  (4, 'invite', -11, '{"state": "blocked"}',
    '23514 crm_customer_setup_requests_outcome_check', 'a blocked invite needs a date and a code'),
  (5, 'invite', -11, '{"state": "succeeded", "settled_at": "2026-01-02", "app_org_id": "org-synthetic", "org_status": "created"}',
    '23514 crm_customer_setup_requests_outcome_check', 'a sent invite records no org'),
  (6, 'invite', -11, '{"state": "succeeded"}',
    '23514 crm_customer_setup_requests_outcome_check', 'a sent invite needs a date'),
  (7, 'invite', -11, '{"state": "pending", "failure_code": "recipient_unavailable"}',
    '23514 crm_customer_setup_requests_outcome_check', 'a pending invite has no failure code'),
  (8, 'invite', -12, '{"state": "blocked", "settled_at": "2026-01-02", "failure_code": "recipient_unavailable"}',
    'blocked', 'an invite can be blocked')
) as row_shape(position, kind, contact_id, outcome, expected, label)
order by position;

select is(pg_temp.open_request(customer_id, kind, contact_id, attempt, pg_temp.request_id(number)), expected, label)
from (values
  (1, -1, 'invite', -11, 1, 11, 'pending', 'a person can be invited'),
  (2, -1, 'invite', -11, 2, 12, '23505 crm_customer_setup_requests_live_invite_key', 'a person has one live invite per setup'),
  (3, -1, 'invite', -12, 2, 13, 'pending', 'a blocked invite allows another attempt, and another person has their own'),
  (4, -2, 'link_customer', null, 1, 14, 'pending', 'a link keeps its own attempts'),
  (5, -2, 'invite', -21, 1, 15, 'pending', 'an invite shares its attempt number with the link of that customer'),
  (6, -2, 'invite', -22, 1, 16, 'pending', 'two people of one customer share an attempt number')
) as opened(position, customer_id, kind, contact_id, attempt, number, expected, label)
order by position;
select is(
  pg_temp.open_request(
    -2, 'link_customer', null, 1, pg_temp.request_id(17),
    '{"state": "failed", "settled_at": "2026-01-02", "failure_code": "org_unavailable"}'
  ),
  '23505 crm_customer_setup_requests_link_attempt_key', 'a link attempt is not repeated'
);

select is(
  pg_temp.deliver(pg_temp.answer(response, pg_temp.request_id(14))), '22023 crm_aut0_app_request_unknown',
  'an invite answer does not settle a link'
)
from example where name = 'sent';

select is(
  pg_temp.script('synthetic-invites-delayed', 'delayed', response) || ' '
    || pg_temp.call('synthetic-invites-delayed', pg_temp.request_id(15)),
  'scripted null', 'a delayed invite answers null'
)
from example where name = 'sent';
select is(
  pg_temp.outcome(pg_temp.request_id(15)), '["pending", false, null, null, null]', 'a delayed invite stays pending'
);

create temporary table delayed_answer as
select response from crm_private.aut0_app_simulator where request_id = pg_temp.request_id(15);
select is(
  pg_temp.deliver(response)::jsonb ->> 'state', 'succeeded', 'the delayed answer settles an invite of an unlinked customer'
)
from delayed_answer;
select is(
  pg_temp.outcome(pg_temp.request_id(15)), '["succeeded", true, null, null, null]', 'a sent invite records its date and no org'
);
select is(
  pg_temp.deliver(pg_temp.answer(response, pg_temp.request_id(11)))::jsonb ->> 'state', 'failed',
  'a failure settles an invite of a linked customer'
)
from example where name = 'failed';
select is(
  pg_temp.outcome(pg_temp.request_id(11)), '["failed", true, "recipient_unavailable", null, null]',
  'a failed invite records its code'
);
select is(
  pg_temp.deliver(pg_temp.answer(response, pg_temp.request_id(13)))::jsonb ->> 'state', 'succeeded',
  'a sent answer settles an invite of a linked customer'
)
from example where name = 'sent';

-- now() is fixed inside this transaction, so only a backdated time shows a second write.
update public.crm_customer_setup_requests set settled_at = '2026-01-02' where state <> 'pending';
create temporary table requests_before as select * from public.crm_customer_setup_requests;
select is(
  pg_temp.deliver(delayed_answer.response)::jsonb, to_jsonb(before), 'the delayed answer delivered again returns the settled invite'
)
from delayed_answer, requests_before as before where before.request_id = pg_temp.request_id(15);
select set_eq(
  'select * from public.crm_customer_setup_requests', 'select * from requests_before', 'delivering again changes no request'
);
select set_eq(
  'select * from public.crm_customers', 'select * from customers_before', 'settling invites changes no customer'
);

select is(pg_temp.open_request(-1, 'invite', -11, attempt), expected, label)
from (values
  (1, 1, '23505 crm_customer_setup_requests_invite_attempt_key', 'a failed attempt is not repeated under its number'),
  (2, 2, 'pending', 'a failed invite allows attempt 2')
) as retry(position, attempt, expected, label)
order by position;
select is(
  pg_temp.outcome(pg_temp.request_id(11)), '["failed", true, "recipient_unavailable", null, null]', 'the failed attempt is kept'
);
select is(
  pg_temp.attempt('delete from public.contacts where id = -11'), '23503 crm_customer_setup_requests_contact_id_fkey',
  'an invited person cannot be deleted'
);

select * from finish();
rollback;

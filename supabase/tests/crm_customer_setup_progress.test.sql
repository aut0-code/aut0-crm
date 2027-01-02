begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
set local timezone = 'UTC';

\ir fixtures/aut0_app_v1.psql

select plan(61);

create function pg_temp.attempt(p_role text, p_sql text)
returns text
language plpgsql
as $$
declare
  v_result text;
  v_hint text;
begin
  perform set_config('request.jwt.claims', jsonb_build_object(
    'role', p_role, 'sub', '00000000-0000-4000-8000-000000059501'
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

create function pg_temp.record(p_response jsonb, p_role text default 'service_role')
returns text
language sql
as $$
  select pg_temp.attempt(p_role, format(
    'select concat_ws('' '', customer_id, app_org_id, ''#'' || app_progress_seq, case when applied then ''applied'' else ''ignored'' end)
     from public.record_aut0_app_progress(%L)', p_response
  ));
$$;

create function pg_temp.apply(p_response jsonb, p_expected_customer_id bigint)
returns text
language sql
as $$
  select pg_temp.attempt('postgres', format(
    'select concat_ws('' '', customer_id, app_org_id, ''#'' || app_progress_seq, case when applied then ''applied'' else ''ignored'' end)
     from crm_private.apply_aut0_app_progress(%L, %L)', p_response, p_expected_customer_id
  ));
$$;

create function pg_temp.milestones(p_deal_id bigint)
returns jsonb
language sql
as $$
  select pg_temp.attempt('authenticated', format(
    'select jsonb_build_object(
       ''sequence'', app_progress_seq, ''invited'', invited_at, ''accepted'', accepted_at, ''onboarded'', onboarded_on,
       ''first_used'', first_used_on
     ) from public.crm_customer_setups_summary where deal_id = %L', p_deal_id
  ))::jsonb;
$$;

create function pg_temp.reached(
  p_sequence bigint, p_invited timestamptz default null, p_accepted timestamptz default null, p_onboarded date default null,
  p_first_used date default null
)
returns jsonb
language sql
as $$
  select jsonb_build_object(
    'sequence', p_sequence, 'invited', p_invited, 'accepted', p_accepted, 'onboarded', p_onboarded, 'first_used', p_first_used
  );
$$;

create function pg_temp.people(p_deal_id bigint)
returns jsonb
language sql
as $$
  select pg_temp.attempt('authenticated', format(
    'select invitation_progress from public.crm_customer_setups_summary where deal_id = %L', p_deal_id
  ))::jsonb;
$$;

create function pg_temp.person(
  p_contact_id bigint, p_accepted timestamptz default null, p_onboarded timestamptz default null,
  p_first_used timestamptz default null
)
returns jsonb
language sql
as $$
  select jsonb_build_object(
    'contact_id', p_contact_id, 'accepted_at', p_accepted, 'onboarded_at', p_onboarded, 'first_used_at', p_first_used
  );
$$;

create function pg_temp.stored()
returns jsonb
language sql
as $$
  select jsonb_build_object(
    'customers', (select jsonb_agg(to_jsonb(customer) order by id) from public.crm_customers as customer),
    'setups', (select jsonb_agg(to_jsonb(setup) order by id) from public.crm_customer_setups as setup),
    'requests', (select jsonb_agg(to_jsonb(request) order by id) from public.crm_customer_setup_requests as request)
  );
$$;

create function pg_temp.setup_row(p_deal_id bigint)
returns jsonb
language sql
as $$
  select to_jsonb(setup) from public.crm_customer_setups as setup where deal_id = p_deal_id;
$$;

create function pg_temp.invite(
  p_deal_id bigint, p_contact_id bigint, p_state text, p_requested_at timestamptz, p_settled_at timestamptz default null,
  p_failure_code text default null
)
returns void
language sql
as $$
  insert into public.crm_customer_setup_requests
    (setup_id, customer_id, kind, contact_id, attempt, state, requested_at, settled_at, failure_code, fixture_run_id)
  select id, customer_id, 'invite', p_contact_id, 1, p_state, p_requested_at, p_settled_at, p_failure_code, fixture_run_id
  from public.crm_customer_setups where deal_id = p_deal_id;
$$;

insert into public.fixture_runs (run_id) values ('synthetic-ingest');
insert into auth.users (id, email, is_sso_user)
values ('00000000-0000-4000-8000-000000059501', 'person9501@example.invalid', true);
update public.sales set disabled = false, fixture_run_id = 'synthetic-ingest'
where user_id = '00000000-0000-4000-8000-000000059501';
insert into public.companies (id, name, logo, fixture_run_id)
select id, 'Synthetic Practice ' || id, '{}', 'synthetic-ingest' from generate_series(-2, -1) as id;
insert into public.contacts (id, first_name, last_name, avatar, company_id, fixture_run_id)
select id, 'Synthetic', 'Person ' || id, '{}', -1, 'synthetic-ingest' from generate_series(-16, -11) as id;
insert into public.contacts (id, first_name, last_name, avatar, company_id, fixture_run_id)
values (-21, 'Synthetic', 'Person -21', '{}', -2, 'synthetic-ingest');
insert into public.crm_customers (id, company_id, name, name_confirmed_at, app_org_id, app_linked_at, fixture_run_id)
overriding system value
values
  (-1, -1, 'Synthetic Practice -1', '2027-01-02', 'org-synthetic-created', '2027-01-02', 'synthetic-ingest'),
  (-2, -2, 'Synthetic Practice -2', '2027-01-02', 'org-synthetic-existing', '2027-01-02', 'synthetic-ingest');
insert into public.deals (id, name, company_id, contact_ids, stage, sales_id, fixture_run_id)
select deal_id, 'Synthetic Deal ' || deal_id, -1, '{-11}', 'in-discussion', member.id, 'synthetic-ingest'
from generate_series(-2, -1) as deal_id, public.sales as member
where member.user_id = '00000000-0000-4000-8000-000000059501';
update public.deals set stage = 'won', signed_on = '2027-01-02', signature_evidence = 'Synthetic signed agreement'
where id in (-2, -1);

insert into public.crm_customer_setup_requests
  (setup_id, customer_id, kind, attempt, state, requested_at, settled_at, app_org_id, org_status, fixture_run_id)
select id, customer_id, 'link_customer', 1, 'succeeded', '2027-01-02', '2027-01-02', 'org-synthetic-created', 'created',
  fixture_run_id
from public.crm_customer_setups where deal_id = -1;
select pg_temp.invite(-1, -11, 'succeeded', '2027-01-03T08:00Z', '2027-01-03T10:00Z') \g /dev/null
select pg_temp.invite(-1, -12, 'succeeded', '2027-01-03T08:00Z', '2027-01-03T09:00Z') \g /dev/null
select pg_temp.invite(-1, -13, 'pending', '2027-01-03T08:00Z') \g /dev/null
select pg_temp.invite(-1, -14, 'failed', '2027-01-03T08:00Z', '2027-01-03T08:30Z', 'recipient_unavailable') \g /dev/null
select pg_temp.invite(-1, -15, 'blocked', '2027-01-03T08:00Z', '2027-01-03T09:00Z', 'contact_restricted') \g /dev/null

create temporary table before_ingest as
select pg_temp.setup_row(-1) as first_setup, pg_temp.setup_row(-2) as second_setup,
  (select invitations from public.crm_customer_setups_summary where deal_id = -1) as invitations;

select results_eq(
  'select deal_id, customer_id from public.crm_customer_setups order by deal_id desc',
  'values (-1::bigint, -1::bigint), (-2, -1)', 'two signed deals of a practice share its customer'
);
select is(pg_temp.milestones(-1), pg_temp.reached(0), 'a setup starts without milestones');
select is(
  pg_temp.people(-1), jsonb_build_array(pg_temp.person(-12), pg_temp.person(-11)),
  'only people whose invitation was sent are listed, without progress'
);

select is(
  pg_temp.record(:'aut0_app_v1_progress_accepted'), '-1 org-synthetic-created #1 applied', 'the first sequence is applied'
);
select is(
  pg_temp.milestones(-1), pg_temp.reached(1, '2027-01-03T09:00Z', '2027-01-04T09:30Z'),
  'the setup shows its first invitation and acceptance'
);
select is(
  pg_temp.record(:'aut0_app_v1_progress_first_used'), '-1 org-synthetic-created #3 applied',
  'a later sequence is applied while an earlier one is missing'
);
select is(
  pg_temp.milestones(-1), pg_temp.reached(3, '2027-01-03T09:00Z', '2027-01-04T09:30Z', '2027-01-05', '2027-01-06'),
  'the setup shows acceptance, onboarding and first use'
);
select is(
  pg_temp.people(-1),
  jsonb_build_array(
    pg_temp.person(-12), pg_temp.person(-11, '2027-01-04T09:30Z', '2027-01-05T14:00Z', '2027-01-06T08:15:30.25Z')
  ),
  'each person shows their own progress'
);
select is(
  pg_temp.attempt('authenticated',
    'select concat_ws('' '', app_org_id, app_linked_at) from public.crm_customer_setups_summary where deal_id = -1'),
  'org-synthetic-created 2027-01-02 00:00:00+00', 'the summary shows the linked org'
);
select is(summary.invitations, before_ingest.invitations, 'progress leaves the invitation outcomes as they were')
from before_ingest, public.crm_customer_setups_summary as summary where summary.deal_id = -1;
select is(pg_temp.milestones(-2), pg_temp.reached(3), 'a second signed deal inherits no milestone');
select is(pg_temp.people(-2), '[]', 'a second signed deal lists nobody before its own invitations');
select is(pg_temp.setup_row(-2), second_setup, 'progress does not touch a setup that invited nobody') from before_ingest;

create temporary table before_late as select pg_temp.stored() as stored;
select is(pg_temp.record(late.response), '-1 org-synthetic-created #3 ignored', label || ' is ignored')
from (values
  (1, :'aut0_app_v1_progress_onboarded'::jsonb, 'a delayed older sequence'),
  (2, :'aut0_app_v1_progress_onboarded'::jsonb || '{"progress": [
    {"contact_id": -11, "accepted_at": "2027-01-03T12:00:00Z"}, {"contact_id": -12, "first_used_at": "2027-01-03T12:00:00Z"}
  ]}', 'an older sequence with earlier times'),
  (3, :'aut0_app_v1_progress_first_used', 'a repeated sequence')
) as late(position, response, label)
order by position;
select is(pg_temp.stored(), stored, 'ignored sequences change no customer, setup or request') from before_late;

select is(
  pg_temp.record(:'aut0_app_v1_progress_accepted'::jsonb || newer.change),
  format('-1 org-synthetic-created #%s applied', newer.change ->> 'sequence'), newer.label || ' is applied'
)
from (values
  (1, '{"sequence": 4, "progress": []}'::jsonb, 'a newer sequence without the person'),
  (2, '{"sequence": 5, "progress": [{"contact_id": -11, "accepted_at": null, "first_used_at": null}]}',
    'a newer sequence without the milestones'),
  (3, '{"sequence": 6, "progress": [{
    "contact_id": -11, "accepted_at": "2027-01-10T00:00:00Z", "onboarded_at": "2027-01-11T00:00:00Z",
    "first_used_at": "2027-01-12T00:00:00Z"
  }]}', 'a newer sequence with later times')
) as newer(position, change, label)
order by position;
select is(
  pg_temp.stored() - 'customers', stored - 'customers', 'omitted or later times change no recorded milestone'
)
from before_late;
select is(
  pg_temp.milestones(-1), pg_temp.reached(6, '2027-01-03T09:00Z', '2027-01-04T09:30Z', '2027-01-05', '2027-01-06'),
  'the setup keeps its milestones under the newest sequence'
);

set local timezone = 'Pacific/Kiritimati';
select is(
  pg_temp.record(:'aut0_app_v1_progress_accepted'::jsonb || '{"sequence": 7, "progress": [
    {"contact_id": -12, "accepted_at": "2027-01-04T01:00:00Z", "onboarded_at": "2027-01-05T00:30:00+01:00",
      "first_used_at": "2027-01-03T07:59:59Z"},
    {"contact_id": -13, "accepted_at": "2027-01-03T08:30:00Z"}, {"contact_id": -14, "accepted_at": "2027-01-03T08:30:00Z"},
    {"contact_id": -15, "accepted_at": "2027-01-03T08:30:00Z"}, {"contact_id": -16, "accepted_at": "2027-01-03T08:30:00Z"}
  ]}'),
  '-1 org-synthetic-created #7 applied', 'progress for several people is applied'
);
set local timezone = 'UTC';
select is(
  pg_temp.milestones(-1), pg_temp.reached(7, '2027-01-03T09:00Z', '2027-01-04T01:00Z', '2027-01-04', '2027-01-06'),
  'the setup shows the earliest time of anyone invited, as a UTC date'
);
select is(
  pg_temp.people(-1),
  jsonb_build_array(
    pg_temp.person(-12, '2027-01-04T01:00Z', '2027-01-04T23:30Z'),
    pg_temp.person(-11, '2027-01-04T09:30Z', '2027-01-05T14:00Z', '2027-01-06T08:15:30.25Z')
  ),
  'a time before the invitation and people without a sent invitation are ignored'
);

select pg_temp.invite(-2, -11, 'succeeded', '2027-01-08T00:00Z', '2027-01-08T09:00Z') \g /dev/null
select is(
  pg_temp.record(:'aut0_app_v1_progress_first_used'::jsonb || '{"sequence": 8}'), '-1 org-synthetic-created #8 applied',
  'the earlier progress of a person invited again is applied'
);
select is(
  pg_temp.milestones(-2), pg_temp.reached(8, '2027-01-08T09:00Z'),
  'a later agreement that invites the same person shows only its own invitation'
);
select is(
  pg_temp.people(-2), jsonb_build_array(pg_temp.person(-11)), 'the person invited again has no progress on the later agreement'
);
select is(
  pg_temp.record(:'aut0_app_v1_progress_accepted'::jsonb || '{"sequence": 9, "progress": [{
    "contact_id": -11, "accepted_at": "2027-01-08T00:00:00Z", "onboarded_at": "2027-01-09T12:00:00Z",
    "first_used_at": "2027-01-10T12:00:00Z"
  }]}'),
  '-1 org-synthetic-created #9 applied', 'progress since the second invitation is applied'
);
select is(
  pg_temp.milestones(-2), pg_temp.reached(9, '2027-01-08T09:00Z', '2027-01-08T00:00Z', '2027-01-09', '2027-01-10'),
  'the later agreement records progress from its own invitation on'
);
select is(
  pg_temp.milestones(-1), pg_temp.reached(9, '2027-01-03T09:00Z', '2027-01-04T01:00Z', '2027-01-04', '2027-01-06'),
  'the first agreement keeps its earlier milestones'
);
select is(
  pg_temp.record(:'aut0_app_v1_progress_accepted'::jsonb || '{"sequence": 10, "progress": [
    {"contact_id": -11, "accepted_at": "2027-01-03T12:00:00Z"}
  ]}'),
  '-1 org-synthetic-created #10 applied', 'a corrected earlier time is applied'
);
select is(
  pg_temp.milestones(-1) ->> 'accepted', '2027-01-03T12:00:00+00:00', 'a corrected earlier time replaces the recorded one'
);
select is(
  array[pg_temp.setup_row(-1) -> 'version', pg_temp.setup_row(-2) -> 'version'],
  array[first_setup -> 'version', second_setup -> 'version'], 'progress changes no setup version'
)
from before_ingest;

create temporary table before_refusals as select pg_temp.stored() as stored;
select is(pg_temp.record(refused.response), expected, label || ' is refused')
from (values
  (1, :'aut0_app_v1_progress_accepted'::jsonb || '{"org_id": "org-synthetic-unknown", "sequence": 11}',
    '22023 crm_aut0_app_org_unknown', 'an unknown org'),
  (2, :'aut0_app_v2_progress', '22023 crm_aut0_app_contract', 'a v2 response'),
  (3, :'aut0_app_v1_progress_failed', '22023 crm_aut0_app_contract', 'a failed response'),
  (4, :'aut0_app_v1_link_created', '22023 crm_aut0_app_contract', 'a link response'),
  (5, :'aut0_app_v1_invite_sent', '22023 crm_aut0_app_contract', 'an invite response'),
  (6, :'aut0_app_v1_progress_accepted'::jsonb || '{"sequence": 0}', '22023 crm_aut0_app_contract', 'a malformed response'),
  (7, null, '22023 crm_aut0_app_contract', 'a missing response')
) as refused(position, response, expected, label)
order by position;
select is(
  pg_temp.apply(:'aut0_app_v1_progress_accepted'::jsonb || change, customer_id), '22023 crm_aut0_app_org_conflict',
  label || ' is refused'
)
from (values
  (1, '{"sequence": 11}'::jsonb, -2, 'progress for the org of another customer'),
  (2, '{"sequence": 11, "org_id": "org-synthetic-unknown"}', -1, 'progress for an unknown org'),
  (3, '{"sequence": 11}', -3, 'progress for a customer that does not exist')
) as refused(position, change, customer_id, label)
order by position;
select is(pg_temp.stored(), stored, 'refused progress changes no customer, setup or request') from before_refusals;
select is(
  pg_temp.apply(:'aut0_app_v1_progress_accepted'::jsonb || '{"sequence": 11}', -1), '-1 org-synthetic-created #11 applied',
  'progress for the expected customer is applied'
);

select is(pg_temp.record(:'aut0_app_v1_progress_accepted', role), '42501', role || ' cannot record progress')
from unnest(array['anon', 'authenticated']) as role;
select is(
  has_function_privilege(role, 'crm_private.apply_aut0_app_progress(jsonb, bigint)', 'execute'), false,
  role || ' cannot apply progress directly'
)
from unnest(array['anon', 'authenticated', 'service_role']) as role;
select is_empty(
  $$select from pg_proc, aclexplode(proacl) as granted
    where proname in ('apply_aut0_app_progress', 'record_aut0_app_progress') and granted.grantee = 0$$,
  'no progress function is public'
);

update public.deals set company_id = -2, contact_ids = '{-21}' where id = -2;
select is(
  pg_temp.milestones(-2), pg_temp.reached(0), 'a setup moved to another customer drops the milestones of the previous one'
);

create temporary table before_moves as select pg_temp.milestones(-1) as first_setup;
update public.deals set company_id = -2, contact_ids = '{-21}' where id = -1;
select is(
  pg_temp.milestones(-1), pg_temp.reached(0), 'a setup moved to a customer it invited nobody for has no milestones'
);
set local timezone = 'Pacific/Kiritimati';
update public.deals set company_id = -1, contact_ids = '{-11}' where id = -1;
set local timezone = 'UTC';
select is(pg_temp.milestones(-1), first_setup, 'a setup returned from another customer has its milestones again')
from before_moves;
update public.deals set company_id = null, contact_ids = '{}' where id = -1;
select is(pg_temp.milestones(-1), pg_temp.reached(null), 'a setup without a customer has no milestones');
update public.deals set company_id = -1, contact_ids = '{-11}' where id = -1;
select is(pg_temp.milestones(-1), first_setup, 'a setup returned from having no customer has its milestones again')
from before_moves;

update public.deals set company_id = -2, contact_ids = '{-21}' where id = -1;
select is(
  pg_temp.record(:'aut0_app_v1_progress_accepted'::jsonb || '{"sequence": 12, "progress": [
    {"contact_id": -12, "first_used_at": "2027-01-05T12:00:00Z"}
  ]}'),
  '-1 org-synthetic-created #12 applied', 'progress is applied while the setup is with another customer'
);
update public.deals set company_id = -1, contact_ids = '{-11}' where id = -1;
select is(
  pg_temp.milestones(-1), first_setup || '{"sequence": 12, "first_used": "2027-01-05"}',
  'a returned setup shows progress recorded while it was away'
)
from before_moves;

select pg_temp.invite(-2, -21, 'succeeded', '2027-01-08T00:00Z', '2027-01-08T10:00Z') \g /dev/null
update public.deals set company_id = -1, contact_ids = '{-11}' where id = -2;
select is(
  pg_temp.milestones(-2), pg_temp.reached(12, '2027-01-08T09:00Z', '2027-01-08T00:00Z', '2027-01-09', '2027-01-10'),
  'a setup that invited people for two customers shows only those of its current one'
);
update public.deals set company_id = -2, contact_ids = '{-21}' where id = -2;
select is(
  pg_temp.milestones(-2), pg_temp.reached(0), 'a setup returned to a customer without progress has no milestones yet'
);

select * from finish();
rollback;

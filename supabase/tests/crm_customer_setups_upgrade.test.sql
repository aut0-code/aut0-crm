begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
set local client_min_messages = warning;

select plan(10);

create function pg_temp.stored_hashes()
returns jsonb
language sql
as $$
  select jsonb_build_object(
    'deals', (select md5(jsonb_agg(to_jsonb(deal) order by deal.id)::text) from public.deals as deal),
    'tasks', (select md5(jsonb_agg(to_jsonb(task) order by task.id)::text) from public.tasks as task)
  );
$$;

insert into auth.users (id, email, is_sso_user)
values ('00000000-0000-4000-8000-000000000821', 'member@example.invalid', true);
insert into public.contacts (id, first_name, avatar) values (-821, 'Ada', '{}');

alter table public.deals disable trigger open_customer_setup;
alter table public.deals disable trigger zza_enforce_deal_stage;
insert into public.deals (id, name, contact_ids, stage, sales_id, signed_on, signature_evidence)
select earlier.id, name, '{-821}', stage, member.id, signed_on, evidence
from public.sales as member, (values
  (-821, 'Test Unsigned Win', 'won', null::date, null),
  (-822, 'Test Signed Win', 'won', '2026-01-02', 'Signed agreement on file'),
  (-823, 'Test Open', 'in-discussion', null, null)
) as earlier(id, name, stage, signed_on, evidence)
where member.user_id = '00000000-0000-4000-8000-000000000821';
alter table public.deals enable trigger zza_enforce_deal_stage;
alter table public.deals enable trigger open_customer_setup;
insert into public.tasks (id, contact_id, deal_id, text, done_date) values
  (-821, -821, -822, 'Test open task', null),
  (-822, -821, -822, 'Test done task', '2026-01-03');
create temporary table before_upgrade as select pg_temp.stored_hashes() as hashes;

\ir ../migrations/20261229110000_crm_customer_setups.sql
\ir ../migrations/20261229110000_crm_customer_setups.sql

select is(pg_temp.stored_hashes(), hashes, 'running the upgrade twice changes no deal and no task') from before_upgrade;
select is_empty('select * from public.crm_customer_setups', 'deals won before the upgrade get no setup');

update public.deals set description = 'Edited' where id in (-821, -822);
update public.deals set stage = 'won', name = 'Test Edited Win' where id in (-821, -822);
select is_empty('select * from public.crm_customer_setups', 'editing an earlier win starts no setup');
select set_eq(
  'select id from public.tasks', array[-821, -822]::bigint[], 'editing an earlier win adds no follow-up'
);

select lives_ok(
  $$select from public.move_deal_stage(-823, 'in-discussion', 'won', '2026-01-02', 'Signed agreement on file')$$,
  'an earlier open deal closes after the upgrade'
);
select results_eq(
  'select deal_id, status from public.crm_customer_setups', $$values (-823::bigint, 'open')$$, 'the new win opens one setup'
);
select is((select count(*) from public.tasks where deal_id = -823), 1::bigint, 'the new win adds one follow-up');

-- Later migrations append columns, which the earlier definition cannot replace.
drop view public.crm_customer_setups_summary;
\ir ../migrations/20261229190000_crm_customer_setup_proposals.sql
create temporary table after_proposals as select to_jsonb(setup) as setup from public.crm_customer_setups as setup;
\ir ../migrations/20261229190000_crm_customer_setup_proposals.sql

select results_eq(
  'select deal_id, status, customer_name from public.crm_customer_setups_summary',
  $$values (-823::bigint, 'needs_confirmation', 'Ada')$$,
  'the proposal upgrade proposes a customer for the earlier setup and opens none for earlier wins'
);
select set_eq(
  'select to_jsonb(setup) from public.crm_customer_setups as setup', 'select setup from after_proposals',
  'running the proposal upgrade twice changes no setup'
);
select is((select count(*) from public.tasks where deal_id = -823), 1::bigint, 'the proposal upgrade adds no follow-up');

select * from finish();

rollback;

begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
set local client_min_messages = warning;

select plan(6);

create function pg_temp.board()
returns table (scope text, stage text, index smallint, ids bigint[])
language sql
as $$
  select deal.fixture_run_id, deal.stage, deal.index, array_agg(deal.id order by deal.id desc)
  from public.deals as deal
  where deal.id between -499 and -401
  group by deal.fixture_run_id, deal.stage, deal.index
$$;

insert into public.fixture_runs (run_id) values ('deal-upgrade-test');

-- Puts back a board written before the stage rules.
alter table public.deals disable trigger zza_enforce_deal_stage;
insert into public.deals (id, name, stage, index, archived_at, fixture_run_id) values
  (-401, 'Test Proposal', 'proposal-sent', 0, null, null),
  (-402, 'Test Second Proposal', 'proposal-sent', 1, null, null),
  (-403, 'Test Negotiation', 'in-negociation', 0, null, null),
  (-404, 'Test Delayed', 'delayed', 1, null, null),
  (-405, 'Test Archived Proposal', 'proposal-sent', 0, now(), null),
  (-406, 'Test Opportunity', 'opportunity', 0, null, null),
  (-407, 'Test Interest', 'initial', 0, null, null),
  (-408, 'Test No Position', 'opportunity', null, null, null),
  (-409, 'Test Won', 'won', 4, null, null),
  (-410, 'Test Custom', 'qualified', 4, null, null),
  (-411, 'Test Fixture Proposal', 'proposal-sent', 0, null, 'deal-upgrade-test'),
  (-412, 'Test Fixture Negotiation', 'in-negociation', 0, null, 'deal-upgrade-test');
alter table public.deals enable trigger zza_enforce_deal_stage;
create temporary table before_upgrade as select * from public.deals;
create temporary table audit_before as select max(id) as last_id from public.crm_audit_events;

\ir ../migrations/20261228130000_crm_deal_stage.sql

select results_eq(
  $$select id, stage from public.deals where id between -499 and -401 order by id desc$$,
  $$values
    (-401::bigint, 'in-discussion'), (-402, 'in-discussion'), (-403, 'in-discussion'), (-404, 'in-discussion'),
    (-405, 'in-discussion'), (-406, 'initial'), (-407, 'initial'), (-408, 'initial'), (-409, 'won'),
    (-410, 'qualified'), (-411, 'in-discussion'), (-412, 'in-discussion')$$,
  'upstream open stages move to the approved ones, and other stages stay'
);
select set_eq(
  $$select * from pg_temp.board() where stage in ('initial', 'in-discussion')$$,
  $$values
    (null, 'in-discussion', 0::smallint, '{-405}'::bigint[]),
    (null, 'in-discussion', 1::smallint, '{-403}'::bigint[]),
    (null, 'in-discussion', 2::smallint, '{-401}'::bigint[]),
    (null, 'in-discussion', 3::smallint, '{-404}'::bigint[]),
    (null, 'in-discussion', 4::smallint, '{-402}'::bigint[]),
    (null, 'initial', 0::smallint, '{-408}'::bigint[]),
    (null, 'initial', 1::smallint, '{-407}'::bigint[]),
    (null, 'initial', 2::smallint, '{-406}'::bigint[]),
    ('deal-upgrade-test', 'in-discussion', 0::smallint, '{-412}'::bigint[]),
    ('deal-upgrade-test', 'in-discussion', 1::smallint, '{-411}'::bigint[])$$,
  'every card in a merged column has its own position in its fixture scope'
);
select set_eq(
  $$select to_jsonb(deal) - 'stage' - 'index' from public.deals as deal$$,
  $$select to_jsonb(deal) - 'stage' - 'index' from before_upgrade as deal$$,
  'the upgrade changes nothing else on a deal'
);
select results_eq(
  $$select id, stage, index from public.deals where id in (-409, -410) order by id desc$$,
  $$values (-409::bigint, 'won', 4::smallint), (-410, 'qualified', 4::smallint)$$,
  'columns that receive no card keep their positions'
);
select is_empty(
  $$select entity_id from public.crm_audit_events, audit_before
    where id > last_id and entity_type = 'deals' group by entity_id having count(*) > 1$$,
  'each deal gets at most one audit event'
);

create temporary table after_upgrade as select * from public.deals;
\ir ../migrations/20261228130000_crm_deal_stage.sql
select set_eq('select * from public.deals', 'select * from after_upgrade', 'running the upgrade again changes no deal');

select * from finish();

rollback;

begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(6);

insert into public.user_invitations (user_id) values
  ('00000000-0000-4000-8000-000000000022'),
  ('00000000-0000-4000-8000-000000000023');

insert into auth.users (id, email, is_sso_user) values
  ('00000000-0000-4000-8000-000000000021', 'admin@example.invalid', false),
  ('00000000-0000-4000-8000-000000000022', 'member@example.invalid', false),
  ('00000000-0000-4000-8000-000000000023', 'fixture@example.invalid', false);

insert into public.fixture_runs (run_id) values ('run-alpha');
update public.sales set fixture_run_id = 'run-alpha'
where user_id = '00000000-0000-4000-8000-000000000023';

insert into public.deals (name, stage, amount, fixture_run_id, signed_on, signature_evidence, lost_reason) values
  ('Ordinary win', 'won', 125, null, '2026-01-02', 'Signed agreement on file', null),
  ('Ordinary open A', 'initial', 300, null, null, null, null),
  ('Ordinary open B', 'initial', 700, null, null, null, null),
  ('Ordinary loss', 'lost', 40, null, null, null, 'Chose another vendor'),
  ('Fixture win', 'won', 217, 'run-alpha', '2026-01-02', 'Signed agreement on file', null),
  ('Fixture open', 'initial', 900, 'run-alpha', null, null, null);

insert into public.configuration (id, config)
values (1, '{"dealPipelineStatuses":["won"]}')
on conflict (id) do update set config = excluded.config;

set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000022';
set local role authenticated;

select results_eq(
  'select deal_count, won_deal_count, won_deal_amount from public.sales_report',
  'values (4::bigint, 1::bigint, 125::bigint)',
  'default report counts won deals when the pipeline setting is won'
);

reset role;
update public.configuration set config = '{"dealPipelineStatuses":["initial"]}' where id = 1;
set local role authenticated;

select results_eq(
  'select deal_count, won_deal_count, won_deal_amount from public.sales_report',
  'values (4::bigint, 1::bigint, 125::bigint)',
  'sales_report won totals ignore the pipeline setting'
);
select results_eq(
  'select deal_count, won_deal_count, won_deal_amount from public.get_sales_report()',
  'values (4::bigint, 1::bigint, 125::bigint)',
  'get_sales_report won totals ignore the pipeline setting'
);
select throws_ok(
  $$select * from public.get_sales_report(true, 'run-alpha')$$,
  '42501',
  null,
  'ordinary member cannot read a fixture run'
);

set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000023';

select results_eq(
  $$select deal_count, won_deal_count, won_deal_amount from public.get_sales_report(true, 'run-alpha')$$,
  'values (2::bigint, 1::bigint, 217::bigint)',
  'test-mode won totals ignore the pipeline setting'
);
select is_empty(
  'select * from public.sales_report',
  'fixture user gets no default report'
);

select * from finish();
rollback;

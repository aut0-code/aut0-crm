begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(53);

create function pg_temp.run_as(p_name text, p_sql text)
returns text
language plpgsql
as $$
declare
  v_claims constant jsonb := case p_name
    when 'service_role' then '{"role": "service_role"}'
    else jsonb_build_object('role', 'authenticated', 'sub', '00000000-0000-4000-8000-0000000008' || case p_name
      when 'owner' then '01' when 'colleague' then '02' when 'other run' then '03'
    end)
  end;
  v_rows bigint;
begin
  perform set_config('request.jwt.claims', v_claims::text, true);
  execute format('set local role %I', v_claims ->> 'role');
  execute p_sql;
  get diagnostics v_rows = row_count;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return v_rows || ' rows';
exception when others then
  return concat_ws(' ', sqlstate, sqlerrm);
end;
$$;

create function pg_temp.read_setup(p_name text, p_deal_id bigint)
returns jsonb
language plpgsql
as $$
declare
  v_found jsonb;
begin
  perform set_config('request.jwt.claims', jsonb_build_object(
    'role', 'authenticated',
    'sub', '00000000-0000-4000-8000-0000000008' || case p_name when 'owner' then '01' when 'other run' then '03' end
  )::text, true);
  set local role authenticated;
  select jsonb_build_object(
    'setups', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'status', setup.status, 'company', setup.company_id, 'run', setup.fixture_run_id
      )), '[]')
      from public.crm_customer_setups as setup where setup.deal_id = p_deal_id
    ),
    'tasks', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'owner', task.sales_id, 'contact', task.contact_id, 'type', task.type, 'text', task.text,
        'run', task.fixture_run_id, 'is_open', task.done_date is null, 'is_due_tomorrow', task.due_date = now() + interval '1 day',
        'is_linked', exists (select from public.crm_customer_setups as setup where setup.followup_task_id = task.id)
      )), '[]')
      from public.tasks as task where task.deal_id = p_deal_id
    )
  ) into v_found;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return v_found;
end;
$$;

create function pg_temp.opened(p_deal_name text, p_owner bigint default -801, p_contact bigint default -811)
returns jsonb
language sql
as $$
  select jsonb_build_object(
    'setups', jsonb_build_array(jsonb_build_object('status', 'open', 'company', -801, 'run', 'customer-setup-test')),
    'tasks', jsonb_build_array(jsonb_build_object(
      'owner', p_owner, 'contact', p_contact, 'type', 'follow-up', 'text', 'Start customer setup: ' || p_deal_name,
      'run', 'customer-setup-test', 'is_open', true, 'is_due_tomorrow', true, 'is_linked', true
    ))
  );
$$;

create function pg_temp.win_sql(p_deal_id bigint)
returns text
language sql
as $$
  select format(
    $sql$select from public.move_deal_stage(%s, 'in-discussion', 'won', '2026-01-02', 'Signed agreement on file')$sql$, p_deal_id
  );
$$;

insert into public.fixture_runs (run_id) values ('customer-setup-test'), ('customer-setup-other');
insert into auth.users (id, email, is_sso_user) values
  ('00000000-0000-4000-8000-000000000800', 'bootstrap@example.invalid', true),
  ('00000000-0000-4000-8000-000000000801', 'owner@example.invalid', true),
  ('00000000-0000-4000-8000-000000000802', 'colleague@example.invalid', true),
  ('00000000-0000-4000-8000-000000000803', 'other@example.invalid', true),
  ('00000000-0000-4000-8000-000000000804', 'disabled@example.invalid', true);
update public.sales
set id = -right(user_id::text, 3)::bigint, disabled = user_id::text like '%804',
  fixture_run_id = case when user_id::text like '%803' then 'customer-setup-other' else 'customer-setup-test' end
where user_id::text like '00000000-0000-4000-8000-00000000080_' and user_id::text not like '%800';

insert into public.companies (id, name, logo, fixture_run_id)
values (-801, 'Test Harbor Practice', '{}', 'customer-setup-test');
insert into public.contacts (id, first_name, company_id, avatar, fixture_run_id) values
  (-811, 'Ada', -801, '{}', 'customer-setup-test'),
  (-812, 'Bo', -801, '{}', 'customer-setup-test'),
  (-813, 'Removed', -801, '{}', 'customer-setup-test');
insert into public.deals (id, name, company_id, contact_ids, stage, sales_id, fixture_run_id) values
  (-1, 'Test Signed', -801, '{-811,-812}', 'initial', -801, 'customer-setup-test'),
  (-2, 'Test Lost Early', -801, '{-811}', 'initial', -801, 'customer-setup-test'),
  (-3, 'Test Lost Late', -801, '{-811}', 'initial', -801, 'customer-setup-test'),
  (-4, 'Test No Participant', -801, null, 'in-discussion', -801, 'customer-setup-test'),
  (-5, 'Test Disabled Owner', -801, '{-811}', 'in-discussion', -804, 'customer-setup-test'),
  (-6, 'Test Covered Owner', -801, '{-811}', 'in-discussion', -804, 'customer-setup-test'),
  (-7, 'Test Removed Participant', -801, '{-813,-812}', 'in-discussion', -801, 'customer-setup-test');
delete from public.contacts where id = -813;

create temporary table tasks_before as select * from public.tasks;

select is(
  pg_temp.read_setup('owner', id), '{"setups": [], "tasks": []}', format('open deal %s has no setup', id)
)
from unnest(array[-1, -2, -3, -4]) as id;

select is(
  pg_temp.run_as('owner', format($$select from public.move_deal_stage(%s, 'initial', 'in-discussion')$$, id)),
  '1 rows', format('deal %s enters discussion', id)
)
from unnest(array[-1, -3]) as id;
select is(
  pg_temp.run_as('owner', $$select from public.move_deal_stage(-1, 'in-discussion', 'won')$$),
  '22023 invalid deal close evidence', 'an unsigned win is refused'
);
select is(
  pg_temp.run_as('owner', format($$select from public.move_deal_stage(%s, %L, 'lost', p_lost_reason => 'No budget')$$, id, stage)),
  '1 rows', format('a deal is lost from %s', stage)
)
from (values (-2, 'initial'), (-3, 'in-discussion')) as lost(id, stage);
select is((select count(*) from public.crm_customer_setups), 0::bigint, 'open, refused and lost deals start no setup');
select set_eq(
  'select * from public.tasks', 'select * from tasks_before', 'open, refused and lost deals add no follow-up'
);

select is(pg_temp.run_as('owner', pg_temp.win_sql(-1)), '1 rows', 'the owner closes a signed deal');
select is(
  pg_temp.read_setup('owner', -1), pg_temp.opened('Test Signed'), 'the owner reads one open setup and its follow-up after reopening'
);
select results_eq(
  $$select entity_type, reason from public.crm_audit_events
    where (entity_type = 'deals' and entity_id = -1 and changed_fields @> '{signed_on}')
      or (entity_type = 'tasks' and entity_id = (select followup_task_id from public.crm_customer_setups where deal_id = -1))
    order by id$$,
  $$values ('deals', 'deal_stage_change'), ('tasks', 'followup_scheduled')$$,
  'the close and its follow-up are each audited with their own reason'
);
select is(current_setting('crm.audit_reason', true), '', 'the close leaves no audit reason behind');

select is(
  pg_temp.run_as('owner', pg_temp.win_sql(-1) || ' where replayed'), '1 rows', 'the same close is replayed'
);
select is(pg_temp.read_setup('owner', -1), pg_temp.opened('Test Signed'), 'a replay creates no duplicate');
select is(
  pg_temp.run_as('owner', $$update public.deals set name = 'Test Renamed', amount = 900, description = 'Edited' where id = -1$$),
  '1 rows', 'the won deal is edited'
);
select is(
  pg_temp.run_as('owner', $$
    update public.deals
    set name = 'Test Renamed', stage = 'won', signed_on = '2026-01-02', signature_evidence = 'Signed agreement on file',
      contact_ids = '{-812}', sales_id = -802
    where id = -1
  $$),
  '1 rows', 'the whole won deal is saved again'
);
select is(pg_temp.read_setup('owner', -1), pg_temp.opened('Test Signed'), 'editing a won deal creates no duplicate');
select is(
  pg_temp.run_as('owner', 'update public.tasks set done_date = now() where deal_id = -1'), '1 rows', 'the owner completes the follow-up'
);
select is(
  pg_temp.run_as('owner', pg_temp.win_sql(-1) || ' where replayed'), '1 rows', 'the close is replayed after the follow-up is done'
);
select is((select count(*) from public.tasks where deal_id = -1), 1::bigint, 'a completed follow-up is not opened again');

select is(pg_temp.run_as(name, pg_temp.win_sql(id)), '1 rows', format('%s still closes deal %s', name, id))
from (values ('owner', -4), ('service_role', -5)) as incomplete(name, id);
select is(
  pg_temp.read_setup('owner', id),
  '{"setups": [{"status": "pending_review", "company": -801, "run": "customer-setup-test"}], "tasks": []}',
  format('%s is saved for review without a follow-up', label)
)
from (values (-4, 'a won deal with no participant'), (-5, 'a won deal with no active owner')) as incomplete(id, label);
select is(pg_temp.run_as('colleague', pg_temp.win_sql(-6)), '1 rows', 'a colleague closes the deal of a disabled owner');
select is(
  pg_temp.read_setup('owner', -6), pg_temp.opened('Test Covered Owner', -802), 'the follow-up goes to the colleague who closed the deal'
);
select is(pg_temp.run_as('owner', pg_temp.win_sql(-7)), '1 rows', 'a deal that lists a deleted participant closes');
select is(
  pg_temp.read_setup('owner', -7), pg_temp.opened('Test Removed Participant', p_contact => -812),
  'the follow-up names the first participant who still exists'
);
select is(
  pg_temp.run_as('owner', $$
    insert into public.deals (id, name, company_id, contact_ids, stage, signed_on, signature_evidence)
    values (-8, 'Test Already Signed', -801, '{-811}', 'won', '2026-01-02', 'Signed agreement on file')
  $$),
  '1 rows', 'a deal is recorded as already signed'
);
select is(pg_temp.read_setup('owner', -8), pg_temp.opened('Test Already Signed'), 'a deal inserted as Won opens one setup');

insert into public.companies (id, name, logo, fixture_run_id)
values (-802, 'Test Closing Practice', '{}', 'customer-setup-test');
insert into public.contacts (id, first_name, company_id, avatar, fixture_run_id)
select id, 'Test Participant', case when id = -831 then -802 else -801 end, '{}', 'customer-setup-test'
from unnest(array[-821, -822, -823, -824, -825, -826, -827, -831, -832]) as id;
insert into public.deals (id, name, company_id, contact_ids, stage, sales_id, fixture_run_id) values
  (-9, 'Test Former Participant', -801, '{-821,-822}', 'in-discussion', -801, 'customer-setup-test'),
  (-10, 'Test Listed Participants', -801, '{-823,-824,-825}', 'in-discussion', -801, 'customer-setup-test'),
  (-11, 'Test Setup Done', -801, '{-826,-827}', 'in-discussion', -801, 'customer-setup-test'),
  (-12, 'Test Closing Practice', -802, '{-831,-832}', 'in-discussion', -801, 'customer-setup-test');
select is(pg_temp.run_as('owner', pg_temp.win_sql(id)), '1 rows', format('the owner closes group deal %s', id))
from unnest(array[-9, -10, -11, -12]) as id;
insert into public.tasks (contact_id, deal_id, sales_id, type, text, due_date, fixture_run_id)
values (-821, -9, -801, 'call', 'Ordinary contact task', now(), 'customer-setup-test');
create temporary table followups_before as select deal_id, followup_task_id from public.crm_customer_setups where deal_id in (-9, -10);
select is(
  pg_temp.run_as('owner', $$update public.deals set contact_ids = '{-822}' where id = -9$$), '1 rows',
  'a participant leaves a won group deal'
);
select is(pg_temp.run_as('owner', 'delete from public.contacts where id = -821'), '1 rows', 'the former participant is deleted');
select is(
  pg_temp.read_setup('owner', -9), pg_temp.opened('Test Former Participant', p_contact => -822),
  'the open follow-up moves to the remaining participant and the ordinary contact task does not'
);
select is(
  pg_temp.run_as('owner', 'delete from public.contacts where id in (-823, -824)'), '2 rows',
  'two participants still listed on a won group deal are deleted together'
);
select is(
  pg_temp.read_setup('owner', -10), pg_temp.opened('Test Listed Participants', p_contact => -825),
  'the open follow-up moves to the participant who still exists'
);
select set_eq(
  'select deal_id, followup_task_id from public.crm_customer_setups where deal_id in (-9, -10)',
  'select * from followups_before', 'each moved follow-up is the same task'
);
select is(pg_temp.run_as('owner', pg_temp.win_sql(-9) || ' where replayed'), '1 rows', 'the close is replayed after the move');
select is(
  pg_temp.read_setup('owner', -9), pg_temp.opened('Test Former Participant', p_contact => -822),
  'a replay after the move creates no duplicate'
);
update public.tasks set done_date = now() where deal_id = -11;
delete from public.contacts where id = -826;
select is((select count(*) from public.tasks where deal_id = -11), 0::bigint, 'a completed follow-up is deleted with its contact');
delete from public.companies where id = -802;
select is(
  (select count(*) from public.tasks where text = 'Start customer setup: Test Closing Practice'), 0::bigint,
  'deleting the practice leaves no follow-up on a participant from another practice'
);

select is(
  pg_temp.read_setup('other run', -1), '{"setups": [], "tasks": []}', 'a member of another fixture run reads no setup'
);
select is(
  pg_temp.run_as('owner', statement), '42501 permission denied for table crm_customer_setups', format('a member cannot %s a setup', label)
)
from (values
  ('insert', $$insert into public.crm_customer_setups (deal_id, status) values (-2, 'open')$$),
  ('update', $$update public.crm_customer_setups set status = 'open'$$),
  ('delete', 'delete from public.crm_customer_setups')
) as refused(label, statement);
select is(has_table_privilege('anon', 'public.crm_customer_setups', 'select'), false, 'anon cannot read setups');
select is(
  has_function_privilege('authenticated', 'crm_private.open_customer_setup()', 'execute'), false,
  'a member cannot call the setup trigger directly'
);

select * from finish();

rollback;

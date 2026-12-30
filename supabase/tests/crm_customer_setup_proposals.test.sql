begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(51);

create function pg_temp.act_as(p_name text)
returns void
language plpgsql
as $$
declare
  v_claims constant jsonb := case p_name
    when 'service_role' then '{"role": "service_role"}'
    else jsonb_build_object('role', 'authenticated', 'sub', '00000000-0000-4000-8000-0000000009' || case p_name
      when 'owner' then '01' when 'other run' then '02' when 'disabled' then '03'
    end)
  end;
begin
  perform set_config('request.jwt.claims', v_claims::text, true);
  execute format('set local role %I', v_claims ->> 'role');
end;
$$;

create function pg_temp.run_as(p_name text, p_sql text)
returns text
language plpgsql
as $$
declare
  v_rows bigint;
begin
  perform pg_temp.act_as(p_name);
  execute p_sql;
  get diagnostics v_rows = row_count;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return v_rows || ' rows';
exception when others then
  return concat_ws(' ', sqlstate, sqlerrm);
end;
$$;

create function pg_temp.save(
  p_name text, p_key text, p_deal_id bigint, p_version integer, p_draft jsonb
)
returns jsonb
language plpgsql
as $$
declare
  v_setup_id constant bigint := (select id from public.crm_customer_setups where deal_id = p_deal_id);
  v_saved jsonb;
  v_hint text;
begin
  perform pg_temp.act_as(p_name);
  select to_jsonb(saved) - 'setup_id' - 'customer_id' into strict v_saved
  from public.save_customer_setup(p_key, v_setup_id, p_version, p_draft) as saved;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return v_saved;
exception when others then
  get stacked diagnostics v_hint = pg_exception_hint;
  return jsonb_build_object('refused', concat_ws(' ', sqlstate, coalesce(nullif(v_hint, ''), sqlerrm)));
end;
$$;

create function pg_temp.saved(p_status text, p_version integer, p_draft jsonb, p_replayed boolean default false)
returns jsonb
language sql
as $$
  select jsonb_build_object('status', p_status, 'version', p_version, 'draft', p_draft, 'replayed', p_replayed);
$$;

create function pg_temp.read_setup(p_deal_id bigint, p_name text default 'owner')
returns jsonb
language plpgsql
as $$
declare
  v_found jsonb;
begin
  perform pg_temp.act_as(p_name);
  select jsonb_agg(jsonb_build_object(
    'status', setup.status,
    'name', setup.customer_name,
    'is_confirmed', setup.customer_name_confirmed_at is not null,
    'contacts', setup.candidate_contact_ids
  )) into v_found
  from public.crm_customer_setups_summary as setup where setup.deal_id = p_deal_id;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return v_found -> 0;
end;
$$;

create function pg_temp.progress(p_deal_id bigint)
returns jsonb
language plpgsql
as $$
declare
  v_found jsonb;
begin
  perform pg_temp.act_as('owner');
  select jsonb_build_object(
    'stage', deal.stage, 'version', setup.version, 'draft', setup.draft,
    'open_followups', (select count(*) from public.tasks where deal_id = deal.id and done_date is null)
  ) into v_found
  from public.deals as deal join public.crm_customer_setups as setup on setup.deal_id = deal.id
  where deal.id = p_deal_id;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return v_found;
end;
$$;

create function pg_temp.outbound()
returns jsonb
language sql
as $$
  select jsonb_build_object(
    'invitations', (select count(*) from public.user_invitations),
    'deliveries', (select count(*) from public.crm_delivery_attempts),
    'requests', (select count(*) from net.http_request_queue)
  );
$$;

create function pg_temp.customer_of(p_deal_id bigint)
returns bigint
language sql
as $$
  select customer_id from public.crm_customer_setups where deal_id = p_deal_id;
$$;

create function pg_temp.win(p_deal_id bigint)
returns text
language sql
as $$
  select pg_temp.run_as('owner', format(
    $sql$select from public.move_deal_stage(%s, 'in-discussion', 'won', '2026-01-02', 'Signed agreement on file')$sql$, p_deal_id
  ));
$$;

insert into public.fixture_runs (run_id) values ('customer-proposal-test'), ('customer-proposal-other');
insert into auth.users (id, email, is_sso_user) values
  ('00000000-0000-4000-8000-000000000900', 'bootstrap@example.invalid', true),
  ('00000000-0000-4000-8000-000000000901', 'owner@example.invalid', true),
  ('00000000-0000-4000-8000-000000000902', 'other@example.invalid', true),
  ('00000000-0000-4000-8000-000000000903', 'disabled@example.invalid', true);
update public.sales
set id = -right(user_id::text, 3)::bigint, disabled = user_id::text like '%903',
  fixture_run_id = case when user_id::text like '%902' then 'customer-proposal-other' else 'customer-proposal-test' end
where user_id::text like '00000000-0000-4000-8000-00000000090_' and user_id::text not like '%900';

insert into public.companies (id, name, logo, fixture_run_id)
select id, name, '{}', 'customer-proposal-test'
from (values
  (-901, 'Test Group Practice'), (-902, 'Test RCM Firm'), (-903, 'Test Unrelated Practice'), (-904, ' ')
) as company(id, name);
insert into public.contacts (id, first_name, last_name, company_id, avatar, fixture_run_id)
select id, first_name, 'Test', company_id, '{}', 'customer-proposal-test'
from (values
  (-911, 'Ada', -901), (-912, 'Bo', null), (-913, 'Cy', -901), (-914, 'Di', -903), (-915, 'Eve', -903),
  (-916, 'Sol', null), (-917, 'Flo', null), (-918, 'Gil', null), (-919, 'Sol Duplicate', null), (-920, 'Hal', null)
) as contact(id, first_name, company_id);
insert into public.contact_company_memberships (contact_id, company_id, role) values (-914, -901, 'Biller'), (-911, -901, 'Owner');
insert into public.rcm_practice_links (rcm_company_id, practice_company_id) values (-902, -903);
insert into public.deals (id, name, company_id, contact_ids, stage, sales_id, fixture_run_id)
select id, 'Test Deal ' || -id, company_id, contact_ids::bigint[], 'in-discussion', -901, 'customer-proposal-test'
from (values
  (-1, -901, '{-912,-911}'), (-2, -901, '{-911}'), (-3, null, '{-916}'), (-4, -902, '{-915}'),
  (-5, null, '{-917,-918}'), (-6, -901, null), (-7, -904, '{-920}'), (-8, null, '{-920}'), (-9, null, '{-916}')
) as deal(id, company_id, contact_ids);
create temporary table outbound_before as select pg_temp.outbound() as counts;

select is(pg_temp.win(id), '1 rows', format('signed deal %s closes', id)) from unnest(array[-1, -3, -4, -5, -6, -7]) as id;
select is(pg_temp.outbound(), counts, 'closing deals sends no invitation, message or request') from outbound_before;

select is(
  pg_temp.read_setup(-1),
  '{"status": "open", "name": "Test Group Practice", "is_confirmed": false, "contacts": [-912, -911, -914, -913]}',
  'a group agreement proposes the practice and offers its participants, practice contacts and members once each'
);
select isnt(pg_temp.customer_of(-1), null, 'the group setup references a customer');
select is(
  (select jsonb_agg(contact ->> 'first_name') from public.crm_customer_setups_summary,
    jsonb_array_elements(candidate_contacts) as contact where deal_id = -1),
  '["Bo", "Ada", "Di", "Cy"]', 'the offered contacts carry their names in the same order'
);
select is(pg_temp.read_setup(-1, 'other run'), null, 'a member of another fixture run reads no proposal');

select is(
  pg_temp.read_setup(-3), '{"status": "needs_confirmation", "name": "Sol Test", "is_confirmed": false, "contacts": [-916]}',
  'a solo contact without a business name requires confirmation'
);
select is(
  pg_temp.read_setup(-7), '{"status": "needs_confirmation", "name": null, "is_confirmed": false, "contacts": [-920]}',
  'a practice with a blank name requires confirmation'
);
select is(
  pg_temp.save('owner', 'solo-draft', -3, 1, '{"customer_name": "Sol Billing"}'),
  pg_temp.saved('needs_confirmation', 2, '{"customer_name": "Sol Billing"}'),
  'an unconfirmed name is saved and still requires confirmation'
);
select is(pg_temp.read_setup(-3) ->> 'name', 'Sol Test', 'an unconfirmed name does not rename the customer');
select is(
  pg_temp.save('owner', 'solo-blank', -3, 2, '{"customer_name": " ", "confirm_customer_name": true}'),
  '{"refused": "22023 crm_customer_setup_name_required"}', 'a blank name cannot be confirmed'
);
select is(
  pg_temp.save('owner', 'solo-confirm', -3, 2, '{"customer_name": " Sol Billing ", "confirm_customer_name": true}'),
  pg_temp.saved('open', 3, '{"customer_name": " Sol Billing ", "confirm_customer_name": true}'),
  'confirming the name opens the setup'
);
select is(
  pg_temp.read_setup(-3), '{"status": "open", "name": "Sol Billing", "is_confirmed": true, "contacts": [-916]}',
  'the confirmed name is read back on the customer'
);
select is(pg_temp.win(-9), '1 rows', 'the solo contact signs a second agreement');
select is(
  pg_temp.read_setup(-9), '{"status": "open", "name": "Sol Billing", "is_confirmed": true, "contacts": [-916]}',
  'a confirmed solo customer is not confirmed again'
);

select is(
  pg_temp.run_as('service_role', $$
    update public.crm_customer_setups set invited_at = now(), onboarded_on = '2026-02-01', first_used_on = '2026-02-02'
    where deal_id = -1
  $$),
  '1 rows', 'the first setup reaches its milestones'
);
select is(pg_temp.win(-2), '1 rows', 'the practice signs a second agreement');
select is(pg_temp.customer_of(-2), pg_temp.customer_of(-1), 'the second agreement references the same customer');
select results_eq(
  $$select deal_id, num_nonnulls(invited_at, onboarded_on, first_used_on) from public.crm_customer_setups
    where deal_id in (-1, -2) order by deal_id desc$$,
  $$values (-1::bigint, 3), (-2::bigint, 0)$$,
  'the second agreement starts its own milestones empty and the first keeps its own'
);
select is(
  pg_temp.read_setup(id) - 'contacts', '{"status": "pending_review", "name": null, "is_confirmed": false}',
  format('%s is pending review without a customer', label)
)
from (values
  (-4, 'an RCM firm'), (-5, 'a group without a practice'), (-6, 'a deal without participants')
) as unsupported(id, label);
select is(
  pg_temp.save('owner', 'review-confirm', -4, 1, '{"customer_name": "Test Firm", "confirm_customer_name": true}'),
  '{"refused": "22023 crm_customer_setup_pending_review"}', 'a name cannot be confirmed while the account is pending review'
);

savepoint interrupted;
select pg_temp.save('owner', 'group-draft', -1, 1, '{"selected_contact_ids": [-911]}') as interrupted \gset
rollback to savepoint interrupted;
select is(
  :'interrupted'::jsonb, pg_temp.saved('open', 2, '{"selected_contact_ids": [-911]}'), 'a save runs before it is interrupted'
);
select is(
  pg_temp.progress(-1), '{"stage": "won", "version": 1, "draft": {}, "open_followups": 1}',
  'an interrupted save leaves the deal Won with one follow-up and nothing saved'
);
select is(
  pg_temp.save('owner', 'group-draft', -1, 1, '{"selected_contact_ids": [-911]}'),
  pg_temp.saved('open', 2, '{"selected_contact_ids": [-911]}'), 'the same save is retried after the interruption'
);
create temporary table deferred as select pg_temp.progress(-1) as progress;
select is(
  progress, '{"stage": "won", "version": 2, "draft": {"selected_contact_ids": [-911]}, "open_followups": 1}',
  'deferred progress is read back with the deal Won and one follow-up'
)
from deferred;
select is(
  pg_temp.save('owner', 'group-draft', -1, 1, '{"selected_contact_ids": [-911]}'),
  pg_temp.saved('open', 2, '{"selected_contact_ids": [-911]}', true), 'the same save is replayed'
);
select is(
  pg_temp.save('owner', 'group-draft', -1, 2, '{"selected_contact_ids": [-912]}'),
  '{"refused": "23505 crm_request_key_conflict"}', 'a request key cannot be reused for another draft'
);
select is(
  pg_temp.save('owner', 'group-stale', -1, 1, '{"selected_contact_ids": [-912]}'),
  '{"refused": "22023 crm_customer_setup_conflict"}', 'a save from a stale version is refused'
);
select is(
  pg_temp.save('owner', 'group-invalid', -1, 2, draft::jsonb),
  '{"refused": "22023 crm_customer_setup_draft"}', format('%s is refused', label)
)
from (values
  ('[]', 'a draft that is not an object'), ('{"customer_name": 1}', 'a name that is not text'),
  ('{"confirm_customer_name": "yes"}', 'a confirmation that is not true or false'),
  ('{"selected_contact_ids": ["-911"]}', 'a contact that is not an id')
) as invalid(draft, label);
select is(pg_temp.progress(-1), progress, 'replays and refused saves change nothing') from deferred;

select is(
  pg_temp.save('other run', 'other-run', -1, 2, '{}'), '{"refused": "22023 crm_customer_setup_not_found"}',
  'a member of another fixture run cannot save the setup'
);
select is(
  pg_temp.save('disabled', 'disabled', -1, 2, '{}'), '{"refused": "42501 unauthorized caller"}',
  'a disabled member cannot save the setup'
);
select is(
  pg_temp.run_as('owner', $$update public.crm_customers set name = 'Changed'$$),
  '42501 permission denied for table crm_customers', 'a member cannot rename a customer directly'
);
select is(
  has_function_privilege('anon', 'public.save_customer_setup(text, bigint, integer, jsonb)', 'execute')
    or has_table_privilege('anon', 'public.crm_customers', 'select')
    or has_table_privilege('anon', 'public.crm_customer_setups_summary', 'select'),
  false, 'anon reaches no customer, proposal or save'
);

select is(pg_temp.run_as('owner', 'select public.merge_contacts(-916, -919)'), '1 rows', 'a solo customer is merged into a duplicate');
select is(
  pg_temp.read_setup(-3), '{"status": "open", "name": "Sol Billing", "is_confirmed": true, "contacts": [-919]}',
  'the merged contact keeps the confirmed customer'
);
select is(pg_temp.win(-8), '1 rows', 'another solo contact signs an agreement');
select is(pg_temp.run_as('owner', 'select public.merge_contacts(-919, -920)'), '1 rows', 'two solo customers are merged');
select is(
  pg_temp.read_setup(-3), '{"status": "open", "name": "Sol Billing", "is_confirmed": true, "contacts": [-920]}',
  'the confirmed name survives the merge of two customers'
);
select is(pg_temp.customer_of(-3), pg_temp.customer_of(-8), 'the merged setups reference one customer');
select is(pg_temp.outbound(), counts, 'saving setups sends no invitation, message or request') from outbound_before;

select * from finish();

rollback;

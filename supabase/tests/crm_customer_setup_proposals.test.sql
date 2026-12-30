begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(104);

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
insert into public.companies (id, name, logo, fixture_run_id)
values (-905, 'Test Second Practice', '{}', 'customer-proposal-test');
insert into public.contacts (id, first_name, last_name, company_id, avatar, fixture_run_id)
select id, first_name, 'Test', company_id, '{}', 'customer-proposal-test'
from (values
  (-931, 'Ivy', null), (-932, 'Jo', null), (-933, 'Kit', null), (-934, 'Lou', null), (-935, 'Lou Duplicate', null),
  (-936, 'Mo', null), (-937, 'Mo Duplicate', null), (-938, 'Ned', null), (-939, 'Oz', -905), (-940, 'Pat', -905),
  (-941, 'Quin', null)
) as contact(id, first_name, company_id);
insert into public.deals (id, name, company_id, contact_ids, stage, sales_id, fixture_run_id)
select id, 'Test Deal ' || -id, company_id, contact_ids::bigint[], 'in-discussion', -901, 'customer-proposal-test'
from (values
  (-21, -905, '{-939}'), (-22, null, '{-931}'), (-23, null, '{-932}'), (-24, null, '{-932}'), (-25, -905, '{-939}'),
  (-26, -905, '{-940}'), (-27, null, '{-934}'), (-28, null, '{-941}'), (-29, null, '{-936}'), (-30, null, '{-937}'),
  (-31, null, '{-938}')
) as deal(id, company_id, contact_ids);
select pg_temp.win(id) from generate_series(-31, -21) as id \g /dev/null

select pg_temp.save('owner', 'moved-draft', -21, 1, '{"selected_contact_ids": [-939]}') \g /dev/null
select is(
  pg_temp.run_as('owner', 'update public.deals set company_id = -902, contact_ids = array[-915]::bigint[] where id = -21'),
  '1 rows', 'a won deal moves to an RCM firm'
);
select is(
  pg_temp.read_setup(-21), '{"status": "pending_review", "name": null, "is_confirmed": false, "contacts": [-915]}',
  'the moved deal is pending review and offers no contact of the earlier practice'
);
select is(
  pg_temp.save('owner', 'moved-stale', -21, 2, '{}'), '{"refused": "22023 crm_customer_setup_conflict"}',
  'a save read before the move is refused'
);
select is(
  pg_temp.run_as('owner', 'update public.deals set company_id = -901, contact_ids = array[-911]::bigint[] where id = -21'),
  '1 rows', 'the won deal moves to a supported practice'
);
select is(
  pg_temp.read_setup(-21),
  '{"status": "open", "name": "Test Group Practice", "is_confirmed": false, "contacts": [-911, -914, -913]}',
  'the moved deal proposes the practice it now belongs to'
);
select is(pg_temp.customer_of(-21), pg_temp.customer_of(-1), 'the moved deal references the customer of that practice');
select is(
  pg_temp.progress(-21), '{"stage": "won", "version": 4, "draft": {}, "open_followups": 1}',
  'the moved deal stays Won with one follow-up and no draft from the earlier account'
);
select is(
  pg_temp.run_as('owner', 'update public.deals set contact_ids = array[-931,-933]::bigint[] where id = -22'), '1 rows',
  'a second participant joins a won solo deal'
);
select is(
  pg_temp.read_setup(-22), '{"status": "pending_review", "name": null, "is_confirmed": false, "contacts": [-931, -933]}',
  'a solo deal that gains a participant is pending review'
);
select is(
  pg_temp.save('owner', 'group-kept', -25, 1, '{"selected_contact_ids": [-939]}') ->> 'version', '2', 'a group draft is saved'
);
select is(
  pg_temp.run_as('owner', $$update public.deals set contact_ids = '{-939,-940}', name = 'Test Renamed' where id = -25$$),
  '1 rows', 'a participant from the same practice joins a won group deal'
);
select is(
  pg_temp.progress(-25), '{"stage": "won", "version": 2, "draft": {"selected_contact_ids": [-939]}, "open_followups": 1}',
  'an edit within the same account keeps the version and the draft'
);
select is(
  pg_temp.run_as('owner', 'insert into public.rcm_practice_links (rcm_company_id, practice_company_id) values (-905, -903)'),
  '1 rows', 'a practice is recorded as an RCM firm after its deals closed'
);
select is(
  pg_temp.read_setup(id) ->> 'status', 'pending_review', format('setup %s of the new RCM firm is pending review', id)
) from unnest(array[-25, -26]) as id;
select is(
  pg_temp.run_as('owner', 'delete from public.rcm_practice_links where rcm_company_id = -905'), '1 rows', 'the RCM link is corrected'
);
select is(
  pg_temp.read_setup(-25) ->> 'name', 'Test Second Practice', 'the corrected practice is proposed again'
);
select is(
  pg_temp.progress(-25), '{"stage": "won", "version": 4, "draft": {"selected_contact_ids": [-939]}, "open_followups": 1}',
  'the corrected practice keeps the draft that was saved for it'
);

select is(
  pg_temp.save('owner', 'shared-alpha', -23, 1, '{"customer_name": "Alpha", "confirm_customer_name": true}') ->> 'status',
  'open', 'one of two solo setups confirms the shared customer'
);
select is(
  pg_temp.read_setup(-24), '{"status": "open", "name": "Alpha", "is_confirmed": true, "contacts": [-932]}',
  'the other setup of the customer no longer needs confirmation'
);
select is(
  pg_temp.save('owner', 'shared-beta', -24, 1, '{"customer_name": "Beta", "confirm_customer_name": true}'),
  '{"refused": "22023 crm_customer_setup_conflict"}', 'a confirmation read before the customer was confirmed is refused'
);
select is(pg_temp.read_setup(-23) ->> 'name', 'Alpha', 'the refused confirmation keeps the confirmed name');
select is(
  pg_temp.save('owner', 'shared-same', -23, 2, '{"customer_name": "Alpha", "confirm_customer_name": true}') ->> 'version',
  '3', 'the same name is confirmed again'
);
select is(
  pg_temp.save('owner', 'shared-reread', -24, 2, '{"customer_name": "Beta", "confirm_customer_name": true}') ->> 'version',
  '3', 'a confirmation read after the customer was confirmed is saved'
);
select is(pg_temp.read_setup(-23) ->> 'name', 'Beta', 'the later confirmation renames the shared customer');
select is(
  pg_temp.save('owner', 'practice-alpha', -25, 4, '{"customer_name": "Practice Alpha", "confirm_customer_name": true}') ->> 'status',
  'open', 'one of two open practice setups confirms the name'
);
select is(
  pg_temp.save('owner', 'practice-beta', -26, 3, '{"customer_name": "Practice Beta", "confirm_customer_name": true}'),
  '{"refused": "22023 crm_customer_setup_conflict"}', 'a stale confirmation of a practice name is refused'
);

select pg_temp.save('owner', 'winner-a', -27, 1, '{"customer_name": "A", "confirm_customer_name": true}') \g /dev/null
select pg_temp.save('owner', 'winner-b', -28, 1, '{"customer_name": "B", "confirm_customer_name": true}') \g /dev/null
create temporary table winner_before as select pg_temp.customer_of(-27) as customer_id;
select is(
  pg_temp.run_as('owner', 'update public.deals set contact_ids = array[-934,-941]::bigint[] where id = -27'), '1 rows',
  'an unrelated contact joins the deal of a confirmed solo customer'
);
select is(pg_temp.run_as('owner', 'select public.merge_contacts(-934, -935)'), '1 rows', 'the solo contact is merged into a duplicate');
select results_eq(
  'select customer.contact_id, customer.name from public.crm_customers as customer join winner_before on customer_id = customer.id',
  $$values (-935::bigint, 'A')$$, 'the customer moves to the merge winner and not to the other participant'
);
select is(
  pg_temp.read_setup(-28), '{"status": "open", "name": "B", "is_confirmed": true, "contacts": [-941]}',
  'the unrelated customer is unchanged'
);
select is(
  pg_temp.run_as('owner', 'update public.deals set contact_ids = array[-935]::bigint[] where id = -27'), '1 rows',
  'the unrelated contact leaves the deal'
);
select is(
  pg_temp.read_setup(-27), '{"status": "open", "name": "A", "is_confirmed": true, "contacts": [-935]}',
  'the merge winner still has the confirmed customer'
);
select pg_temp.save('owner', 'merge-confirm', -29, 1, '{"customer_name": "Mo Billing", "confirm_customer_name": true}') \g /dev/null
select is(pg_temp.run_as('owner', 'select public.merge_contacts(-936, -937)'), '1 rows', 'a confirmed customer is merged into an unconfirmed one');
select is(
  pg_temp.save('owner', 'merge-stale', -30, 1, '{"customer_name": "Stale", "confirm_customer_name": true}'),
  '{"refused": "22023 crm_customer_setup_conflict"}', 'a confirmation read before the merge is refused'
);
select is(
  pg_temp.read_setup(-30), '{"status": "open", "name": "Mo Billing", "is_confirmed": true, "contacts": [-937]}',
  'the setup of the merge winner takes the confirmed name'
);

select pg_temp.save('owner', 'removed-confirm', -31, 1, '{"customer_name": "Ned Billing", "confirm_customer_name": true}') \g /dev/null
select is(pg_temp.run_as('owner', 'delete from public.contacts where id = -938'), '1 rows', 'the only contact of a solo deal is deleted');
select is(
  pg_temp.read_setup(-31), '{"status": "pending_review", "name": null, "is_confirmed": false, "contacts": []}',
  'a setup whose last contact is deleted is pending review'
);
select is(pg_temp.run_as('owner', 'delete from public.contacts where id = -940'), '1 rows', 'the only participant of a group deal is deleted');
select is(
  pg_temp.read_setup(-26) - 'contacts', '{"status": "pending_review", "name": null, "is_confirmed": false}',
  'a group setup without a participant is pending review'
);
select is(pg_temp.run_as('owner', 'delete from public.contacts where id = -933'), '1 rows', 'one of two solo participants is deleted');
select is(
  pg_temp.read_setup(-22), '{"status": "needs_confirmation", "name": "Ivy Test", "is_confirmed": false, "contacts": [-931]}',
  'the participant who is left is proposed and requires confirmation'
);

select is(
  pg_temp.save('owner', 'pending-draft', -5, 1, '{"customer_name": "Flo Practice", "selected_contact_ids": [-917]}'),
  pg_temp.saved('pending_review', 2, '{"customer_name": "Flo Practice", "selected_contact_ids": [-917]}'),
  'a draft is saved while the setup is pending review'
);
select is(
  pg_temp.run_as('owner', 'update public.deals set contact_ids = array[-920]::bigint[] where id = -5'), '1 rows',
  'the participants of the pending deal are replaced by a confirmed solo customer'
);
select is(pg_temp.customer_of(-5), pg_temp.customer_of(-8), 'the resolved setup references the customer of the other agreement');
select is(
  pg_temp.progress(-5), '{"stage": "won", "version": 3, "draft": {}, "open_followups": 1}',
  'the resolved setup drops the draft of the replaced participants'
);
select is(
  pg_temp.save('owner', 'pending-resolved', -5, 3, pg_temp.progress(-5) -> 'draft' || '{"confirm_customer_name": true}') ->> 'status',
  'open', 'the draft read back from the resolved setup is confirmed'
);
select is(pg_temp.read_setup(-8) ->> 'name', 'Sol Billing', 'that confirmation keeps the name of the other agreement');

insert into public.contacts (id, first_name, last_name, avatar, fixture_run_id) values
  (-942, 'Ria', 'Test', '{}', 'customer-proposal-test'), (-943, 'Ria Duplicate', 'Test', '{}', 'customer-proposal-test');
insert into public.deals (id, name, contact_ids, stage, sales_id, fixture_run_id) values
  (-32, 'Test Deal 32', '{-942}', 'in-discussion', -901, 'customer-proposal-test'),
  (-33, 'Test Deal 33', '{-943}', 'in-discussion', -901, 'customer-proposal-test');
select pg_temp.win(id) from unnest(array[-32, -33]) as id \g /dev/null
select pg_temp.save('owner', 'merge-draft', -32, 1, '{"customer_name": "Old Ria", "selected_contact_ids": [-942]}') \g /dev/null
select pg_temp.save('owner', 'merge-kept', -33, 1, '{"customer_name": "Ria Billing", "confirm_customer_name": true}') \g /dev/null
select is(
  pg_temp.run_as('owner', 'select public.merge_contacts(-942, -943)'), '1 rows', 'a solo customer with a draft is merged into a confirmed one'
);
select is(
  pg_temp.read_setup(-32), '{"status": "open", "name": "Ria Billing", "is_confirmed": true, "contacts": [-943]}',
  'the setup of the merged contact takes the confirmed customer'
);
select is(pg_temp.progress(-32) -> 'draft', '{}', 'the setup of the merged contact drops its draft');
select is(
  pg_temp.progress(-33) -> 'draft', '{"customer_name": "Ria Billing", "confirm_customer_name": true}',
  'the setup of the merge winner keeps its draft'
);
select is_empty(
  $$select deal_id from public.crm_customer_setups where status <> 'pending_review' and customer_id is null$$,
  'no setup outside pending review is without a customer'
);

select is(pg_temp.outbound(), counts, 'saving setups sends no invitation, message or request') from outbound_before;

select * from finish();

rollback;

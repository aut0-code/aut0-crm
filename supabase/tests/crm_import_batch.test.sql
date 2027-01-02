begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(87);

create function pg_temp.run_as(p_role text, p_sql text)
returns jsonb
language plpgsql
as $$
declare
  v_result jsonb;
  v_message text;
  v_detail text;
  v_hint text;
begin
  execute format('set local role %I', p_role);
  execute p_sql into v_result;
  reset role;
  return v_result;
exception when others then
  get stacked diagnostics v_message = message_text, v_detail = pg_exception_detail, v_hint = pg_exception_hint;
  return jsonb_build_object('error', sqlstate, 'text', concat_ws(' ', v_message, nullif(v_detail, ''), v_hint));
end;
$$;

create function pg_temp.apply(p_batch jsonb)
returns jsonb
language sql
as $$
  select pg_temp.run_as('service_role', format('select to_jsonb(applied) from public.apply_import_batch(%L) as applied', p_batch));
$$;

create function pg_temp.census()
returns jsonb
language sql
as $$
  select jsonb_build_object(
    'batches', (select count(*) from public.crm_import_batches),
    'batch rows', (select count(*) from public.crm_import_batch_rows),
    'contacts', (select count(*) from public.contacts),
    'companies', (select count(*) from public.companies),
    'source bindings', (select count(*) from public.contact_sources),
    'NPI identifiers', (select count(*) from public.contact_identifiers where type = 'npi'),
    'company memberships', (select count(*) from public.contact_company_memberships),
    'RCM links', (select count(*) from public.rcm_practice_links),
    'channels', (select count(*) from public.contact_channels),
    'reachable channels', (select count(*) from public.contact_reachable_channels),
    'research snapshots', (select count(*) from public.contact_research_snapshots),
    'historical touches', (select count(*) from public.crm_activity_events),
    'working cohort', (select count(*) from public.contact_research where in_working_cohort),
    'working priority', (
      select jsonb_object_agg(source_id, scores -> 'working_priority')
      from public.contact_research where scores ? 'working_priority'
    ),
    'restrictions', (
      select jsonb_object_agg(label, total)
      from (select source || ':' || reason_code as label, count(*) as total from public.contact_restrictions group by 1) as grouped
    ),
    'ineligible channels', (select count(*) from public.contact_outreach_eligibility where not is_eligible),
    'audit events', (select count(*) from public.crm_audit_events)
  );
$$;

create function pg_temp.sales_records()
returns jsonb
language sql
as $$
  select jsonb_build_object(
    'contact', (select to_jsonb(c) from public.contacts c where id = -5),
    'company', (select to_jsonb(c) from public.companies c where id = -1),
    'channels', (select jsonb_agg(to_jsonb(c) order by id) from public.contact_channels c where contact_id = -5 and retired_at is not null),
    'edits', (select to_jsonb(e) from public.contact_research_edits e where contact_id = -5),
    'restrictions', (select jsonb_agg(to_jsonb(r) order by id) from public.contact_restrictions r where contact_id = -5),
    'deals', (select jsonb_agg(to_jsonb(d) order by id) from public.deals d),
    'tasks', (select jsonb_agg(to_jsonb(t) order by id) from public.tasks t)
  );
$$;

create function pg_temp.batch(p_overrides jsonb default '{}')
returns jsonb
language sql
as $$
  select '{
    "source": "workbook",
    "approved_by": "operator-1",
    "captured_at": "2026-02-01T00:00:00Z",
    "counts": {"master_accepted": 5, "working_accepted": 3},
    "accounts": [
      {"key": "solo", "name": "Test Solo Practice", "city": "Austin", "state": "TX", "zip": "78701-1234"},
      {"key": "group", "name": "Test Surgical Group", "city": "Dallas", "state": "TX", "zip": "75201", "channels": [
        {"kind": "email", "value": "office@group.example.invalid"}, {"kind": "phone", "value": "555-010-0100"}
      ]},
      {"key": "firm", "name": "Test RCM Firm"}
    ],
    "rcm_links": [{"rcm_key": "firm", "practice_key": "group"}],
    "prospects": [
      {
        "source_id": "P-001", "first_name": "Test", "last_name": "Provider One", "npi": "1000000001", "practice_key": "solo",
        "in_working_sheet": true, "do_not_contact": false,
        "scores": {"research": 90, "working_priority": 1}, "sales_profile": "Test profile one", "relationship_flags": {"known": true},
        "channels": [{"kind": "email", "value": "one@example.invalid"}, {"kind": "phone", "value": "555-010-0001"}],
        "touches": [{"channel": "call", "direction": "outbound", "occurred_at": "2026-01-02T00:00:00Z", "summary": "Left a voicemail"}]
      },
      {
        "source_id": "P-002", "first_name": "Test", "last_name": "Provider Two", "npi": "1000000002", "practice_key": "group",
        "in_working_sheet": true, "do_not_contact": true, "scores": {"working_priority": 2},
        "touches": [{"channel": "email", "occurred_at": "2026-01-03T00:00:00Z", "summary": "Asked not to be contacted"}]
      },
      {
        "source_id": "P-003", "first_name": "Test", "last_name": "Provider Three", "npi": null, "practice_key": "group",
        "in_working_sheet": false, "do_not_contact": null, "relationship_flags": {"known": null}
      },
      {"source_id": "P-004", "first_name": "Test", "last_name": "Provider Four"},
      {
        "source_id": "P-005", "first_name": "Imported", "last_name": "Name", "title": "Imported title", "npi": "1000000005", "practice_key": "solo",
        "in_working_sheet": true, "do_not_contact": false,
        "scores": {"working_priority": 3}, "sales_profile": "Imported profile", "relationship_flags": {"known": false},
        "channels": [{"kind": "email", "value": "Removed@example.invalid"}, {"kind": "phone", "value": "555-010-0005"}],
        "touches": [{"channel": "call", "occurred_at": "2026-01-05T00:00:00Z", "summary": "Spoke with the office"}]
      }
    ]
  }'::jsonb || jsonb_build_object('input_digest', repeat('a', 64)) || p_overrides;
$$;

create function pg_temp.with_prospect(p_prospect jsonb)
returns jsonb
language sql
as $$
  select pg_temp.batch(jsonb_build_object(
    'source', 'other_sheet', 'accounts', '[]'::jsonb, 'rcm_links', '[]'::jsonb,
    'prospects', jsonb_build_array('{"source_id": "X-001", "first_name": "Test"}'::jsonb || p_prospect)
  ));
$$;

insert into public.fixture_runs (run_id) values ('import-test');
insert into auth.users (id, email, is_sso_user) values
  ('00000000-0000-4000-8000-000000000298', 'member@example.invalid', true);

insert into public.companies (id, name, city, state_abbr, zipcode, phone_number, logo)
values (-1, '  test solo  PRACTICE', 'austin', 'tx', '78701', '555-010-0200', '{}');
insert into public.contacts (id, first_name, last_name, avatar, email_jsonb) values
  (-5, 'Edited', 'By Sales', '{}', '[{"email": "removed@example.invalid", "type": "Work"}]'),
  (-6, 'Test', 'Bound Elsewhere', '{}', '[]');
insert into public.contacts (id, first_name, last_name, fixture_run_id) values (-9, 'Test', 'Fixture Provider', 'import-test');
insert into public.contact_sources (source, source_id, contact_id) values ('workbook', 'P-005', -5), ('bound_sheet', 'X-001', -5);
update public.contacts set title = 'Edited title', email_jsonb = '[]' where id = -5;
insert into public.contact_research_edits (contact_id, sales_profile, in_working_cohort, relationship_flags)
values (-5, 'Edited profile', false, '{"known": true}');
insert into public.contact_restrictions (contact_id, source, reason_code) values (-5, 'manual', 'requested');
insert into public.deals (id, name, stage, contact_ids) values (-1, 'Test Agreement', 'initial', '{-5}');
insert into public.tasks (id, contact_id, text) values (-1, -5, 'Test follow-up');

set local request.jwt.claims = '{"sub": "00000000-0000-4000-8000-000000000298", "role": "authenticated"}';

create temporary table before_apply as select pg_temp.sales_records() as records, pg_temp.census() as census;
create temporary table first_apply as select pg_temp.apply(pg_temp.batch()) as result;

select is(result - 'batch_id', '{"replayed": false}', 'the first call applies the batch') from first_apply;
select is(
  pg_temp.census() - 'audit events',
  '{
    "batches": 1, "batch rows": 8, "contacts": 7, "companies": 3, "source bindings": 6, "NPI identifiers": 3,
    "company memberships": 4, "RCM links": 1, "channels": 6, "reachable channels": 9, "research snapshots": 5,
    "historical touches": 3, "working cohort": 2,
    "working priority": {"P-001": 1, "P-002": 2, "P-005": 3},
    "restrictions": {"import:source_flag": 1, "manual:requested": 1}, "ineligible channels": 7
  }',
  'the first call stores every part of the batch'
);
select is_empty(
  'select 1 from public.contact_research_snapshots where sales_profile is not null',
  'the import stores no sales profile, because none is approved'
);
create temporary table after_apply as select pg_temp.census() as census;

select is(
  pg_temp.apply(pg_temp.batch()),
  (select result || '{"replayed": true}' from first_apply),
  'the second call reports a replay of the same batch'
);
select is(replayed.value, applied.value, format('the replay leaves the same %s', applied.key))
from after_apply, jsonb_each(after_apply.census) as applied
left join lateral jsonb_each(pg_temp.census()) as replayed on replayed.key = applied.key
order by applied.key;

select is(pg_temp.sales_records(), records, 'sales edits, deals and tasks are unchanged after the apply and the replay') from before_apply;
select results_eq(
  'select sales_profile, in_working_cohort, relationship_flags from public.contact_research where contact_id = -5',
  $$ values ('Edited profile', false, '{"known": true}'::jsonb) $$,
  'manual research edits still win over the imported snapshot'
);
select ok(
  (select restricted_at from public.contact_restrictions where contact_id = -5)
    > (select occurred_at from public.crm_activity_events where contact_id = -5),
  'the manual restriction is newer than the imported touch'
);
select is(
  (select array_agg(distinct is_eligible) from public.contact_outreach_eligibility where contact_id = -5),
  '{false}', 'the manual restriction still denies outreach when the sheet says it is fine'
);
select is_empty(
  $$ select 1 from public.contact_reachable_channels where contact_id = -5 and value ilike 'removed@%' $$,
  'an address that sales removed stays removed'
);
select results_eq(
  'select source_id, sheet, outcome from public.crm_import_batch_rows order by 1, 2',
  $$ values
    ('P-001', 'master', 'created'), ('P-001', 'working', 'created'),
    ('P-002', 'master', 'created'), ('P-002', 'working', 'created'),
    ('P-003', 'master', 'created'), ('P-004', 'master', 'created'),
    ('P-005', 'master', 'matched'), ('P-005', 'working', 'matched')
  $$,
  'each source row is traced to its batch'
);
select results_eq(
  'select source, fixture_run_id, input_digest, approved_by, counts from public.crm_import_batches',
  $$ values ('workbook', null::text, repeat('a', 64), 'operator-1', '{"master_accepted": 5, "working_accepted": 3}'::jsonb) $$,
  'the batch records its digest, approver and counts'
);
select results_eq(
  $$ select source_id, relationship_flags -> 'known' from public.contact_research where source = 'workbook' and contact_id <> -5 order by 1 $$,
  $$ values ('P-001', 'true'::jsonb), ('P-002', null), ('P-003', 'null'), ('P-004', null) $$,
  'an unknown relationship stays unknown'
);
select results_eq(
  'select distinct source, direction, deal_id, actor_type, actor_sales_id from public.crm_activity_events',
  $$ values ('workbook_import', 'outbound', null::bigint, 'system', null::bigint) $$,
  'imported touches are outbound and have no deal'
);
select is(
  (select count(*) from public.contacts where id > 0 and sales_id is not null)
    + (select count(*) from public.contact_restrictions where source = 'import' and restricted_by is not null),
  0::bigint, 'the stale member token owns no imported record'
);
select is(auth.uid(), '00000000-0000-4000-8000-000000000298', 'the caller keeps its request settings');
select is(
  (select array_agg(distinct reason) from public.crm_audit_events where entity_type = 'contacts' and entity_id > 0),
  '{import_sync}', 'created contacts are audited as an import'
);

update public.companies set name = 'Renamed By Sales' where name = 'Test Surgical Group';
create temporary table after_rename as select pg_temp.census() as census;
select is(pg_temp.apply(pg_temp.batch()) -> 'replayed', 'true', 'a replay still works after sales rename a practice');
select is(pg_temp.census(), census, 'the renamed practice is not created again') from after_rename;

select is(
  pg_temp.apply(pg_temp.batch(jsonb_build_object('input_digest', repeat('b', 64)) || '{"prospects": [{"source_id": "P-006"}]}')),
  '{"error": "23505", "text": "import batch conflict: this source was applied with another input digest crm_import_digest_mismatch"}',
  'another digest for the same source and scope is refused'
);
select is(pg_temp.census(), census, 'the refused digest writes nothing') from after_rename;

create temporary table failed_batch as
select jsonb_set(pg_temp.batch('{"fixture_run_id": "import-test"}'), '{prospects,4,npi}', '"BAD-NPI"') as payload;
select is(
  pg_temp.apply(payload), '{"error": "23514", "text": "invalid import batch prospect 5 crm_import_invalid"}',
  'an invalid last row fails the batch without repeating its content'
) from failed_batch;
select is(pg_temp.census(), census, 'the failed batch leaves no row') from after_rename;
select is(
  pg_temp.apply(jsonb_set(payload, '{prospects,4,npi}', '"1000000005"')) -> 'replayed', 'false',
  'the corrected batch applies in its own scope'
) from failed_batch;
select is(
  (select array_agg(distinct contact.fixture_run_id) from public.crm_import_batch_rows trace
    join public.crm_import_batches batch on batch.id = trace.batch_id
    join public.contact_sources origin on origin.id = trace.contact_source_id
    join public.contacts contact on contact.id = origin.contact_id
    where batch.fixture_run_id = 'import-test'),
  '{import-test}', 'a fixture batch touches only fixture contacts'
);

create temporary table before_invalid as select pg_temp.census() as census;
select is(pg_temp.apply(payload) ->> 'error', code, format('refused: %s', label))
from (values
  (1, '22023', 'a payload that is not an object', '[]'::jsonb),
  (2, '22023', 'a digest that is not SHA-256', pg_temp.with_prospect('{}') || '{"input_digest": "not-a-digest"}'),
  (3, '22023', 'no prospects', pg_temp.with_prospect('{}') || '{"prospects": []}'),
  (4, '22023', 'a misspelled field', pg_temp.with_prospect('{"do_not_contct": true}')),
  (5, '22023', 'a flag that is not a boolean', pg_temp.with_prospect('{"do_not_contact": "perhaps"}')),
  (6, '22023', 'an unlisted practice', pg_temp.with_prospect('{"practice_key": "missing"}')),
  (7, '22023', 'the same source ID twice', pg_temp.with_prospect('{}') || '{"prospects": [{"source_id": "X-001"}, {"source_id": "X-001"}]}'),
  (8, '22023', 'an inbound touch', pg_temp.with_prospect('{"touches": [{"channel": "call", "direction": "inbound", "occurred_at": "2026-01-02T00:00:00Z", "summary": "Called"}]}')),
  (9, '22023', 'a touch with a deal', pg_temp.with_prospect('{"touches": [{"channel": "call", "deal_id": -1, "occurred_at": "2026-01-02T00:00:00Z", "summary": "Called"}]}')),
  (10, '22023', 'a touch with private content', pg_temp.with_prospect('{"touches": [{"channel": "call", "occurred_at": "2026-01-02T00:00:00Z", "summary": "Patient name: Test"}]}')),
  (11, '23514', 'text in the counts', pg_temp.with_prospect('{}') || '{"counts": {"accepted": "Test Provider"}}'),
  (12, '23514', 'an unusable channel', pg_temp.with_prospect('{"channels": [{"kind": "email", "value": "unknown"}]}')),
  (13, '23503', 'a contact from another scope', pg_temp.with_prospect('{"contact_id": -9}')),
  (14, '23505', 'a source ID bound to another contact', pg_temp.with_prospect('{"contact_id": -6}') || '{"source": "bound_sheet"}')
) as attempt(position, code, label, payload)
order by position;
select is(pg_temp.census(), census, 'the refused payloads write nothing') from before_invalid;

select is(pg_temp.apply(pg_temp.with_prospect('{"contact_id": -6, "last_name": "Imported"}')) -> 'replayed', 'false', 'a matched contact can be named by ID');
select results_eq(
  $$ select contact.id, contact.last_name from public.contact_sources origin
     join public.contacts contact on contact.id = origin.contact_id where origin.source = 'other_sheet' $$,
  $$ values (-6::bigint, 'Bound Elsewhere') $$,
  'the named contact is bound and keeps its values'
);

select is(
  crm_private.import_account_key('  Test  PRACTICE', 'Austin ', 'TX', '78701-1234'),
  '["test practice", "austin", "tx", "78701"]',
  'a practice is keyed on its name, city, state and five-digit ZIP, as in the preview'
);
select is(
  pg_temp.apply(pg_temp.batch() || jsonb_build_object('source', 'shared_zip', 'rcm_links', '[]'::jsonb) || '{
    "accounts": [
      {"key": "a", "name": "Test Practice A", "city": "Austin", "state": "TX", "zip": "78799"},
      {"key": "b", "name": "Test Practice B", "city": "Austin", "state": "TX", "zip": "78799",
        "channels": [{"kind": "email", "value": "office@b.example.invalid"}]},
      {"key": "a again", "name": "TEST practice  a", "city": "austin", "state": "tx", "zip": "78799-0001"},
      {"key": "a elsewhere", "name": "Test Practice A", "city": "Round Rock", "state": "TX", "zip": "78799"}
    ],
    "prospects": [
      {"source_id": "Z-A", "first_name": "Test", "practice_key": "a"},
      {"source_id": "Z-B", "first_name": "Test", "practice_key": "b"},
      {"source_id": "Z-A2", "first_name": "Test", "practice_key": "a again"},
      {"source_id": "Z-A3", "first_name": "Test", "practice_key": "a elsewhere"}
    ]
  }') -> 'replayed',
  'false', 'practices that share a ZIP can be imported together'
);
select results_eq(
  $$ select origin.source_id, company.name, company.city from public.contact_sources origin
     join public.contact_company_memberships member on member.contact_id = origin.contact_id
     join public.companies company on company.id = member.company_id
     where origin.source = 'shared_zip' order by 1 $$,
  $$ values
    ('Z-A', 'Test Practice A', 'Austin'), ('Z-A2', 'Test Practice A', 'Austin'),
    ('Z-A3', 'Test Practice A', 'Round Rock'), ('Z-B', 'Test Practice B', 'Austin') $$,
  'only the same name and place is the same practice'
);
select results_eq(
  $$ select origin.source_id from public.contact_outreach_eligibility reach
     join public.contact_sources origin on origin.contact_id = reach.contact_id
     where reach.value = 'office@b.example.invalid' $$,
  $$ values ('Z-B') $$,
  'a practice email reaches only that practice'
);

create function pg_temp.traces()
returns jsonb
language sql
as $$
  select jsonb_agg(jsonb_build_array(batch_id, sheet, source_id, outcome) order by batch_id, sheet, source_id)
  from public.crm_import_batch_rows;
$$;
create temporary table before_sales as select pg_temp.traces() as traces;
create temporary table imported as
select source_id, contact_id from public.contact_sources where source = 'workbook' and fixture_run_id is null;
grant select on imported to authenticated;

select is(
  pg_temp.run_as('authenticated', format(
    'select to_jsonb(public.merge_contacts(%s, -6))', (select contact_id from imported where source_id = 'P-001')
  )),
  '-6', 'sales can merge an imported contact'
);
select is(pg_temp.traces(), traces, 'a merge keeps every import outcome') from before_sales;
select results_eq(
  $$ select trace.sheet, trace.outcome, origin.contact_id
     from public.crm_import_batch_rows trace
     join public.crm_import_batches batch on batch.id = trace.batch_id
     join public.contact_sources origin on origin.id = trace.contact_source_id
     where batch.source = 'workbook' and batch.fixture_run_id is null and trace.source_id = 'P-001' order by 1 $$,
  $$ values ('master', 'created', -6::bigint), ('working', 'created', -6::bigint) $$,
  'the merged rows lead to the surviving contact'
);

select is(
  pg_temp.run_as(api_role, $$delete from public.contact_sources where source_id = 'P-004' returning to_jsonb(id)$$) ->> 'error',
  '42501', format('%s cannot delete an imported source that has research', api_role)
)
from unnest(array['authenticated', 'service_role']) as api_role;

set local role authenticated;
delete from public.contacts where id = (select contact_id from imported where source_id = 'P-003');
update public.contacts set company_id = null where id = (select contact_id from imported where source_id = 'P-002');
delete from public.contact_company_memberships where contact_id = (select contact_id from imported where source_id = 'P-002');
delete from public.contact_identifiers where contact_id = (select contact_id from imported where source_id = 'P-002');
delete from public.rcm_practice_links;
reset role;
create temporary table after_sales as select pg_temp.census() as census;

select isnt(after_sales.census, before_invalid.census, 'sales removed imported records') from after_sales, before_invalid;
select is(pg_temp.apply(pg_temp.batch()) -> 'replayed', 'true', 'a replay still works after sales merge and remove records');
select is(pg_temp.census(), census, 'the replay does not restore what sales removed') from after_sales;
select is(pg_temp.traces(), traces, 'removed records and the replay keep every import outcome') from before_sales;
select is(
  pg_temp.apply(jsonb_set(pg_temp.batch(), '{prospects,5}', '{"source_id": "P-006", "do_not_contact": true}')),
  '{"error": "23505", "text": "import batch conflict: this batch was applied without prospect 6 crm_import_prospect_not_applied"}',
  'a replay refuses a prospect that the batch did not apply'
);
select is(pg_temp.census(), census, 'the refused prospect writes nothing') from after_sales;

select is(pg_temp.run_as(api_role, attempt.statement) ->> 'error', '42501', format('%s cannot %s', api_role, attempt.label))
from unnest(array['authenticated', 'anon']) as api_role
cross join (values
  ('apply a batch', $$select to_jsonb(applied) from public.apply_import_batch('{}') as applied$$),
  ('read batches', 'select to_jsonb(count(*)) from public.crm_import_batches'),
  ('read batch rows', 'select to_jsonb(count(*)) from public.crm_import_batch_rows'),
  ('write batches', 'insert into public.crm_import_batches default values'),
  ('write batch rows', 'insert into public.crm_import_batch_rows default values')
) as attempt(label, statement);
select is(pg_temp.run_as('service_role', statement) ->> 'error', '42501', format('service_role cannot run: %s', statement))
from unnest(array[
  'update public.crm_import_batches set input_digest = input_digest',
  'delete from public.crm_import_batches',
  'update public.crm_import_batch_rows set outcome = outcome',
  'delete from public.crm_import_batch_rows'
]) as statement;

select * from finish();
rollback;

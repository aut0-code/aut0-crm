begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(66);

create function pg_temp.run_as(p_role text, p_statement text)
returns bigint
language plpgsql
as $$
declare
  v_count bigint;
begin
  execute format('set local role %I', p_role);
  execute p_statement;
  get diagnostics v_count = row_count;
  reset role;
  return v_count;
end;
$$;

create function pg_temp.read_as_member(p_query text)
returns setof text
language plpgsql
as $$
begin
  set local role authenticated;
  return query execute format('select result::text from (%s) as result', p_query);
  reset role;
end;
$$;

create function pg_temp.import_research(p_source_id text, p_key text, p_captured_at text, p_columns text, p_values text)
returns bigint
language sql
as $$
  select pg_temp.run_as('service_role', format(
    'insert into public.contact_research_snapshots (contact_source_id, snapshot_key, captured_at, %s)
     select id, %L, %L, %s from public.contact_sources where source = ''workbook'' and source_id = %L',
    p_columns, p_key, p_captured_at, p_values, p_source_id
  ));
$$;

create function pg_temp.error_text(p_role text, p_statement text)
returns text
language plpgsql
as $$
declare
  v_message text;
  v_detail text;
  v_hint text;
begin
  perform pg_temp.run_as(p_role, p_statement);
  return 'no error';
exception when others then
  get stacked diagnostics v_message = message_text, v_detail = pg_exception_detail, v_hint = pg_exception_hint;
  return concat_ws(' ', v_message, v_detail, v_hint);
end;
$$;

insert into public.user_invitations (user_id) values ('00000000-0000-4000-8000-000000000009');
insert into auth.users (id, email, is_sso_user) values
  ('00000000-0000-4000-8000-000000000008', 'bootstrap@example.invalid', false),
  ('00000000-0000-4000-8000-000000000009', 'teammate@example.invalid', false);
insert into public.fixture_runs (run_id) values ('research-test');
insert into public.contacts (id, first_name, last_name, fixture_run_id)
values (-8, 'Test', 'Other Scope', 'research-test');

set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000009';

insert into public.contacts (id, first_name, last_name) values
  (-1, 'Test', 'Provider One'),
  (-2, 'Test', 'Provider Two'),
  (-3, 'Test', 'Provider Three'),
  (-4, 'Test', 'Provider Manual');
insert into public.companies (id, name, logo) values (-1, 'Test RCM Firm', '{}');

select is(
  pg_temp.run_as('service_role', $$insert into public.contact_sources (source, source_id, contact_id) values
    ('workbook', 'S-1', -1), ('workbook', 'S-2', -2), ('workbook', 'S-3', -3), ('workbook', 'S-8', -8)$$),
  4::bigint, 'an import binds source IDs to prospects'
);

select is_empty(
  $$select pg_temp.read_as_member('select contact_id from public.contact_research')$$,
  'prospects without research have no research row'
);

select is(
  pg_temp.run_as('authenticated', $$insert into public.contact_company_memberships (contact_id, company_id, role) values (-1, -1, 'client')$$),
  1::bigint, 'a member links a prospect to a firm'
);

select is(
  pg_temp.import_research(source_id, 'export-1', '2026-01-01Z', 'scores, sales_profile, in_working_cohort, relationship_flags', research),
  1::bigint, format('an import records research for %s', source_id)
)
from (values
  ('S-1', $$'{"fit": 82.5, "reach": 0, "growth": null}', 'Synthetic surgical group', true, '{"known_client": true, "referral_partner": false, "former_vendor": null}'$$),
  ('S-2', $$'{}', null, false, '{"known_client": false}'$$),
  ('S-3', $$'{}', null, null, '{"known_client": null}'$$),
  ('S-8', $$'{}', null, true, '{}'$$)
) as imported (source_id, research);

select set_eq(
  $$select pg_temp.read_as_member('select source, source_id, snapshot_key, captured_at = ''2026-01-01Z'', scores, sales_profile, in_working_cohort, relationship_flags, edited_fields, firm_links from public.contact_research where contact_id = -1')$$,
  $$select row('workbook', 'S-1', 'export-1', true, '{"fit": 82.5, "reach": 0, "growth": null}'::jsonb, 'Synthetic surgical group', true,
    '{"known_client": true, "referral_partner": false, "former_vendor": null}'::jsonb, '{}'::text[], '[{"company_id": -1, "role": "client"}]'::jsonb)::text$$,
  'a member reads back the source ID, provenance, scores, profile, cohort, flags and firm link'
);

select set_eq(
  $$select pg_temp.read_as_member('select contact_id, coalesce(in_working_cohort::text, ''unknown''), relationship_flags -> ''known_client'' from public.contact_research')$$,
  array['(-1,true,true)', '(-2,false,false)', '(-3,unknown,null)'],
  'true, false and unknown read back as three different values for the cohort and a flag'
);

select set_eq(
  $$select pg_temp.read_as_member('select contact_id from public.contact_research where in_working_cohort = false or relationship_flags @> ''{"known_client": false}''')$$,
  array['(-2)'], 'filtering for false leaves out unknown'
);

create temporary table original as select * from public.contact_research_snapshots;

select is(
  pg_temp.run_as('authenticated', $$insert into public.contact_research_edits (contact_id, sales_profile, relationship_flags) values (-1, 'Edited by sales', '{"known_client": null, "referral_partner": true}')$$),
  1::bigint, 'a member edits the profile and two flags'
);
select is(
  pg_temp.run_as('authenticated', $$insert into public.contact_research_edits (contact_id, in_working_cohort) values (-4, true)$$),
  1::bigint, 'a member adds a prospect without a source to the working cohort'
);

create temporary table manual_edits as select * from public.contact_research_edits;

select is(
  pg_temp.import_research('S-1', 'export-2', '2026-02-01Z', 'scores, sales_profile, in_working_cohort, relationship_flags',
    $$'{"fit": 90}', 'Imported again', false, '{"known_client": true, "referral_partner": false, "former_vendor": true}'$$),
  1::bigint, 'an import records a new snapshot'
);

select set_eq(
  $$select pg_temp.read_as_member('select snapshot_key, scores, sales_profile, in_working_cohort, relationship_flags, edited_fields from public.contact_research where contact_id = -1')$$,
  $$select row('export-2', '{"fit": 90}'::jsonb, 'Edited by sales', false,
    '{"known_client": null, "referral_partner": true, "former_vendor": true}'::jsonb, '{sales_profile,relationship_flags}'::text[])::text$$,
  'the new snapshot updates imported values and leaves the manual edits in place'
);

select set_eq(
  $$select pg_temp.read_as_member('select source, in_working_cohort, edited_fields from public.contact_research where contact_id = -4')$$,
  array['(,t,{in_working_cohort})'], 'the prospect without a source keeps its manual cohort'
);

select results_eq(
  'select * from public.contact_research_snapshots where id in (select id from original) order by id', 'select * from original order by id',
  'the new snapshot leaves the original values, source, key and times unchanged'
);
select results_eq(
  'select * from public.contact_research_edits order by contact_id', 'select * from manual_edits order by contact_id',
  'the new snapshot leaves the stored manual edits unchanged'
);

select is(
  pg_temp.import_research('S-1', 'export-0', '2025-12-01Z', 'scores', $$'{"fit": 1}'$$),
  1::bigint, 'an import records an older snapshot late'
);
select set_eq(
  $$select pg_temp.read_as_member('select snapshot_key, scores from public.contact_research where contact_id = -1')$$,
  $$select row('export-2', '{"fit": 90}'::jsonb)::text$$, 'the older snapshot does not replace the newer one'
);

create temporary table before_rejections as select * from public.contact_research_snapshots;
create temporary table before_sources as select * from public.contact_sources;

select throws_ok(
  $$select pg_temp.import_research('S-1', 'export-1', '2026-03-01Z', 'scores', $q$'{"fit": 2}'$q$)$$,
  '23505', null, 'replaying a snapshot key for the same source is rejected'
);

select throws_ok(
  $$select pg_temp.run_as('service_role', $q$insert into public.contact_sources (source, source_id, contact_id) values ('workbook', 'S-1', -2)$q$)$$,
  '23505', null, 'a source ID already bound to one prospect cannot be bound to another'
);

select throws_ok(
  format('select pg_temp.import_research(%L, %L, %L, %L, %L)', 'S-2', 'export-2', '2026-02-01Z', field, value),
  code, null, format('research with %s is rejected', label)
)
from (values
  ('patient_name', $$'MARKER'$$, '42703', 'a patient name field'),
  ('dispute_id', $$'MARKER'$$, '42703', 'a dispute field'),
  ('scores', $$'{"notes": "MARKER"}'$$, '23514', 'text in a score'),
  ('scores', $$'{"fit": {"notes": "MARKER"}}'$$, '23514', 'an object in a score'),
  ('scores', $$'{"patient_age": 4}'$$, '23514', 'a patient score name'),
  ('scores', $$'{"score_12345": 4}'$$, '23514', 'a number in a score name'),
  ('scores', $$'["MARKER"]'$$, '23514', 'a list of scores'),
  ('relationship_flags', $$'{"known_client": "MARKER"}'$$, '23514', 'text in a flag'),
  ('relationship_flags', $$'{"open_dispute": true}'$$, '23514', 'a dispute flag name'),
  ('relationship_flags', $$'{"Jane Marker": true}'$$, '23514', 'free text in a flag name'),
  ('sales_profile', $$repeat('MARKER', 100)$$, '23514', 'an oversized profile')
) as rejected (field, value, code, label);

select throws_ok(
  $$select pg_temp.run_as('authenticated', $q$update public.contact_research_edits set relationship_flags = '{"open_dispute": true}' where contact_id = -1$q$)$$,
  '23514', null, 'a manual edit cannot add a dispute flag'
);

select unalike(
  pg_temp.error_text('service_role', format(
    $$insert into public.contact_research_snapshots (contact_source_id, snapshot_key, captured_at, %s) select id, 'export-2', now(), %s from public.contact_sources where source_id = 'S-2'$$,
    field, value
  )),
  '%MARKER%', format('the error for a rejected value in %s does not repeat it', field)
)
from (values
  ('scores', $$'{"notes": "MARKER"}'$$),
  ('relationship_flags', $$'{"known_client": "MARKER"}'$$),
  ('sales_profile', $$repeat('MARKER', 100)$$)
) as rejected (field, value);

select results_eq(
  'select * from public.contact_research_snapshots order by id', 'select * from before_rejections order by id',
  'the rejected imports leave every snapshot unchanged'
);
select results_eq(
  'select * from public.contact_sources order by id', 'select * from before_sources order by id',
  'the rejected imports leave every source binding unchanged'
);
select results_eq(
  'select * from public.contact_research_edits order by contact_id', 'select * from manual_edits order by contact_id',
  'the rejected imports leave the manual edits unchanged'
);

select throws_ok(
  format('select pg_temp.run_as(%L, %L)', api_role, statement),
  '42501', null, format('%s cannot %s', api_role, label)
)
from (values
  ('service_role', 'change a snapshot', $$update public.contact_research_snapshots set captured_at = now()$$),
  ('service_role', 'delete a snapshot', 'delete from public.contact_research_snapshots'),
  ('service_role', 'backdate a recording', $$insert into public.contact_research_snapshots (contact_source_id, snapshot_key, captured_at, recorded_at) select id, 'export-9', now(), '2020-01-01' from public.contact_sources$$),
  ('service_role', 'add a manual edit', $$insert into public.contact_research_edits (contact_id, sales_profile) values (-2, 'Overwritten')$$),
  ('service_role', 'change a manual edit', $$update public.contact_research_edits set sales_profile = 'Overwritten'$$),
  ('service_role', 'delete a manual edit', 'delete from public.contact_research_edits'),
  ('authenticated', 'add a snapshot', $$insert into public.contact_research_snapshots (contact_source_id, snapshot_key, captured_at) select id, 'export-9', now() from public.contact_sources$$),
  ('authenticated', 'change a snapshot', $$update public.contact_research_snapshots set captured_at = now()$$),
  ('authenticated', 'delete a snapshot', 'delete from public.contact_research_snapshots'),
  ('authenticated', 'edit a prospect in another fixture scope', 'insert into public.contact_research_edits (contact_id, in_working_cohort) values (-8, true)')
) as denied (api_role, label, statement);

select table_privs_are('public', relation, 'anon', array[]::text[], format('anon has no access to %s', relation))
from unnest(array['contact_research_snapshots', 'contact_research_edits', 'contact_research']) as relation;

select is_empty(
  $$select pg_temp.read_as_member('select 1 from public.contact_research where contact_id = -8')$$,
  'a member reads no research from another fixture scope'
);
select set_eq(
  $$select pg_temp.read_as_member('select id from public.contact_research_snapshots')$$,
  $$select row(r.id)::text from public.contact_research_snapshots r join public.contact_sources s on s.id = r.contact_source_id where s.contact_id <> -8$$,
  'a member reads every snapshot in scope and none from another fixture scope'
);

select is(
  pg_temp.run_as('authenticated', $$update public.contact_research_edits set sales_profile = '', in_working_cohort = true where contact_id = -1$$),
  1::bigint, 'a member blanks the profile and sets the cohort'
);
select set_eq(
  $$select pg_temp.read_as_member('select sales_profile is null, in_working_cohort from public.contact_research where contact_id = -1')$$,
  array['(t,t)'], 'the blank profile and the manual cohort replace the imported values'
);

select is(
  pg_temp.run_as('authenticated', $$insert into public.contact_research_edits (contact_id, sales_profile, in_working_cohort, relationship_flags) values (-2, 'Kept by the winner', false, '{"known_client": true}')$$),
  1::bigint, 'a member edits the prospect that will win a merge'
);
select lives_ok(
  $$select pg_temp.run_as('authenticated', 'select public.merge_contacts(-1, -2)')$$, 'a member merges two researched prospects'
);
select set_eq(
  $$select pg_temp.read_as_member('select source_id, scores, sales_profile, in_working_cohort, relationship_flags from public.contact_research where contact_id = -2')$$,
  $$select row(source_id, scores::jsonb, 'Kept by the winner', false, flags::jsonb)::text from (values
    ('S-1', '{"fit": 90}', '{"known_client": true, "referral_partner": true, "former_vendor": true}'),
    ('S-2', '{}', '{"known_client": true, "referral_partner": true}')
  ) as merged (source_id, scores, flags)$$,
  'the winner keeps its own edits, gains the loser''s other edits and shows the research of both sources'
);
select lives_ok(
  $$select pg_temp.run_as('authenticated', 'select public.merge_contacts(-4, -3)')$$, 'a member merges an edited prospect into one without edits'
);
select set_eq(
  $$select pg_temp.read_as_member('select source_id, in_working_cohort from public.contact_research where contact_id = -3')$$,
  array['(S-3,t)'], 'the winner takes over the manual cohort'
);
select results_eq(
  'select * from public.contact_research_snapshots order by id', 'select * from before_rejections order by id',
  'the merges leave every snapshot unchanged'
);

update public.sales set disabled = true where user_id = '00000000-0000-4000-8000-000000000009';

select is_empty(
  format('select pg_temp.read_as_member(%L)', 'select 1 from public.' || relation),
  format('a disabled member reads no %s', relation)
)
from unnest(array['contact_research_snapshots', 'contact_research_edits', 'contact_research']) as relation;

select throws_ok(
  $$select pg_temp.run_as('authenticated', $q$insert into public.contact_research_edits (contact_id, in_working_cohort) values (-2, true)$q$)$$,
  '42501', null, 'a disabled member cannot edit research'
);

select * from finish();

rollback;

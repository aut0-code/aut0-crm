begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select no_plan();

insert into public.user_invitations (user_id)
values ('00000000-0000-4000-8000-000000000009');

insert into auth.users (id, email, is_sso_user) values
  ('00000000-0000-4000-8000-000000000008', 'bootstrap@example.invalid', false),
  ('00000000-0000-4000-8000-000000000009', 'teammate@example.invalid', false);

insert into public.companies (id, name, logo) values (-1, 'Test Practice', '{}');
insert into public.contacts (id, first_name, avatar) values
  (-11, 'Winner', '{}'),
  (-12, 'Loser', '{}'),
  (-13, 'Replacement', '{}');
insert into public.deals (id, name, stage, contact_ids) values (-41, 'Test deal', 'initial', '{-11}');

select set_config(
  'request.jwt.claims', '{"sub": "00000000-0000-4000-8000-000000000009", "role": "authenticated"}', true
);
set local role authenticated;

create function pg_temp.message(p_contact_id bigint, p_fields jsonb default '{}')
returns jsonb
language sql
as $$
  select jsonb_build_object(
    'contact_id', p_contact_id, 'recipient_address', 'test@example.invalid', 'subject', 'Test', 'body', 'Test note'
  ) || p_fields;
$$;

create temporary table first_revision as
select * from public.create_outreach_draft(jsonb_build_object('recipients', jsonb_build_array(
  pg_temp.message(-12, '{"channel_scope": "shared", "company_id": -1, "deal_id": -41}'), pg_temp.message(-11)
)));

create temporary table second_revision as
select revised.*
from first_revision,
  public.revise_outreach_draft(
    first_revision.draft_id, first_revision.revision_id,
    jsonb_build_array(pg_temp.message(-13), pg_temp.message(-11))
  ) as revised;

create temporary table history as select * from public.crm_outreach_draft_recipients;

-- Refused patient labels, in each text field and through each RPC.
create temporary table refused (label text);
insert into refused values
  ('Patient identifier: MARKER'), ('Patient number MARKER'), ('patient''s number: MARKER'),
  (U&'Patient\2019s ID MARKER'), ('patient_identifier=MARKER'), ('Patient identifiers: MARKER'),
  ('Patient account number MARKER'), ('Patient first name: MARKER'), ('Patient no. MARKER-1'), ('Pt ID: MARKER'),
  ('Patient ID MARKER'), ('Patient: MARKER'), ('MRN MARKER'), ('Birth date: MARKER'), ('Chart number MARKER'),
  ('Social Security number MARKER'), ('Medical record identifier MARKER'),
  ('Patient numbers: MARKER-1, MARKER-2'), ('Patient account numbers: MARKER'), ('Patient nos.: MARKER-1'),
  ('Patient records: MARKER'), ('MRNs: MARKER'), ('Dates of birth: MARKER'), ('Medical record numbers: MARKER');

create function pg_temp.refusal(p_sql text)
returns text
language plpgsql
as $$
declare
  v_message text;
  v_detail text;
  v_hint text;
begin
  execute p_sql;
  return 'accepted';
exception when others then
  get stacked diagnostics
    v_message = message_text, v_detail = pg_exception_detail, v_hint = pg_exception_hint;
  return concat_ws('|', sqlstate, v_message, nullif(v_detail, ''), v_hint);
end;
$$;

create temporary table text_result as
select
  format('%s refuses %s: %s', rpc, field, label) as name,
  pg_temp.refusal(case rpc
    when 'create' then format('select public.create_outreach_draft(%L)', jsonb_build_object('recipients', recipients))
    else format('select public.revise_outreach_draft(%s, %s, %L)', draft_id, revision_id, recipients)
  end) as result
from second_revision, refused, unnest(array['subject', 'body']) as field, unnest(array['create', 'revise']) as rpc,
  lateral (select jsonb_build_array(pg_temp.message(-11, jsonb_build_object(field, label))) as recipients) as attempt;

create temporary table history_after_refusals as select * from public.crm_outreach_draft_recipients;

create temporary table copy_result as
select copy, pg_temp.refusal(format('select public.create_outreach_draft(%L)', jsonb_build_object(
  'recipients', jsonb_build_array(pg_temp.message(-11, jsonb_build_object('body', copy)))
))) as result
from unnest(array[
  'Patient volume: rising. Patients: 200 per week.', 'Less time on patient billing, more on patient care.',
  'Your patient no longer waits for a decision.', 'The number of patients you see keeps growing.',
  'We help patients record their questions.', 'Patient numbers are up 5% this year.',
  'Patient records stay in your system.', 'Medical record numbers never leave your office.'
]) as copy;

-- Live records named only in history stay free to change.
create temporary table live_result (name text, sql text, result text);
insert into live_result (name, sql) values
  ('a contact named in an earlier revision can be merged', 'select public.merge_contacts(-12, -11)'),
  ('a contact named in the current revision can be merged', 'select public.merge_contacts(-13, -11)'),
  ('a deal named in a draft can be deleted', 'delete from public.deals where id = -41'),
  ('a company named in a draft can be deleted', 'delete from public.companies where id = -1');
update live_result set result = pg_temp.refusal(sql);

create temporary table missing_result as
select fields, pg_temp.refusal(format(
  'select public.revise_outreach_draft(%s, %s, %L)', draft_id, revision_id, jsonb_build_array(pg_temp.message(-11, fields))
)) as result
from second_revision, unnest(array[
  '{"contact_id": -12}', '{"deal_id": -41}', '{"channel_scope": "shared", "company_id": -1}'
]::jsonb[]) as fields;

reset role;

select is(result, '22023|invalid outreach draft|crm_draft_invalid', name) from text_result;
select set_eq('select * from history_after_refusals', 'select * from history', 'no refused text is stored');
select is(result, 'accepted', format('ordinary copy is accepted: %s', copy)) from copy_result;
select is(result, 'accepted', name) from live_result;
select is(
  (select count(*) from public.contacts where id in (-12, -13))
    + (select count(*) from public.companies where id = -1) + (select count(*) from public.deals where id = -41),
  0::bigint, 'the merged and deleted records are gone'
);
select set_eq(
  'select recipient.* from public.crm_outreach_draft_recipients as recipient join history using (id)',
  'select * from history', 'both revisions keep their original recipients'
);
select alike(result, '23503|Missing parent reference to %', format('a new revision cannot name a deleted record: %s', fields))
from missing_result;

select * from finish();

rollback;

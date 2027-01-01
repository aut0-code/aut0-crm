begin;

create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
set local search_path = public, extensions;

select plan(133);

create function pg_temp.run_as(p_name text, p_sql text)
returns text
language plpgsql
as $$
declare
  v_claims constant jsonb := case p_name
    when 'anon' then '{"role": "anon"}'
    else jsonb_build_object('role', 'authenticated', 'sub', '00000000-0000-4000-8000-0000000039' || case p_name
      when 'member' then '01' when 'fixture' then '02' when 'disabled' then '03'
    end)
  end;
  v_result text;
  v_hint text;
begin
  perform set_config('request.jwt.claims', v_claims::text, true);
  execute format('set local role %I', v_claims ->> 'role');
  execute p_sql into v_result;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return v_result;
exception when others then
  get stacked diagnostics v_hint = pg_exception_hint;
  return concat_ws(' ', sqlstate, sqlerrm, nullif(v_hint, ''));
end;
$$;

create function pg_temp.revision(p_id bigint, p_name text default 'member')
returns text
language sql
as $$
  select pg_temp.run_as(p_name, format('select public.get_provider_revision(%s)', p_id));
$$;

create function pg_temp.save(p_payload jsonb, p_name text default 'member')
returns text
language sql
as $$
  select pg_temp.run_as(p_name, format('select to_jsonb(saved) from public.save_provider_edit(%L) as saved', p_payload));
$$;

create function pg_temp.edit(p_id bigint, p_changes jsonb)
returns jsonb
language sql
as $$
  select jsonb_build_object('id', p_id, 'expected_revision', pg_temp.revision(p_id)) || p_changes;
$$;

create function pg_temp.adding(p_channel jsonb)
returns jsonb
language sql
as $$
  select jsonb_build_object('channels_to_add', jsonb_build_array(p_channel));
$$;

create function pg_temp.stored_state()
returns jsonb
language sql
as $$
  select jsonb_build_object(
    'contacts', (select jsonb_agg(to_jsonb(row) order by row.id) from public.contacts as row),
    'companies', (select jsonb_agg(to_jsonb(row) order by row.id) from public.companies as row),
    'memberships', (select jsonb_agg(to_jsonb(row) order by row.contact_id, row.company_id) from public.contact_company_memberships as row),
    'channels', (select jsonb_agg(to_jsonb(row) order by row.id) from public.contact_channels as row),
    'audit', (select jsonb_agg(row.id order by row.id) from public.crm_audit_events as row)
  );
$$;

create function pg_temp.protected_state()
returns jsonb
language sql
as $$
  select jsonb_build_object(
    'restrictions', (select jsonb_agg(to_jsonb(row) order by row.id) from public.contact_restrictions as row),
    'snapshots', (select jsonb_agg(to_jsonb(row) order by row.id) from public.contact_research_snapshots as row),
    'edits', (select jsonb_agg(to_jsonb(row) order by row.contact_id) from public.contact_research_edits as row),
    'sources', (select jsonb_agg(to_jsonb(row) order by row.id) from public.contact_sources as row),
    'identifiers', (select jsonb_agg(to_jsonb(row) order by row.contact_id, row.type, row.value) from public.contact_identifiers as row)
  );
$$;

create function pg_temp.refuses(p_payload jsonb, p_expected text, p_label text, p_name text default 'member')
returns setof text
language plpgsql
as $$
declare
  v_before constant jsonb := pg_temp.stored_state() || pg_temp.protected_state();
begin
  return next is(pg_temp.save(p_payload, p_name), p_expected, p_label);
  return next is(pg_temp.stored_state() || pg_temp.protected_state(), v_before, p_label || ', and nothing is written');
end;
$$;

create function pg_temp.outreach(p_id bigint)
returns text
language sql
as $$
  select pg_temp.run_as('member', format(
    $sql$
      select jsonb_agg(
        jsonb_build_array(scope, company_id, kind, value, is_eligible) order by scope, company_id, kind, value
      )
      from public.contact_outreach_eligibility where contact_id = %s
    $sql$, p_id
  ));
$$;

insert into public.fixture_runs (run_id) values ('provider-edit-test');
insert into auth.users (id, email, is_sso_user) values
  ('00000000-0000-4000-8000-000000003900', 'bootstrap@example.invalid', true),
  ('00000000-0000-4000-8000-000000003901', 'member@example.invalid', true),
  ('00000000-0000-4000-8000-000000003902', 'fixture@example.invalid', true),
  ('00000000-0000-4000-8000-000000003903', 'disabled@example.invalid', true);
update public.sales set fixture_run_id = 'provider-edit-test' where user_id = '00000000-0000-4000-8000-000000003902';
update public.sales set disabled = true where user_id = '00000000-0000-4000-8000-000000003903';

insert into public.companies (id, name, logo, fixture_run_id) values
  (-1, 'Test Practice', '{}', null),
  (-2, 'Test Linked Practice', '{}', null),
  (-3, 'Test Unlinked Practice', '{}', null),
  (-4, 'Test Unrestricted Practice', '{}', null),
  (-9, 'Test Fixture Practice', '{}', 'provider-edit-test');
insert into public.contacts (id, first_name, last_name, title, company_id, fixture_run_id) values
  (-1, 'Test', 'Researched', 'Surgeon', -1, null),
  (-2, 'Test', 'Independent', null, null, null),
  (-9, 'Test', 'Fixture', null, -9, 'provider-edit-test');
insert into public.tags (id, name, color)
select id, 'Test tag ' || id, '#eddcd2' from generate_series(901, 904) as id;
insert into public.contact_company_memberships (contact_id, company_id, role) values (-1, -2, 'doctor');
insert into public.contact_restrictions (contact_id, source, reason_code) values (-1, 'manual', 'requested');
insert into public.contact_sources (contact_id, source, source_id) values (-1, 'test-sheet', 'provider-1');
insert into public.contact_identifiers (contact_id, type, value) values (-1, 'npi', '0000000001');
insert into public.contact_research_snapshots (contact_source_id, snapshot_key, captured_at, scores)
select id, 'first', '2026-01-02T10:00:00Z', '{"fit": 5}' from public.contact_sources where contact_id = -1;
insert into public.contact_research_edits (contact_id, sales_profile) values (-1, 'Test profile');

select is(
  (select array_agg(prosecdef order by proname) from pg_proc
    where pronamespace = 'public'::regnamespace and proname in ('get_provider_revision', 'save_provider_edit')),
  array[false, false], 'both functions run with the rights of the caller'
);

-- Create without a channel, then a shared one, then a direct one

create temporary table created as
select pg_temp.save('{"first_name": "Test", "last_name": "Created", "company_id": -4, "channels_to_add": []}')::jsonb as saved;
create function pg_temp.created_id()
returns bigint
language sql
as $$
  select (saved ->> 'id')::bigint from created;
$$;

select is(
  (select saved ->> 'revision' from created), pg_temp.revision(pg_temp.created_id()),
  'creating returns the revision that a later read gives'
);
select results_eq(
  $$ select first_name, last_name, company_id, email_jsonb, phone_jsonb, first_seen is not null, tags,
       sales_id = (select id from public.sales where user_id = '00000000-0000-4000-8000-000000003901')
     from public.contacts where id = pg_temp.created_id() $$,
  $$ values ('Test', 'Created', -4::bigint, null::jsonb, null::jsonb, true, '{}'::bigint[], true) $$,
  'the new provider is stored, owned by its creator and without a channel'
);
select is(pg_temp.outreach(pg_temp.created_id()), null, 'the new provider has no outreach channel');

create temporary table shared as
select pg_temp.save(jsonb_build_object(
  'id', pg_temp.created_id(), 'expected_revision', saved ->> 'revision',
  'channels_to_add', '[{"scope": "shared", "kind": "email", "value": " office@example.invalid "}]'::jsonb
))::jsonb as saved
from created;
select is((select (saved ->> 'id')::bigint from shared), pg_temp.created_id(), 'the shared channel keeps the contact id');
select isnt(
  (select saved ->> 'revision' from shared), (select saved ->> 'revision' from created),
  'the shared channel gives a new revision'
);
select results_eq(
  $$ select contact_id, company_id, kind, value from public.contact_channels
     where company_id = -4 or contact_id = pg_temp.created_id() $$,
  $$ values (null::bigint, -4::bigint, 'email', 'office@example.invalid') $$,
  'the shared channel belongs to the practice of the contact'
);
select is(
  pg_temp.outreach(pg_temp.created_id())::jsonb,
  '[["shared", -4, "email", "office@example.invalid", true]]', 'the provider is reachable through the office'
);

create temporary table direct as
select pg_temp.save(jsonb_build_object(
  'id', pg_temp.created_id(), 'expected_revision', saved ->> 'revision',
  'channels_to_add', '[{"scope": "direct", "kind": "phone", "value": "(202) 555-0101"}]'::jsonb
))::jsonb as saved
from shared;
select is((select (saved ->> 'id')::bigint from direct), pg_temp.created_id(), 'the direct channel keeps the contact id');
select is(
  pg_temp.outreach(pg_temp.created_id())::jsonb,
  '[["direct", null, "phone", "(202) 555-0101", true], ["shared", -4, "email", "office@example.invalid", true]]',
  'the provider has both channels'
);
select results_eq(
  $$ select count(*), bool_and(email_jsonb is null and phone_jsonb is null) from public.contacts where last_name = 'Created' $$,
  $$ values (1::bigint, true) $$, 'there is one contact, and its own email and phone lists stay unset'
);
select results_eq(
  $$ select operation, reason, actor_type, actor_user_id, changed_fields from public.crm_audit_events
     where entity_type = 'contacts' and entity_id = pg_temp.created_id() order by id $$,
  $$ values
       ('insert', 'record_created', 'human', '00000000-0000-4000-8000-000000003901'::uuid, '{}'::text[]),
       ('update', 'record_updated', 'human', '00000000-0000-4000-8000-000000003901', '{}'),
       ('update', 'record_updated', 'human', '00000000-0000-4000-8000-000000003901', '{}') $$,
  'the audit history names the member for the creation and for each channel'
);
select results_eq(
  $$ select count(distinct history_id) from public.crm_audit_events
     where entity_type = 'contacts' and entity_id = pg_temp.created_id() $$,
  $$ values (1::bigint) $$, 'all three saves are in one history'
);

-- Fields and existing data

create temporary table protected_before as select pg_temp.protected_state() as state;

select isnt(
  pg_temp.save(pg_temp.edit(-1, '{"title": null, "background": "Test background", "channels_to_add": [
    {"scope": "shared", "company_id": -2, "kind": "phone", "value": "202-555-0102"},
    {"scope": "direct", "kind": "email", "value": "Direct@Example.invalid"}
  ]}'))::jsonb ->> 'revision', null, 'one save edits fields and adds channels of both scopes'
);
select results_eq(
  $$ select first_name, last_name, title, background, company_id from public.contacts where id = -1 $$,
  $$ values ('Test', 'Researched', null, 'Test background', -1::bigint) $$,
  'given fields change, a null clears one, and the others stay'
);
select is(
  pg_temp.outreach(-1)::jsonb,
  '[["direct", null, "email", "Direct@Example.invalid", false],
    ["shared", -2, "phone", "202-555-0102", false]]',
  'a restricted provider stays blocked on every channel'
);
select is(
  pg_temp.save(pg_temp.edit(-1, pg_temp.adding('{"scope": "direct", "kind": "email", "value": "direct@example.invalid"}')))::jsonb ->> 'revision',
  pg_temp.revision(-1), 'a channel that is already there can be sent again'
);
select results_eq(
  $$ select count(*) from public.contact_channels where contact_id = -1 $$,
  $$ values (1::bigint) $$, 'a repeated channel is stored once'
);
select is(
  pg_temp.protected_state(), (select state from protected_before),
  'restrictions, research, source ids and identifiers are unchanged'
);

-- Invalid channels

select pg_temp.refuses(
  pg_temp.edit(-1, '{"title": "Must not be saved"}' || pg_temp.adding(channel)),
  '22023 invalid provider channel crm_channel_invalid', label
)
from (values
  ('an email without a domain is refused', '{"scope": "direct", "kind": "email", "value": "office"}'::jsonb),
  ('an email with a space is refused', '{"scope": "direct", "kind": "email", "value": "of fice@example.invalid"}'),
  ('an email with two addresses is refused', '{"scope": "direct", "kind": "email", "value": "a@b@example.invalid"}'),
  ('a blank email is refused', '{"scope": "direct", "kind": "email", "value": "  "}'),
  ('an email of 255 characters is refused', jsonb_build_object('scope', 'direct', 'kind', 'email', 'value', repeat('a', 239) || '@example.invalid')),
  ('a phone number of 6 digits is refused', '{"scope": "direct", "kind": "phone", "value": "555-010"}'),
  ('a phone number of 21 digits is refused', '{"scope": "direct", "kind": "phone", "value": "202555010120255501012"}'),
  ('a phone number with letters is refused', '{"scope": "direct", "kind": "phone", "value": "202-555-0101 ext"}'),
  ('a phone number of 41 characters is refused', jsonb_build_object('scope', 'direct', 'kind', 'phone', 'value', '2025550' || repeat('-', 33) || '1')),
  ('a phone number padded to 41 characters is refused', jsonb_build_object('scope', 'direct', 'kind', 'phone', 'value', rpad('202-555-0101', 41))),
  ('an unknown kind is refused', '{"scope": "direct", "kind": "fax", "value": "202-555-0101"}'),
  ('an unknown scope is refused', '{"scope": "other", "kind": "phone", "value": "202-555-0101"}'),
  ('a missing scope is refused', '{"kind": "phone", "value": "202-555-0101"}'),
  ('a value that is not text is refused', '{"scope": "direct", "kind": "phone", "value": 2025550101}'),
  ('a direct channel with a practice is refused', '{"scope": "direct", "company_id": -1, "kind": "phone", "value": "202-555-0101"}'),
  ('a practice id that is not a number is refused', '{"scope": "shared", "company_id": "x", "kind": "phone", "value": "202-555-0101"}'),
  ('an unknown channel field is refused', '{"scope": "direct", "kind": "phone", "value": "202-555-0101", "note": "x"}'),
  ('a channel that is not an object is refused', '"202-555-0101"')
) as invalid(label, channel);

select pg_temp.refuses(
  '{"first_name": "Test", "last_name": "Not Created", "channels_to_add": [
    {"scope": "direct", "kind": "email", "value": "valid@example.invalid"},
    {"scope": "direct", "kind": "email", "value": "office"}
  ]}',
  '22023 invalid provider channel crm_channel_invalid', 'one invalid channel refuses the whole creation'
);
select pg_temp.refuses(
  '{"first_name": "Test", "last_name": "Not Created"}' || pg_temp.adding(
    jsonb_build_object('scope', 'direct', 'kind', 'phone', 'value', rpad('202-555-0101', 41))
  ),
  '22023 invalid provider channel crm_channel_invalid', 'a phone number padded to 41 characters refuses the creation'
);
select pg_temp.refuses(
  pg_temp.edit(-1, jsonb_build_object('channels_to_add', channels)),
  '22023 invalid provider channel crm_channel_invalid', label
)
from (values
  ('channels that are not a list are refused', '{}'::jsonb),
  ('more than 50 channels are refused', (
    select jsonb_agg(jsonb_build_object('scope', 'direct', 'kind', 'email', 'value', n || '@example.invalid')) from generate_series(1, 51) as n
  ))
) as invalid(label, channels);

select is(
  pg_temp.outreach((pg_temp.save(
    '{"first_name": "Test", "last_name": "Padded"}' || pg_temp.adding(
      jsonb_build_object('scope', 'direct', 'kind', 'phone', 'value', rpad('202-555-0140', 40))
    )
  )::jsonb ->> 'id')::bigint)::jsonb,
  '[["direct", null, "phone", "202-555-0140", true]]', 'a phone number padded to 40 characters is saved without the padding'
);

-- Shared channels need a linked practice

select pg_temp.refuses(payload, '22023 shared channel needs a linked practice crm_channel_company_required', label)
from (values
  ('a shared channel on a provider without a practice is refused',
    pg_temp.edit(-2, pg_temp.adding('{"scope": "shared", "kind": "email", "value": "none@example.invalid"}'))),
  ('a shared channel on an unlinked practice is refused',
    pg_temp.edit(-1, pg_temp.adding('{"scope": "shared", "company_id": -3, "kind": "email", "value": "none@example.invalid"}'))),
  ('a shared channel on a practice in another scope is refused',
    pg_temp.edit(-1, pg_temp.adding('{"scope": "shared", "company_id": -9, "kind": "email", "value": "none@example.invalid"}'))),
  ('a shared channel on the practice the same save leaves is refused',
    pg_temp.edit(-1, '{"company_id": -3}' || pg_temp.adding('{"scope": "shared", "company_id": -1, "kind": "email", "value": "none@example.invalid"}'))),
  ('a new provider without a practice cannot take a shared channel',
    '{"first_name": "Test"}' || pg_temp.adding('{"scope": "shared", "kind": "email", "value": "none@example.invalid"}'))
) as unlinked(label, payload);

-- Invalid requests

select pg_temp.refuses(payload, '22023 invalid provider edit crm_provider_invalid', label)
from (values
  ('an update without a revision is refused', '{"id": -1, "title": "Lost"}'::jsonb),
  ('a creation with a revision is refused', '{"first_name": "Test", "expected_revision": "x"}'),
  ('a null id does not create a provider', '{"id": null, "expected_revision": "x", "first_name": "Test"}'),
  ('a new provider needs a first name', '{"last_name": "Test"}'),
  ('a first name cannot be blanked', pg_temp.edit(-1, '{"first_name": " "}')),
  ('a practice id that is not a number is refused as a field', pg_temp.edit(-1, '{"company_id": "x"}')),
  ('the record email list cannot be edited', pg_temp.edit(-1, '{"email_jsonb": [{"email": "legacy@example.invalid", "type": "Work"}]}')),
  ('the fixture run cannot be edited', pg_temp.edit(-1, '{"fixture_run_id": "provider-edit-test"}')),
  ('a request that is not an object is refused', '[]')
) as invalid(label, payload);

-- Tags and gender

select pg_temp.save(pg_temp.edit(-1, '{"tags": [901, 902], "gender": "female"}'));
select results_eq(
  $$ select tags, gender from public.contacts where id = -1 $$,
  $$ values ('{901,902}'::bigint[], 'female') $$, 'a save can set the tags and the gender'
);
select pg_temp.save(pg_temp.edit(-1, '{"title": "Owner"}'));
select results_eq(
  $$ select tags, gender, title from public.contacts where id = -1 $$,
  $$ values ('{901,902}'::bigint[], 'female', 'Owner') $$, 'a save without tags or gender keeps both'
);

select pg_temp.refuses(
  pg_temp.edit(-1, '{"tags": [903]}' || pg_temp.adding('{"scope": "shared", "company_id": -3, "kind": "email", "value": "none@example.invalid"}')),
  '22023 shared channel needs a linked practice crm_channel_company_required', 'tags sent with an unlinked shared channel are refused'
);
select pg_temp.refuses(
  jsonb_build_object('id', -1, 'expected_revision', 'stale', 'tags', '[903]'::jsonb),
  '40001 provider changed since it was read crm_provider_conflict', 'tags sent with a stale revision are refused'
);
select pg_temp.refuses(
  pg_temp.edit(-1, jsonb_build_object('tags', tags)), '22023 invalid provider edit crm_provider_invalid', label
)
from (values
  ('null tags are refused', 'null'::jsonb),
  ('tags that are not a list are refused', '"901"'),
  ('a tag id that is not a number is refused', '["x"]')
) as invalid(label, tags);

select pg_temp.save(pg_temp.edit(-1, '{"gender": ""}'));
select is((select gender from public.contacts where id = -1), null, 'an empty gender is stored as null');
select pg_temp.save(pg_temp.edit(-1, '{"gender": "  "}'));
select is((select gender from public.contacts where id = -1), null, 'a blank gender is stored as null');

create temporary table tagged as
select pg_temp.save('{"first_name": "Test", "last_name": "Tagged", "tags": [901], "gender": ""}');
select results_eq(
  $$ select tags, gender from public.contacts where last_name = 'Tagged' $$,
  $$ values ('{901}'::bigint[], null::text) $$, 'a new provider keeps its tags, and its empty gender is stored as null'
);

-- Conflicts

create temporary table read_revisions as select pg_temp.revision(-1) as researched, pg_temp.revision(-2) as independent;

insert into public.contact_notes (contact_id, text, date) values (-1, 'Test note', now());
insert into public.tasks (contact_id, text, due_date) values (-1, 'Test task', now());
update public.contacts set status = 'warm', last_seen = now() where id = -1;
select is(pg_temp.revision(-1), (select researched from read_revisions), 'a note, a task or a status does not make an edit stale');

create function pg_temp.goes_stale(p_change text, p_label text)
returns setof text
language plpgsql
as $$
declare
  v_payload constant jsonb := pg_temp.edit(-1, '{"title": "Must not be saved"}'
    || pg_temp.adding('{"scope": "direct", "kind": "email", "value": "stale@example.invalid"}'));
begin
  perform pg_temp.run_as('member', p_change);
  return query select pg_temp.refuses(v_payload, '40001 provider changed since it was read crm_provider_conflict', p_label);
end;
$$;

select pg_temp.goes_stale(change, label)
from (values
  ('a field edit makes the revision stale', $$ update public.contacts set last_name = 'Renamed' where id = -1 returning id $$),
  ('a tag makes the revision stale',
    $$ update public.contacts set tags = array_append(tags, 904) where id = -1 returning id $$),
  ('a direct channel makes the revision stale',
    $$ insert into public.contact_channels (contact_id, kind, value) values (-1, 'email', 'agent@example.invalid') returning id $$),
  ('a channel of a linked practice makes the revision stale',
    $$ insert into public.contact_channels (company_id, kind, value) values (-2, 'email', 'agent@example.invalid') returning id $$),
  ('a new role makes the revision stale',
    $$ update public.contact_company_memberships set role = 'owner' where contact_id = -1 returning contact_id $$),
  ('a research edit makes the revision stale',
    $$ update public.contact_research_edits set in_working_cohort = true where contact_id = -1 returning contact_id $$)
) as concurrent(label, change);

-- Access

select is(
  pg_temp.save('{"first_name": "Test"}', 'anon'), '42501 permission denied for function save_provider_edit', 'a visitor cannot save'
);
select is(
  pg_temp.revision(-1, 'anon'), '42501 permission denied for function get_provider_revision', 'a visitor cannot read a revision'
);
select is(pg_temp.revision(-9), null, 'a provider in another scope has no revision');
select isnt(pg_temp.revision(-9, 'fixture'), null, 'its own scope reads the revision');
select pg_temp.refuses(
  jsonb_build_object('id', -9, 'expected_revision', pg_temp.revision(-9, 'fixture'), 'title', 'Taken over'),
  '22023 provider not found crm_provider_not_found', 'a provider in another scope cannot be edited'
);
select pg_temp.refuses(
  '{"first_name": "Test", "company_id": -9}', '42501 Cross-scope reference to public.companies',
  'a provider cannot join a practice in another scope'
);
select pg_temp.refuses(
  jsonb_build_object('id', -1, 'expected_revision', pg_temp.revision(-1), 'title', 'Taken over'),
  '22023 provider not found crm_provider_not_found', 'a disabled teammate cannot edit', 'disabled'
);
select pg_temp.refuses(
  '{"first_name": "Test"}', '42501 new row violates row-level security policy for table "contacts"',
  'a disabled teammate cannot create', 'disabled'
);

-- A save that waits for an uncommitted agent edit. Two sessions can only race over committed rows.

create function pg_temp.remove_race_rows()
returns void
language sql
as $$
  select dblink_exec('other', $sql$
    delete from public.contacts where id = -3901;
    delete from public.crm_audit_events where entity_type = 'contacts' and entity_id = -3901;
  $sql$);
$$;

create function pg_temp.race_against_agent()
returns table (outcome text, channels text[], title text)
language plpgsql
as $$
declare
  v_revision text;
  v_writer_pid integer;
begin
  perform pg_temp.remove_race_rows();
  perform dblink_exec('other', $sql$ insert into public.contacts (id, first_name) values (-3901, 'Test') $sql$);
  select * into v_revision from dblink('writer', 'select public.get_provider_revision(-3901)') as read(revision text);
  select * into v_writer_pid from dblink('writer', 'select pg_backend_pid()') as writer(pid integer);

  perform dblink_exec('other', $sql$
    begin;
    update public.contacts set first_name = first_name where id = -3901;
    insert into public.contact_channels (contact_id, kind, value) values (-3901, 'email', 'agent@example.invalid');
  $sql$);
  perform dblink_send_query('writer', format(
    'select id::text from public.save_provider_edit(%L)',
    jsonb_build_object('id', -3901, 'expected_revision', v_revision, 'title', 'Must not be saved')
  ));
  for attempt in 1..200 loop
    exit when cardinality(pg_blocking_pids(v_writer_pid)) > 0;
    if attempt = 200 then
      raise exception 'the save never waited for the agent edit';
    end if;
    perform pg_sleep(0.05);
  end loop;
  perform dblink_exec('other', 'commit');

  begin
    perform * from dblink_get_result('writer') as saved(id text);
    outcome := 'saved';
  exception when others then
    get stacked diagnostics outcome = pg_exception_hint;
    outcome := concat_ws(' ', sqlstate, outcome);
  end;
  select array_agg(channel.value) into channels from public.contact_channels as channel where channel.contact_id = -3901;
  select contact.title into title from public.contacts as contact where contact.id = -3901;
  perform pg_temp.remove_race_rows();
  return next;
end;
$$;

-- dblink refuses a server that asks for no password, unless the caller is a superuser.
select dblink_connect(
  session_name,
  format(
    'host=%s port=%s dbname=%s user=%s password=postgres',
    coalesce(host(inet_server_addr()), '127.0.0.1'), current_setting('port'), current_database(), current_user
  )
)
from unnest(array['other', 'writer']) as session_name;

select results_eq(
  'select * from pg_temp.race_against_agent()',
  $$ values ('40001 crm_provider_conflict', array['agent@example.invalid'], null::text) $$,
  'a save that waited for an agent edit sees it and is refused'
);

select dblink_disconnect(session_name) from unnest(array['other', 'writer']) as session_name;

select * from finish();

rollback;

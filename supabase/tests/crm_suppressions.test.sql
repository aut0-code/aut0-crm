begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(88);

insert into public.user_invitations (user_id)
values ('00000000-0000-4000-8000-000000000009');

insert into auth.users (id, email, is_sso_user) values
  ('00000000-0000-4000-8000-000000000008', 'bootstrap@example.invalid', false),
  ('00000000-0000-4000-8000-000000000009', 'teammate@example.invalid', false);

insert into public.fixture_runs (run_id) values ('suppression-test');
insert into public.contacts (id, first_name, last_name, fixture_run_id)
values (-8, 'Test', 'Other Scope', 'suppression-test');

set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000009';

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

insert into public.contacts (id, first_name, last_name, phone_jsonb) values
  (-1, 'Test', 'Provider Restricted', '[{"number": "555-010-0001", "type": "Work"}]'),
  (-2, 'Test', 'Provider Two', '[{"number": "555-010-0002", "type": "Work"}]'),
  (-3, 'Test', 'Provider Three', '[]'),
  (-4, 'Test', 'Provider Imported', '[]');

select is(
  pg_temp.run_as('authenticated', $$insert into public.contact_restrictions (contact_id, source, reason_code) values (-1, 'manual', 'requested')$$),
  1::bigint, 'a member flags a provider'
);

select set_eq(
  $$select pg_temp.read_as_member('select contact_id, source, reason_code, restricted_at is not null, restricted_by from public.contact_restrictions')$$,
  array['(-1,manual,requested,t,00000000-0000-4000-8000-000000000009)'],
  'the member reads back the source, reason, time and their own id'
);

create temporary table original as select * from public.contact_restrictions where contact_id = -1;

select throws_ok(
  format('select pg_temp.run_as(%L, %L)', api_role, attempt.statement),
  '42501', 'permission denied for table contact_restrictions',
  format('%s cannot %s', api_role, attempt.label)
)
from unnest(array['authenticated', 'service_role']) as api_role
cross join (values
  ('update the reason', $$update public.contact_restrictions set reason_code = 'legal'$$),
  ('backdate by update', $$update public.contact_restrictions set restricted_at = '2020-01-01'$$),
  ('overwrite by upsert', $$insert into public.contact_restrictions (contact_id, source, reason_code) values (-1, 'manual', 'requested') on conflict (contact_id, source, reason_code) do update set reason_code = 'dispute'$$),
  ('delete', 'delete from public.contact_restrictions'),
  ('truncate', 'truncate public.contact_restrictions'),
  ('backdate by insert', $$insert into public.contact_restrictions (contact_id, source, reason_code, restricted_at) values (-1, 'manual', 'legal', '2020-01-01')$$),
  ('name another actor', $$insert into public.contact_restrictions (contact_id, source, reason_code, restricted_by) values (-1, 'manual', 'legal', '00000000-0000-4000-8000-000000000008')$$)
) as attempt (label, statement);

select results_eq(
  'select * from public.contact_restrictions', 'select * from original',
  'the rejected changes leave the restriction as it was recorded'
);

select throws_ok(
  $$select pg_temp.run_as('authenticated', $q$insert into public.contact_restrictions (contact_id, source, reason_code) values (-1, 'rumour', 'requested')$q$)$$,
  '23514', null, 'an unknown source is rejected'
);

select throws_ok(
  $$select pg_temp.run_as('authenticated', $q$insert into public.contact_restrictions (contact_id, source, reason_code) values (-1, 'manual', 'because')$q$)$$,
  '23514', null, 'an unknown reason is rejected'
);

select table_privs_are('public', 'contact_restrictions', 'anon', array[]::text[], 'anon has no access');
select table_privs_are('public', 'contact_restrictions', api_role, array['SELECT'], api_role || ' has only SELECT on the whole table')
from unnest(array['authenticated', 'service_role']) as api_role;
select column_privs_are(
  'public', 'contact_restrictions', column_name, api_role,
  case when column_name in ('contact_id', 'source', 'reason_code') then array['INSERT', 'SELECT'] else array['SELECT'] end,
  format('%s has the expected access to %s', api_role, column_name)
)
from unnest(array['authenticated', 'service_role']) as api_role
cross join unnest(array['id', 'contact_id', 'source', 'reason_code', 'restricted_at', 'restricted_by']) as column_name;

select throws_ok(
  $$select pg_temp.run_as('authenticated', $q$insert into public.contact_restrictions (contact_id, source, reason_code) values (-8, 'manual', 'requested')$q$)$$,
  '42501', 'new row violates row-level security policy for table "contact_restrictions"',
  'a member cannot flag a contact in another fixture scope'
);

select cmp_ok(
  clock_timestamp(), '>', (select restricted_at from original),
  'a flag recorded now would get a later time than the first one'
);

select throws_ok(
  $$select pg_temp.run_as('authenticated', $q$insert into public.contact_restrictions (contact_id, source, reason_code) values (-1, 'manual', 'requested')$q$)$$,
  '23505', null, 'repeating the flag is rejected as a duplicate'
);

select is(
  pg_temp.run_as('authenticated', $$insert into public.contact_restrictions (contact_id, source, reason_code) values (-1, 'manual', 'requested') on conflict do nothing$$),
  0::bigint, 'replaying the flag with on conflict do nothing adds no row'
);

select is(
  pg_temp.run_as('authenticated', $$update public.contacts set first_name = 'Edited', phone_jsonb = '[{"number": "555-010-0009", "type": "Work"}]' where id = -1$$),
  1::bigint, format('contact update %s of 2 succeeds', attempt)
)
from generate_series(1, 2) as attempt;

select results_eq(
  'select * from public.contact_restrictions', 'select * from original',
  'replaying the flag and the contact update leaves one restriction with its original time'
);

select throws_ok(
  format('select pg_temp.run_as(%L, %L)', api_role, 'delete from public.contacts where id = -1'),
  '23503', null, format('%s cannot delete a restricted contact', api_role)
)
from unnest(array['authenticated', 'service_role']) as api_role;

create temporary table before_merge as select * from public.contacts where id in (-1, -2);

select throws_ok(
  $$select pg_temp.run_as('authenticated', 'select public.merge_contacts(-1, -2)')$$,
  '23503', null, 'a restricted contact cannot be the loser of a merge'
);

select set_eq(
  'select to_jsonb(c) from public.contacts c where id in (-1, -2)', 'select to_jsonb(b) from before_merge b',
  'the rejected merge leaves both contacts unchanged'
);

select results_eq(
  'select * from public.contact_restrictions', 'select * from original',
  'the rejected deletes and merge keep the restriction'
);

select is(
  pg_temp.run_as('authenticated', 'delete from public.contacts where id = -3'),
  1::bigint, 'a member deletes an unrestricted contact'
);

select lives_ok(
  $$select pg_temp.run_as('authenticated', 'select public.merge_contacts(-2, -1)')$$,
  'an unrestricted contact merges into a restricted one'
);

select is_empty('select 1 from public.contacts where id = -2', 'the merged contact is gone');

select results_eq(
  'select * from public.contact_restrictions', 'select * from original',
  'the winner keeps its one restriction'
);

create function pg_temp.eligibility_of(p_contact_id bigint)
returns setof text
language sql
as $$
  select pg_temp.read_as_member(format(
    'select scope, value, is_eligible, denial from public.contact_outreach_eligibility where contact_id = %s',
    p_contact_id
  ));
$$;

insert into public.companies (id, name, logo, phone_number) values
  (-10, 'Test Shared Practice', '{}', '555-010-0010'),
  (-11, 'Test Unrelated Practice', '{}', '555-010-0011'),
  (-12, 'Test Second Practice', '{}', '555-010-0012');
insert into public.contacts (id, first_name, last_name, company_id, phone_jsonb) values
  (-10, 'Test', 'Provider A', -10, '[{"number": "555-010-0100"}, {"number": "555-010-0101"}]'),
  (-11, 'Test', 'Colleague B', -10, '[{"number": "555-010-0110"}]'),
  (-12, 'Test', 'Contact C', null, '[{"number": "+1 (555) 010-0100"}, {"number": "555.010.0101"}, {"number": "555 010 0019"}, {"number": "555-010-0120"}]'),
  (-13, 'Test', 'Provider D', -11, '[{"number": "555-010-0130"}]'),
  (-14, 'Test', 'Contact E', null, '[{"number": "555-010-0080"}, {"number": "555-010-0140"}]');
insert into public.contact_company_memberships (contact_id, company_id, role) values
  (-10, -12, 'provider'),
  (-11, -12, 'provider');
insert into public.contact_channels (contact_id, company_id, kind, value, retired_at) values
  (-10, null, 'email', 'provider-a@example.invalid', null),
  (null, -10, 'phone', '555-010-0019', now()),
  (-8, null, 'phone', '555-010-0080', null);

select is(
  pg_temp.run_as('authenticated', $$update public.contacts set phone_jsonb = '[{"number": "555-010-0100"}]' where id = -10$$),
  1::bigint, 'a member removes one of provider A''s numbers, which retires it'
);

select set_eq(
  'select pg_temp.eligibility_of(-10)',
  array[
    '(direct,555-010-0100,t,)', '(direct,provider-a@example.invalid,t,)',
    '(shared,555-010-0010,t,)', '(shared,555-010-0012,t,)'
  ],
  'before the flag, provider A''s direct and shared channels are eligible'
);

select set_eq(
  'select pg_temp.eligibility_of(-14)', array['(direct,555-010-0080,t,)', '(direct,555-010-0140,t,)'],
  'a number shared with an unrestricted contact in another fixture scope is eligible'
);

select is(
  pg_temp.run_as('authenticated', $$insert into public.contact_restrictions (contact_id, source, reason_code) values (-10, 'manual', 'requested')$$),
  1::bigint, 'a member flags provider A'
);

create temporary table flagged_a as select * from public.contact_restrictions where contact_id = -10;

insert into public.contact_restrictions (contact_id, source, reason_code) values (-8, 'import', 'source_flag');

select set_eq(
  'select pg_temp.eligibility_of(-10)',
  array[
    '(direct,555-010-0100,f,contact_restricted)', '(direct,provider-a@example.invalid,f,contact_restricted)',
    '(shared,555-010-0010,f,channel_restricted)', '(shared,555-010-0012,f,channel_restricted)'
  ],
  'after the flag, provider A''s direct and shared channels are denied'
);

select set_eq(
  $$select pg_temp.read_as_member('select is_contactable from public.contact_reachability where contact_id = -10')$$,
  array['(t)'], 'provider A still reads as contactable'
);

select set_eq(
  $$select pg_temp.read_as_member('select source, reason_code, restricted_at is not null, restricted_by from public.contact_restrictions where contact_id = -10')$$,
  array['(manual,requested,t,00000000-0000-4000-8000-000000000009)'],
  'provider A''s restriction reads back with its source, reason and time'
);

select set_eq(
  'select pg_temp.eligibility_of(-11)',
  array[
    '(direct,555-010-0110,t,)',
    '(shared,555-010-0010,f,channel_restricted)', '(shared,555-010-0012,f,channel_restricted)'
  ],
  'colleague B keeps a direct channel but loses the channels of both practices shared with provider A'
);

select set_eq(
  'select pg_temp.eligibility_of(-12)',
  array[
    '(direct,"+1 (555) 010-0100",f,channel_restricted)', '(direct,555.010.0101,f,channel_restricted)',
    '(direct,"555 010 0019",f,channel_restricted)', '(direct,555-010-0120,t,)'
  ],
  'contact C is denied the current and retired numbers of provider A and the practice, in any format'
);

select set_eq(
  'select pg_temp.eligibility_of(-13)', array['(direct,555-010-0130,t,)', '(shared,555-010-0011,t,)'],
  'provider D at an unrelated practice stays eligible'
);

select set_eq(
  'select pg_temp.eligibility_of(-14)', array['(direct,555-010-0080,f,channel_restricted)', '(direct,555-010-0140,t,)'],
  'a restriction in another fixture scope denies the number it shares'
);

select is_empty(
  $$select pg_temp.read_as_member('select contact_id from public.contact_outreach_eligibility where contact_id = -8 union all select contact_id from public.contact_restrictions where contact_id = -8')$$,
  'the member cannot see the contact or restriction behind that denial'
);

insert into public.companies (id, name, logo, phone_number) values
  (-13, 'Test Linked Practice', '{}', '555-010-0013'),
  (-14, 'Test Inbox Practice', '{}', '555-010-0014');
insert into public.contacts (id, first_name, last_name, company_id, phone_jsonb)
values (-15, 'Test', 'Contact F', -14, '[{"number": "555-010-0150"}, {"number": "555.010.0102"}]');
insert into public.contact_channels (company_id, kind, value) values
  (-13, 'email', 'frontdesk@example.invalid'),
  (-14, 'email', 'FrontDesk@Example.invalid');

select set_eq(
  'select pg_temp.eligibility_of(-15)',
  array[
    '(direct,555-010-0150,t,)', '(direct,555.010.0102,t,)',
    '(shared,555-010-0014,t,)', '(shared,FrontDesk@Example.invalid,t,)'
  ],
  'before provider A changes, every channel of contact F is eligible'
);

select is(
  pg_temp.run_as('authenticated', $$update public.contacts set phone_jsonb = '[{"number": "555-010-0102"}]' where id = -10$$),
  1::bigint, format('changing provider A''s number, attempt %s of 2, succeeds', attempt)
)
from generate_series(1, 2) as attempt;

select set_eq(
  'select pg_temp.eligibility_of(-10)',
  array[
    '(direct,555-010-0102,f,contact_restricted)', '(direct,provider-a@example.invalid,f,contact_restricted)',
    '(shared,555-010-0010,f,channel_restricted)', '(shared,555-010-0012,f,channel_restricted)'
  ],
  'after the number change, provider A''s new number and other channels are denied'
);

select set_eq(
  'select pg_temp.eligibility_of(-12)',
  array[
    '(direct,"+1 (555) 010-0100",f,channel_restricted)', '(direct,555.010.0101,f,channel_restricted)',
    '(direct,"555 010 0019",f,channel_restricted)', '(direct,555-010-0120,t,)'
  ],
  'after the number change, provider A''s old number stays denied on contact C'
);

select is(
  pg_temp.run_as('authenticated', $$insert into public.contact_company_memberships (contact_id, company_id, role) values (-10, -13, 'provider')$$),
  1::bigint, 'a member links provider A to another practice'
);

select set_eq(
  'select pg_temp.eligibility_of(-10)',
  array[
    '(direct,555-010-0102,f,contact_restricted)', '(direct,provider-a@example.invalid,f,contact_restricted)',
    '(shared,555-010-0010,f,channel_restricted)', '(shared,555-010-0012,f,channel_restricted)',
    '(shared,555-010-0013,f,channel_restricted)', '(shared,frontdesk@example.invalid,f,channel_restricted)'
  ],
  'the newly linked practice''s shared channels are denied'
);

select is(
  pg_temp.run_as('authenticated', $$insert into public.contact_restrictions (contact_id, source, reason_code) values (-10, 'manual', 'requested') on conflict do nothing$$),
  0::bigint, 'replaying provider A''s flag adds no row'
);

select results_eq(
  'select * from public.contact_restrictions where contact_id = -10', 'select * from flagged_a',
  'after the changes and replays, provider A has one restriction with its original time'
);

select set_eq(
  'select pg_temp.eligibility_of(-15)',
  array[
    '(direct,555-010-0150,t,)', '(direct,555.010.0102,f,channel_restricted)',
    '(shared,555-010-0014,t,)', '(shared,FrontDesk@Example.invalid,f,channel_restricted)'
  ],
  'contact F, at a practice not linked to provider A, loses only the shared inbox and provider A''s new number'
);

select set_eq(
  'select pg_temp.eligibility_of(-11)',
  array[
    '(direct,555-010-0110,t,)',
    '(shared,555-010-0010,f,channel_restricted)', '(shared,555-010-0012,f,channel_restricted)'
  ],
  'after the changes, colleague B keeps a direct channel'
);

select set_eq(
  'select pg_temp.eligibility_of(-13)', array['(direct,555-010-0130,t,)', '(shared,555-010-0011,t,)'],
  'after the changes, provider D at an unrelated practice stays eligible on every channel'
);

select table_privs_are('public', 'contact_outreach_eligibility', api_role, privileges, api_role || ' has the expected access to eligibility')
from (values ('anon', array[]::text[]), ('authenticated', array['SELECT']), ('service_role', array['SELECT'])) as expected (api_role, privileges);
select function_privs_are('crm_private', 'is_restricted_channel', array['text', 'text'], api_role, privileges, api_role || ' has the expected access to the channel check')
from (values ('public', array[]::text[]), ('anon', array[]::text[]), ('authenticated', array['EXECUTE']), ('service_role', array['EXECUTE'])) as expected (api_role, privileges);

update public.sales set disabled = true where user_id = '00000000-0000-4000-8000-000000000009';

select is_empty(
  $$select pg_temp.read_as_member('select id from public.contact_restrictions')$$,
  'a disabled member reads no restrictions'
);

select throws_ok(
  $$select pg_temp.run_as('authenticated', $q$insert into public.contact_restrictions (contact_id, source, reason_code) values (-1, 'manual', 'legal')$q$)$$,
  '42501', 'new row violates row-level security policy for table "contact_restrictions"',
  'a disabled member cannot flag a contact'
);

select is_empty(
  $$select pg_temp.read_as_member('select contact_id from public.contact_outreach_eligibility')$$,
  'a disabled member reads no eligibility'
);

select throws_ok(
  $$select pg_temp.run_as('authenticated', $q$select crm_private.is_restricted_channel('phone', '555-010-0100')$q$)$$,
  '42501', 'CRM membership required', 'a disabled member cannot probe for restricted channels'
);

set local request.jwt.claim.sub = '';

select is(
  pg_temp.run_as('service_role', $$insert into public.contact_restrictions (contact_id, source, reason_code) values (-4, 'import', 'source_flag')$$),
  1::bigint, 'an import flags a provider'
);

select results_eq(
  'select source, reason_code, restricted_by from public.contact_restrictions where contact_id = -4',
  $$values ('import', 'source_flag', null::uuid)$$,
  'an import without a signed-in user records no actor'
);

select is(
  pg_temp.run_as('service_role', 'select 1 from public.contact_outreach_eligibility where contact_id = -11 and not is_eligible'),
  2::bigint, 'the service role reads denied channels without a signed-in user'
);

select * from finish();

rollback;

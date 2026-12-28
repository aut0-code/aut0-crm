begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(67);

insert into public.user_invitations (user_id)
values ('00000000-0000-4000-8000-000000000009');

insert into auth.users (id, email, is_sso_user) values
  ('00000000-0000-4000-8000-000000000008', 'bootstrap@example.invalid', false),
  ('00000000-0000-4000-8000-000000000009', 'teammate@example.invalid', false);

-- Added before signing in, so the contact gets no owner from another scope.
insert into public.fixture_runs (run_id) values ('channel-test');
insert into public.contacts (id, first_name, last_name, fixture_run_id)
values (-8, 'Test', 'Other Scope', 'channel-test');
insert into public.contact_channels (contact_id, kind, value) values (-8, 'email', 'scope@example.invalid');

set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000009';

create function pg_temp.run_as_member(p_statement text)
returns bigint
language plpgsql
as $$
declare
  v_count bigint;
begin
  set local role authenticated;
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

create function pg_temp.contactable()
returns setof text
language sql
as $$
  select pg_temp.read_as_member('select contact_id from public.contact_reachability where is_contactable');
$$;

create function pg_temp.reachable_by(p_contact_id bigint)
returns setof text
language sql
as $$
  select pg_temp.read_as_member(format(
    'select scope, company_id, kind, value from public.contact_reachable_channels where contact_id = %s',
    p_contact_id
  ));
$$;

create function pg_temp.reply_from(p_email text)
returns setof text
language sql
as $$
  select pg_temp.read_as_member(format(
    'select contact_id from public.email_reply_matches where email = %L', p_email
  ));
$$;

insert into public.companies (id, name, logo) values
  (-1, 'Test Practice', '{}'),
  (-2, 'Other Practice', '{}');
insert into public.contacts (id, first_name, last_name) values
  (-1, 'Test', 'Provider One'),
  (-2, 'Test', 'Provider Two'),
  (-3, 'Test', 'Unlinked');
insert into public.contact_company_memberships (contact_id, company_id, role) values
  (-1, -1, 'provider'),
  (-2, -1, 'provider');

select is_empty('select pg_temp.contactable()', 'providers without a channel are unreachable');

select is(
  pg_temp.run_as_member($$insert into public.contact_channels (company_id, kind, value) values (-1, 'phone', '555-010-0001')$$),
  1::bigint, 'a member adds a practice number'
);

select set_eq(
  'select pg_temp.contactable()', array['(-1)', '(-2)'],
  'one practice number makes both linked providers contactable and nobody else'
);

select set_eq(
  'select pg_temp.reachable_by(-1)', array['(shared,-1,phone,555-010-0001)'],
  'a provider reached through the practice sees the number attributed to the practice'
);

select is(
  pg_temp.run_as_member($$insert into public.contact_channels (contact_id, kind, value) values (-1, 'email', 'one@example.invalid')$$),
  1::bigint, 'a member adds a direct channel'
);

select set_eq(
  'select pg_temp.reachable_by(-1)',
  array['(shared,-1,phone,555-010-0001)', '(direct,,email,one@example.invalid)'],
  'a direct channel stays separate from the shared one'
);

select set_eq(
  'select pg_temp.reachable_by(-2)', array['(shared,-1,phone,555-010-0001)'],
  'a direct channel is not attributed to a colleague at the same practice'
);

select is(
  pg_temp.run_as_member($$update public.contact_channels set retired_at = now() where company_id = -1$$),
  1::bigint, 'a member retires the practice number'
);

select set_eq(
  'select pg_temp.contactable()', array['(-1)'],
  'losing the practice number leaves only the provider with a direct channel contactable'
);

select is(
  pg_temp.run_as_member($$update public.contact_channels set retired_at = now() where contact_id = -1$$),
  1::bigint, 'a member retires the direct channel'
);

select is_empty('select pg_temp.contactable()', 'removing the final usable channel makes a provider unreachable');

select set_eq(
  $$select pg_temp.read_as_member('select contact_id, company_id, kind, value from public.contact_channels where retired_at is not null')$$,
  array['(,-1,phone,555-010-0001)', '(-1,,email,one@example.invalid)'],
  'retired channels stay on record'
);

select throws_ok(
  $$select pg_temp.run_as_member('delete from public.contact_channels')$$,
  '42501', null, 'a member cannot delete channel history'
);

select is(
  pg_temp.run_as_member($$update public.contact_channels set retired_at = null$$),
  0::bigint, 'a retired channel cannot be rewritten'
);

select is(
  pg_temp.run_as_member($$insert into public.contact_channels (company_id, kind, value) values (-1, 'phone', '555-010-0001')$$),
  1::bigint, 'a returning number is a new entry'
);

select set_eq(
  'select pg_temp.contactable()', array['(-1)', '(-2)'],
  'a returning practice number makes both providers contactable again'
);

insert into public.contact_channels (contact_id, company_id, kind, value) values
  (null, -1, 'email', 'office@example.invalid'),
  (-2, null, 'email', 'two@example.invalid'),
  (-3, null, 'email', 'Pair@example.invalid'),
  (-2, null, 'email', 'pair@example.invalid');

select results_eq(
  $$select pg_temp.reply_from('two@example.invalid')$$, array['(-2)'],
  'a reply from an address only one contact holds matches that contact'
);

select results_eq(
  $$select pg_temp.reply_from('office@example.invalid')$$, array['()'],
  'a reply from a practice address matches no contact'
);

select results_eq(
  $$select pg_temp.reply_from('pair@example.invalid')$$, array['()'],
  'a reply from an address two contacts hold matches no contact, whatever its case'
);

insert into public.contact_channels (contact_id, kind, value) values (-1, 'email', 'office@example.invalid');

select results_eq(
  $$select pg_temp.reply_from('office@example.invalid')$$, array['()'],
  'recording a practice address on one provider does not make it theirs'
);

update public.contact_channels set retired_at = now()
where company_id = -1 and value = 'office@example.invalid';

select results_eq(
  $$select pg_temp.reply_from('office@example.invalid')$$, array['()'],
  'retiring a practice address does not hand its replies to one provider'
);

select results_eq(
  $$select pg_temp.reply_from('one@example.invalid')$$, array['()'],
  'a reply from a retired direct address matches no contact'
);

insert into public.companies (id, name, logo, phone_number) values (-3, 'Existing Practice', '{}', '(555) 010-0003');
insert into public.contacts (id, first_name, last_name, company_id, email_jsonb, phone_jsonb) values
  (-4, 'Test', 'Existing', -3,
    '[{"email": "Four@example.invalid", "type": "Work"}, {"email": "", "type": "Work"}]',
    '[{"number": "555 010 0004", "type": "Work"}, {"number": "none", "type": "Work"}]'),
  (-5, 'Test', 'Colleague', -3, null, null);

select set_eq(
  'select pg_temp.reachable_by(-4)',
  array[
    '(shared,-3,phone,"(555) 010-0003")',
    '(direct,,email,four@example.invalid)',
    '(direct,,phone,"555 010 0004")'
  ],
  'details already on contact and company records count, without blank or unusable entries'
);

select set_eq(
  'select pg_temp.reachable_by(-5)', array['(shared,-3,phone,"(555) 010-0003")'],
  'the company on a contact record links it to that practice'
);

insert into public.contact_channels (company_id, kind, value, retired_at)
values (-3, 'phone', '+1 555-010-0003', now());

select is_empty(
  'select pg_temp.reachable_by(-5)',
  'a retired entry overrides the same number on the company record'
);

insert into public.contacts (id, first_name, last_name) values (-6, 'Test', 'Loser'), (-7, 'Test', 'Winner');
insert into public.contact_channels (contact_id, kind, value, retired_at) values
  (-6, 'email', 'loser@example.invalid', null),
  (-6, 'email', 'both@example.invalid', null),
  (-6, 'phone', '555-010-0006', now()),
  (-7, 'email', 'both@example.invalid', null);

select is(
  pg_temp.run_as_member('select public.merge_contacts(-6, -7)'), 1::bigint, 'a member merges two contacts'
);

select bag_eq(
  $$select contact_id, value, retired_at is null from public.contact_channels
    where contact_id in (-6, -7)$$,
  $$values
    (-7::bigint, 'loser@example.invalid', true),
    (-7, 'both@example.invalid', true),
    (-7, '555-010-0006', false)$$,
  'a merge keeps current and retired channels of both contacts once each'
);

create function pg_temp.history_of(p_owner text, p_id bigint)
returns setof text
language sql
as $$
  select pg_temp.read_as_member(format(
    'select value, retired_at is not null from public.contact_channel_entries where %I = %s', p_owner, p_id
  ));
$$;

insert into public.companies (id, name, logo, phone_number) values (-10, 'Front Desk Practice', '{}', '555-010-0010');
insert into public.contacts (id, first_name, last_name, company_id, email_jsonb, phone_jsonb) values
  (-10, 'Test', 'Shared One', null, '[{"email": "desk@example.invalid"}]', null),
  (-11, 'Test', 'Shared Two', null, '[{"email": "desk@example.invalid"}]', '[{"number": "555-010-0011"}]'),
  (-12, 'Test', 'Front Desk', -10, null, null);
insert into public.contact_channels (contact_id, kind, value) values (-11, 'phone', '+1 555 010 0011');

select is(
  pg_temp.run_as_member($$update public.contacts set email_jsonb = '[]', phone_jsonb = null where id = -11$$),
  1::bigint, 'a member clears the details on a contact record'
);

select bag_eq(
  $$select pg_temp.history_of('contact_id', -11)$$,
  array['(desk@example.invalid,t)', '("+1 555 010 0011",t)'],
  'details cleared from a contact record stay on record as retired, once each'
);

select results_eq(
  $$select pg_temp.reply_from('desk@example.invalid')$$, array['()'],
  'clearing a shared address from one contact does not hand its replies to the other'
);

select is(
  pg_temp.run_as_member('update public.companies set phone_number = null where id = -10'),
  1::bigint, 'a member clears the number on a company record'
);

select bag_eq(
  $$select pg_temp.history_of('company_id', -10)$$, array['(555-010-0010,t)'],
  'a number cleared from a company record stays on record as retired'
);

select is_empty(
  $$select id from pg_temp.contactable() as id where id in ('(-11)', '(-12)')$$,
  'clearing the final channel on a record makes its providers unreachable'
);

select is(
  pg_temp.run_as_member($$update public.companies set phone_number = '(555) 010-0010' where id = -10$$),
  1::bigint, 'a member restores the number on a company record'
);

select set_eq(
  'select pg_temp.reachable_by(-12)', array['(shared,-10,phone,"(555) 010-0010")'],
  'a number restored to a company record counts again'
);

select is(
  pg_temp.run_as_member($$update public.companies set phone_number = '555.010.0010' where id = -10$$),
  1::bigint, 'a member reformats the number on a company record'
);

select bag_eq(
  $$select pg_temp.history_of('company_id', -10)$$, array['(555-010-0010,t)', '(555.010.0010,f)'],
  'reformatting a number does not retire it'
);

insert into public.companies (id, name, logo, phone_number) values
  (-20, 'Membership Practice', '{}', '555-010-0020'),
  (-21, 'Record Practice', '{}', '555-010-0021'),
  (-22, 'Quiet Practice', '{}', null);
insert into public.contacts (id, first_name, last_name, company_id, email_jsonb) values
  (-20, 'Test', 'Listed Winner', null, '[{"email": "listed@example.invalid"}]'),
  (-21, 'Test', 'Retired Loser', null, null),
  (-22, 'Test', 'Retired Winner', null, null),
  (-23, 'Test', 'Listed Loser', null, '[{"email": "revived@example.invalid"}]'),
  (-24, 'Test', 'Both Retired Winner', null, null),
  (-25, 'Test', 'Both Retired Loser', null, '[{"email": "gone@example.invalid"}]'),
  (-26, 'Test', 'Empty Winner', null, null),
  (-27, 'Test', 'Member Loser', null, null),
  (-28, 'Test', 'Company Winner', -22, null),
  (-29, 'Test', 'Company Loser', -21, null);
insert into public.contact_channels (contact_id, kind, value, retired_at) values
  (-21, 'email', 'listed@example.invalid', now()),
  (-22, 'email', 'revived@example.invalid', now()),
  (-24, 'email', 'gone@example.invalid', now()),
  (-25, 'email', 'gone@example.invalid', now());
insert into public.contact_company_memberships (contact_id, company_id, role) values (-27, -20, 'provider');

select is(
  pg_temp.run_as_member(format('select public.merge_contacts(%s, %s)', loser, winner)),
  1::bigint, 'a member merges ' || loser || ' into ' || winner
)
from (values (-21, -20), (-23, -22), (-25, -24), (-27, -26), (-29, -28)) as merges(loser, winner);

select set_eq(
  'select pg_temp.reachable_by(-20)', array['(direct,,email,listed@example.invalid)'],
  'a retired channel of the loser does not hide the same address on the winner'
);

select bag_eq(
  $$select pg_temp.history_of('contact_id', -20)$$,
  array['(listed@example.invalid,f)', '(listed@example.invalid,t)'],
  'a merge keeps the current and the retired entry apart'
);

select set_eq(
  'select pg_temp.reachable_by(-22)', array['(direct,,email,revived@example.invalid)'],
  'a retired channel of the winner does not hide the same address from the loser'
);

select is_empty(
  'select pg_temp.reachable_by(-24)',
  'a merge does not bring back an address both contacts retired'
);

select set_eq(
  'select pg_temp.reachable_by(-26)', array['(shared,-20,phone,555-010-0020)'],
  'a merge keeps the practice that supplied the only channel of the loser'
);

select set_eq(
  'select pg_temp.reachable_by(-28)', array['(shared,-21,phone,555-010-0021)'],
  'a merge keeps the practice on the loser record when the winner has another company'
);

select is(
  pg_temp.run_as_member($$update public.contacts set email_jsonb = '[]' where id = -20$$),
  1::bigint, 'a member clears the address after a merge'
);

select is_empty(
  'select pg_temp.reachable_by(-20)',
  'clearing the address after a merge makes the winner unreachable'
);

select throws_ok(
  format('insert into public.contact_channels (contact_id, company_id, kind, value) values (%s)', row_values),
  code, null, 'reject ' || reason
)
from (values
  ('null, null, ''phone'', ''555-010-0009''', '23514', 'a channel without an owner'),
  ('-1, -1, ''phone'', ''555-010-0009''', '23514', 'a channel with two owners'),
  ('-1, null, ''fax'', ''555-010-0009''', '23514', 'an unknown kind'),
  ('-1, null, ''email'', ''not an address''', '23514', 'a malformed email'),
  ('-1, null, ''phone'', ''none''', '23514', 'a phone without a number'),
  ('null, -1, ''phone'', ''+1 (555) 010-0001''', '23505', 'a current number the practice already has')
) as invalid(row_values, code, reason);

select ok(
  not has_table_privilege('anon', name, 'select, insert, update, delete, truncate, references, trigger'),
  'anonymous users have no privileges on ' || name
)
from (values
  ('public.contact_channels'),
  ('public.contact_channel_entries'),
  ('public.contact_reachable_channels'),
  ('public.contact_reachability'),
  ('public.email_reply_matches')
) as relations(name);

select ok(
  not has_table_privilege(role_name, 'public.contact_channels', 'update, delete, truncate, references, trigger'),
  'no table-wide update, delete or administrative grants for ' || role_name
)
from (values ('authenticated'), ('service_role')) as roles(role_name);

select is_empty(
  $$select pg_temp.read_as_member('select id from public.contact_channels where contact_id = -8')$$,
  'a member sees no channels of a contact outside their fixture scope'
);

update public.sales set disabled = true where user_id = auth.uid();

select is_empty(
  $$select pg_temp.read_as_member('select id from public.contact_channels')$$,
  'a disabled member sees no channels'
);

select throws_ok(
  $$select pg_temp.run_as_member('insert into public.contact_channels (contact_id, kind, value) values (-3, ''phone'', ''555-010-0009'')')$$,
  '42501', null, 'a disabled member cannot add a channel'
);

select is(
  pg_temp.run_as_member('update public.contact_channels set retired_at = now()'),
  0::bigint, 'a disabled member cannot retire a channel'
);

select * from finish();
rollback;

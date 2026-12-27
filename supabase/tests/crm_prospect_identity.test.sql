begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(28);

insert into public.user_invitations (user_id)
values ('00000000-0000-4000-8000-000000000009');

insert into auth.users (id, email, is_sso_user) values
  ('00000000-0000-4000-8000-000000000008', 'bootstrap@example.invalid', false),
  ('00000000-0000-4000-8000-000000000009', 'teammate@example.invalid', false);

set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000009';
set local role authenticated;

create temporary table leads as
select 'provider' as lead, public.find_or_create_lead('workbook', 'P-1', 'Test', 'Provider') as id
union all
select 'manager', public.find_or_create_lead('workbook', 'P-2', 'Test', 'Manager')
union all
select 'no_npi', public.find_or_create_lead('workbook', 'P-3', 'Test', 'Unknown');
grant select on leads to public;

create temporary table new_leads as
select c.first_name, c.last_name, c.email_jsonb, c.phone_jsonb, c.company_id, s.source, s.source_id
from public.contacts c
join public.contact_sources s on s.contact_id = c.id;

create temporary table new_lead_defaults as
select tags, first_seen, last_seen from public.contacts_summary;

insert into public.companies (id, name, logo) values (-1, 'Test Practice', '{}');
insert into public.contact_company_memberships (contact_id, company_id, role)
select id, -1, case lead when 'provider' then 'provider' else 'rcm' end
from leads where lead in ('provider', 'manager');
insert into public.contact_identifiers (contact_id, type, value)
select id, 'npi', '1000000001' from leads where lead = 'provider'
union all
select id, 'research_profile', 'R-1' from leads where lead = 'provider';

create temporary table enriched as
select s.source_id, s.contact_id, m.role, i.type, i.value
from public.contact_sources s
left join public.contact_company_memberships m on m.contact_id = s.contact_id
left join public.contact_identifiers i on i.contact_id = s.contact_id;

create temporary table conflicts_before as select * from public.contact_identifier_conflicts;

create temporary table replay as
select public.find_or_create_lead('workbook', 'P-1', 'Renamed', 'Lead') as id;
create temporary table other_system as
select public.find_or_create_lead('directory', 'P-1', 'Test', 'Other') as id;

create temporary table contacts_after_replay as
select id, first_name, last_name from public.contacts;

reset role;

select bag_eq(
  'table new_leads',
  $$values
    ('Test', 'Provider', null::jsonb, null::jsonb, null::bigint, 'workbook', 'P-1'),
    ('Test', 'Manager', null, null, null, 'workbook', 'P-2'),
    ('Test', 'Unknown', null, null, null, 'workbook', 'P-3')$$,
  'a lead needs only a source identity and a name'
);

select results_eq(
  'select distinct tags, first_seen, last_seen from new_lead_defaults',
  $$values ('{}'::bigint[], now(), now())$$,
  'a new lead has the tags and seen dates the Contacts pages expect'
);

select bag_eq(
  'table enriched',
  $$select expected.source_id, leads.id, expected.role, expected.type, expected.value
    from leads join (values
      ('provider', 'P-1', 'provider', 'npi', '1000000001'),
      ('provider', 'P-1', 'provider', 'research_profile', 'R-1'),
      ('manager', 'P-2', 'rcm', null, null),
      ('no_npi', 'P-3', null, null, null)
    ) as expected(lead, source_id, role, type, value) using (lead)$$,
  'roles, NPI and research identifiers attach to the original contact ID and a missing NPI stays unknown'
);

select is_empty('table conflicts_before', 'missing NPIs do not conflict with each other');

select results_eq(
  'table replay',
  $$select id from leads where lead = 'provider'$$,
  'a repeated source ID resolves to the original contact'
);

select bag_eq(
  'table contacts_after_replay',
  $$select leads.id, 'Test' as first_name, expected.last_name
    from leads join (values
      ('provider', 'Provider'), ('manager', 'Manager'), ('no_npi', 'Unknown')
    ) as expected(lead, last_name) using (lead)
    union all
    select id, 'Test', 'Other' from other_system$$,
  'a replay adds no contact and keeps the saved name, while the same ID in another source is a separate lead'
);

select throws_ok(
  $$insert into public.contact_sources (source, source_id, contact_id)
    select 'workbook', 'P-1', id from leads where lead = 'no_npi'$$,
  '23505', null, 'a source ID cannot point at a second contact'
);

set local role authenticated;
insert into public.contact_identifiers (contact_id, type, value)
select id, 'npi', '1000000001' from leads where lead = 'no_npi'
union all
select id, 'npi', '1000000002' from leads where lead = 'provider'
union all
select id, 'research_profile', 'R-1' from leads where lead = 'manager';
create temporary table conflicts_after as select * from public.contact_identifier_conflicts;
create temporary table contacts_after_conflict as select id, first_name, last_name from public.contacts;
reset role;

select bag_eq(
  'table conflicts_after',
  $$select 'shared_value' as reason, 'npi' as type,
      array['1000000001'] as identifier_values, array_agg(id order by id) as contact_ids
    from leads where lead in ('provider', 'no_npi')
    union all
    select 'shared_value', 'research_profile', array['R-1'], array_agg(id order by id)
    from leads where lead in ('provider', 'manager')
    union all
    select 'multiple_npis', 'npi', array['1000000001', '1000000002'], array[id]
    from leads where lead = 'provider'$$,
  'shared identifiers and a second NPI surface for review'
);

select bag_eq(
  'table contacts_after_conflict',
  'table contacts_after_replay',
  'conflicting identifiers leave every contact separate'
);

set local role authenticated;
create temporary table merge_pair as
select
  public.find_or_create_lead('workbook', 'M-1', 'Test', 'Loser') as loser_id,
  public.find_or_create_lead('workbook', 'M-2', 'Test', 'Winner') as winner_id;
insert into public.contact_identifiers (contact_id, type, value)
select loser_id, 'npi', '1000000004' from merge_pair
union all
select loser_id, 'research_profile', 'R-4' from merge_pair
union all
select winner_id, 'research_profile', 'R-4' from merge_pair;
create temporary table merge_result as
select public.merge_contacts(loser_id, winner_id) as id from merge_pair;
create temporary table merge_replay as
select source_id, public.find_or_create_lead('workbook', source_id, 'Test', 'Replay') as id
from (values ('M-1'), ('M-2')) as replayed(source_id);
reset role;

select bag_eq(
  'table merge_replay',
  $$select source_id, winner_id from merge_pair, (values ('M-1'), ('M-2')) as expected(source_id)$$,
  'after a merge, both source IDs resolve to the surviving contact'
);

select bag_eq(
  $$select i.contact_id, i.type, i.value
    from public.contact_identifiers i join merge_pair on i.contact_id in (loser_id, winner_id)$$,
  $$select winner_id, type, value
    from merge_pair, (values ('npi', '1000000004'), ('research_profile', 'R-4')) as expected(type, value)$$,
  'a merge keeps the identifiers of both contacts once each'
);

select throws_ok(
  format('insert into public.contact_identifiers values (%s, %L, %L)', id, type, value),
  '23514', null, 'reject ' || reason
)
from leads, (values
  ('npi', '', 'a blank NPI'),
  ('npi', '12345', 'a short NPI'),
  ('NPI', '1000000003', 'an identifier type that differs only by case'),
  ('research_profile', 'R-2 ', 'an identifier with surrounding whitespace')
) as invalid(type, value, reason)
where lead = 'provider';

select throws_ok(
  $$select public.find_or_create_lead('workbook', ' ', 'Test', 'Blank')$$,
  '23514', null, 'reject a blank source ID'
);

select is_empty(
  $$select from public.contacts where last_name = 'Blank'$$,
  'a rejected source ID leaves no contact behind'
);

select ok(
  not has_table_privilege('anon', name, 'select, insert, update, delete, truncate, references, trigger'),
  'anonymous users have no privileges on ' || name
)
from (values
  ('public.contact_sources'),
  ('public.contact_identifiers'),
  ('public.contact_identifier_conflicts')
) as relations(name);

select ok(
  not has_function_privilege('anon', 'public.find_or_create_lead(text, text, text, text)', 'execute'),
  'anonymous users cannot create leads'
);

select ok(
  not has_table_privilege('authenticated', name, 'update, truncate, references, trigger'),
  'no table-wide update or administrative grants for teammates on ' || name
)
from (values ('public.contact_sources'), ('public.contact_identifiers')) as tables(name);

update public.sales set disabled = true where user_id = auth.uid();
set local role authenticated;
create temporary table visible_identity as
select contact_id from public.contact_sources
union all
select contact_id from public.contact_identifiers
union all
select unnest(contact_ids) from public.contact_identifier_conflicts;
reset role;

select is_empty('table visible_identity', 'disabled member sees no sources, identifiers or conflicts');

select throws_ok(
  format('set local role authenticated; %s; reset role', statement),
  '42501', null, 'disabled member cannot ' || action
)
from (values
  ($$select public.find_or_create_lead('workbook', 'P-9', 'Test', 'Denied')$$, 'create a lead'),
  ($$select public.find_or_create_lead('workbook', 'P-1', 'Test', 'Denied')$$, 'resolve an existing source ID'),
  ($$insert into public.contact_sources select 'workbook', 'P-9', id from leads limit 1$$, 'add a source ID'),
  ($$insert into public.contact_identifiers select id, 'research_profile', 'R-9' from leads limit 1$$, 'add an identifier')
) as denied(statement, action);

select * from finish();
rollback;

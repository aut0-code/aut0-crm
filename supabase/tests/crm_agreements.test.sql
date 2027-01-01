begin;

create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
set local search_path = public, extensions;

select plan(89);

create function pg_temp.event(p_overrides jsonb default '{}')
returns jsonb
language sql
as $$
  select jsonb_build_object(
    'source', 'manual', 'source_event_id', 'event-1', 'channel', 'call', 'direction', 'inbound',
    'occurred_at', '2026-01-02T10:00:00Z', 'summary', 'Asked for an agreement'
  ) || p_overrides;
$$;

create function pg_temp.run_as(p_role text, p_uid uuid, p_sql text)
returns jsonb
language plpgsql
as $$
declare
  v_result jsonb;
  v_hint text;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_uid, 'role', p_role)::text, true);
  execute format('set local role %I', p_role);
  execute p_sql into v_result;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return v_result;
exception when others then
  get stacked diagnostics v_hint = pg_exception_hint;
  return jsonb_build_object('error', sqlstate, 'hint', v_hint);
end;
$$;

create function pg_temp.as_member(p_sql text)
returns jsonb
language sql
as $$
  select pg_temp.run_as('authenticated', '00000000-0000-4000-8000-000000000191', p_sql);
$$;

create function pg_temp.interest_sql(p_overrides jsonb)
returns text
language sql
as $$
  select format('select to_jsonb(logged) from public.log_crm_interest(%L) as logged', pg_temp.event(p_overrides));
$$;

create function pg_temp.log_interest(p_overrides jsonb)
returns jsonb
language sql
as $$
  select pg_temp.as_member(pg_temp.interest_sql(p_overrides));
$$;

create function pg_temp.link_sql(p_request_key text, p_deal_id bigint, p_contact_id bigint, p_from_deal_id bigint default null)
returns text
language sql
as $$
  select format(
    'select to_jsonb(linked) from public.link_deal_participant(%L, %L, %L, %L) as linked',
    p_request_key, p_deal_id, p_contact_id, p_from_deal_id
  );
$$;

create function pg_temp.split_sql(p_request_key text, p_deal_id bigint, p_contact_id bigint)
returns text
language sql
as $$
  select format('select to_jsonb(split) from public.split_deal_participant(%L, %L, %L) as split', p_request_key, p_deal_id, p_contact_id);
$$;

insert into public.fixture_runs (run_id) values ('agreement-test');
insert into auth.users (id, email, is_sso_user) values
  ('00000000-0000-4000-8000-000000000190', 'bootstrap@example.invalid', true),
  ('00000000-0000-4000-8000-000000000191', 'member@example.invalid', true),
  ('00000000-0000-4000-8000-000000000192', 'fixture@example.invalid', true),
  ('00000000-0000-4000-8000-000000000193', 'disabled@example.invalid', true),
  ('00000000-0000-4000-8000-000000000194', 'owner@example.invalid', true);
update public.sales set fixture_run_id = 'agreement-test' where user_id = '00000000-0000-4000-8000-000000000192';
update public.sales set disabled = true where user_id = '00000000-0000-4000-8000-000000000193';

insert into public.companies (id, name, logo, fixture_run_id) values
  (-1, 'Test Surgical Group', '{}', null),
  (-2, 'Test Second Group', '{}', null),
  (-9, 'Test Fixture Group', '{}', 'agreement-test');
insert into public.contacts (id, first_name, last_name, company_id, sales_id, fixture_run_id)
select id, 'Test', format('Doctor %s', -id), company_id, sales_id, run_id
from (values
  (-1, -1, null::bigint, null),
  (-2, -1, null, null),
  (-3, -1, null, null),
  (-4, -2, null, null),
  (-5, -2, (select id from public.sales where user_id = '00000000-0000-4000-8000-000000000194'), null),
  (-6, -2, null, null),
  (-7, null, null, null),
  (-9, -9, null, 'agreement-test'),
  (-10, -9, null, 'agreement-test')
) as doctor(id, company_id, sales_id, run_id);

create temporary table named_deals (label text primary key, id bigint);
create function pg_temp.deal(p_label text)
returns bigint
language sql
as $$
  select id from named_deals where label = p_label;
$$;

create view pg_temp.evidence as
select to_jsonb(event) - 'deal_id' as event from public.crm_activity_events as event;

create function pg_temp.company_deals(p_company_id bigint)
returns jsonb
language sql
as $$
  select pg_temp.as_member(format(
    $sql$
      select jsonb_object_agg(deal.id, jsonb_build_object(
        'participants', (select jsonb_agg(contact_id order by contact_id desc) from unnest(deal.contact_ids) as contact_id),
        'evidence', (select jsonb_agg(event.source_event_id order by event.source_event_id collate "C") from public.crm_activity_events as event where event.deal_id = deal.id)
      ))
      from public.deals as deal where deal.company_id = %s
    $sql$, p_company_id
  ));
$$;

insert into named_deals
select 'group', (pg_temp.log_interest('{"source_event_id": "group-1", "contact_id": -1, "interest": "expressed"}') ->> 'deal_id')::bigint;
select is(
  pg_temp.as_member(pg_temp.link_sql('link-1', pg_temp.deal('group'), -2)),
  jsonb_build_object('deal_id', pg_temp.deal('group'), 'replayed', false),
  'a second doctor is linked to the group agreement'
);
select is(
  pg_temp.log_interest('{"source_event_id": "group-2", "contact_id": -2, "interest": "meeting_accepted"}') -> 'deal_id',
  to_jsonb(pg_temp.deal('group')), 'interest from the second doctor is evidence for that agreement'
);
select is(
  pg_temp.company_deals(-1),
  jsonb_build_object(pg_temp.deal('group'), '{"participants": [-1, -2], "evidence": ["group-1", "group-2"]}'::jsonb),
  'a member reads one deal with both participants'
);

insert into named_deals
select 'independent', (pg_temp.log_interest('{"source_event_id": "alone-1", "contact_id": -3, "interest": "expressed"}') ->> 'deal_id')::bigint;
select is(
  pg_temp.company_deals(-1),
  jsonb_build_object(
    pg_temp.deal('group'), '{"participants": [-1, -2], "evidence": ["group-1", "group-2"]}'::jsonb,
    pg_temp.deal('independent'), '{"participants": [-3], "evidence": ["alone-1"]}'::jsonb
  ),
  'an independent decision at the same group is a second deal'
);

create temporary table deals_before_retry as select * from public.deals;
select is(
  pg_temp.as_member(pg_temp.link_sql('link-1', pg_temp.deal('group'), -2)),
  jsonb_build_object('deal_id', pg_temp.deal('group'), 'replayed', true),
  'a retried link is reported as a replay'
);
select is(
  pg_temp.as_member(pg_temp.link_sql('link-again', pg_temp.deal('group'), -2)) -> 'replayed',
  'true', 'a new request to link a doctor who is already there has nothing to do'
);
select set_eq('select * from public.deals', 'select * from deals_before_retry', 'retried and repeated links change no deal');

select is(
  pg_temp.as_member(pg_temp.link_sql('move-1', pg_temp.deal('independent'), -2, pg_temp.deal('group'))) -> 'replayed',
  'false', 'the second doctor moves to the independent deal'
);
create temporary table deals_after_move as select * from public.deals;
select is(
  pg_temp.as_member(pg_temp.link_sql(request_key, pg_temp.deal('group'), -2)),
  jsonb_build_object('deal_id', pg_temp.deal('group'), 'replayed', true),
  format('after the doctor moved, a late retry is a replay: %s', request_key)
)
from unnest(array['link-1', 'link-again']) as request_key;
select set_eq('select * from public.deals', 'select * from deals_after_move', 'late retries of a link do not undo the move');
select is(
  pg_temp.as_member(pg_temp.link_sql('move-2', pg_temp.deal('group'), -2, pg_temp.deal('independent'))) -> 'replayed',
  'false', 'the second doctor moves back to the group agreement'
);
select is(
  pg_temp.as_member(pg_temp.link_sql('move-1', pg_temp.deal('independent'), -2, pg_temp.deal('group'))),
  jsonb_build_object('deal_id', pg_temp.deal('independent'), 'replayed', true),
  'a late retry of the first move is a replay although both deals are still open'
);
select is(
  pg_temp.company_deals(-1),
  jsonb_build_object(
    pg_temp.deal('group'), '{"participants": [-1, -2], "evidence": ["group-1", "group-2"]}'::jsonb,
    pg_temp.deal('independent'), '{"participants": [-3], "evidence": ["alone-1"]}'::jsonb
  ),
  'the late retry leaves the doctor and their evidence where the later move put them'
);
select is(
  pg_temp.as_member(pg_temp.link_sql(request_key, pg_temp.deal('independent'), -2, from_deal_id)) ->> 'hint', hint, label
)
from (values
  ('move-1', null::bigint, 'crm_request_key_conflict', 'a reused key with another deal to move from is refused'),
  (null, pg_temp.deal('group'), '', 'a move without a request key is refused')
) as refused(request_key, from_deal_id, hint, label);
select is(
  pg_temp.as_member(pg_temp.link_sql('move-3', pg_temp.deal('independent'), -2, pg_temp.deal('group'))) -> 'replayed',
  'false', 'the same move under a new key is a new decision'
);
select is(
  pg_temp.company_deals(-1),
  jsonb_build_object(
    pg_temp.deal('group'), '{"participants": [-1], "evidence": ["group-1"]}'::jsonb,
    pg_temp.deal('independent'), '{"participants": [-2, -3], "evidence": ["alone-1", "group-2"]}'::jsonb
  ),
  'the new decision moves the doctor and their evidence again'
);

insert into named_deals
select label, (pg_temp.log_interest(event) ->> 'deal_id')::bigint
from (values
  ('kept', '{"source_event_id": "kept-1", "contact_id": -4, "interest": "expressed"}'::jsonb),
  ('duplicate', '{"source_event_id": "duplicate-1", "contact_id": -5, "interest": "expressed"}')
) as opened(label, event);
create temporary table practice_interest as
select event, pg_temp.log_interest(event) as logged
from jsonb_build_object(
  'source_event_id', 'duplicate-2', 'company_id', -2, 'deal_id', pg_temp.deal('duplicate'), 'interest', 'expressed'
) as event;
select is(
  logged - 'event_id', jsonb_build_object('deal_id', pg_temp.deal('duplicate'), 'replayed', false),
  'the practice adds evidence that names no person'
) from practice_interest;
select is(
  pg_temp.log_interest(event), logged || '{"replayed": true}', 'that evidence repeated is a replay'
) from practice_interest;
update public.deals set amount = 500, description = 'Kept terms' where id = pg_temp.deal('kept');
update public.deals set amount = 900, description = 'Duplicate terms', categories = '{annual}', expected_closing_date = '2026-06-01',
  onboarded_on = '2026-01-01', first_used_on = '2026-01-02'
where id = pg_temp.deal('duplicate');
insert into public.deal_notes (id, deal_id, text) values (-1, pg_temp.deal('duplicate'), 'Synthetic note');
insert into public.tasks (id, contact_id, deal_id, text, due_date, sales_id)
select -1, -5, pg_temp.deal('duplicate'), 'Synthetic follow-up', '2026-02-01', id
from public.sales where user_id = '00000000-0000-4000-8000-000000000194';

create temporary table evidence_before as select * from pg_temp.evidence;
create temporary table report_before as select * from crm_private.report_totals(null);

select is(
  pg_temp.as_member(pg_temp.link_sql('merge-1', pg_temp.deal('kept'), -5)) ->> 'hint',
  'crm_deal_move_required',
  'linking a doctor who has an open deal at the practice must name it'
);
select is(
  pg_temp.as_member(pg_temp.link_sql('merge-1', pg_temp.deal('kept'), -5, pg_temp.deal('duplicate'))),
  jsonb_build_object('deal_id', pg_temp.deal('kept'), 'replayed', false),
  'naming the deal moves the doctor'
);
select is(
  pg_temp.company_deals(-2),
  jsonb_build_object(pg_temp.deal('kept'), '{"participants": [-4, -5], "evidence": ["duplicate-1", "duplicate-2", "kept-1"]}'::jsonb),
  'the two deals become one with all the evidence'
);
select results_eq(
  $$select nb_deals from public.companies_summary where id = -2$$, array[1::bigint], 'the practice counts one deal'
);
select results_eq(
  $$select after.deal_count - before.deal_count, after.deal_amount - before.deal_amount from crm_private.report_totals(null) after, report_before before$$,
  $$values (-1::bigint, -900::bigint)$$, 'the sales report no longer counts the duplicate'
);
select results_eq(
  $$select deal.amount, deal.description, deal.categories, deal.expected_closing_date, note.id, task.id
    from public.deals deal
    left join public.deal_notes note on note.deal_id = deal.id
    left join public.tasks task on task.deal_id = deal.id
    where deal.id = pg_temp.deal('kept')$$,
  $$values (500::numeric, E'Kept terms\n\nDuplicate terms', '{annual}'::text[], '2026-06-01'::date, -1::bigint, -1::bigint)$$,
  'the remaining deal keeps its own terms, fills its blanks and takes the note and follow-up'
);
select results_eq(
  $$select onboarded_on, first_used_on from public.deals where id = pg_temp.deal('kept')$$,
  $$values ('2026-01-01'::date, '2026-01-02'::date)$$,
  'the remaining deal takes the onboarding and first-use dates of the merged one'
);
select is(
  pg_temp.as_member(pg_temp.link_sql('merge-1', pg_temp.deal('kept'), -5, pg_temp.deal('duplicate'))),
  jsonb_build_object('deal_id', pg_temp.deal('kept'), 'replayed', true),
  'a retried move is a replay although the duplicate is gone'
);
select is(
  pg_temp.run_as(role_name, uid, pg_temp.interest_sql(event)),
  jsonb_build_object('event_id', logged -> 'event_id', 'deal_id', pg_temp.deal('kept'), 'replayed', true),
  format('evidence that names the merged deal is still a replay for %s', caller)
)
from practice_interest, (values
  ('a member', 'authenticated', '00000000-0000-4000-8000-000000000191'::uuid),
  ('a service', 'service_role', null)
) as retry(caller, role_name, uid);
select is(
  pg_temp.as_member(format('select to_jsonb(logged) from public.log_crm_activity(%L) as logged', pg_temp.event(event - 'interest'))),
  jsonb_build_object('event_id', logged -> 'event_id', 'replayed', true),
  'the same evidence repeated as plain activity is a replay too'
) from practice_interest;
select is(
  pg_temp.run_as('authenticated', uid, pg_temp.interest_sql(event || overrides)) - 'hint',
  jsonb_build_object('error', error), format('naming the merged deal is refused for %s', label)
)
from practice_interest, (values
  ('a repeat with another direction', '00000000-0000-4000-8000-000000000191'::uuid, '{"direction": "outbound"}'::jsonb, '23505'),
  ('a new event', '00000000-0000-4000-8000-000000000191', '{"source_event_id": "new-1"}', '23503'),
  ('a member of a fixture run that never logged it', '00000000-0000-4000-8000-000000000192', '{"company_id": -9}', '23503')
) as refused(label, uid, overrides, error);

insert into named_deals
select 'split', (pg_temp.as_member(pg_temp.split_sql('split-1', pg_temp.deal('kept'), -5)) ->> 'deal_id')::bigint;
select is(
  pg_temp.company_deals(-2),
  jsonb_build_object(
    pg_temp.deal('kept'), '{"participants": [-4], "evidence": ["duplicate-2", "kept-1"]}'::jsonb,
    pg_temp.deal('split'), '{"participants": [-5], "evidence": ["duplicate-1"]}'::jsonb
  ),
  'a split opens a second deal and moves only that doctor''s evidence'
);
select results_eq(
  $$select deal.name, deal.stage, sales.email::text, task.id
    from public.deals deal join public.sales on sales.id = deal.sales_id left join public.tasks task on task.deal_id = deal.id
    where deal.id = pg_temp.deal('split')$$,
  $$values ('Test Second Group - Test Doctor 5', 'initial', 'owner@example.invalid', -1::bigint)$$,
  'the split deal is Initial, names the doctor, and has their owner and follow-up'
);
create temporary table deals_after_split as select * from public.deals;
select is(
  pg_temp.as_member(pg_temp.split_sql('split-1', pg_temp.deal('kept'), -5)),
  jsonb_build_object('deal_id', pg_temp.deal('split'), 'replayed', true),
  'a retried split returns the same deal'
);
select is(
  pg_temp.as_member(pg_temp.split_sql(request_key, pg_temp.deal('kept'), contact_id)) ->> 'hint', hint, label
)
from (values
  ('split-1', -4, 'crm_request_key_conflict', 'a reused key with another doctor is refused'),
  ('split-2', -5, 'crm_deal_participant_not_found', 'a second split of the same doctor is refused'),
  ('split-3', -4, 'crm_deal_split_needs_others', 'the only participant cannot be split off')
) as refused(request_key, contact_id, hint, label);
select is(
  pg_temp.as_member(pg_temp.link_sql('merge-1', pg_temp.deal('kept'), -5, pg_temp.deal('duplicate'))) -> 'replayed',
  'true', 'a late retry of the earlier move is a replay'
);
select set_eq('select * from public.deals', 'select * from deals_after_split', 'retries and refused splits after the split change no deal');

select is(
  pg_temp.as_member(pg_temp.link_sql('link-2', pg_temp.deal('split'), -6)) -> 'replayed', 'false', 'another doctor joins the split deal'
);
select is(
  pg_temp.as_member(pg_temp.link_sql('relink-1', pg_temp.deal('kept'), -5, pg_temp.deal('split'))) -> 'replayed',
  'false', 'the first doctor is relinked to the group agreement'
);
select is(
  pg_temp.company_deals(-2),
  jsonb_build_object(
    pg_temp.deal('kept'), '{"participants": [-4, -5], "evidence": ["duplicate-1", "duplicate-2", "kept-1"]}'::jsonb,
    pg_temp.deal('split'), '{"participants": [-6], "evidence": null}'::jsonb
  ),
  'relinking moves the evidence back once and keeps the deal that still has a doctor'
);
select set_eq(
  'select * from pg_temp.evidence', 'select * from evidence_before',
  'moving, splitting and relinking add, drop and rewrite no activity'
);

insert into public.deals (id, name, stage, company_id, contact_ids, onboarded_on, first_used_on) values
  (-11, 'Test Dated', 'in-discussion', -1, '{-1}', '2026-01-01', '2026-01-02'),
  (-12, 'Test Other Onboarding', 'in-discussion', -1, '{-2}', '2026-01-05', null),
  (-13, 'Test Other First Use', 'in-discussion', -1, '{-2}', null, '2026-01-06'),
  (-14, 'Test Same Dates', 'in-discussion', -1, '{-2}', '2026-01-01', '2026-01-02'),
  (-15, 'Test Shared', 'in-discussion', -1, '{-2,-3}', '2026-01-05', '2026-01-06');
create temporary table dated_deals as select * from public.deals where id between -15 and -11;
select is(
  pg_temp.as_member(pg_temp.link_sql('dates-conflict', -11, -2, from_deal_id)) ->> 'hint',
  'crm_deal_date_conflict', format('a merge that would drop %s is refused', label)
)
from (values (-12, 'an onboarding date'), (-13, 'a first-use date')) as conflicting(from_deal_id, label);
select set_eq(
  'select * from public.deals where id between -15 and -11', 'select * from dated_deals',
  'a merge refused for its dates changes no deal'
);
select is(
  pg_temp.as_member(pg_temp.link_sql('dates-' || from_deal_id, -11, -2, from_deal_id)) -> 'replayed', 'false', label
)
from (values
  (-14, 'deals with the same dates still merge'),
  (-15, 'a doctor can leave a deal that keeps its own dates')
) as allowed(from_deal_id, label);
select results_eq(
  $$select id, onboarded_on, first_used_on from public.deals where id in (-11, -14, -15) order by id desc$$,
  $$values (-11::bigint, '2026-01-01'::date, '2026-01-02'::date), (-15, '2026-01-05', '2026-01-06')$$,
  'both remaining deals keep the dates they had'
);
delete from public.deals where id between -15 and -11;

insert into public.deals (id, name, stage, company_id, contact_ids, signed_on, signature_evidence, lost_reason) values
  (-1, 'Test Signed', 'won', -1, '{-1,-2}', '2026-01-02', 'Signed agreement on file', null),
  (-2, 'Test Lost', 'lost', -1, '{-1,-2}', null, null, 'Chose another vendor');
insert into public.deals (id, name, stage, company_id, contact_ids, archived_at, fixture_run_id) values
  (-3, 'Test Archived', 'initial', -1, '{-1,-2}', now(), null),
  (-4, 'Test No Practice', 'initial', null, '{-7}', null, null),
  (-9, 'Test Fixture Deal', 'initial', -9, '{-9}', null, 'agreement-test');
create temporary table deals_before_refusal as select * from public.deals;

select is(
  pg_temp.as_member(pg_temp.link_sql('refused', deal_id, contact_id, from_deal_id)) ->> 'hint', hint, format('refused: %s', label)
)
from (values
  ('a won deal', -1, -7, null::bigint, 'crm_deal_not_open'),
  ('a lost deal', -2, -7, null, 'crm_deal_not_open'),
  ('an archived deal', -3, -7, null, 'crm_deal_not_open'),
  ('taking evidence from a won deal', -4, -1, -1, 'crm_deal_not_open'),
  ('a doctor whose open deal names no practice', pg_temp.deal('group'), -7, null, 'crm_deal_move_required'),
  ('an unknown deal', -99, -7, null, 'crm_deal_not_found'),
  ('no deal', null, -7, null, 'crm_deal_not_found'),
  ('an unknown contact', -4, -99, null, 'crm_contact_not_found'),
  ('a deal in a fixture run', -9, -7, null, 'crm_deal_not_found'),
  ('a contact in a fixture run', -4, -9, null, 'crm_contact_not_found'),
  ('a move out of a fixture run', -4, -1, -9, 'crm_deal_participant_not_found')
) as refused(label, deal_id, contact_id, from_deal_id, hint);
select is(
  pg_temp.as_member(pg_temp.split_sql('split-closed', deal_id, contact_id)) ->> 'hint', hint, format('no split from %s', label)
)
from (values
  ('a won deal', -1, -1, 'crm_deal_not_open'),
  ('an archived deal', -3, -1, 'crm_deal_not_open'),
  ('a deal in a fixture run', -9, -9, 'crm_deal_not_found')
) as refused(label, deal_id, contact_id, hint);
select is(
  pg_temp.run_as(role_name, uid, command) ->> 'error', '42501', format('%s cannot %s', caller, label)
)
from (values
  ('an anonymous visitor', 'anon', null::uuid),
  ('a disabled member', 'authenticated', '00000000-0000-4000-8000-000000000193'),
  ('a signed-in stranger', 'authenticated', '00000000-0000-4000-8000-000000000199')
) as denied(caller, role_name, uid)
cross join (values
  ('link a doctor', pg_temp.link_sql('denied', pg_temp.deal('group'), -3, pg_temp.deal('independent'))),
  ('split a deal', pg_temp.split_sql('denied', pg_temp.deal('group'), -2))
) as attempt(label, command);
select is(pg_temp.as_member(command) ->> 'error', '42501', format('a member cannot %s', label))
from (values
  ('move evidence past the functions', 'update public.crm_activity_events set deal_id = null where contact_id = -1'),
  ('call the private move', 'select to_jsonb(crm_private.move_deal_activity(-1, -2, null)::text)')
) as denied(label, command);
select is(
  pg_temp.run_as('service_role', null, pg_temp.link_sql('refused', -4, -9)) ->> 'hint',
  'crm_contact_not_found', 'a service cannot link across a fixture run'
);
select set_eq('select * from public.deals', 'select * from deals_before_refusal', 'refused and denied calls change no deal');

select is(
  pg_temp.run_as(role_name, uid, pg_temp.link_sql('fixture-link', -9, -10)) -> 'replayed', replayed, label
)
from (values
  ('a fixture member links a doctor inside the fixture run', 'authenticated', '00000000-0000-4000-8000-000000000192'::uuid, 'false'::jsonb),
  ('a service repeats the link', 'service_role', null, 'true')
) as scoped(label, role_name, uid, replayed);
select results_eq(
  format(
    'select fixture_run_id, contact_ids from public.deals where id = %L',
    pg_temp.run_as('service_role', null, pg_temp.split_sql('service-split', -9, -10)) ->> 'deal_id'
  ),
  $$values ('agreement-test', '{-10}'::bigint[])$$, 'a service splits a deal inside its fixture run'
);

insert into public.companies (id, name, logo) values (-3, 'Test Third Group', '{}'), (-4, 'Test Fourth Group', '{}');
insert into public.contacts (id, first_name, last_name, company_id)
select id, 'Test', format('Doctor %s', -id), company_id
from (values (-20, -3), (-21, -3), (-22, -4), (-23, -3), (-24, -3), (-25, -3)) as doctor(id, company_id);

insert into named_deals
select label, (pg_temp.log_interest(event) ->> 'deal_id')::bigint
from (values
  ('unrelated group', '{"source_event_id": "unrelated-1", "contact_id": -20, "interest": "expressed"}'::jsonb),
  ('unrelated independent', '{"source_event_id": "unrelated-2", "contact_id": -21, "interest": "expressed"}'),
  ('other practice', '{"source_event_id": "unrelated-3", "contact_id": -21, "company_id": -4, "interest": "expressed"}'),
  ('only other practice', '{"source_event_id": "unrelated-4", "contact_id": -22, "interest": "expressed"}')
) as opened(label, event);
create temporary table deals_before_unrelated as select * from public.deals;
create temporary table events_before_unrelated as select * from public.crm_activity_events;
select is(
  pg_temp.as_member(pg_temp.link_sql('unrelated-link', pg_temp.deal('unrelated group'), -21, pg_temp.deal('other practice'))) ->> 'hint',
  'crm_deal_move_required',
  'naming a deal at another practice does not hide the open deal at this practice'
);
select set_eq('select * from public.deals', 'select * from deals_before_unrelated', 'a link refused for an unrelated source changes no deal');
select set_eq(
  'select * from public.crm_activity_events', 'select * from events_before_unrelated',
  'a link refused for an unrelated source moves no evidence'
);
select is(
  pg_temp.as_member(pg_temp.link_sql(
    'practice-move', pg_temp.deal('unrelated group'), -22, pg_temp.deal('only other practice')
  )) -> 'replayed',
  'false', 'a doctor whose only open deal is at another practice can still move from it'
);

insert into public.deals (id, name, stage, company_id, contact_ids) values (-20, 'Test Unowned', 'initial', -3, '{-23,-24,-25}');
update public.deals set sales_id = null where id = -20;
create function pg_temp.split_owner(p_role text, p_request_key text, p_contact_id bigint)
returns jsonb
language sql
as $$
  select pg_temp.run_as(p_role, '00000000-0000-4000-8000-000000000191', format(
    $sql$
      with split as materialized (select * from public.split_deal_participant(%L, -20, %L))
      select jsonb_build_object('deal_id', split.deal_id, 'uid_after', auth.uid()) from split
    $sql$, p_request_key, p_contact_id
  ));
$$;
create temporary table unowned_splits as
select role_name, pg_temp.split_owner(role_name, 'unowned-' || role_name, contact_id) as split
from (values ('service_role', -23), ('authenticated', -24)) as caller(role_name, contact_id);
select results_eq(
  format(
    $sql$
      select sales.email::text from public.deals as deal left join public.sales on sales.id = deal.sales_id
      where deal.id = %L
    $sql$, split ->> 'deal_id'
  ),
  array[owner], label
)
from unowned_splits
join (values
  ('service_role', null::text, 'a service split with no owner stays unassigned despite a member in its claims'),
  ('authenticated', 'member@example.invalid', 'a member''s split with no owner is theirs')
) as expected(role_name, owner, label) using (role_name);
select is(
  split ->> 'uid_after', '00000000-0000-4000-8000-000000000191', 'the service call keeps its claims after the split'
)
from unowned_splits where role_name = 'service_role';

-- Runs p_first and p_second in two sessions that overlap, on committed rows it then removes.
create function pg_temp.race(p_first text, p_second text)
returns jsonb
language plpgsql
as $$
declare
  v_second_pid integer;
  v_second jsonb;
  v_stored jsonb;
begin
  perform dblink_exec('first', $sql$
    insert into public.contacts (id, first_name) values (-190, 'Test Race One'), (-191, 'Test Race Two'), (-192, 'Test Race Three');
    insert into public.deals (id, name, stage, contact_ids) values (-190, 'Test Race Deal', 'initial', '{-190,-191}');
  $sql$);
  select pid into v_second_pid from dblink('second', 'select pg_backend_pid()') as session(pid integer);

  perform dblink_exec('first', 'begin');
  perform * from dblink('first', p_first) as done(result jsonb);
  perform dblink_send_query('second', p_second);
  for attempt in 1..200 loop
    exit when cardinality(pg_blocking_pids(v_second_pid)) > 0 or dblink_is_busy('second') = 0;
    perform pg_sleep(0.05);
  end loop;
  perform dblink_exec('first', 'commit');
  select result into v_second from dblink_get_result('second') as done(result jsonb);
  perform * from dblink_get_result('second') as done(result jsonb);

  select stored into v_stored from dblink('first', $sql$
    select jsonb_agg(contact_ids order by id) from public.deals where contact_ids && '{-190,-191,-192}'
  $sql$) as deals(stored jsonb);
  perform dblink_exec('first', $sql$
    create temporary table race_deals as select id from public.deals where contact_ids && '{-190,-191,-192}';
    delete from public.deals where id in (select id from race_deals);
    delete from public.contacts where id in (-190, -191, -192);
    delete from public.crm_request_keys where request_key = 'race';
    delete from public.crm_audit_events
    where (entity_type = 'contacts' and entity_id in (-190, -191, -192))
      or (entity_type = 'deals' and entity_id in (select id from race_deals));
    drop table race_deals;
  $sql$);

  return jsonb_build_object('second_replayed', v_second -> 'replayed', 'deals', v_stored);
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
from unnest(array['first', 'second']) as session_name;

select is(pg_temp.race(first_call, second_call), outcome, label)
from (values
  ('a concurrent retry of a link adds the doctor once',
    pg_temp.link_sql('race', -190, -192), pg_temp.link_sql('race', -190, -192),
    '{"second_replayed": true, "deals": [[-190, -191, -192]]}'::jsonb),
  ('a concurrent retry of a split opens one deal',
    pg_temp.split_sql('race', -190, -191), pg_temp.split_sql('race', -190, -191),
    '{"second_replayed": true, "deals": [[-190], [-191]]}'),
  ('interest logged while its doctor is being linked opens no second deal',
    pg_temp.link_sql('race', -190, -192),
    pg_temp.interest_sql('{"source": "race", "contact_id": -192, "interest": "expressed"}'),
    '{"second_replayed": false, "deals": [[-190, -191, -192]]}')
) as race(label, first_call, second_call, outcome);

select dblink_disconnect(session_name) from unnest(array['first', 'second']) as session_name;

select * from finish();

rollback;

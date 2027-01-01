begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select no_plan();

insert into public.user_invitations (user_id) values
  ('00000000-0000-4000-8000-000000000402'), ('00000000-0000-4000-8000-000000000403');
insert into auth.users (id, email, is_sso_user, raw_app_meta_data) values
  ('00000000-0000-4000-8000-000000000401', 'bootstrap@example.invalid', false, '{}'),
  ('00000000-0000-4000-8000-000000000402', 'teammate@example.invalid', false, '{}'),
  ('00000000-0000-4000-8000-000000000403', 'approver@example.invalid', false, '{"crm_role": "approver"}');

insert into public.fixture_runs (run_id) values ('merged-recipient-test');
insert into public.contacts (id, first_name, avatar, fixture_run_id) values
  (-11, 'Direct loser', '{}', null), (-12, 'Chain start', '{}', null), (-13, 'Chain middle', '{}', null),
  (-14, 'App loser', '{}', null), (-15, 'Control loser', '{}', null),
  (-21, 'Restricted winner', '{}', null), (-22, 'Later restricted winner', '{}', null),
  (-23, 'Control winner', '{}', null), (-31, 'Another run', '{}', 'merged-recipient-test');
insert into public.contact_restrictions (contact_id, source, reason_code) values (-21, 'manual', 'requested');

create function pg_temp.become(p_user text, p_app_metadata jsonb default '{}')
returns void
language sql
as $$
  select set_config('request.jwt.claims', jsonb_build_object(
    'sub', '00000000-0000-4000-8000-000000000' || p_user, 'role', 'authenticated', 'app_metadata', p_app_metadata
  )::text, true);
  select set_config('role', 'authenticated', true);
$$;

create function pg_temp.draft_to(p_contact_id bigint)
returns bigint
language sql
as $$
  select draft_id from public.create_outreach_draft(jsonb_build_object('recipients', jsonb_build_array(
    jsonb_build_object(
      'contact_id', p_contact_id, 'recipient_address', 'test@example.invalid', 'subject', 'Test', 'body', 'Test note'
    )
  )));
$$;

create function pg_temp.decide(p_contact_id bigint, p_decision text)
returns text
language plpgsql
as $$
declare
  v_hint text;
begin
  perform decided.*
  from public.crm_outreach_draft_recipients as recipient
  join public.crm_outreach_draft_revisions as revision on revision.id = recipient.revision_id
  cross join lateral public.decide_outreach_draft(
    revision.draft_id, revision.id, revision.content_hash, p_decision, null
  ) as decided
  where recipient.contact_id = p_contact_id;
  return 'accepted';
exception when others then
  get stacked diagnostics v_hint = pg_exception_hint;
  return concat_ws('|', sqlstate, v_hint);
end;
$$;

grant execute on function pg_temp.draft_to(bigint), pg_temp.decide(bigint, text) to authenticated;

select pg_temp.become('402');
select pg_temp.draft_to(id) from unnest(array[-11, -12, -14, -15]) as id;
select public.merge_contacts(-11, -21);
select public.merge_contacts(-12, -13);
select public.merge_contacts(-13, -22);
select public.merge_contacts(-15, -23);
-- The merge_contacts edge function, which the app calls, runs these statements and not the RPC.
select crm_private.copy_contact_reach(-14, -21);
delete from public.contacts where id = -14;
insert into public.contact_restrictions (contact_id, source, reason_code) values (-22, 'manual', 'legal');

select throws_ok(
  'select crm_private.copy_contact_reach(-23, -31)',
  '42501',
  null,
  'a member cannot record a merge into a contact of another fixture run'
);

reset role;
select pg_temp.become('403', '{"crm_role": "approver"}');

select is(
  pg_temp.decide(-11, 'approved'), '42501|crm_approval_recipient_restricted',
  'a draft whose contact was merged into a do-not-contact contact cannot be approved'
);
select is(
  pg_temp.decide(-12, 'approved'), '42501|crm_approval_recipient_restricted',
  'a chain of merges that ends in a contact restricted later cannot be approved'
);
select is(
  pg_temp.decide(-14, 'approved'), '42501|crm_approval_recipient_restricted',
  'a merge through the edge function path cannot be approved either'
);
select results_eq(
  $$
    select recipient.contact_id, restriction.reason_code
    from public.crm_outreach_recipient_restrictions as restriction
    join public.crm_outreach_draft_recipients as recipient on recipient.id = restriction.recipient_id
    order by recipient.contact_id desc
  $$,
  $$ values (-11::bigint, 'requested'), (-12, 'legal'), (-14, 'requested') $$,
  'an approver reads the restriction of the kept contact for each merged recipient'
);
select is(
  pg_temp.decide(-15, 'approved'), 'accepted',
  'a draft whose contact was merged into an unrestricted contact can be approved'
);
select is(
  pg_temp.decide(-11, 'rejected'), 'accepted',
  'a draft to a merged do-not-contact recipient can still be rejected'
);

reset role;
select * from finish();

rollback;

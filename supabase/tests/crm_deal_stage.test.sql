begin;

create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
set local search_path = public, extensions;

select plan(174);

create function pg_temp.run_as(p_name text, p_sql text)
returns text
language plpgsql
as $$
declare
  v_claims constant jsonb := case p_name
    when 'service_role' then '{"role": "service_role"}'
    else jsonb_build_object('role', 'authenticated', 'sub', '00000000-0000-4000-8000-0000000003' || case p_name
      when 'member' then '01' when 'fixture' then '02' when 'other fixture' then '03' when 'disabled' then '04'
    end)
  end;
  v_rows bigint;
  v_hint text;
  v_detail text;
begin
  perform set_config('request.jwt.claims', v_claims::text, true);
  execute format('set local role %I', v_claims ->> 'role');
  execute p_sql;
  get diagnostics v_rows = row_count;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return v_rows || ' rows';
exception when others then
  get stacked diagnostics v_hint = pg_exception_hint, v_detail = pg_exception_detail;
  return concat_ws(' ', sqlstate, sqlerrm, nullif(v_hint, ''), nullif(v_detail, ''));
end;
$$;

create function pg_temp.read_deal(p_id bigint)
returns jsonb
language plpgsql
as $$
declare
  v_deal jsonb;
begin
  perform set_config(
    'request.jwt.claims', '{"role": "authenticated", "sub": "00000000-0000-4000-8000-000000000302"}', true
  );
  set local role authenticated;
  select jsonb_strip_nulls(jsonb_build_object(
    'stage', stage, 'signed_on', signed_on, 'signature_evidence', signature_evidence, 'lost_reason', lost_reason,
    'onboarded_on', onboarded_on, 'first_used_on', first_used_on
  )) into v_deal
  from public.deals where id = p_id;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return v_deal;
end;
$$;

create function pg_temp.stored_state()
returns jsonb
language sql
as $$
  select jsonb_build_object(
    'deals', (select jsonb_agg(to_jsonb(deal) order by deal.id) from public.deals as deal),
    'audit', (
      select jsonb_agg(jsonb_build_array(event.id, event.changed_fields) order by event.id)
      from public.crm_audit_events as event where event.entity_type = 'deals'
    )
  );
$$;

create function pg_temp.saves(p_id bigint, p_sql text, p_expected jsonb, p_label text)
returns setof text
language plpgsql
as $$
begin
  return next is(pg_temp.run_as('fixture', p_sql), '1 rows', p_label);
  return next is(pg_temp.read_deal(p_id), p_expected, p_label || ', read back');
end;
$$;

create function pg_temp.refuses(p_name text, p_sql text, p_expected text, p_label text)
returns setof text
language plpgsql
as $$
declare
  v_before constant jsonb := pg_temp.stored_state();
begin
  return next is(pg_temp.run_as(p_name, p_sql), p_expected, p_label);
  return next is(pg_temp.stored_state(), v_before, p_label || ', and no deal or audit event changes');
end;
$$;

insert into public.fixture_runs (run_id) values ('deal-stage-test'), ('deal-stage-other');
insert into auth.users (id, email, is_sso_user) values
  ('00000000-0000-4000-8000-000000000300', 'bootstrap@example.invalid', true),
  ('00000000-0000-4000-8000-000000000301', 'member@example.invalid', true),
  ('00000000-0000-4000-8000-000000000302', 'fixture@example.invalid', true),
  ('00000000-0000-4000-8000-000000000303', 'other@example.invalid', true),
  ('00000000-0000-4000-8000-000000000304', 'disabled@example.invalid', true);
update public.sales set fixture_run_id = 'deal-stage-test' where user_id = '00000000-0000-4000-8000-000000000302';
update public.sales set fixture_run_id = 'deal-stage-other' where user_id = '00000000-0000-4000-8000-000000000303';
update public.sales set disabled = true where user_id = '00000000-0000-4000-8000-000000000304';

insert into public.companies (id, name, logo, fixture_run_id) values
  (-301, 'Test Practice', '{}', 'deal-stage-test'),
  (-302, 'Test Ordinary Practice', '{}', null);

select is(
  pg_temp.run_as('fixture', $$
    insert into public.deals (id, name, company_id, stage) values
      (-1, 'Test Active Agreement', -301, 'initial'),
      (-2, 'Test Lost Agreement', -301, 'initial'),
      (-3, 'Test Signed Agreement', -301, 'initial'),
      (-4, 'Test Discussed Then Lost', -301, 'in-discussion'),
      (-5, 'Test Open', -301, 'initial'),
      (-6, 'Test Discussed', -301, 'in-discussion')
  $$),
  '6 rows', 'a member opens agreements'
);

-- discussion, Lost with reason, signed Won, each re-read
select pg_temp.saves(
  -1, $$update public.deals set stage = 'in-discussion' where id = -1$$,
  '{"stage": "in-discussion"}', 'a discussion is recorded on an active agreement'
);
select pg_temp.saves(
  -2, $$update public.deals set stage = 'lost', lost_reason = '  Chose another vendor ' where id = -2$$,
  '{"stage": "lost", "lost_reason": "Chose another vendor"}', 'an agreement closes Lost with a reason'
);
select pg_temp.refuses(
  'fixture',
  $$update public.deals set stage = 'won', signed_on = '2026-01-02', signature_evidence = 'Signed agreement on file' where id = -3$$,
  '22023 invalid deal stage transition crm_deal_stage_transition', 'a signed agreement cannot skip its discussion'
);
select pg_temp.saves(
  -3, $$update public.deals set stage = 'in-discussion' where id = -3$$,
  '{"stage": "in-discussion"}', 'a separate agreement enters discussion'
);
select pg_temp.refuses(
  'fixture', $$update public.deals set stage = 'won' where id = -3$$,
  '22023 invalid deal close evidence crm_deal_close_evidence', 'an unsigned agreement cannot close Won'
);
select pg_temp.saves(
  -3,
  $$update public.deals set stage = 'won', signed_on = '2026-01-02', signature_evidence = 'Signed agreement on file' where id = -3$$,
  '{"stage": "won", "signed_on": "2026-01-02", "signature_evidence": "Signed agreement on file"}',
  'the separate agreement closes Won with signature evidence and date'
);
select pg_temp.saves(
  -4, $$update public.deals set stage = 'lost', lost_reason = 'No budget this year' where id = -4$$,
  '{"stage": "lost", "lost_reason": "No budget this year"}', 'a discussed agreement closes Lost with a reason'
);
select is(
  pg_temp.read_deal(-1), '{"stage": "in-discussion"}', 'closing other agreements leaves the active one in discussion'
);

select pg_temp.refuses('fixture', statement, '22023 invalid deal stage crm_deal_stage_invalid', label)
from (values
  ('an unapproved stage cannot be inserted', $$insert into public.deals (name, stage) values ('Test', 'opportunity')$$),
  ('an unapproved stage cannot replace an open one', $$update public.deals set stage = 'lead' where id = -5$$),
  ('a stage in another case is not approved', $$update public.deals set stage = 'Lost', lost_reason = 'No budget' where id = -5$$),
  ('a stage is required', $$update public.deals set stage = null where id = -5$$)
) as refused(label, statement);

select pg_temp.refuses(
  'fixture', $$update public.deals set stage = 'initial' where id = -6$$,
  '22023 invalid deal stage transition crm_deal_stage_transition', 'a discussed agreement cannot go back to Initial'
);

select pg_temp.refuses('fixture', statement, '22023 closed deal stage cannot change crm_deal_closed', label)
from (values
  ('a Won agreement cannot reopen',
    $$update public.deals set stage = 'in-discussion', signed_on = null, signature_evidence = null where id = -3$$),
  ('a Won agreement cannot become Lost',
    $$update public.deals set stage = 'lost', signed_on = null, signature_evidence = null, lost_reason = 'No budget' where id = -3$$),
  ('a Won agreement keeps its signature date', $$update public.deals set signed_on = '2026-01-03' where id = -3$$),
  ('a Won agreement keeps its evidence', $$update public.deals set signature_evidence = null where id = -3$$),
  ('a Lost agreement cannot reopen', $$update public.deals set stage = 'initial', lost_reason = null where id = -2$$),
  ('a Lost agreement keeps its reason', $$update public.deals set lost_reason = 'Another reason' where id = -2$$)
) as refused(label, statement);

select pg_temp.refuses(
  'fixture', format('update public.deals set %s where id = %s', assignment, deal_id),
  '22023 invalid deal close evidence crm_deal_close_evidence', label
)
from (values
  ('Won needs evidence', -6, $$stage = 'won', signed_on = '2026-01-02'$$),
  ('Won needs a date', -6, $$stage = 'won', signature_evidence = 'Signed agreement on file'$$),
  ('blank evidence is refused', -6, $$stage = 'won', signed_on = '2026-01-02', signature_evidence = E' \t\n'$$),
  ('a future signature is refused', -6,
    $$stage = 'won', signed_on = current_date + 1, signature_evidence = 'Signed agreement on file'$$),
  ('an implausible signature date is refused', -6,
    $$stage = 'won', signed_on = '1026-01-02', signature_evidence = 'Signed agreement on file'$$),
  ('evidence naming a patient is refused without echoing it', -6,
    $$stage = 'won', signed_on = '2026-01-02', signature_evidence = 'Signed for patient ID 0000'$$),
  ('Won refuses a lost reason', -6,
    $$stage = 'won', signed_on = '2026-01-02', signature_evidence = 'Signed agreement on file', lost_reason = 'No budget'$$),
  ('Lost needs a reason', -5, $$stage = 'lost'$$),
  ('a blank reason is refused', -5, $$stage = 'lost', lost_reason = ' '$$),
  ('a reason naming a patient is refused without echoing it', -5, $$stage = 'lost', lost_reason = 'Patient ID 0000 complained'$$),
  ('a reason over 500 characters is refused', -5, $$stage = 'lost', lost_reason = repeat('a ', 251)||'a'$$),
  ('Lost refuses a signature date', -5, $$stage = 'lost', lost_reason = 'No budget', signed_on = '2026-01-02'$$),
  ('Lost refuses signature evidence', -5,
    $$stage = 'lost', lost_reason = 'No budget', signature_evidence = 'Signed agreement on file'$$),
  ('an Initial agreement holds no signature date', -5, $$signed_on = '2026-01-02'$$),
  ('a discussed agreement holds no signature evidence', -6, $$signature_evidence = 'Signed agreement on file'$$),
  ('an open agreement holds no lost reason', -6, $$lost_reason = 'No budget'$$)
) as refused(label, deal_id, assignment);

select pg_temp.refuses(
  'fixture', format('insert into public.deals (name, stage, lost_reason) values (''Test'', %L, null)', stage),
  '22023 invalid deal close evidence crm_deal_close_evidence', format('a deal cannot be inserted as %s without evidence', stage)
)
from unnest(array['won', 'lost']) as stage;
select pg_temp.saves(
  -7,
  $$insert into public.deals (id, name, stage, signed_on, signature_evidence)
    values (-7, 'Test Signed Today', 'won', current_date, 'Signed agreement on file')$$,
  jsonb_build_object('stage', 'won', 'signed_on', current_date, 'signature_evidence', 'Signed agreement on file'),
  'a deal already signed can be recorded with its evidence'
);

select pg_temp.refuses(
  'service_role', $$update public.deals set stage = 'won' where id = -6$$,
  '22023 invalid deal close evidence crm_deal_close_evidence', 'the service role follows the same rules'
);

select pg_temp.refuses(
  'fixture', format('update public.deals set %I = %L where id = -5', field, value),
  '22023 invalid deal date crm_deal_date_invalid', format('%s refuses %s', field, value)
)
from unnest(array['onboarded_on', 'first_used_on']) as field, unnest(array['1899-12-31', '20260-01-02', 'infinity']) as value;
select pg_temp.saves(
  -5, $$update public.deals set onboarded_on = '2026-02-01' where id = -5$$,
  '{"stage": "initial", "onboarded_on": "2026-02-01"}', 'onboarding is recorded without a close'
);
select pg_temp.saves(
  -3, $$update public.deals set onboarded_on = '2026-02-01', first_used_on = '2026-02-10' where id = -3$$,
  '{"stage": "won", "signed_on": "2026-01-02", "signature_evidence": "Signed agreement on file",
    "onboarded_on": "2026-02-01", "first_used_on": "2026-02-10"}',
  'onboarding and first use are recorded after a close'
);
select pg_temp.saves(
  -5, $$update public.deals set stage = 'lost', lost_reason = 'No budget this year' where id = -5$$,
  '{"stage": "lost", "lost_reason": "No budget this year", "onboarded_on": "2026-02-01"}',
  'the onboarding date survives a close'
);
select is(
  pg_temp.run_as('fixture', $$update public.deals set archived_at = now(), index = 3 where id = -5$$),
  '1 rows', 'a closed agreement can still be archived and reordered'
);

create function pg_temp.race(p_second_args text)
returns jsonb
language plpgsql
as $$
declare
  v_second_pid integer;
  v_second text;
  v_stored jsonb;
begin
  perform dblink_exec('first', $sql$insert into public.deals (id, name, stage) values (-90, 'Test Race', 'initial')$sql$);
  select pid into v_second_pid from dblink('second', 'select pg_backend_pid()') as session(pid integer);

  perform dblink_exec('first', 'begin');
  perform from dblink(
    'first', $sql$select replayed from public.move_deal_stage(-90, 'initial', 'in-discussion')$sql$
  ) as moved(replayed boolean);
  perform dblink_send_query('second', format('select replayed from public.move_deal_stage(-90, %s)', p_second_args));
  for attempt in 1..200 loop
    exit when cardinality(pg_blocking_pids(v_second_pid)) > 0 or dblink_is_busy('second') = 0;
    perform pg_sleep(0.05);
  end loop;
  perform dblink_exec('first', 'commit');
  begin
    select case when replayed then 'replayed' else 'moved' end into v_second
    from dblink_get_result('second') as moved(replayed boolean);
  exception when others then
    get stacked diagnostics v_second = pg_exception_hint;
  end;
  perform from dblink_get_result('second') as moved(replayed boolean);

  select stored into v_stored from dblink('first', $sql$
    select jsonb_build_object(
      'stage', (select stage from public.deals where id = -90),
      'moves', (
        select count(*) from public.crm_audit_events
        where entity_type = 'deals' and entity_id = -90 and reason = 'deal_stage_change'
      )
    )
  $sql$) as deal(stored jsonb);
  perform dblink_exec('first', 'delete from public.deals where id = -90');
  perform dblink_exec('first', $sql$delete from public.crm_audit_events where entity_type = 'deals' and entity_id = -90$sql$);

  return v_stored || jsonb_build_object('second', v_second);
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

select is(
  pg_temp.race($$'initial', 'lost', p_lost_reason => 'No budget'$$),
  '{"stage": "in-discussion", "moves": 1, "second": "crm_deal_stage_conflict"}',
  'a conflicting move that waited for the first one is refused'
);
select is(
  pg_temp.race($$'initial', 'in-discussion'$$),
  '{"stage": "in-discussion", "moves": 1, "second": "replayed"}',
  'the same move made twice at once is recorded once'
);

select dblink_disconnect(session_name) from unnest(array['first', 'second']) as session_name;

-- From here this session locks the table, so the races above come first.
alter table public.deals disable trigger zza_enforce_deal_stage;
insert into public.deals (id, name, stage, fixture_run_id)
select id, 'Test Older Deal', stage, 'deal-stage-test'
from (values (-21, 'qualified'), (-22, 'qualified'), (-23, 'qualified'), (-24, 'won')) as older(id, stage);
alter table public.deals enable trigger zza_enforce_deal_stage;

select pg_temp.saves(id, format('update public.deals set description = ''Edited'' where id = %s', id),
  jsonb_build_object('stage', stage), format('an older %s deal can be edited without a stage change', stage))
from (values (-21, 'qualified'), (-24, 'won')) as older(id, stage);
select pg_temp.refuses(
  'fixture',
  $$update public.deals set stage = 'won', signed_on = '2026-01-02', signature_evidence = 'Signed agreement on file' where id = -21$$,
  '22023 invalid deal stage transition crm_deal_stage_transition', 'an older custom stage cannot close Won directly'
);
select pg_temp.saves(
  id, format('update public.deals set stage = %L, lost_reason = %L where id = %s', stage, reason, id),
  jsonb_strip_nulls(jsonb_build_object('stage', stage, 'lost_reason', reason)), format('an older custom stage moves to %s', stage)
)
from (values (-21, 'initial', null), (-22, 'in-discussion', null), (-23, 'lost', 'No budget')) as older(id, stage, reason);

select pg_temp.refuses(
  name, $$update public.deals set stage = 'lost', lost_reason = 'No budget' where id = -6$$,
  '0 rows', format('%s cannot close an agreement in another scope', name)
)
from unnest(array['member', 'other fixture', 'disabled']) as name;
select pg_temp.refuses(
  'disabled', $$insert into public.deals (name, stage) values ('Test', 'initial')$$,
  '42501 new row violates row-level security policy for table "deals"', 'a disabled member cannot open an agreement'
);
select pg_temp.refuses(
  'fixture', $$update public.deals set stage = 'won', company_id = -302 where id = -6$$,
  '42501 Cross-scope reference to public.companies', 'a cross-scope reference is reported before the stage'
);
select is(
  has_function_privilege(role, 'crm_private.enforce_deal_stage()', 'execute'), false,
  format('%s cannot call the stage rules directly', role)
)
from unnest(array['anon', 'authenticated', 'service_role']) as role;

insert into public.deals (id, name, stage, fixture_run_id, onboarded_on, updated_at) values
  (-31, 'Test Moved To Won', 'initial', 'deal-stage-test', null, '2026-01-01'),
  (-32, 'Test Onboarded', 'in-discussion', 'deal-stage-test', '2026-02-01', '2026-01-01'),
  (-33, 'Test Service Move', 'initial', 'deal-stage-test', null, '2026-01-01');

create function pg_temp.moves(p_args text, p_id bigint, p_expected jsonb, p_label text)
returns setof text
language sql
as $$
  select pg_temp.saves(
    p_id,
    format(
      'select from public.move_deal_stage(%1$s, %2$s) where deal_id = %1$s and stage = %3$L and not replayed',
      p_id, p_args, p_expected ->> 'stage'
    ),
    p_expected, p_label
  );
$$;

create function pg_temp.replays(p_args text, p_id bigint, p_stage text, p_label text)
returns setof text
language sql
as $$
  select pg_temp.refuses(
    'fixture',
    format(
      'select from public.move_deal_stage(%1$s, %2$s) where deal_id = %1$s and stage = %3$L and replayed', p_id, p_args, p_stage
    ),
    '1 rows', p_label
  );
$$;

create function pg_temp.last_audit(p_id bigint)
returns text
language sql
as $$
  select concat_ws(' ', event.reason, event.changed_fields)
  from public.crm_audit_events as event
  where event.entity_type = 'deals' and event.entity_id = p_id
  order by event.id desc limit 1;
$$;

select pg_temp.moves(
  $$'initial', 'in-discussion'$$, -31, '{"stage": "in-discussion"}', 'a member moves an agreement from the stage they read'
);
select is(
  pg_temp.last_audit(-31), 'deal_stage_change {stage,updated_at}', 'the move is audited as a stage change'
);
select pg_temp.replays($$'initial', 'in-discussion'$$, -31, 'in-discussion', 'a retried move is replayed');
select is(
  pg_temp.run_as('fixture', $$update public.deals set description = 'Edited' where id = -31$$), '1 rows',
  'a direct edit follows the move'
);
select is(pg_temp.last_audit(-31), 'record_updated {description}', 'the direct edit is not audited as a stage change');

select pg_temp.refuses(
  'fixture', format('select from public.move_deal_stage(-31, %s)', args), '22023 ' || expected, label
)
from (values
  ('a stale move is refused', $$'initial', 'lost', p_lost_reason => 'No budget'$$,
    'deal stage changed since it was read crm_deal_stage_conflict'),
  ('a move without the stage that was read is refused', $$null, 'lost', p_lost_reason => 'No budget'$$,
    'deal stage changed since it was read crm_deal_stage_conflict'),
  ('an unsigned win is refused', $$'in-discussion', 'won'$$, 'invalid deal close evidence crm_deal_close_evidence'),
  ('a win with a date but no evidence is refused', $$'in-discussion', 'won', '2026-01-02'$$,
    'invalid deal close evidence crm_deal_close_evidence'),
  ('a move to Lost without a reason is refused', $$'in-discussion', 'lost'$$,
    'invalid deal close evidence crm_deal_close_evidence'),
  ('a move to an unapproved stage is refused', $$'in-discussion', 'opportunity'$$,
    'invalid deal stage crm_deal_stage_invalid'),
  ('a move to a stage in another case is refused', $$'in-discussion', 'Lost', p_lost_reason => 'No budget'$$,
    'invalid deal stage crm_deal_stage_invalid'),
  ('a move back to Initial is refused', $$'in-discussion', 'initial'$$,
    'invalid deal stage transition crm_deal_stage_transition')
) as refused(label, args, expected);

select pg_temp.moves(
  $$'in-discussion', 'won', '2026-01-02', ' Signed agreement on file '$$, -31,
  '{"stage": "won", "signed_on": "2026-01-02", "signature_evidence": "Signed agreement on file"}',
  'a signed agreement moves to Won'
);
select pg_temp.replays(
  $$'in-discussion', 'won', '2026-01-02', E'\tSigned agreement on file\n'$$, -31, 'won',
  'a retried win with padded evidence is replayed'
);
select pg_temp.refuses(
  'fixture', $$select from public.move_deal_stage(-31, 'in-discussion', 'won', '2026-01-02', 'Another agreement on file')$$,
  '22023 deal stage changed since it was read crm_deal_stage_conflict', 'a retried win with other evidence is refused'
);
select pg_temp.refuses(
  'fixture', $$select from public.move_deal_stage(-31, 'won', 'lost', p_lost_reason => 'No budget')$$,
  '22023 closed deal stage cannot change crm_deal_closed', 'a Won agreement cannot move to Lost'
);
select pg_temp.refuses(
  'fixture', $$select from public.move_deal_stage(-33, 'initial', 'won', '2026-01-02', 'Signed agreement on file')$$,
  '22023 invalid deal stage transition crm_deal_stage_transition', 'a move cannot skip the discussion'
);
select is(
  pg_temp.run_as(
    'service_role', $$select from public.move_deal_stage(-33, 'initial', 'in-discussion') where not replayed$$
  ),
  '1 rows', 'the service role moves an agreement'
);
select is(pg_temp.read_deal(-33), '{"stage": "in-discussion"}', 'the service role move is read back');

select pg_temp.moves(
  $$'in-discussion', 'lost', p_lost_reason => 'No budget'$$, -32,
  '{"stage": "lost", "lost_reason": "No budget", "onboarded_on": "2026-02-01"}', 'a move to Lost keeps the onboarding date'
);
select pg_temp.saves(
  -32, $$update public.deals set first_used_on = '2026-02-10' where id = -32$$,
  '{"stage": "lost", "lost_reason": "No budget", "onboarded_on": "2026-02-01", "first_used_on": "2026-02-10"}',
  'first use recorded after the move leaves the close unchanged'
);

select pg_temp.refuses(
  name, format($$select from public.move_deal_stage(%s, 'in-discussion', 'lost', p_lost_reason => 'No budget')$$, deal_id),
  '22023 deal not found crm_deal_not_found', format('%s cannot move deal %s', name, deal_id)
)
from (values ('member', -33), ('other fixture', -33), ('disabled', -33), ('fixture', -999)) as hidden(name, deal_id);
select is(
  has_function_privilege(role, 'public.move_deal_stage(bigint, text, text, date, text, text)', 'execute'), can_move,
  format('%s execute grant on move_deal_stage is %s', role, can_move)
)
from (values ('anon', false), ('authenticated', true), ('service_role', true)) as granted(role, can_move);

select * from finish();

rollback;

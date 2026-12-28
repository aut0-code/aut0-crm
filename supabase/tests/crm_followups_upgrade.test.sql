begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
set local client_min_messages = warning;

select plan(20);

create function pg_temp.command_as(p_role text, p_uid uuid, p_request_key text, p_due_date text)
returns jsonb
language plpgsql
as $$
declare
  v_result jsonb;
  v_hint text;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_uid, 'role', p_role)::text, true);
  execute format('set local role %I', p_role);
  select to_jsonb(command) into v_result
  from public.execute_crm_command(p_request_key, 'create_task', jsonb_build_object(
    'contact_id', 210000701, 'text', 'Callback', 'due_date', p_due_date
  )) as command;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return v_result;
exception when others then
  get stacked diagnostics v_hint = pg_exception_hint;
  return jsonb_strip_nulls(jsonb_build_object('error', sqlstate, 'hint', substring(v_hint from '^crm_[a-z_]+$')));
end;
$$;

create function pg_temp.member(p_name text)
returns uuid
language sql
as $$
  select ('00000000-0000-4000-8000-0000000007' || case p_name when 'admin' then '00' when 'ann' then '01' when 'ben' then '02' end)::uuid;
$$;

create function pg_temp.crm_state()
returns jsonb
language sql
volatile
as $$
  select jsonb_build_object(
    'tasks', (select jsonb_agg(to_jsonb(task) order by id) from public.tasks as task),
    'audit_events', (select count(*) from public.crm_audit_events),
    'request_keys', (select jsonb_agg(to_jsonb(key) order by key.request_key) from public.crm_request_keys as key)
  );
$$;

insert into auth.users (id, email, is_sso_user)
select pg_temp.member(name), name || '@example.invalid', true
from unnest(array['admin', 'ann', 'ben']) as name;
insert into public.contacts (id, first_name) values (210000701, 'Test');

-- Puts back the command functions that saved requests before follow-ups.
\ir ../migrations/20261227202000_crm_request_keys.sql

create temporary table saved as
select request_key, due_date, pg_temp.command_as('authenticated', pg_temp.member('ann'), request_key, due_date) as result
from (values
  ('upgrade-701', '2027-01-05 09:00:00+00'),
  ('upgrade-702', '2027-01-05'),
  ('upgrade-703', '2027-01-05T09:00:00'),
  ('upgrade-704', '2027-01-05 09:00 America/New_York')
) as request(request_key, due_date);

select is(
  pg_temp.command_as('authenticated', pg_temp.member('ann'), request_key, due_date),
  result || '{"replayed": true}',
  format('before the upgrade, a repeat with due date "%s" returns the saved task', due_date)
)
from saved
where result @> '{"replayed": false}'
order by request_key;

create temporary table before_upgrade as select pg_temp.crm_state() as state;

\ir ../migrations/20261228080000_crm_followups.sql

select is(
  pg_temp.command_as('authenticated', pg_temp.member('ann'), request_key, due_date),
  result || '{"replayed": true}',
  format('after the upgrade, a repeat with due date "%s" still returns the saved task', due_date)
)
from saved
order by request_key;

select is(
  pg_temp.command_as('authenticated', pg_temp.member('ann'), 'fresh-' || request_key, due_date),
  '{"error": "22023"}',
  format('after the upgrade, a new request with due date "%s" is refused', due_date)
)
from saved
order by request_key;

select is(
  pg_temp.command_as('authenticated', pg_temp.member('ann'), request_key, '2027-01-05T09:00:00Z'),
  '{"error": "23505", "hint": "crm_request_key_conflict"}',
  format('after the upgrade, rewriting due date "%s" under the same key conflicts', due_date)
)
from saved
order by request_key;

select is(
  pg_temp.command_as('authenticated', pg_temp.member('ben'), 'upgrade-701', '2027-01-05 09:00:00+00'),
  '{"error": "22023"}', 'another member cannot reach the saved task with the same key and input'
);
select is(
  pg_temp.command_as('anon', null, 'upgrade-701', '2027-01-05 09:00:00+00'),
  '{"error": "42501"}', 'an anonymous visitor cannot repeat a saved request'
);

select is(
  pg_temp.crm_state(), state, 'after the upgrade, repeats and refusals change no task, audit event or request key'
)
from before_upgrade;

update public.sales set disabled = true where user_id = pg_temp.member('ann');
select is(
  pg_temp.command_as('authenticated', pg_temp.member('ann'), 'upgrade-701', '2027-01-05 09:00:00+00'),
  '{"error": "42501"}', 'a member disabled since then cannot repeat a saved request'
);

select * from finish();

rollback;

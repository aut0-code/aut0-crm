alter table public.tasks
  add column if not exists deal_id bigint references public.deals(id) on update cascade on delete set null;

create index if not exists tasks_deal_id_idx on public.tasks (deal_id) where deal_id is not null;

create or replace function crm_private.is_valid_audit_reason(p_reason text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_reason = any (array[
    'record_created', 'record_updated', 'record_deleted',
    'user_action', 'agent_action',
    'deal_stage_change', 'contact_qualification', 'followup_scheduled',
    'followup_rescheduled', 'followup_completed',
    'membership_change', 'contact_merge', 'import_sync',
    'config_change', 'system_sync'
  ]), false);
$$;

create or replace function crm_private.enforce_fixture_scope()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and old.fixture_run_id is distinct from new.fixture_run_id then
    raise exception 'Cannot change fixture_run_id' using errcode = '42501';
  end if;

  -- OLD is null on insert, so every id counts as added.
  if tg_table_name <> 'tags' then
    perform crm_private.assert_fixture_scope(
      'public.sales', array(select new.sales_id except select old.sales_id), new.fixture_run_id);
  end if;

  if tg_table_name in ('contacts', 'deals') then
    perform crm_private.assert_fixture_scope(
      'public.companies', array(select new.company_id except select old.company_id), new.fixture_run_id);
  end if;

  if tg_table_name = 'contacts' then
    perform crm_private.assert_fixture_scope(
      'public.tags', array(select unnest(new.tags) except select unnest(old.tags)), new.fixture_run_id);
  elsif tg_table_name = 'deals' then
    perform crm_private.assert_fixture_scope(
      'public.contacts', array(select unnest(new.contact_ids) except select unnest(old.contact_ids)), new.fixture_run_id);
  elsif tg_table_name in ('contact_notes', 'tasks') then
    perform crm_private.assert_fixture_scope(
      'public.contacts', array(select new.contact_id except select old.contact_id), new.fixture_run_id);
  end if;

  if tg_table_name in ('deal_notes', 'tasks') then
    perform crm_private.assert_fixture_scope(
      'public.deals', array(select new.deal_id except select old.deal_id), new.fixture_run_id);
  end if;

  return new;
end;
$$;

create or replace function crm_private.assert_command_payload(p_operation text, p_payload jsonb)
returns void
language plpgsql
stable
set search_path = ''
as $$
declare
  v_required text[];
  v_optional text[];
begin
  case p_operation
    when 'create_contact' then
      v_required := array['first_name'];
      v_optional := array['last_name', 'title', 'company_id', 'status', 'background'];
    when 'create_task' then
      v_required := array['contact_id', 'text', 'due_date'];
      v_optional := array['type', 'deal_id', 'sales_id'];
    when 'reschedule_task' then
      v_required := array['task_id', 'due_date'];
      v_optional := '{}';
    when 'complete_task' then
      v_required := array['task_id'];
      v_optional := '{}';
    when 'update_contact' then
      v_required := array['contact_id'];
      v_optional := array['first_name', 'last_name', 'title', 'company_id', 'status', 'background'];
    else
      raise exception using errcode = '22023', message = 'invalid command operation';
  end case;

  if not p_payload ?& v_required
    or (p_operation = 'update_contact' and not p_payload ?| v_optional)
    or exists (
      select 1
      from jsonb_each(p_payload) as field
      where field.key <> all (v_required || v_optional)
        or not case
          when jsonb_typeof(field.value) = 'null' then
            field.key <> all (v_required || array['first_name'])
          when field.key in ('contact_id', 'company_id', 'deal_id', 'sales_id', 'task_id') then
            jsonb_typeof(field.value) = 'number' and field.value::text ~ '^[1-9][0-9]{0,17}$'
          when field.key in ('first_name', 'text') then
            jsonb_typeof(field.value) = 'string' and field.value #>> '{}' ~ '\S'
          when field.key = 'due_date' then
            jsonb_typeof(field.value) = 'string' and field.value #>> '{}'
              ~ '^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$'
          else jsonb_typeof(field.value) = 'string'
        end
    )
  then
    raise exception using errcode = '22023', message = 'invalid command payload';
  end if;

  if p_payload ? 'due_date' then
    begin
      perform (p_payload ->> 'due_date')::timestamptz;
    exception when data_exception then
      raise exception using errcode = '22023', message = 'invalid command payload';
    end;
  end if;
end;
$$;

create or replace function public.execute_crm_command(
  p_request_key text,
  p_operation text,
  p_payload jsonb
)
returns table (
  result_entity_type text,
  result_entity_id bigint,
  correlation_id uuid,
  replayed boolean
)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_prior_correlation text := coalesce(current_setting('crm.audit_correlation_id', true), '');
  v_prior_reason text := coalesce(current_setting('crm.audit_reason', true), '');
  v_prior_claims text := coalesce(current_setting('request.jwt.claims', true), '');
  v_prior_sub text := coalesce(current_setting('request.jwt.claim.sub', true), '');
  v_is_service boolean;
  v_request_hash text;
  v_claim record;
  v_entity_type text;
  v_entity_id bigint;
  v_owner_id bigint;
  v_correlation_id uuid := gen_random_uuid();
begin
  v_is_service := crm_private.current_request_principal() like 'service:%';
  v_request_hash := crm_private.request_payload_hash(p_payload);

  select * into v_claim
  from crm_private.claim_request_key(p_operation, p_request_key, v_request_hash);
  if v_claim.replayed then
    return query select
      v_claim.result_entity_type, v_claim.result_entity_id, v_claim.correlation_id, true;
    return;
  end if;
  -- After the replay, so a request saved under an earlier payload rule can still be repeated.
  perform crm_private.assert_command_payload(p_operation, p_payload);

  perform set_config('crm.audit_correlation_id', v_correlation_id::text, true);
  perform set_config('crm.audit_reason', case p_operation
    when 'create_contact' then 'record_created'
    when 'create_task' then 'followup_scheduled'
    when 'reschedule_task' then 'followup_rescheduled'
    when 'complete_task' then 'followup_completed'
    when 'update_contact' then 'record_updated'
  end, true);
  -- The sales_id and fixture_run_id defaults read auth.uid() for every role, so
  -- a stale JWT would stamp its user on a service write.
  if v_is_service then
    perform set_config('request.jwt.claims', '', true);
    perform set_config('request.jwt.claim.sub', '', true);
  end if;

  case p_operation
    when 'create_contact' then
      v_entity_type := 'contacts';
      insert into public.contacts (
        first_name, last_name, title, company_id, status, background,
        first_seen, last_seen, tags
      ) values (
        p_payload ->> 'first_name', p_payload ->> 'last_name', p_payload ->> 'title',
        (p_payload ->> 'company_id')::bigint, p_payload ->> 'status', p_payload ->> 'background',
        now(), now(), '{}'
      ) returning id into v_entity_id;
    when 'create_task' then
      v_entity_type := 'tasks';
      insert into public.tasks (contact_id, deal_id, sales_id, text, due_date, type) values (
        (p_payload ->> 'contact_id')::bigint, (p_payload ->> 'deal_id')::bigint,
        (p_payload ->> 'sales_id')::bigint, p_payload ->> 'text',
        (p_payload ->> 'due_date')::timestamptz, coalesce(p_payload ->> 'type', 'none')
      ) returning id, sales_id into v_entity_id, v_owner_id;
      if not exists (select 1 from public.sales where id = v_owner_id and not disabled) then
        raise exception using
          errcode = '22023',
          message = 'follow-up needs an active owner',
          hint = 'crm_followup_owner_invalid';
      end if;
    when 'reschedule_task', 'complete_task' then
      v_entity_type := 'tasks';
      update public.tasks as task set
        due_date = case when p_operation = 'reschedule_task' then (p_payload ->> 'due_date')::timestamptz else task.due_date end,
        done_date = case when p_operation = 'complete_task' then now() end
      where task.id = (p_payload ->> 'task_id')::bigint and task.done_date is null
      returning task.id into v_entity_id;
      if not found then
        raise exception using
          errcode = '22023',
          message = 'open follow-up not found',
          hint = 'crm_followup_not_open';
      end if;
    when 'update_contact' then
      v_entity_type := 'contacts';
      update public.contacts as contact set
        first_name = case when p_payload ? 'first_name' then p_payload ->> 'first_name' else contact.first_name end,
        last_name = case when p_payload ? 'last_name' then p_payload ->> 'last_name' else contact.last_name end,
        title = case when p_payload ? 'title' then p_payload ->> 'title' else contact.title end,
        company_id = case when p_payload ? 'company_id' then (p_payload ->> 'company_id')::bigint else contact.company_id end,
        status = case when p_payload ? 'status' then p_payload ->> 'status' else contact.status end,
        background = case when p_payload ? 'background' then p_payload ->> 'background' else contact.background end
      where contact.id = (p_payload ->> 'contact_id')::bigint
      returning contact.id into v_entity_id;
      if not found then
        raise exception using errcode = 'P0002', message = 'target contact not found';
      end if;
  end case;

  perform set_config('crm.audit_correlation_id', v_prior_correlation, true);
  perform set_config('crm.audit_reason', v_prior_reason, true);
  if v_is_service then
    perform set_config('request.jwt.claims', v_prior_claims, true);
    perform set_config('request.jwt.claim.sub', v_prior_sub, true);
  end if;

  perform crm_private.complete_request_key(
    p_operation, p_request_key, v_request_hash, v_entity_type, v_entity_id, v_correlation_id
  );

  return query select v_entity_type, v_entity_id, v_correlation_id, false;
end;
$$;

-- Offsets are refused because PostgreSQL reads '-05:00' as a POSIX zone, five hours ahead of UTC.
create or replace function public.overdue_tasks(p_time_zone text, p_now timestamptz default now())
returns setof public.tasks
language plpgsql
stable
set search_path = ''
as $$
declare
  v_today date;
begin
  if (p_time_zone ~ '^(UTC|[A-Za-z_]+(/[A-Za-z0-9_+-]+)+)$') is not true then
    raise exception using errcode = '22023', message = 'invalid time zone';
  end if;
  v_today := (p_now at time zone p_time_zone)::date;

  return query
    select *
    from public.tasks as task
    where task.done_date is null
      and (task.due_date at time zone p_time_zone)::date < v_today
    order by task.due_date, task.id;
end;
$$;

revoke all on function public.overdue_tasks(text, timestamptz) from public, anon;
grant execute on function public.overdue_tasks(text, timestamptz) to authenticated, service_role;

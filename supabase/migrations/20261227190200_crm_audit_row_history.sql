alter table public.crm_audit_events
  add column fixture_run_id text,
  add column history_id uuid;

create index crm_audit_events_history_id_idx on public.crm_audit_events (history_id);

-- The history of each row that took an id in this transaction and has no audit event for it yet.
-- Audit triggers fire after the statement, so writes nested in it can reach the row first.
create table crm_private.pending_audit_histories (
  transaction_id xid8 not null default pg_current_xact_id(),
  entity_type text not null,
  entity_id bigint not null,
  history_id uuid not null,
  primary key (transaction_id, entity_id, entity_type)
);

alter table crm_private.pending_audit_histories enable row level security;
revoke all on table crm_private.pending_audit_histories from public, anon, authenticated, service_role;

-- The history of the row the calling audit trigger fired for, or null when it has none yet.
create or replace function crm_private.current_audit_history(p_entity_type text, p_entity_id bigint, p_operation text)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_pending crm_private.pending_audit_histories;
  v_history_id uuid;
begin
  select * into v_pending
  from crm_private.pending_audit_histories
  where transaction_id = pg_current_xact_id()
    and entity_type = p_entity_type
    and entity_id = p_entity_id;

  -- A delete still queued when a new row takes the id belongs to the earlier row.
  if v_pending.history_id is not null and p_operation <> 'DELETE' then
    return v_pending.history_id;
  end if;

  select case when operation <> 'delete' then history_id end
  into v_history_id
  from public.crm_audit_events
  where entity_type = p_entity_type
    and entity_id = p_entity_id
    and history_id is distinct from v_pending.history_id
  order by id desc
  limit 1;

  return v_history_id;
end;
$$;

-- SECURITY DEFINER: API roles have no access to the pending histories.
create or replace function crm_private.reserve_audit_history()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_history_id uuid;
  v_is_taken boolean;
begin
  if tg_op = 'UPDATE' then
    -- A row and its reservation are always written together, so their xmin match. When they differ, the
    -- insert that reserved this id was skipped and the id belongs to a concurrent transaction's row.
    delete from crm_private.pending_audit_histories
    where transaction_id = pg_current_xact_id()
      and entity_type = tg_table_name
      and entity_id = old.id
      and xmin <> old.xmin;

    -- Keeps the xmin equal when this update runs in another subtransaction.
    update crm_private.pending_audit_histories
    set history_id = history_id
    where transaction_id = pg_current_xact_id()
      and entity_type = tg_table_name
      and entity_id = old.id;

    if new.id = old.id then
      return new;
    end if;
    v_history_id := crm_private.current_audit_history(tg_table_name, old.id, tg_op);
  else
    -- ON CONFLICT can keep the row that holds this id. The lock waits for one that is giving it up.
    execute format('select true from %I.%I where id = $1 for key share', tg_table_schema, tg_table_name)
    into v_is_taken
    using new.id;
    if v_is_taken then
      return new;
    end if;
  end if;

  insert into crm_private.pending_audit_histories (entity_type, entity_id, history_id)
  values (tg_table_name, new.id, coalesce(v_history_id, gen_random_uuid()))
  on conflict (transaction_id, entity_id, entity_type) do update
  set history_id = excluded.history_id;

  return new;
end;
$$;

create or replace function crm_private.record_crm_audit_event()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_operation text := lower(tg_op);
  v_row jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  v_reason text := coalesce(
    nullif(current_setting('crm.audit_reason', true), ''),
    'record_' || case tg_op
      when 'INSERT' then 'created'
      when 'UPDATE' then 'updated'
      else 'deleted'
    end
  );
  v_correlation text := nullif(current_setting('crm.audit_correlation_id', true), '');
  v_user_id uuid := case when current_setting('role') = 'authenticated' then auth.uid() end;
  v_sales_id bigint;
  v_actor_type text;
  v_actor_id text;
  v_changed_fields text[] := '{}';
  v_history_id uuid;
begin
  if not crm_private.is_valid_audit_reason(v_reason) then
    raise exception using errcode = '22023', message = 'invalid crm.audit_reason';
  end if;

  if v_correlation is null then
    v_correlation := gen_random_uuid()::text;
    perform set_config('crm.audit_correlation_id', v_correlation, true);
  elsif v_correlation !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
    raise exception using errcode = '22023', message = 'invalid crm.audit_correlation_id';
  end if;

  if v_user_id is not null then
    -- A signed-in caller must not be able to attribute a write to someone else.
    v_actor_type := case
      when auth.jwt() -> 'app_metadata' ->> 'actor_type' = 'agent' then 'agent'
      else 'human'
    end;
    v_actor_id := v_user_id::text;
    select id into v_sales_id from public.sales where user_id = v_user_id;
  else
    v_actor_type := coalesce(nullif(current_setting('crm.audit_actor_type', true), ''), 'system');
    v_actor_id := coalesce(nullif(current_setting('crm.audit_actor_id', true), ''), 'system');
    if v_actor_type not in ('agent', 'system') then
      raise exception using errcode = '22023', message = 'invalid crm.audit_actor_type';
    end if;
    if v_actor_id !~ '^[A-Za-z0-9][A-Za-z0-9._:@-]{0,63}$' then
      raise exception using errcode = '22023', message = 'invalid crm.audit_actor_id';
    end if;
  end if;

  if tg_op = 'UPDATE' then
    select coalesce(array_agg(field.key order by field.key collate "C"), '{}')
    into v_changed_fields
    from jsonb_each(v_row - 'fts') as field
    where field.value is distinct from to_jsonb(old) -> field.key;
  end if;

  if tg_op = 'INSERT' or 'id' = any(v_changed_fields) then
    delete from crm_private.pending_audit_histories
    where transaction_id = pg_current_xact_id()
      and entity_type = tg_table_name
      and entity_id = new.id
    returning history_id into v_history_id;
  else
    v_history_id := crm_private.current_audit_history(tg_table_name, old.id, tg_op);
  end if;

  if 'fixture_run_id' = any(v_changed_fields) then
    update public.crm_audit_events
    set fixture_run_id = v_row ->> 'fixture_run_id'
    where history_id = v_history_id;
  end if;

  insert into public.crm_audit_events (
    actor_type, actor_user_id, actor_sales_id, actor_id,
    operation, entity_type, entity_id, reason, correlation_id, changed_fields, fixture_run_id, history_id
  ) values (
    v_actor_type, v_user_id, v_sales_id, v_actor_id,
    v_operation, tg_table_name, (v_row ->> 'id')::bigint, v_reason,
    v_correlation::uuid, v_changed_fields, v_row ->> 'fixture_run_id',
    coalesce(v_history_id, gen_random_uuid())
  );

  return null;
end;
$$;

revoke all on function crm_private.current_audit_history(text, bigint, text) from public, anon, authenticated, service_role;

revoke all on function crm_private.reserve_audit_history() from public, anon, authenticated, service_role;

do $$
declare
  v_table text;
begin
  foreach v_table in array array[
    'companies', 'contacts', 'contact_notes', 'deals', 'deal_notes',
    'tasks', 'tags', 'sales', 'configuration'
  ] loop
    execute format(
      'create or replace trigger zzz_reserve_audit_history before insert or update on public.%I '
      'for each row execute function crm_private.reserve_audit_history()',
      v_table
    );
  end loop;
end;
$$;

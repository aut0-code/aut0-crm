-- Closed vocabulary: a pattern check could still let a person's name through.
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
    'membership_change', 'contact_merge', 'import_sync',
    'config_change', 'system_sync'
  ]), false);
$$;

revoke all on function crm_private.is_valid_audit_reason(text) from public, anon;

-- Actor columns are snapshots without foreign keys, so history outlives the
-- sales and auth.users rows it names.
create table if not exists public.crm_audit_events (
  id bigint generated always as identity primary key,
  occurred_at timestamptz not null default now(),
  actor_type text not null check (actor_type in ('human', 'agent', 'system')),
  actor_user_id uuid,
  actor_sales_id bigint,
  actor_id text not null check (actor_id ~ '^[A-Za-z0-9][A-Za-z0-9._:@-]{0,63}$'),
  operation text not null check (operation in ('insert', 'update', 'delete')),
  entity_type text not null check (entity_type in (
    'companies', 'contacts', 'contact_notes', 'deals', 'deal_notes',
    'tasks', 'tags', 'sales', 'configuration'
  )),
  entity_id bigint not null,
  reason text not null check (crm_private.is_valid_audit_reason(reason)),
  correlation_id uuid not null,
  changed_fields text[] not null default '{}'
);

create index if not exists crm_audit_events_entity_idx
  on public.crm_audit_events (entity_type, entity_id, occurred_at desc);
create index if not exists crm_audit_events_correlation_id_idx
  on public.crm_audit_events (correlation_id);

alter table public.crm_audit_events enable row level security;

revoke all on table public.crm_audit_events from public, anon, authenticated, service_role;
revoke all on sequence public.crm_audit_events_id_seq from public, anon, authenticated, service_role;
grant select on table public.crm_audit_events to authenticated, service_role;

drop policy if exists "Active members read audit events" on public.crm_audit_events;
create policy "Active members read audit events"
  on public.crm_audit_events
  for select
  to authenticated
  using ((select crm_private.is_crm_member()));

-- SECURITY DEFINER: API roles have no write grant on the log.
-- Rejected crm.audit_* settings raise fixed messages, because a CHECK violation
-- would echo the value in its "Failing row contains" detail.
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
  v_user_id uuid := auth.uid();
  v_sales_id bigint;
  v_actor_type text;
  v_actor_id text;
  v_changed_fields text[] := '{}';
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

  insert into public.crm_audit_events (
    actor_type, actor_user_id, actor_sales_id, actor_id,
    operation, entity_type, entity_id, reason, correlation_id, changed_fields
  ) values (
    v_actor_type, v_user_id, v_sales_id, v_actor_id,
    v_operation, tg_table_name, (v_row ->> 'id')::bigint, v_reason,
    v_correlation::uuid, v_changed_fields
  );

  return null;
end;
$$;

revoke all on function crm_private.record_crm_audit_event() from public, anon, authenticated;

do $$
declare
  v_table text;
begin
  foreach v_table in array array[
    'companies', 'contacts', 'contact_notes', 'deals', 'deal_notes',
    'tasks', 'tags', 'sales', 'configuration'
  ] loop
    execute format(
      'create or replace trigger %I after insert or update or delete on public.%I '
      'for each row execute function crm_private.record_crm_audit_event()',
      'crm_audit_' || v_table, v_table
    );
  end loop;
end;
$$;

alter table public.crm_audit_events
  add column fixture_run_id text,
  add column history_id uuid;

create index crm_audit_events_history_id_idx on public.crm_audit_events (history_id);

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

  if tg_op <> 'INSERT' then
    select case when operation <> 'delete' then history_id end
    into v_history_id
    from public.crm_audit_events
    where entity_type = tg_table_name and entity_id = old.id
    order by id desc
    limit 1;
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

-- principal_id and result_entity_id are snapshots without foreign keys, so a
-- key outlives the account and the record it names.
create table if not exists public.crm_request_keys (
  principal_id text not null
    constraint crm_request_keys_principal_id_check
    check (principal_id ~ '^(user:[0-9a-f-]{36}|service:[A-Za-z0-9][A-Za-z0-9._:@-]{0,63})$'),
  operation text not null
    constraint crm_request_keys_operation_check
    check (operation ~ '^[a-z][a-z0-9_]{1,63}$'),
  request_key text not null
    constraint crm_request_keys_request_key_check
    check (request_key ~ '^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$'),
  request_hash text not null
    constraint crm_request_keys_request_hash_check
    check (request_hash ~ '^[0-9a-f]{64}$'),
  result_entity_type text not null
    constraint crm_request_keys_result_entity_type_check
    check (result_entity_type in (
      'companies', 'contacts', 'contact_notes', 'deals', 'deal_notes',
      'tasks', 'tags', 'sales', 'configuration'
    )),
  result_entity_id bigint not null,
  correlation_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (principal_id, operation, request_key)
);

create index if not exists crm_request_keys_principal_created_idx
  on public.crm_request_keys (principal_id, created_at desc);

alter table public.crm_request_keys enable row level security;

revoke all on table public.crm_request_keys from public, anon, authenticated, service_role;
grant select on table public.crm_request_keys to authenticated, service_role;

drop policy if exists "Active members read own request keys" on public.crm_request_keys;
create policy "Active members read own request keys"
  on public.crm_request_keys
  for select
  to authenticated
  using (
    (select crm_private.is_crm_member())
    and principal_id = 'user:' || (select auth.uid())::text
  );

-- auth.uid() counts only for the authenticated role, because a service
-- connection can carry a stale JWT.
create or replace function crm_private.current_request_principal()
returns text
language plpgsql
stable
set search_path = ''
as $$
declare
  v_role text := coalesce(nullif(current_setting('role', true), ''), 'none');
  v_actor_id text;
begin
  if v_role = 'authenticated' and auth.uid() is not null and crm_private.is_crm_member() then
    return 'user:' || auth.uid()::text;
  end if;

  if v_role = 'service_role' or (v_role = 'none' and session_user = 'postgres') then
    v_actor_id := coalesce(nullif(current_setting('crm.audit_actor_id', true), ''), 'system');
    if v_actor_id !~ '^[A-Za-z0-9][A-Za-z0-9._:@-]{0,63}$' then
      raise exception using errcode = '22023', message = 'invalid crm.audit_actor_id';
    end if;
    return 'service:' || v_actor_id;
  end if;

  raise exception using errcode = '42501', message = 'unauthorized caller';
end;
$$;

create or replace function crm_private.request_payload_hash(p_payload jsonb)
returns text
language plpgsql
immutable
set search_path = ''
as $$
begin
  if jsonb_typeof(p_payload) is distinct from 'object' then
    raise exception using errcode = '22023', message = 'invalid command payload';
  end if;

  return encode(extensions.digest(convert_to(p_payload::text, 'UTF8'), 'sha256'), 'hex');
end;
$$;

-- SECURITY DEFINER: API roles have no write grant on the ledger. The lock is
-- held until the transaction ends, so a concurrent caller with the same key
-- waits and then reads the committed result.
create or replace function crm_private.claim_request_key(
  p_operation text,
  p_request_key text,
  p_request_hash text
)
returns table (
  replayed boolean,
  result_entity_type text,
  result_entity_id bigint,
  correlation_id uuid
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_principal_id text := crm_private.current_request_principal();
  v_claimed public.crm_request_keys;
begin
  if (
    p_operation ~ '^[a-z][a-z0-9_]{1,63}$'
    and p_request_key ~ '^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$'
    and p_request_hash ~ '^[0-9a-f]{64}$'
  ) is not true then
    raise exception using errcode = '22023', message = 'invalid request key';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    jsonb_build_array('crm_request_key', v_principal_id, p_operation, p_request_key)::text, 0
  ));

  select keys.* into v_claimed
  from public.crm_request_keys as keys
  where keys.principal_id = v_principal_id
    and keys.operation = p_operation
    and keys.request_key = p_request_key;

  if not found then
    return query select false, null::text, null::bigint, null::uuid;
    return;
  end if;

  if v_claimed.request_hash <> p_request_hash then
    raise exception using
      errcode = '23505',
      message = 'request key conflict: input differs from original request',
      hint = 'crm_request_key_conflict';
  end if;

  return query select
    true, v_claimed.result_entity_type, v_claimed.result_entity_id, v_claimed.correlation_id;
end;
$$;

-- Constraint failures are raised again with fixed messages, because PostgreSQL's
-- own detail echoes the key and the failing row.
create or replace function crm_private.complete_request_key(
  p_operation text,
  p_request_key text,
  p_request_hash text,
  p_result_entity_type text,
  p_result_entity_id bigint,
  p_correlation_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.crm_request_keys (
    principal_id, operation, request_key, request_hash,
    result_entity_type, result_entity_id, correlation_id
  ) values (
    crm_private.current_request_principal(), p_operation, p_request_key, p_request_hash,
    p_result_entity_type, p_result_entity_id, p_correlation_id
  );
exception
  when unique_violation then
    raise exception using
      errcode = '23505',
      message = 'request key conflict: key already completed',
      hint = 'crm_request_key_conflict';
  when check_violation or not_null_violation then
    raise exception using errcode = '22023', message = 'invalid request key result';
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
      v_optional := array['type'];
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
          when field.key in ('contact_id', 'company_id') then
            jsonb_typeof(field.value) = 'number' and field.value::text ~ '^[1-9][0-9]{0,17}$'
          when field.key in ('first_name', 'text') then
            jsonb_typeof(field.value) = 'string' and field.value #>> '{}' ~ '\S'
          when field.key = 'due_date' then
            jsonb_typeof(field.value) = 'string' and field.value #>> '{}' ~ '^\d{4}-\d{2}-\d{2}'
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
  v_correlation_id uuid := gen_random_uuid();
begin
  v_is_service := crm_private.current_request_principal() like 'service:%';
  v_request_hash := crm_private.request_payload_hash(p_payload);
  perform crm_private.assert_command_payload(p_operation, p_payload);

  select * into v_claim
  from crm_private.claim_request_key(p_operation, p_request_key, v_request_hash);
  if v_claim.replayed then
    return query select
      v_claim.result_entity_type, v_claim.result_entity_id, v_claim.correlation_id, true;
    return;
  end if;

  perform set_config('crm.audit_correlation_id', v_correlation_id::text, true);
  perform set_config('crm.audit_reason', case p_operation
    when 'create_contact' then 'record_created'
    when 'create_task' then 'followup_scheduled'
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
      insert into public.tasks (contact_id, text, due_date, type) values (
        (p_payload ->> 'contact_id')::bigint, p_payload ->> 'text',
        (p_payload ->> 'due_date')::timestamptz, coalesce(p_payload ->> 'type', 'none')
      ) returning id into v_entity_id;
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

revoke all on function crm_private.current_request_principal() from public, anon;
grant execute on function crm_private.current_request_principal() to authenticated, service_role;

revoke all on function crm_private.request_payload_hash(jsonb) from public, anon;
grant execute on function crm_private.request_payload_hash(jsonb) to authenticated, service_role;

revoke all on function crm_private.claim_request_key(text, text, text) from public, anon;
grant execute on function crm_private.claim_request_key(text, text, text) to authenticated, service_role;

revoke all on function crm_private.complete_request_key(text, text, text, text, bigint, uuid) from public, anon;
grant execute on function crm_private.complete_request_key(text, text, text, text, bigint, uuid) to authenticated, service_role;

revoke all on function crm_private.assert_command_payload(text, jsonb) from public, anon;
grant execute on function crm_private.assert_command_payload(text, jsonb) to authenticated, service_role;

revoke all on function public.execute_crm_command(text, text, jsonb) from public, anon;
grant execute on function public.execute_crm_command(text, text, jsonb) to authenticated, service_role;

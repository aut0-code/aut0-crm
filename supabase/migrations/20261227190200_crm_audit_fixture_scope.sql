alter table public.crm_audit_events
  add column fixture_run_id text,
  add column history_id uuid not null default gen_random_uuid();
alter table public.crm_audit_events alter column history_id drop default;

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

create temporary table audited_rows as
  select 'companies' as entity_type, id, fixture_run_id, null::uuid as user_id from public.companies
  union all select 'contacts', id, fixture_run_id, null from public.contacts
  union all select 'contact_notes', id, fixture_run_id, null from public.contact_notes
  union all select 'deals', id, fixture_run_id, null from public.deals
  union all select 'deal_notes', id, fixture_run_id, null from public.deal_notes
  union all select 'tasks', id, fixture_run_id, null from public.tasks
  union all select 'tags', id, fixture_run_id, null from public.tags
  union all select 'sales', id, fixture_run_id, user_id from public.sales;

-- One span per stay of a row at an id: an insert or a change to that id opens it, a delete closes it.
create temporary table audit_spans as
with numbered as (
  select id, entity_type, entity_id, operation, changed_fields,
    count(*) filter (where operation = 'insert' or 'id' = any(changed_fields)) over events_at_id
      + count(*) filter (where operation = 'delete') over (
        events_at_id rows between unbounded preceding and 1 preceding
      ) as span
  from public.crm_audit_events
  window events_at_id as (partition by entity_type, entity_id order by id)
), spans as (
  select entity_type, entity_id, gen_random_uuid() as history_id,
    min(id) as first_event_id,
    max(id) as last_event_id,
    lead(min(id)) over (partition by entity_type, entity_id order by min(id)) as next_span_event_id,
    bool_or(operation = 'insert') as is_created,
    bool_or('id' = any(changed_fields)) as is_moved_in,
    bool_or(operation = 'delete') as is_deleted
  from numbered
  group by entity_type, entity_id, span
)
select s.*, r.id is not null as is_live, r.fixture_run_id, r.user_id
from spans s
left join audited_rows r
  on r.entity_type = s.entity_type and r.id = s.entity_id
  and s.next_span_event_id is null and not s.is_deleted;

-- The old log does not name the id a row moved away from. For sales rows, a user's own writes do.
update audit_spans s
set user_id = e.actor_user_id
from public.crm_audit_events e
where s.entity_type = 'sales' and not s.is_live and not s.is_deleted
  and e.actor_sales_id = s.entity_id
  and e.id > s.first_event_id
  and (s.next_span_event_id is null or e.id < s.next_span_event_id);

-- Otherwise pair them by creation order, newest first: sign-up creates sales rows in auth.users order,
-- and only the oldest users can predate the log. Never-updated users keep insertion order in ctid.
with unclaimed_inserts as (
  select first_event_id, row_number() over (order by first_event_id desc) as position
  from audit_spans
  where entity_type = 'sales' and is_created and not is_live and not is_deleted and user_id is null
), moved_users as (
  select s.user_id, row_number() over (order by u.created_at desc nulls last, u.ctid desc) as position
  from audit_spans s
  join auth.users u on u.id = s.user_id
  where s.entity_type = 'sales' and s.is_live and s.is_moved_in
    and not exists (select from audit_spans c where c.user_id = s.user_id and c.is_created)
)
update audit_spans s
set user_id = m.user_id
from unclaimed_inserts i
join moved_users m using (position)
where s.first_event_id = i.first_event_id;

-- Join each span a row moved away from to that row's later history, latest first so chains resolve.
do $$
declare
  v_span record;
begin
  for v_span in
    select * from audit_spans
    where not is_live and not is_deleted
    order by first_event_id desc
  loop
    update audit_spans
    set history_id = coalesce(
      (select history_id from audit_spans
       where entity_type = 'sales' and is_live and user_id = v_span.user_id),
      (select history_id from audit_spans
       where entity_type = v_span.entity_type and is_moved_in and first_event_id > v_span.last_event_id
       order by first_event_id
       limit 1),
      history_id
    )
    where first_event_id = v_span.first_event_id;
  end loop;
end;
$$;

update public.crm_audit_events e
set history_id = s.history_id
from audit_spans s
where e.entity_type = s.entity_type and e.entity_id = s.entity_id
  and e.id between s.first_event_id and s.last_event_id;

-- Live rows name their run. For the rest, RLS let users write only in their own run, so a writer's run
-- at that moment is the row's run. The log dates each change of a user's run but not its value: the
-- latest value is on the sales row, and earlier ones come from live rows the user wrote meanwhile.
with writes as (
  select distinct e.history_id, e.actor_user_id as user_id, (
    select count(*) from public.crm_audit_events c
    where c.history_id = u.history_id and c.id < e.id and 'fixture_run_id' = any(c.changed_fields)
  ) as run_changes
  from public.crm_audit_events e
  join audit_spans u on u.entity_type = 'sales' and u.is_live and u.user_id = e.actor_user_id
  where e.entity_type not in ('sales', 'configuration')
), user_runs as (
  select user_id, run_changes, min(fixture_run_id) as fixture_run_id
  from (
    select s.user_id, s.fixture_run_id, (
      select count(*) from public.crm_audit_events c
      where c.history_id = s.history_id and 'fixture_run_id' = any(c.changed_fields)
    ) as run_changes
    from audit_spans s
    where s.entity_type = 'sales' and s.is_live
    union all
    select w.user_id, s.fixture_run_id, w.run_changes
    from writes w
    join audit_spans s using (history_id)
    where s.is_live
  ) as known
  group by user_id, run_changes
  having count(distinct coalesce(fixture_run_id, '')) = 1
), history_runs as (
  select history_id, fixture_run_id from audit_spans where is_live
  union all
  select w.history_id, min(r.fixture_run_id)
  from writes w
  join user_runs r using (user_id, run_changes)
  where not exists (select from audit_spans s where s.history_id = w.history_id and s.is_live)
  group by w.history_id
  having count(distinct coalesce(r.fixture_run_id, '')) = 1
)
update public.crm_audit_events e
set fixture_run_id = h.fixture_run_id
from history_runs h
where e.history_id = h.history_id and h.fixture_run_id is not null;

drop table audit_spans, audited_rows;

alter policy "Active members read audit events" on public.crm_audit_events using (
  (select crm_private.is_crm_member())
  and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id())
);

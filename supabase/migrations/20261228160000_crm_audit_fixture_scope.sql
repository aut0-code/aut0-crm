do $$
begin
  -- The policy change needs this lock. Taking a weaker one first could deadlock with a concurrent write.
  lock table public.crm_audit_events in access exclusive mode;

  create temporary table row_histories as
  with live_rows as (
    select 'companies' as entity_type, id, fixture_run_id, null::uuid as user_id from public.companies
    union all select 'contacts', id, fixture_run_id, null from public.contacts
    union all select 'contact_notes', id, fixture_run_id, null from public.contact_notes
    union all select 'deals', id, fixture_run_id, null from public.deals
    union all select 'deal_notes', id, fixture_run_id, null from public.deal_notes
    union all select 'tasks', id, fixture_run_id, null from public.tasks
    union all select 'tags', id, fixture_run_id, null from public.tags
    union all select 'sales', id, fixture_run_id, user_id from public.sales
  ), latest_events as (
    select distinct on (entity_type, entity_id) entity_type, entity_id, history_id
    from public.crm_audit_events
    where operation <> 'delete'
    order by entity_type, entity_id, id desc
  ), live_histories as (
    select e.history_id, r.fixture_run_id, r.user_id
    from live_rows r
    join latest_events e on e.entity_type = r.entity_type and e.entity_id = r.id
  )
  select h.history_id, h.last_event_id, l.user_id,
    coalesce(h.recorded_run_id, l.fixture_run_id) as fixture_run_id,
    h.recorded_run_id is not null or l.history_id is not null as is_run_known
  from (
    select history_id,
      max(id) as last_event_id,
      max(fixture_run_id) as recorded_run_id
    from public.crm_audit_events
    group by history_id
  ) h
  left join live_histories l using (history_id);

  -- RLS lets users write only rows in their own run, and only a sales row can change run. So each write ties
  -- the row's run to the writer's at that moment.
  create temporary table user_writes as
  with sales_events as (
    select id, entity_id, history_id, lead(id) over (partition by entity_id order by id) as next_id
    from public.crm_audit_events
    where entity_type = 'sales' and operation <> 'delete'
  )
  select e.id as event_id, e.history_id, e.actor_user_id as user_id, s.history_id as sales_history_id
  from public.crm_audit_events e
  left join sales_events s
    on s.entity_id = e.actor_sales_id and s.id < e.id and (s.next_id is null or e.id < s.next_id)
  where e.actor_sales_id is not null and e.entity_type not in ('sales', 'configuration');

  update row_histories h
  set user_id = w.user_id
  from user_writes w
  where h.history_id = w.sales_history_id and h.user_id is null;

  -- The log dates each change of a user's run but not its value, so number the periods between changes.
  create temporary table run_periods as
  with run_changes as materialized (
    select h.user_id, e.id as event_id
    from row_histories h
    join public.crm_audit_events e using (history_id)
    where h.user_id is not null and (e.operation = 'insert' or 'fixture_run_id' = any(e.changed_fields))
  ), evidence as (
    select history_id, user_id, event_id from user_writes
    union all
    select history_id, user_id, last_event_id from row_histories where user_id is not null
  )
  select distinct history_id, user_id, (
    select count(*) from run_changes c where c.user_id = v.user_id and c.event_id <= v.event_id
  ) as period
  from evidence v;

  loop
    with period_runs as (
      select p.user_id, p.period, min(h.fixture_run_id) as fixture_run_id
      from run_periods p
      join row_histories h using (history_id)
      where h.is_run_known
      group by p.user_id, p.period
      having count(distinct coalesce(h.fixture_run_id, '')) = 1
    ), inferred as (
      select p.history_id, min(r.fixture_run_id) as fixture_run_id
      from run_periods p
      join period_runs r using (user_id, period)
      group by p.history_id
      having count(distinct coalesce(r.fixture_run_id, '')) = 1
    )
    update row_histories h
    set fixture_run_id = i.fixture_run_id, is_run_known = true
    from inferred i
    where h.history_id = i.history_id and not h.is_run_known;
    exit when not found;
  end loop;

  update public.crm_audit_events e
  set fixture_run_id = h.fixture_run_id
  from row_histories h
  where e.history_id = h.history_id and e.fixture_run_id is null and h.fixture_run_id is not null;

  drop table run_periods, user_writes, row_histories;

  alter policy "Active members read audit events" on public.crm_audit_events using (
    (select crm_private.is_crm_member())
    and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id())
  );
end;
$$;

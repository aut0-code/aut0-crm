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
    -- A member with no events has kept the same row and run since before the log, so give that row a history too.
    select coalesce(e.history_id, gen_random_uuid()) as history_id, r.fixture_run_id, r.user_id
    from live_rows r
    left join latest_events e on e.entity_type = r.entity_type and e.entity_id = r.id
    where e.history_id is not null or r.user_id is not null
  )
  select history_id, h.last_event_id, l.user_id,
    coalesce(h.recorded_run_id, l.fixture_run_id) as fixture_run_id,
    h.recorded_run_id is not null or l.history_id is not null as is_run_known
  from (
    select history_id,
      max(id) as last_event_id,
      max(fixture_run_id) as recorded_run_id
    from public.crm_audit_events
    group by history_id
  ) h
  full join live_histories l using (history_id);

  -- RLS lets users write only rows in their own run, and only a sales row can change run. So each write ties
  -- the row's run to the writer's at that moment.
  create temporary table user_writes as
  with numbered_events as (
    select *, row_number() over (partition by entity_id order by id) as position
    from public.crm_audit_events
    where entity_type = 'sales'
  ), sales_events as (
    -- When the first event at an id is not an arrival, its row held the id since before the log. An update
    -- could instead be nested in an arrival, which is logged after it in the same transaction.
    select e.id, e.entity_id, e.history_id, lead(e.id) over (partition by e.entity_id order by e.id) as next_id,
      e.position = 1 and (e.operation = 'delete' or not exists (
        select from numbered_events a
        where a.entity_id = e.entity_id and (a.operation = 'insert' or 'id' = any(a.changed_fields))
          and a.correlation_id = e.correlation_id and a.occurred_at = e.occurred_at
      )) as is_older_than_log
    from numbered_events e
    where e.operation <> 'delete' or e.position = 1
  )
  select e.id as event_id, e.history_id, e.actor_user_id as user_id, e.actor_sales_id,
    s.history_id as sales_history_id
  from public.crm_audit_events e
  left join sales_events s
    on s.entity_id = e.actor_sales_id and (s.id < e.id or s.is_older_than_log)
    and (s.next_id is null or e.id < s.next_id)
  where e.actor_sales_id is not null and e.entity_type not in ('sales', 'configuration');

  update row_histories h
  set user_id = w.user_id
  from user_writes w
  where h.history_id = w.sales_history_id and h.user_id is null;

  -- A row older than the log that moved before its next event left its old id only in its user's writes. That
  -- user owns the later move, or event at the old id, when only one history without an owner has one.
  update row_histories h
  set user_id = o.user_id
  from (
    select w.user_id, (array_agg(distinct c.history_id))[1] as history_id
    from (
      select user_id, actor_sales_id, max(event_id) as event_id
      from user_writes
      where sales_history_id is null and user_id not in (select user_id from row_histories where user_id is not null)
      group by user_id, actor_sales_id
    ) w
    join public.crm_audit_events c
      on c.entity_type = 'sales' and c.id > w.event_id
      and ('id' = any(c.changed_fields) or c.entity_id = w.actor_sales_id)
    join row_histories r on r.history_id = c.history_id and r.user_id is null
    where not exists (
      select from public.crm_audit_events i where i.history_id = c.history_id and i.operation = 'insert'
    )
    group by w.user_id
    having count(distinct c.history_id) = 1
  ) o
  where h.history_id = o.history_id;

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

do $$
begin
  -- The policy change needs this lock. Taking a weaker one first could deadlock with a concurrent write.
  lock table public.crm_audit_events in access exclusive mode;

  -- #227 gave an update its own history when the row leaving its id or the one arriving next could have made it.
  -- The arriving row fits only if one statement did all of it, so the update joins the row that held the id.
  with undecided as (
    select id, entity_type, entity_id
    from public.crm_audit_events e
    where operation = 'update' and 'id' <> all(changed_fields)
      and not exists (select from public.crm_audit_events o where o.history_id = e.history_id and o.id <> e.id)
      and exists (
        select from public.crm_audit_events a
        where a.entity_type = e.entity_type and a.entity_id = e.entity_id and a.id > e.id
          and (a.operation = 'insert' or 'id' = any(a.changed_fields))
          and a.correlation_id = e.correlation_id and a.occurred_at = e.occurred_at
      )
  ), earlier_rows as (
    select u.id, p.history_id
    from undecided u
    cross join lateral (
      select e.history_id, e.operation
      from public.crm_audit_events e
      where e.entity_type = u.entity_type and e.entity_id = u.entity_id and e.id < u.id
        and not exists (select from undecided o where o.id = e.id)
      order by e.id desc
      limit 1
    ) p
    where p.operation <> 'delete'
  )
  update public.crm_audit_events e
  set history_id = r.history_id
  from earlier_rows r
  where e.id = r.id;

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
  select id as event_id, history_id, actor_user_id as user_id, actor_sales_id as sales_id
  from public.crm_audit_events
  where actor_sales_id is not null and entity_type not in ('sales', 'configuration');

  -- One stay per time a row held a sales id. The first row there may be older than the log, so it has no arrival.
  create temporary table sales_stays as
  with arrivals as (
    select entity_id as sales_id, id as arrival_id, history_id
    from public.crm_audit_events
    where entity_type = 'sales' and (operation = 'insert' or 'id' = any(changed_fields))
    union all
    select sales_id, 0, null
    from (
      select entity_id as sales_id from public.crm_audit_events where entity_type = 'sales'
      union select sales_id from user_writes
    ) ids
  )
  select sales_id, arrival_id, lead(arrival_id) over w as next_arrival_id, lead(history_id) over w as next_history_id
  from arrivals
  window w as (partition by sales_id order by arrival_id);

  -- Writes nested in an arrival are logged before it, but in its history.
  create temporary table stay_events as
  select s.sales_id, s.arrival_id, e.id, e.history_id, e.operation, e.changed_fields
  from sales_stays s
  join public.crm_audit_events e
    on e.entity_type = 'sales' and e.entity_id = s.sales_id and e.id >= s.arrival_id
    and (s.next_arrival_id is null or e.id < s.next_arrival_id)
  where e.history_id is distinct from s.next_history_id or exists (
    select from public.crm_audit_events o
    where o.history_id = e.history_id and o.entity_id <> e.entity_id and o.id > e.id and o.id < s.next_arrival_id
  );

  -- Whoever wrote from a sales id had the row that held it then, whatever row they or the id got later.
  create temporary table member_stays as
  select m.*, null::uuid as later_history_id, exists (
    select from stay_events e where e.sales_id = m.sales_id and e.arrival_id = m.arrival_id and e.operation = 'delete'
  ) or exists (
    select from public.sales r where r.id = m.sales_id and m.next_arrival_id is null
  ) or exists (
    select from stay_events e
    join public.crm_audit_events o using (history_id)
    where e.sales_id = m.sales_id and e.arrival_id = m.arrival_id
      and o.id > m.last_event_id and 'id' = any(o.changed_fields)
  ) as is_end_known
  from (
    select w.user_id, s.sales_id, s.arrival_id, s.next_arrival_id, greatest(max(w.event_id), (
      select max(e.id) from stay_events e where e.sales_id = s.sales_id and e.arrival_id = s.arrival_id
    )) as last_event_id
    from user_writes w
    join sales_stays s
      on s.sales_id = w.sales_id and w.event_id > s.arrival_id
      and (s.next_arrival_id is null or w.event_id < s.next_arrival_id)
    group by w.user_id, s.sales_id, s.arrival_id, s.next_arrival_id
  ) m;

  update row_histories h
  set user_id = m.user_id
  from member_stays m
  join stay_events e using (sales_id, arrival_id)
  where h.history_id = e.history_id and h.user_id is null;

  -- The log gives a move only its new id. A stay without a known end ended in one of the moves from an unknown
  -- id before the next arrival. Another user's history can't continue it, nor can one with an event after
  -- the user's next insert, because a user has one sales row at a time. A history that just stops may have moved again.
  create temporary table unsourced_moves as
  select history_id, min(id) filter (where 'id' = any(changed_fields)) as event_id
  from public.crm_audit_events e
  where entity_type = 'sales'
    and not exists (select from stay_events o where o.history_id = e.history_id and o.arrival_id = 0)
  group by history_id
  having not bool_or(operation = 'insert') and bool_or('id' = any(changed_fields));

  create temporary view possible_moves as
    select m.sales_id, m.arrival_id, c.history_id
    from member_stays m
    join unsourced_moves c
      on c.event_id > m.last_event_id and (m.next_arrival_id is null or c.event_id < m.next_arrival_id)
    join row_histories h on h.history_id = c.history_id and coalesce(h.user_id = m.user_id, true)
    where not m.is_end_known and m.later_history_id is null
      and not exists (select from member_stays o where o.later_history_id = c.history_id)
      and not exists (
        select from row_histories r
        join public.crm_audit_events i using (history_id)
        where r.user_id = m.user_id and i.operation = 'insert' and i.id > m.last_event_id
          and h.last_event_id > i.id
      );

  loop
    update member_stays m
    set later_history_id = p.history_id
    from (
      select sales_id, arrival_id, min(history_id::text)::uuid as history_id
      from possible_moves
      group by sales_id, arrival_id
      having count(*) = 1
    ) p
    where m.sales_id = p.sales_id and m.arrival_id = p.arrival_id;
    exit when not found;

    update row_histories h
    set user_id = m.user_id
    from member_stays m
    where h.history_id = m.later_history_id and h.user_id is null;
  end loop;

  -- When as many stays as histories fit the same moves, the log can't pair them. It need not if they share a run.
  with stay_runs as (
    select m.sales_id, m.arrival_id, min(h.fixture_run_id) as fixture_run_id
    from member_stays m
    join user_writes w
      on w.sales_id = m.sales_id and w.event_id > m.arrival_id and w.event_id <= m.last_event_id
    join row_histories h on h.history_id = w.history_id
    where h.is_run_known and not exists (
      select from stay_events e
      where e.sales_id = m.sales_id and e.arrival_id = m.arrival_id and 'fixture_run_id' = any(e.changed_fields)
        and e.id > w.event_id
    )
    group by m.sales_id, m.arrival_id
    having count(distinct coalesce(h.fixture_run_id, '')) = 1
  ), stay_moves as (
    select sales_id, arrival_id, array_agg(history_id order by history_id) as history_ids
    from possible_moves
    group by sales_id, arrival_id
  ), shared_moves as (
    select m.history_ids, min(r.fixture_run_id) as fixture_run_id
    from stay_moves m
    left join stay_runs r using (sales_id, arrival_id)
    group by m.history_ids
    having count(*) = cardinality(m.history_ids) and count(*) = count(r.fixture_run_id)
      and count(distinct r.fixture_run_id) = 1
  )
  update row_histories h
  set fixture_run_id = s.fixture_run_id, is_run_known = true
  from shared_moves s
  where h.history_id = any(s.history_ids) and not exists (
    select from public.crm_audit_events e
    where e.history_id = any(s.history_ids) and 'fixture_run_id' = any(e.changed_fields)
  );

  create temporary table stay_ranges as
  select sales_id, arrival_id, int8range(arrival_id, max(id), '[]') as event_ids
  from stay_events
  group by sales_id, arrival_id;

  -- A history can have a gap where a move was not linked, so only its stays show which id its user held.
  create temporary table known_stays as
  select distinct h.user_id, s.event_ids
  from row_histories h
  join stay_events e using (history_id)
  join stay_ranges s using (sales_id, arrival_id)
  where h.user_id is not null
  union all
  select user_id, int8range(arrival_id, last_event_id, '[]') from member_stays
  union all
  select r.user_id, int8range(coalesce(max(s.arrival_id), 0), null)
  from public.sales r
  left join sales_stays s on s.sales_id = r.id
  group by r.user_id;

  create temporary table joined_histories as
  select distinct history_id, latest_id
  from (
    select e.history_id, coalesce(m.later_history_id, first_value(e.history_id) over (
      partition by m.sales_id, m.arrival_id order by e.id desc
    )) as latest_id
    from member_stays m
    join stay_events e using (sales_id, arrival_id)
  ) j
  where history_id <> latest_id;

  loop
    update joined_histories j
    set latest_id = l.latest_id
    from joined_histories l
    where l.history_id = j.latest_id;
    exit when not found;
  end loop;

  update public.crm_audit_events e
  set history_id = j.latest_id
  from joined_histories j
  where e.history_id = j.history_id;

  delete from row_histories h using joined_histories j where h.history_id = j.history_id;

  -- The log dates each change of a user's run but not its value, so number the periods between changes. A delete
  -- also ends one, because the user's next insert may not be linked to them. A change to a row of unknown user
  -- counts for every user not known to have held another id during that row's stay.
  create temporary table run_periods as
  with run_changes as materialized (
    select u.user_id, case when e.operation = 'delete' then e.id + 1 else e.id end as event_id
    from public.crm_audit_events e
    join row_histories h using (history_id)
    left join stay_ranges s on s.sales_id = e.entity_id and s.event_ids @> e.id
    join (select distinct user_id from known_stays) u on u.user_id = h.user_id or (h.user_id is null and not exists (
      select from known_stays k where k.user_id = u.user_id and k.event_ids && s.event_ids
    ))
    where e.entity_type = 'sales' and (e.operation <> 'update' or 'fixture_run_id' = any(e.changed_fields))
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

  drop view possible_moves;
  drop table run_periods, joined_histories, known_stays, stay_ranges, unsourced_moves, member_stays, stay_events,
    sales_stays, user_writes, row_histories;

  alter policy "Active members read audit events" on public.crm_audit_events using (
    (select crm_private.is_crm_member())
    and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id())
  );
end;
$$;

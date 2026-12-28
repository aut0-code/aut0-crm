do $$
declare
  v_source bigint;
  v_target bigint;
begin
  lock table public.crm_audit_events in share row exclusive mode;

  -- Recorded histories without an insert continue a row that older events may describe. "kept_id" is the
  -- id that row held when recording began; when it is null, the first recorded move left an unnamed id.
  create temporary table continued_histories as
  select h.entity_type, h.history_id, h.move_event_id, move.entity_id as moved_to_id, (
    select min(e.entity_id)
    from public.crm_audit_events e
    where e.history_id = h.history_id
      and (move.id is null or (e.id < move.id and e.entity_id <> move.entity_id))
  ) as kept_id
  from (
    select entity_type, history_id, min(id) filter (where 'id' = any(changed_fields)) as move_event_id
    from public.crm_audit_events
    where history_id is not null
    group by entity_type, history_id
    having not bool_or(operation = 'insert')
  ) h
  left join public.crm_audit_events move on move.id = h.move_event_id;

  create temporary table audited_rows as
    select 'companies' as entity_type, id from public.companies
    union all select 'contacts', id from public.contacts
    union all select 'contact_notes', id from public.contact_notes
    union all select 'deals', id from public.deals
    union all select 'deal_notes', id from public.deal_notes
    union all select 'tasks', id from public.tasks
    union all select 'tags', id from public.tags
    union all select 'sales', id from public.sales
    union all select 'configuration', id from public.configuration;

  -- One stay per time a row held an id: an insert or a move to the id opens it, a delete closes it.
  -- A stay that is neither deleted nor the id's current row has departed, so some later move continues it.
  create temporary table audit_stays as
  with segments as (
    select *, count(*) filter (where operation = 'delete') over (
      partition by entity_type, entity_id order by id rows between unbounded preceding and 1 preceding
    ) as deletes
    from public.crm_audit_events
    where history_id is null
  ), numbered as (
    -- Writes nested in an insert are logged before it, so after a delete they belong to the next row.
    select *, greatest(least(deletes, 1), count(*) filter (where operation = 'insert' or 'id' = any(changed_fields))
      over (partition by entity_type, entity_id, deletes order by id)) as arrival
    from segments
  ), stays as (
    select entity_type, entity_id,
      min(id) as first_event_id,
      max(id) as last_event_id,
      max(max(id)) over (partition by entity_type, entity_id) as last_event_id_at_id,
      bool_or(operation = 'insert') as is_created,
      bool_or('id' = any(changed_fields)) as is_moved_in,
      bool_or(operation = 'delete') as is_deleted
    from numbered
    group by entity_type, entity_id, deletes, arrival
  )
  select s.entity_type, s.entity_id, s.first_event_id, s.last_event_id, n.next_event_id,
    s.is_created, s.is_moved_in,
    not s.is_deleted and c.history_id is null and (n.next_event_id is not null or r.id is null) as is_departed,
    false as is_current, false as has_target, false as has_source,
    null::uuid as user_id,
    coalesce(c.history_id, gen_random_uuid()) as history_id
  from stays s
  cross join lateral (
    select min(e.id) as next_event_id
    from public.crm_audit_events e
    where e.entity_type = s.entity_type and e.entity_id = s.entity_id and e.id > s.last_event_id
  ) n
  left join continued_histories c
    on c.entity_type = s.entity_type and c.kept_id = s.entity_id
    and s.last_event_id = s.last_event_id_at_id and not s.is_deleted
  left join audited_rows r on r.entity_type = s.entity_type and r.id = s.entity_id;

  insert into audit_stays
  select entity_type, moved_to_id, move_event_id, move_event_id, null, false, true, false, false, false, false, null, history_id
  from continued_histories
  where kept_id is null and moved_to_id is not null;

  update audit_stays s
  set user_id = r.user_id, is_current = true
  from public.sales r
  cross join lateral (
    select id, history_id
    from public.crm_audit_events
    where entity_type = 'sales' and entity_id = r.id and operation <> 'delete'
    order by id desc
    limit 1
  ) e
  where s.entity_type = 'sales' and (
    s.history_id = e.history_id
    or (e.history_id is null and s.entity_id = r.id and e.id between s.first_event_id and s.last_event_id)
  );

  -- A user's own writes name the sales id they had at the time.
  update audit_stays s
  set user_id = e.actor_user_id
  from public.crm_audit_events e
  where s.entity_type = 'sales' and s.is_departed
    and e.actor_sales_id = s.entity_id
    and e.id > s.first_event_id
    and (s.next_event_id is null or e.id < s.next_event_id);

  -- Each departed stay has one move and each move one source, so a stay with a single move left owns it.
  loop
    select s.first_event_id, min(t.first_event_id)
    into v_source, v_target
    from audit_stays s
    join audit_stays t
      on t.entity_type = s.entity_type and t.entity_id <> s.entity_id
      and t.is_moved_in and not t.has_source
      and t.first_event_id > s.last_event_id
      and (s.next_event_id is null or t.first_event_id < s.next_event_id)
      and coalesce(t.user_id = s.user_id, true)
    where s.is_departed and not s.has_target
    group by s.first_event_id
    having count(*) = 1
    order by s.first_event_id desc
    limit 1;
    exit when not found;

    update audit_stays n
    set history_id = t.history_id,
      user_id = coalesce(s.user_id, t.user_id),
      has_target = n.has_target or n.first_event_id = v_source,
      has_source = n.has_source or n.first_event_id = v_target
    from audit_stays s, audit_stays t
    where s.first_event_id = v_source and t.first_event_id = v_target
      and n.history_id in (s.history_id, t.history_id);
  end loop;

  -- Pair the other original sales inserts by creation order, newest first: sign-up creates sales rows in
  -- auth.users order, and only the oldest users can predate the log. Ties need a value that unrelated
  -- updates keep, so never ctid. A deleted row of unknown origin would shift every pair, so then make none.
  with unclaimed_inserts as (
    select history_id, row_number() over (order by first_event_id desc) as position
    from audit_stays s
    where entity_type = 'sales' and is_created and is_departed and user_id is null
      and not exists (select from audit_stays t where t.history_id = s.history_id and not t.is_departed)
  ), moved_users as (
    select s.user_id, row_number() over (order by u.created_at desc nulls last, u.id desc) as position
    from audit_stays s
    join auth.users u on u.id = s.user_id
    where s.is_current and s.is_moved_in
      and not exists (select from audit_stays c where c.user_id = s.user_id and c.is_created)
  )
  update audit_stays s
  set user_id = m.user_id
  from unclaimed_inserts i
  join moved_users m using (position)
  where s.history_id = i.history_id and not exists (
    select from audit_stays d
    where d.entity_type = 'sales' and d.is_moved_in and not d.is_departed and d.user_id is null
      and not exists (select from audit_stays c where c.history_id = d.history_id and c.is_created)
  );

  update audit_stays s
  set history_id = l.history_id
  from audit_stays l
  where l.is_current and l.user_id = s.user_id and not exists (
    select from audit_stays c
    where c.history_id = l.history_id and c.is_created and c.first_event_id > s.first_event_id
  );

  update public.crm_audit_events e
  set history_id = s.history_id
  from audit_stays s
  where e.history_id is null
    and e.entity_type = s.entity_type and e.entity_id = s.entity_id
    and e.id between s.first_event_id and s.last_event_id;

  drop table audit_stays, audited_rows, continued_histories;
end;
$$;

alter table public.crm_audit_events alter column history_id set not null;

do $$
declare
  v_source bigint;
  v_target bigint;
begin
  lock table public.crm_audit_events in share row exclusive mode;

  -- Recorded histories without an insert continue a row that older events may describe. "kept_id" is the
  -- id that row held when recording began; when it is null, the first recorded move left an unnamed id.
  create temporary table continued_histories as
  select h.entity_type, h.history_id, h.move_event_id, h.delete_event_id, move.entity_id as moved_to_id, (
    select min(e.entity_id)
    from public.crm_audit_events e
    where e.history_id = h.history_id
      and (move.id is null or (e.id < move.id and e.entity_id <> move.entity_id))
  ) as kept_id
  from (
    select entity_type, history_id,
      min(id) filter (where 'id' = any(changed_fields)) as move_event_id,
      min(id) filter (where operation = 'delete') as delete_event_id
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

  -- Numbers the rows that held each id. An insert or a move to the id brings the next one.
  create temporary table legacy_events as
  select id, entity_type, entity_id, operation, changed_fields, correlation_id, occurred_at, is_arrival,
    'id' = any(changed_fields) as is_move,
    count(*) filter (where is_arrival) over (partition by entity_type, entity_id order by id) as occupant
  from public.crm_audit_events
  cross join lateral (select operation = 'insert' or 'id' = any(changed_fields) as is_arrival) a
  where history_id is null;

  -- Writes nested in an arrival are logged before it, in the same transaction. Only triggers and cascading
  -- keys make them, so an update of any other field belongs to the earlier row. That row could also have made
  -- a trigger's write if it left the id after it. Then the log fits both rows, so the write keeps its own history.
  update legacy_events e
  set occupant = case
    when exists (
      select from legacy_events d
      where d.entity_type = e.entity_type and d.entity_id = e.entity_id and d.occupant = e.occupant
        and d.operation = 'delete' and d.id < e.id
    ) then a.occupant
    when not e.changed_fields <@ case e.entity_type
      when 'sales' then array['first_name', 'last_name', 'email']
      when 'contacts' then array['company_id', 'last_seen', 'tags']
      when 'contact_notes' then array['contact_id', 'sales_id']
      when 'deals' then array['company_id']
      when 'deal_notes' then array['deal_id']
      when 'tasks' then array['contact_id']
      else '{}'
    end then e.occupant
    when not exists (
      select from legacy_events d
      where d.correlation_id = e.correlation_id and d.occurred_at = e.occurred_at and d.entity_type = e.entity_type
        and d.id > e.id and d.id < a.id
        and case when d.entity_id = e.entity_id then d.operation = 'delete' else d.is_move end
    ) then a.occupant
  end
  from legacy_events a
  where a.is_arrival and not e.is_arrival and e.operation = 'update'
    and a.entity_type = e.entity_type and a.entity_id = e.entity_id and a.occupant = e.occupant + 1
    and a.correlation_id = e.correlation_id and a.occurred_at = e.occurred_at;

  -- One stay per time a row held an id. A stay that is neither deleted nor the id's current row has
  -- departed, so some later move continues it.
  create temporary table audit_stays as
  with stays as (
    select entity_type, entity_id, occupant,
      min(id) as first_event_id,
      max(id) as last_event_id,
      max(max(id)) over (partition by entity_type, entity_id) as last_event_id_at_id,
      bool_or(operation = 'insert') as is_created,
      bool_or(is_move) as is_moved_in,
      max(id) filter (where operation = 'delete') as delete_event_id
    from legacy_events
    where occupant is not null
    group by entity_type, entity_id, occupant
  )
  select s.entity_type, s.entity_id, s.occupant, s.first_event_id, s.last_event_id, n.next_arrival_id,
    s.is_created, s.is_moved_in, coalesce(s.delete_event_id, c.delete_event_id) as delete_event_id,
    s.delete_event_id is null and c.history_id is null and (n.next_arrival_id is not null or r.id is null) as is_departed,
    false as is_current, false as has_target, false as has_source,
    null::uuid as user_id,
    coalesce(c.history_id, gen_random_uuid()) as history_id
  from stays s
  cross join lateral (
    select min(e.id) as next_arrival_id
    from public.crm_audit_events e
    where e.entity_type = s.entity_type and e.entity_id = s.entity_id and e.id > s.last_event_id
      and (e.operation = 'insert' or 'id' = any(e.changed_fields))
  ) n
  left join continued_histories c
    on c.entity_type = s.entity_type and c.kept_id = s.entity_id
    and s.last_event_id = s.last_event_id_at_id and s.delete_event_id is null
  left join audited_rows r on r.entity_type = s.entity_type and r.id = s.entity_id;

  insert into audit_stays
  select entity_type, moved_to_id, null, move_event_id, move_event_id, null,
    false, true, delete_event_id, false, false, false, false, null, history_id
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
    or (e.history_id is null and s.entity_id = r.id and e.id = s.last_event_id)
  );

  -- A user's own writes name the sales id they had at the time.
  update audit_stays s
  set user_id = e.actor_user_id
  from public.crm_audit_events e
  where s.entity_type = 'sales' and (s.is_departed or s.delete_event_id is not null)
    and e.actor_sales_id = s.entity_id
    and e.id > s.first_event_id
    and (s.next_arrival_id is null or e.id < s.next_arrival_id);

  -- A user has one sales row at a time, so an insert or delete of it separates two rows.
  create temporary view sales_row_changes as
    select user_id, first_event_id as event_id, false as is_delete from audit_stays
    where entity_type = 'sales' and is_created
    union all
    select user_id, delete_event_id, true from audit_stays
    where entity_type = 'sales' and delete_event_id is not null;

  -- Each departed stay has one move and each move one source, so a stay with a single move left owns it.
  loop
    select s.first_event_id, min(t.first_event_id)
    into v_source, v_target
    from audit_stays s
    join audit_stays t
      on t.entity_type = s.entity_type and t.entity_id <> s.entity_id
      and t.is_moved_in and not t.has_source
      and t.first_event_id > s.last_event_id
      and (s.next_arrival_id is null or t.first_event_id < s.next_arrival_id)
      and coalesce(t.user_id = s.user_id, true)
    where s.is_departed and not s.has_target and not exists (
      select from sales_row_changes c
      where s.entity_type = 'sales' and c.user_id = coalesce(s.user_id, t.user_id)
        and c.event_id > s.first_event_id and c.event_id <= t.first_event_id
    )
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
  -- updates keep, so never ctid. A deleted row can shift every pair, if its own insert is unknown or a
  -- later insert could have replaced it, so then make none.
  with unclaimed_inserts as (
    select history_id, first_event_id, row_number() over (order by first_event_id desc) as position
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
    join audit_stays h on h.history_id = d.history_id
    where d.entity_type = 'sales' and d.delete_event_id is not null and (
      (h.is_moved_in and not h.has_source)
      or (
        exists (select from unclaimed_inserts r where r.first_event_id > d.delete_event_id)
        and (d.user_id is null or exists (select from public.sales r where r.user_id = d.user_id))
      )
    )
  );

  update audit_stays s
  set history_id = l.history_id
  from audit_stays l
  where l.is_current and l.user_id = s.user_id and not exists (
    select from sales_row_changes c
    where c.user_id = s.user_id and c.event_id > s.first_event_id and c.event_id <= l.first_event_id
  ) and not exists (
    select from sales_row_changes d
    join sales_row_changes c on c.event_id > d.event_id
    where d.is_delete and d.user_id is null and d.event_id > s.first_event_id
      and not c.is_delete and c.user_id is null and c.event_id <= l.first_event_id
  );

  update public.crm_audit_events e
  set history_id = coalesce(s.history_id, gen_random_uuid())
  from legacy_events l
  left join audit_stays s using (entity_type, entity_id, occupant)
  where e.id = l.id;

  drop view sales_row_changes;
  drop table audit_stays, legacy_events, audited_rows, continued_histories;
end;
$$;

alter table public.crm_audit_events alter column history_id set not null;

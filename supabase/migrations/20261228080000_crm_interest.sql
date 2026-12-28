alter table public.crm_activity_events
  add column if not exists interest text
    constraint crm_activity_events_interest_check
    check (interest in ('expressed', 'meeting_accepted')),
  drop constraint if exists crm_activity_events_interest_source_check,
  add constraint crm_activity_events_interest_source_check
    check (interest is null or direction = 'inbound' or channel in ('call', 'meeting'));

-- Logs the event through log_crm_activity, then marks its interest once. An event that is already
-- logged can be marked later, such as an invitation that is accepted.
-- An event that names no deal gets a null deal_id when its person is unknown or has several open
-- deals. When the event names a practice, only that practice's deals count. A replay returns the
-- event as stored: it never adds a person or reopens a deleted deal.
-- SECURITY DEFINER: API roles cannot write interest or deal_id on an event.
create or replace function public.log_crm_interest(p_event jsonb)
returns table (event_id bigint, deal_id bigint, replayed boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_interest constant text := p_event ->> 'interest';
  v_event_id bigint;
  v_event public.crm_activity_events;
  v_contact public.contacts;
  v_company_id bigint;
  v_open_deal_ids bigint[];
begin
  if (v_interest in ('expressed', 'meeting_accepted')) is not true then
    raise exception using errcode = '22023', message = 'invalid activity event', hint = 'crm_activity_invalid';
  end if;

  select logged.event_id into strict v_event_id from public.log_crm_activity(p_event - 'interest') as logged;
  select * into strict v_event from public.crm_activity_events where id = v_event_id for update;

  if v_event.interest is not null then
    return query select v_event.id, v_event.deal_id, true;
    return;
  end if;

  v_event.company_id := coalesce(v_event.company_id, (p_event ->> 'company_id')::bigint);
  v_event.deal_id := coalesce(v_event.deal_id, (p_event ->> 'deal_id')::bigint);
  if v_event.deal_id is null and v_event.contact_id is not null then
    -- The lock makes a concurrent interest event from the same contact wait for this deal.
    select * into strict v_contact from public.contacts where id = v_event.contact_id for no key update;

    v_open_deal_ids := array(
      select deal.id
      from public.deals as deal
      where deal.contact_ids @> array[v_contact.id]
        and (v_event.company_id is null or deal.company_id = v_event.company_id)
        and deal.archived_at is null
        and deal.stage not in ('won', 'lost')
    );

    if cardinality(v_open_deal_ids) = 0 then
      v_company_id := coalesce(v_event.company_id, v_contact.company_id);
      insert into public.deals (name, stage, company_id, contact_ids, sales_id, index, fixture_run_id)
      values (
        coalesce(
          (select name from public.companies where id = v_company_id),
          nullif(btrim(concat_ws(' ', v_contact.first_name, v_contact.last_name)), ''),
          'New opportunity'
        ),
        'initial', v_company_id, array[v_contact.id],
        coalesce(v_contact.sales_id, v_event.actor_sales_id), 0, v_event.fixture_run_id
      )
      returning id into v_event.deal_id;
    elsif cardinality(v_open_deal_ids) = 1 then
      v_event.deal_id := v_open_deal_ids[1];
    end if;
  end if;

  -- PostgreSQL's own detail would echo the event.
  begin
    update public.crm_activity_events as stored
    set interest = v_interest, company_id = v_event.company_id, deal_id = v_event.deal_id
    where stored.id = v_event.id;
  exception when check_violation then
    raise exception using errcode = '22023', message = 'invalid activity event', hint = 'crm_activity_invalid';
  end;

  return query select v_event.id, v_event.deal_id, false;
end;
$$;

revoke all on function public.log_crm_interest(jsonb) from public, anon;
grant execute on function public.log_crm_interest(jsonb) to authenticated, service_role;

alter table public.crm_match_queue
  drop constraint crm_match_queue_source_check,
  drop constraint crm_match_queue_channel_check,
  drop constraint crm_match_queue_source_url_check,
  add constraint crm_match_queue_source_check check (source in ('gmail', 'google_calendar')),
  add constraint crm_match_queue_channel_check
    check (channel = case source when 'gmail' then 'email' when 'google_calendar' then 'meeting' end),
  add constraint crm_match_queue_source_url_check
    check (
      length(source_url) <= 2048
      and source_url ~ case source
        when 'gmail' then '^https://mail\.google\.com/mail/u/0/#all/[0-9a-f]+$'
        else '^https://calendar\.google\.com/calendar/event\?eid=[A-Za-z0-9_-]+={0,2}$'
      end
    );

-- What calendar capture needs to update a held meeting, kept after its resolution so that the
-- meeting is never held twice. The guest keys are hashes of addresses, so no API role reads them.
create table crm_private.calendar_held_meetings (
  item_id bigint primary key references public.crm_match_queue(id) on delete cascade,
  fixture_run_id text references public.fixture_runs(run_id),
  meeting_key text not null,
  account_key text not null,
  interest text
    constraint calendar_held_meetings_interest_check check (interest = 'meeting_accepted'),
  guest_responses jsonb not null,
  participant_ids jsonb not null,
  constraint calendar_held_meetings_meeting_key
    unique nulls not distinct (fixture_run_id, meeting_key)
);

alter table crm_private.calendar_held_meetings enable row level security;
revoke all on table crm_private.calendar_held_meetings from public, anon, authenticated, service_role;

-- What the guest lists of a meeting last showed: its teammates, and the responses of guests whose own
-- address identifies one contact. A later partial list leaves some of them out. The guest keys are
-- hashes of addresses, so no API role reads them.
create table crm_private.calendar_guest_lists (
  fixture_run_id text references public.fixture_runs(run_id),
  meeting_key text not null,
  teammate_ids bigint[] not null,
  guest_responses jsonb not null,
  constraint calendar_guest_lists_meeting_key
    unique nulls not distinct (fixture_run_id, meeting_key)
);

alter table crm_private.calendar_guest_lists enable row level security;
revoke all on table crm_private.calendar_guest_lists from public, anon, authenticated, service_role;

-- Logs a held meeting on the person a reviewer chose, with its teammates that still exist. Capture logs
-- every other known guest with their own response, so the activity does not name them. An acceptance
-- counts first, then the last response of the person's own address, then that of the held guest. It
-- reuses the person's own activity if that still shows the held meeting. Capture logs no unchanged
-- state, so that activity can be older than the held version, but not if a full guest list has since
-- removed one of its teammates. As in calendar capture, an acceptance counts as interest once for each
-- series.
create or replace function crm_private.log_held_meeting(
  p_event jsonb,
  p_contact_id bigint,
  p_interest text,
  p_participant_ids jsonb
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_logged public.crm_activity_events;
  v_own_label constant text := (
    select case held.response
      when 'accepted' then 'Meeting accepted'
      when 'tentative' then 'Meeting tentatively accepted'
      when 'declined' then 'Meeting declined'
      when 'needsAction' then 'Meeting invitation pending'
    end
    from jsonb_to_recordset(p_participant_ids) as held(kind text, id bigint, response text)
    where held.kind = 'contact' and held.id = p_contact_id
  );
  -- A partial guest list can leave out teammates, so they do not tell two states apart.
  v_teammates constant text := '; team member IDs .*$';
  v_summary constant text := case
    when v_own_label is null or p_event ->> 'summary' like 'Meeting accepted: %' then p_event ->> 'summary'
    else v_own_label || substring(p_event ->> 'summary' from ': .*$')
  end;
  v_held_state constant text := regexp_replace(v_summary, v_teammates, '');
  v_logged_state text;
  v_event jsonb := p_event || jsonb_build_object(
    'source', 'google_calendar', 'channel', 'meeting', 'contact_id', p_contact_id, 'summary', v_summary
  );
  v_event_id bigint;
begin
  select * into v_logged
  from public.crm_activity_events as stored
  where stored.source = 'google_calendar'
    and split_part(stored.source_event_id, '.', 1) = split_part(p_event ->> 'source_event_id', '.', 1)
    and stored.contact_id = p_contact_id
  order by stored.occurred_at desc, stored.id desc
  limit 1;
  v_logged_state := regexp_replace(v_logged.summary, v_teammates, '');
  if (
      v_logged_state = v_held_state
      and not exists (
        select 1
        from public.crm_activity_participants as participant
        where participant.event_id = v_logged.id
          and participant.sales_id is not null
          and not p_participant_ids @> jsonb_build_array(
            jsonb_build_object('kind', 'sale', 'id', participant.sales_id)
          )
      )
    )
    or (
      v_logged.occurred_at >= (p_event ->> 'occurred_at')::timestamptz
      and v_logged_state ~ (case
        when v_held_state like 'Meeting accepted: %' then '^Meeting accepted: '
        else '^Meeting (accepted|tentatively accepted|declined|invitation pending): '
      end)
    )
  then
    v_event := v_event || jsonb_build_object(
      'source_event_id', v_logged.source_event_id,
      'direction', v_logged.direction,
      'occurred_at', v_logged.occurred_at
    );
  end if;

  if p_interest is not null and not exists (
    select 1
    from public.crm_activity_events as stored
    where stored.source = 'google_calendar'
      and split_part(stored.source_event_id, '.', 2) = split_part(p_event ->> 'source_event_id', '.', 2)
      and stored.contact_id = p_contact_id
      and stored.interest is not null
  ) then
    select logged.event_id into strict v_event_id
    from public.log_crm_interest(v_event || jsonb_build_object('interest', p_interest)) as logged;
  else
    select logged.event_id into strict v_event_id from public.log_crm_activity(v_event) as logged;
  end if;

  insert into public.crm_activity_participants (event_id, contact_id, sales_id)
  select v_event_id, p_contact_id, null
  union all
  select v_event_id, null, sale.id
  from jsonb_to_recordset(p_participant_ids) as held(kind text, id bigint)
  join public.sales as sale on held.kind = 'sale' and sale.id = held.id
  on conflict do nothing;

  return v_event_id;
end;
$$;

-- Links a held email to one person or one practice, or a held meeting to one person, and logs it as
-- activity. The first resolution is final: a repeat returns its event, and another target is refused.
-- An email opens no deal. An accepted meeting records interest, which can open one.
create or replace function public.resolve_crm_match(
  p_item_id bigint,
  p_contact_id bigint,
  p_company_id bigint,
  p_reason text
)
returns table (event_id bigint, replayed boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_is_meeting constant boolean := exists (
    select 1
    from public.crm_match_queue as item
    where item.id = p_item_id
      and item.source = 'google_calendar'
      and item.fixture_run_id is not distinct from crm_private.current_fixture_run_id()
  );
  v_item public.crm_match_queue;
  v_event jsonb;
  v_event_id bigint;
begin
  if not crm_private.is_crm_member()
    or 'agent' in (auth.jwt() -> 'app_metadata' ->> 'actor_type', auth.jwt() -> 'app_metadata' ->> 'crm_role')
  then
    raise exception using
      errcode = '42501', message = 'only a CRM teammate can resolve a match', hint = 'crm_match_forbidden';
  end if;

  if num_nonnulls(p_contact_id, p_company_id) <> 1 or crm_private.is_sales_summary(p_reason) is not true then
    raise exception using
      errcode = '22023',
      message = 'a resolution names one person or one practice and a reason without sensitive details',
      hint = 'crm_match_invalid';
  end if;
  if v_is_meeting and p_contact_id is null then
    raise exception using
      errcode = '22023', message = 'a meeting resolves to one person', hint = 'crm_match_invalid';
  end if;

  -- Capture takes its lock before any row lock, so the same order here cannot deadlock with it.
  if v_is_meeting then
    perform pg_advisory_xact_lock(hashtext('crm_calendar_capture'));
  end if;
  perform pg_advisory_xact_lock(hashtext('crm_gmail_capture'));
  select * into v_item
  from public.crm_match_queue as item
  where item.id = p_item_id
    and item.fixture_run_id is not distinct from crm_private.current_fixture_run_id()
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'match item not found', hint = 'crm_match_not_found';
  end if;

  if v_item.resolved_at is not null then
    if (v_item.resolved_contact_id, v_item.resolved_company_id) is distinct from (p_contact_id, p_company_id) then
      raise exception using
        errcode = '23505', message = 'this match was already resolved to another target', hint = 'crm_match_conflict';
    end if;
    return query select v_item.event_id, true;
    return;
  end if;

  update public.crm_match_queue as item
  set resolved_contact_id = p_contact_id,
    resolved_company_id = p_company_id,
    reason = btrim(p_reason, E' \t\r\n'),
    resolved_by_user_id = auth.uid(),
    resolved_by_sales_id = (select sale.id from public.sales as sale where sale.user_id = auth.uid()),
    resolved_at = now()
  where item.id = v_item.id;

  v_event := jsonb_build_object(
    'source', v_item.source,
    'source_event_id', v_item.source_event_id,
    'channel', v_item.channel,
    'direction', v_item.direction,
    'occurred_at', v_item.occurred_at,
    'summary', v_item.summary,
    'source_url', v_item.source_url,
    'contact_id', p_contact_id,
    'company_id', p_company_id
  );
  if v_is_meeting then
    select crm_private.log_held_meeting(v_event, p_contact_id, held.interest, held.participant_ids)
    into strict v_event_id
    from crm_private.calendar_held_meetings as held
    where held.item_id = v_item.id;
  else
    select logged.event_id into strict v_event_id from public.log_crm_activity(v_event) as logged;

    if p_contact_id is not null then
      insert into public.crm_activity_participants (event_id, contact_id)
      values (v_event_id, p_contact_id)
      on conflict do nothing;
    end if;
  end if;

  update public.crm_match_queue as item set event_id = v_event_id, has_logged_event = true where item.id = v_item.id;
  return query select v_event_id, false;
end;
$$;

revoke all on function crm_private.log_held_meeting(jsonb, bigint, text, jsonb) from public, anon, authenticated, service_role;

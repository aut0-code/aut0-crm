-- Whether an account's copy is cancelled. A private copy keeps its status when it is cancelled.
alter table public.crm_calendar_copies add column is_cancelled boolean not null default false;

-- Google leaves out the date only of a cancelled event, so an undated closure of a private copy is a
-- cancellation. It came before the copy became private, and a later version restored the copy, when the
-- timeline shows a cancellation at the time of the open state before it. A dated one has its own time.
-- Without that trace nothing tells a restored copy apart, so it counts as cancelled until its next version.
update public.crm_calendar_copies as copy
set is_cancelled = true
where copy.status = 'cancelled'
  or (copy.status = 'private' and copy.version > copy.private_version)
  or (
    copy.status = 'private' and copy.undated_closures <> '{}'
    and not exists (
      select 1
      from public.crm_activity_events as cancelled
      join public.crm_activity_events as opened
        on opened.source = cancelled.source
        and opened.contact_id = cancelled.contact_id
        and split_part(opened.source_event_id, '.', 1) = copy.meeting_key
        and opened.occurred_at = cancelled.occurred_at
        and opened.id < cancelled.id
      where cancelled.source = 'google_calendar'
        and split_part(cancelled.source_event_id, '.', 1) = copy.meeting_key
        and split_part(cancelled.source_event_id, '.', 3) = copy.account_key
        and cancelled.summary like 'Meeting cancelled: %'
        and extract(epoch from cancelled.occurred_at) * 1000 < copy.version
    )
  );

-- meeting_guests holds the last response of every outside guest and the accounts that showed them.
-- expired_guests holds the meeting version at which a guest's address was deleted after its 30 days,
-- so a replay does not store it again. Both hold hashes of addresses only.
alter table crm_private.calendar_guest_lists
  add column meeting_guests jsonb not null default '[]',
  add column expired_guests jsonb not null default '[]';

-- The newest event's own status, which a cancelled meeting gets back when it opens again. A busy block
-- keeps an outcome that a person entered before the meeting became one.
alter table public.crm_meetings
  add column open_status text not null default 'confirmed'
    constraint crm_meetings_open_status_check check (open_status in ('confirmed', 'tentative')),
  drop constraint crm_meetings_busy_check,
  add constraint crm_meetings_busy_check
    check (
      case when kind = 'busy'
        then num_nonnulls(title, meet_url, calendar_url, organizer_side) = 0
        else num_nonnulls(title, organizer_side) = 2
      end
    );

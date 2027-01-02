-- Whether an account's copy is cancelled. A private copy keeps its status when it is cancelled.
alter table public.crm_calendar_copies add column is_cancelled boolean not null default false;

update public.crm_calendar_copies set is_cancelled = true where status = 'cancelled';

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

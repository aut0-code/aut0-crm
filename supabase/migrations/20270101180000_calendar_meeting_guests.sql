-- Whether an account's copy is cancelled. A private copy keeps its status when it is cancelled.
alter table public.crm_calendar_copies add column is_cancelled boolean not null default false;

update public.crm_calendar_copies
set is_cancelled = true
where status = 'cancelled' or (status = 'private' and version > private_version);

-- meeting_guests holds the last response of every outside guest and the accounts that showed them.
-- expired_guests holds the meeting version at which a guest's address was deleted after its 30 days,
-- so a replay does not store it again. Both hold hashes of addresses only.
alter table crm_private.calendar_guest_lists
  add column meeting_guests jsonb not null default '[]',
  add column expired_guests jsonb not null default '[]';

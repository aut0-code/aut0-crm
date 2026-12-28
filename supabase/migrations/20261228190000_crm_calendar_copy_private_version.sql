-- The version that made a copy private. A later cancellation moves it only if it is 0 (unknown).
alter table public.crm_calendar_copies add column private_version bigint;

update public.crm_calendar_copies set private_version = version where status = 'private';

alter table public.crm_calendar_copies
  add constraint crm_calendar_copies_private_version_check
  check ((status = 'private') = (private_version is not null) and private_version between 0 and version);

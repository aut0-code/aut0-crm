-- The newest version seen of each account's copy of a meeting, also when it left
-- no activity. Keys are hashes. A version is epoch milliseconds, or 0 when unknown.
create table if not exists public.crm_calendar_copies (
  meeting_key text not null
    constraint crm_calendar_copies_meeting_key_check
    check (meeting_key ~ '^[0-9a-f]{32}$'),
  account_key text not null
    constraint crm_calendar_copies_account_key_check
    check (account_key ~ '^[0-9a-f]{32}$'),
  status text not null
    constraint crm_calendar_copies_status_check
    check (status in ('open', 'cancelled', 'private', 'deferred')),
  version bigint not null
    constraint crm_calendar_copies_version_check
    check (version >= 0),
  undated_closures text[] not null default '{}'
    constraint crm_calendar_copies_undated_closures_check
    check (undated_closures <@ array['cancelled', 'private']),
  primary key (meeting_key, account_key)
);

alter table public.crm_calendar_copies enable row level security;

revoke all on table public.crm_calendar_copies from public, anon, authenticated, service_role;

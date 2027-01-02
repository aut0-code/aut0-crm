create table crm_private.calendar_meeting_links (
  meeting_key text not null
    constraint calendar_meeting_links_meeting_key_check check (meeting_key ~ '^[0-9a-f]{32}$'),
  account_id text not null references public.crm_google_accounts(account_id) on delete cascade,
  google_event_id text not null
    constraint calendar_meeting_links_google_event_id_check
    check (length(google_event_id) between 5 and 1024 and google_event_id ~ '^[A-Za-z0-9_-]+$'),
  google_etag text
    constraint calendar_meeting_links_google_etag_check
    check (length(google_etag) between 1 and 256 and google_etag !~ '[\r\n]'),
  fixture_run_id text references public.fixture_runs(run_id),
  updated_at timestamptz not null default now(),
  constraint calendar_meeting_links_meeting_account_key
    unique nulls not distinct (fixture_run_id, meeting_key, account_id)
);

create index calendar_meeting_links_account_idx on crm_private.calendar_meeting_links (account_id);
create index calendar_meeting_links_fixture_run_idx
  on crm_private.calendar_meeting_links (fixture_run_id) where fixture_run_id is not null;

create table crm_private.calendar_write_requests (
  id bigint generated always as identity primary key,
  owner_sales_id bigint not null references public.sales(id) on delete cascade,
  account_id text not null references public.crm_google_accounts(account_id) on delete cascade,
  action text not null
    constraint calendar_write_requests_action_check check (action in ('create', 'move', 'cancel')),
  request_id text not null
    constraint calendar_write_requests_request_id_check
    check (length(request_id) between 1 and 128 and request_id !~ '[\r\n]'),
  request_hash text not null
    constraint calendar_write_requests_request_hash_check check (request_hash ~ '^[0-9a-f]{64}$'),
  google_event_id text
    constraint calendar_write_requests_google_event_id_check
    check (length(google_event_id) between 5 and 1024 and google_event_id ~ '^[A-Za-z0-9_-]+$'),
  meeting_key text
    constraint calendar_write_requests_meeting_key_check check (meeting_key ~ '^[0-9a-f]{32}$'),
  meeting_id bigint references public.crm_meetings(id) on delete set null,
  state text not null
    constraint calendar_write_requests_state_check check (state in ('pending', 'succeeded', 'failed', 'unknown')),
  failure_code text
    constraint calendar_write_requests_failure_code_check check (failure_code ~ '^[a-z][a-z0-9_]{0,63}$'),
  expected_version bigint
    constraint calendar_write_requests_expected_version_check check (expected_version >= 0),
  created_at timestamptz not null default now(),
  settled_at timestamptz,
  fixture_run_id text references public.fixture_runs(run_id),
  constraint calendar_write_requests_request_key
    unique nulls not distinct (fixture_run_id, owner_sales_id, action, request_id),
  constraint calendar_write_requests_settled_at_check check ((state = 'pending') = (settled_at is null)),
  constraint calendar_write_requests_failure_state_check
    check ((state in ('failed', 'unknown')) = (failure_code is not null)),
  constraint calendar_write_requests_create_event_check check (action <> 'create' or google_event_id is not null)
);

create index calendar_write_requests_owner_created_at_idx
  on crm_private.calendar_write_requests (owner_sales_id, created_at desc);
create index calendar_write_requests_meeting_idx
  on crm_private.calendar_write_requests (meeting_id) where meeting_id is not null;
create index calendar_write_requests_fixture_run_idx
  on crm_private.calendar_write_requests (fixture_run_id) where fixture_run_id is not null;

alter table crm_private.calendar_meeting_links enable row level security;
alter table crm_private.calendar_write_requests enable row level security;

revoke all on table crm_private.calendar_meeting_links, crm_private.calendar_write_requests
from public, anon, authenticated, service_role;
revoke all on sequence crm_private.calendar_write_requests_id_seq from public, anon, authenticated, service_role;
grant select (fixture_run_id) on table crm_private.calendar_meeting_links, crm_private.calendar_write_requests
to service_role;

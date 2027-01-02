create table public.crm_meetings (
  id bigint generated always as identity primary key,
  meeting_key text not null
    constraint crm_meetings_meeting_key_check check (meeting_key ~ '^[0-9a-f]{32}$'),
  kind text not null
    constraint crm_meetings_kind_check check (kind in ('prospect', 'unknown_guest', 'busy')),
  title text
    constraint crm_meetings_title_check
    check (title is null or (length(title) <= 200 and title !~ '[\r\n]' and crm_private.is_sales_summary(title))),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  is_all_day boolean not null default false,
  time_zone text
    constraint crm_meetings_time_zone_check
    check (length(time_zone) <= 64 and time_zone ~ '^[A-Za-z][A-Za-z0-9_+-]*(/[A-Za-z0-9_+-]+)*$'),
  status text not null
    constraint crm_meetings_status_check check (status in ('confirmed', 'tentative', 'cancelled')),
  meet_url text
    constraint crm_meetings_meet_url_check
    check (length(meet_url) <= 256 and meet_url ~ '^https://meet\.google\.com/[A-Za-z0-9_-]+(/[A-Za-z0-9_-]+)*$'),
  calendar_url text
    constraint crm_meetings_calendar_url_check
    check (
      length(calendar_url) <= 1200
      and calendar_url ~ '^https://calendar\.google\.com/calendar/event\?eid=[A-Za-z0-9_-]+={0,2}$'
    ),
  owner_sales_id bigint not null references public.sales(id) on delete restrict,
  organizer_side text
    constraint crm_meetings_organizer_side_check check (organizer_side in ('ours', 'theirs')),
  outcome text
    constraint crm_meetings_outcome_check check (outcome in ('went_well', 'no_decision', 'did_not_show')),
  outcome_note text
    constraint crm_meetings_outcome_note_check
    check (outcome_note is null or crm_private.is_sales_summary(outcome_note)),
  outcome_sales_id bigint references public.sales(id) on delete set null,
  outcome_at timestamptz,
  source_version bigint not null default 0
    constraint crm_meetings_source_version_check check (source_version >= 0),
  updated_at timestamptz not null default now(),
  fixture_run_id text references public.fixture_runs(run_id),
  -- The newest event's own status, which a cancelled meeting gets back when it opens again.
  open_status text not null default 'confirmed'
    constraint crm_meetings_open_status_check check (open_status in ('confirmed', 'tentative')),
  constraint crm_meetings_meeting_key_key unique nulls not distinct (fixture_run_id, meeting_key),
  constraint crm_meetings_ends_at_check check (ends_at >= starts_at),
  constraint crm_meetings_all_day_check check (is_all_day = (time_zone is null)),
  constraint crm_meetings_outcome_fields_check
    check (
      (outcome is null) = (outcome_at is null)
      and (outcome is not null or num_nonnulls(outcome_note, outcome_sales_id) = 0)
    ),
  -- A busy block keeps an outcome that a person entered before the meeting became one.
  constraint crm_meetings_busy_check
    check (
      case when kind = 'busy'
        then num_nonnulls(title, meet_url, calendar_url, organizer_side) = 0
        else num_nonnulls(title, organizer_side) = 2
      end
    )
);

create table public.crm_meeting_guests (
  id bigint generated always as identity primary key,
  meeting_id bigint not null references public.crm_meetings(id) on delete cascade,
  contact_id bigint references public.contacts(id) on update cascade on delete cascade,
  sales_id bigint references public.sales(id) on update cascade on delete cascade,
  email text
    constraint crm_meeting_guests_email_check check (
      email = lower(email)
      and length(email) <= 254
      and email ~ '^[^[:space:]@,;<>]+@[^[:space:]@,;<>]+\.[^[:space:]@,;<>]+$'
    ),
  response text not null
    constraint crm_meeting_guests_response_check
    check (response in ('needsAction', 'tentative', 'accepted', 'declined')),
  created_at timestamptz not null default now(),
  fixture_run_id text references public.fixture_runs(run_id),
  constraint crm_meeting_guests_person_check check (num_nonnulls(contact_id, sales_id, email) = 1),
  constraint crm_meeting_guests_contact_key unique (meeting_id, contact_id),
  constraint crm_meeting_guests_sales_key unique (meeting_id, sales_id),
  constraint crm_meeting_guests_email_key unique (meeting_id, email)
);

create index crm_meetings_starts_at_idx on public.crm_meetings (starts_at);
create index crm_meetings_owner_starts_at_idx on public.crm_meetings (owner_sales_id, starts_at);
create index crm_meetings_fixture_run_idx
  on public.crm_meetings (fixture_run_id) where fixture_run_id is not null;
create index crm_meeting_guests_contact_idx
  on public.crm_meeting_guests (contact_id) where contact_id is not null;
create index crm_meeting_guests_email_created_at_idx
  on public.crm_meeting_guests (created_at) where email is not null;
create index crm_meeting_guests_fixture_run_idx
  on public.crm_meeting_guests (fixture_run_id) where fixture_run_id is not null;

create or replace function crm_private.reject_busy_meeting_guest()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if exists (select 1 from public.crm_meetings where id = new.meeting_id and kind = 'busy') then
    raise exception using errcode = '23514', message = 'a busy block has no guests';
  end if;
  return new;
end;
$$;

create or replace trigger reject_busy_meeting_guest
  before insert or update of meeting_id on public.crm_meeting_guests
  for each row execute function crm_private.reject_busy_meeting_guest();

alter table public.crm_meetings enable row level security;
alter table public.crm_meeting_guests enable row level security;

create policy "CRM members read prospect meetings and their own" on public.crm_meetings
  for select to authenticated
  using (
    (select crm_private.is_crm_member())
    and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id())
    and (kind = 'prospect' or owner_sales_id = (select id from public.sales where user_id = (select auth.uid())))
  );

create policy "CRM members read guests of visible meetings" on public.crm_meeting_guests
  for select to authenticated
  using (
    (select crm_private.is_crm_member())
    and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id())
    and exists (select 1 from public.crm_meetings as meeting where meeting.id = meeting_id)
  );

revoke all on table public.crm_meetings, public.crm_meeting_guests from public, anon, authenticated, service_role;
revoke all on sequence public.crm_meetings_id_seq, public.crm_meeting_guests_id_seq
from public, anon, authenticated, service_role;
grant select on table public.crm_meetings, public.crm_meeting_guests to authenticated;
grant select (fixture_run_id) on table public.crm_meetings, public.crm_meeting_guests to service_role;

-- SECURITY DEFINER: members have no write grant, so it repeats the read policy of crm_meetings.
create or replace function public.set_meeting_outcome(p_meeting_id bigint, p_outcome text, p_note text default null)
returns public.crm_meetings
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sales_id bigint;
  v_meeting public.crm_meetings;
begin
  select member.id into v_sales_id
  from public.sales as member
  join auth.users as account on account.id = member.user_id
  where member.user_id = auth.uid()
    and not member.disabled
    and 'agent' is distinct from auth.jwt() -> 'app_metadata' ->> 'actor_type'
    and 'agent' is distinct from auth.jwt() -> 'app_metadata' ->> 'crm_role'
    and 'agent' is distinct from account.raw_app_meta_data ->> 'actor_type'
    and 'agent' is distinct from account.raw_app_meta_data ->> 'crm_role';
  if not found then
    raise exception using
      errcode = '42501', message = 'only a CRM teammate can set a meeting outcome', hint = 'crm_meeting_forbidden';
  end if;

  select * into v_meeting
  from public.crm_meetings as meeting
  where meeting.id = p_meeting_id
    and meeting.fixture_run_id is not distinct from crm_private.current_fixture_run_id()
    and (meeting.kind = 'prospect' or meeting.owner_sales_id = v_sales_id)
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'meeting not found', hint = 'crm_meeting_not_found';
  end if;
  if v_meeting.kind = 'busy' then
    raise exception using errcode = '22023', message = 'a busy block has no outcome', hint = 'crm_meeting_busy';
  end if;

  begin
    update public.crm_meetings
    set outcome = p_outcome,
      outcome_note = nullif(btrim(p_note, E' \t\r\n'), ''),
      outcome_sales_id = v_sales_id,
      outcome_at = now(),
      updated_at = now()
    where id = p_meeting_id
    returning * into v_meeting;
  exception when check_violation then
    -- The original error repeats the whole row, which may hold a refused note.
    raise exception using
      errcode = '22023', message = 'invalid meeting outcome', hint = 'crm_meeting_outcome_invalid';
  end;
  return v_meeting;
end;
$$;

-- SECURITY DEFINER: members cannot write guests. They reach it through a merge, which also covers meetings they cannot see.
create or replace function crm_private.move_meeting_guests(p_loser_id bigint, p_winner_id bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_is_member constant boolean := crm_private.current_request_principal() like 'user:%';
begin
  if (p_loser_id <> p_winner_id) is not true then
    return;
  end if;
  perform crm_private.assert_fixture_scope(
    'public.contacts'::regclass,
    array[p_loser_id, p_winner_id],
    case when v_is_member then crm_private.current_fixture_run_id()
      else (select fixture_run_id from public.contacts where id = p_winner_id)
    end
  );

  perform 1
  from public.crm_meetings as meeting
  where meeting.id in (select guest.meeting_id from public.crm_meeting_guests as guest where guest.contact_id = p_loser_id)
  order by meeting.id
  for update;

  -- An acceptance counts first, as in calendar capture when one contact has several addresses.
  update public.crm_meeting_guests as kept
  set response = moved.response
  from public.crm_meeting_guests as moved
  where moved.contact_id = p_loser_id
    and moved.response = 'accepted'
    and kept.contact_id = p_winner_id
    and kept.meeting_id = moved.meeting_id;

  delete from public.crm_meeting_guests as moved
  using public.crm_meeting_guests as kept
  where moved.contact_id = p_loser_id
    and kept.contact_id = p_winner_id
    and kept.meeting_id = moved.meeting_id;

  update public.crm_meeting_guests set contact_id = p_winner_id where contact_id = p_loser_id;
end;
$$;

revoke all on function
  crm_private.reject_busy_meeting_guest(),
  public.set_meeting_outcome(bigint, text, text),
  crm_private.move_meeting_guests(bigint, bigint)
from public, anon, authenticated, service_role;
grant execute on function public.set_meeting_outcome(bigint, text, text) to authenticated;
grant execute on function crm_private.move_meeting_guests(bigint, bigint) to authenticated, service_role;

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
  -- The addresses that the person confirmed. A retry may not invite any others.
  guest_emails_hash text
    constraint calendar_write_requests_guest_emails_hash_check check (guest_emails_hash ~ '^[0-9a-f]{64}$'),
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

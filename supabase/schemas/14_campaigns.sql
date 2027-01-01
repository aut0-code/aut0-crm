create or replace function crm_private.is_campaign_account_ids(p_account_ids text[])
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(array_ndims(p_account_ids), 1) = 1
    and cardinality(p_account_ids) <= 10
    and count(distinct account_id) = cardinality(p_account_ids)
    and coalesce(bool_and(account_id ~ '^[0-9a-f]{64}$'), true)
  from unnest(p_account_ids) as account_id;
$$;

create table public.crm_campaigns (
  id bigint generated always as identity primary key,
  name text not null
    constraint crm_campaigns_name_check check (length(name) <= 120 and name ~ '\S'),
  audience_filter jsonb not null
    constraint crm_campaigns_audience_filter_check check (jsonb_typeof(audience_filter) = 'object'),
  goal text
    constraint crm_campaigns_goal_check
    check (goal is null or (length(goal) <= 500 and crm_private.is_safe_outreach_text(goal))),
  status text not null default 'draft'
    constraint crm_campaigns_status_check
    check (status in ('draft', 'needs_approval', 'approved', 'running', 'paused', 'finished', 'rejected')),
  start_date date,
  daily_new_people integer
    constraint crm_campaigns_daily_new_people_check check (daily_new_people between 1 and 1000),
  sending_start_hour smallint
    constraint crm_campaigns_sending_start_hour_check check (sending_start_hour between 0 and 23),
  sending_end_hour smallint
    constraint crm_campaigns_sending_end_hour_check check (sending_end_hour between 1 and 24),
  time_zone text
    constraint crm_campaigns_time_zone_check
    check (length(time_zone) <= 64 and time_zone ~ '^[A-Za-z][A-Za-z0-9_+-]*(/[A-Za-z0-9_+-]+)*$'),
  sending_account_ids text[] not null default '{}'
    constraint crm_campaigns_sending_account_ids_check
    check (crm_private.is_campaign_account_ids(sending_account_ids)),
  owner_sales_id bigint not null references public.sales(id) on delete restrict,
  postal_address text
    constraint crm_campaigns_postal_address_check
    check (postal_address is null or (length(postal_address) <= 300 and crm_private.is_safe_outreach_text(postal_address))),
  unsubscribe_line text
    constraint crm_campaigns_unsubscribe_line_check
    check (
      unsubscribe_line is null
      or (length(unsubscribe_line) <= 300 and unsubscribe_line !~ '[\r\n]' and crm_private.is_safe_outreach_text(unsubscribe_line))
    ),
  content_hash text
    constraint crm_campaigns_content_hash_check check (content_hash ~ '^[0-9a-f]{64}$'),
  approved_content_hash text
    constraint crm_campaigns_approved_content_hash_check check (approved_content_hash ~ '^[0-9a-f]{64}$'),
  approval_round integer not null default 0
    constraint crm_campaigns_approval_round_check check (approval_round >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  fixture_run_id text references public.fixture_runs(run_id),
  constraint crm_campaigns_sending_hours_check check (sending_start_hour < sending_end_hour),
  constraint crm_campaigns_approved_status_check
    check (status not in ('approved', 'running', 'paused') or approved_content_hash is not null)
);

create table public.crm_campaign_steps (
  id bigint generated always as identity primary key,
  campaign_id bigint not null references public.crm_campaigns(id) on delete cascade,
  step_order smallint not null
    constraint crm_campaign_steps_step_order_check check (step_order between 1 and 5),
  day_offset smallint not null
    constraint crm_campaign_steps_day_offset_check check (day_offset between 0 and 365),
  purpose text not null
    constraint crm_campaign_steps_purpose_check
    check (length(purpose) <= 200 and crm_private.is_safe_outreach_text(purpose)),
  fixture_run_id text references public.fixture_runs(run_id),
  constraint crm_campaign_steps_order_key unique (campaign_id, step_order),
  constraint crm_campaign_steps_id_campaign_key unique (id, campaign_id)
);

create table public.crm_campaign_people (
  id bigint generated always as identity primary key,
  campaign_id bigint not null references public.crm_campaigns(id) on delete cascade,
  contact_id bigint not null references public.contacts(id) on delete restrict,
  chosen_address text not null
    constraint crm_campaign_people_chosen_address_check check (
      chosen_address = lower(chosen_address)
      and length(chosen_address) <= 320
      and chosen_address ~ '^[^[:space:]@,;<>]+@[^[:space:]@,;<>]+\.[^[:space:]@,;<>]+$'
    ),
  assigned_account_id text references public.crm_google_accounts(account_id) on delete restrict,
  state text not null default 'included'
    constraint crm_campaign_people_state_check check (state in ('included', 'removed', 'stopped')),
  stop_reason text
    constraint crm_campaign_people_stop_reason_check check (stop_reason ~ '^[a-z_]{1,40}$'),
  fixture_run_id text references public.fixture_runs(run_id),
  constraint crm_campaign_people_stopped_check check ((state = 'stopped') = (stop_reason is not null)),
  constraint crm_campaign_people_contact_key unique (campaign_id, contact_id),
  constraint crm_campaign_people_address_key unique (campaign_id, chosen_address),
  constraint crm_campaign_people_id_campaign_key unique (id, campaign_id)
);

create table public.crm_campaign_messages (
  id bigint generated always as identity primary key,
  campaign_id bigint not null,
  person_id bigint not null,
  step_id bigint not null,
  subject text not null
    constraint crm_campaign_messages_subject_check
    check (length(subject) <= 200 and subject !~ '[\r\n]' and crm_private.is_safe_outreach_text(subject)),
  body text not null
    constraint crm_campaign_messages_body_check
    check (length(body) <= 4000 and crm_private.is_safe_outreach_text(body)),
  fixture_run_id text references public.fixture_runs(run_id),
  constraint crm_campaign_messages_person_step_key unique (person_id, step_id),
  constraint crm_campaign_messages_person_fkey
    foreign key (person_id, campaign_id) references public.crm_campaign_people (id, campaign_id) on delete cascade,
  constraint crm_campaign_messages_step_fkey
    foreign key (step_id, campaign_id) references public.crm_campaign_steps (id, campaign_id) on delete cascade
);

create table public.crm_campaign_decisions (
  id bigint generated always as identity primary key,
  campaign_id bigint not null references public.crm_campaigns(id) on delete restrict,
  approval_round integer not null
    constraint crm_campaign_decisions_approval_round_check check (approval_round >= 1),
  content_hash text not null
    constraint crm_campaign_decisions_content_hash_check check (content_hash ~ '^[0-9a-f]{64}$'),
  decision text not null
    constraint crm_campaign_decisions_decision_check check (decision in ('approved', 'rejected')),
  reason text
    constraint crm_campaign_decisions_reason_check
    check (reason is null or (length(reason) <= 500 and crm_private.is_safe_outreach_text(reason))),
  decided_at timestamptz not null,
  decider_user_id uuid not null,
  decider_sales_id bigint not null,
  fixture_run_id text references public.fixture_runs(run_id),
  constraint crm_campaign_decisions_round_key unique (campaign_id, approval_round)
);

create table public.crm_campaign_preparers (
  id bigint generated always as identity primary key,
  campaign_id bigint not null references public.crm_campaigns(id) on delete restrict,
  actor_type text not null
    constraint crm_campaign_preparers_actor_type_check check (actor_type in ('human', 'agent', 'system')),
  actor_id text not null
    constraint crm_campaign_preparers_actor_id_check check (actor_id ~ '^[A-Za-z0-9][A-Za-z0-9._:@-]{0,63}$'),
  sales_id bigint,
  prepared_at timestamptz not null default now(),
  fixture_run_id text references public.fixture_runs(run_id),
  constraint crm_campaign_preparers_actor_key unique (campaign_id, actor_type, actor_id)
);

create index crm_campaigns_owner_idx on public.crm_campaigns (owner_sales_id);
create index crm_campaign_people_contact_idx on public.crm_campaign_people (contact_id);
create index crm_campaign_people_assigned_account_idx
  on public.crm_campaign_people (assigned_account_id) where assigned_account_id is not null;
create index crm_campaign_messages_step_idx on public.crm_campaign_messages (step_id);
create index crm_campaigns_fixture_run_idx
  on public.crm_campaigns (fixture_run_id) where fixture_run_id is not null;
create index crm_campaign_steps_fixture_run_idx
  on public.crm_campaign_steps (fixture_run_id) where fixture_run_id is not null;
create index crm_campaign_people_fixture_run_idx
  on public.crm_campaign_people (fixture_run_id) where fixture_run_id is not null;
create index crm_campaign_messages_fixture_run_idx
  on public.crm_campaign_messages (fixture_run_id) where fixture_run_id is not null;
create index crm_campaign_decisions_fixture_run_idx
  on public.crm_campaign_decisions (fixture_run_id) where fixture_run_id is not null;
create index crm_campaign_preparers_fixture_run_idx
  on public.crm_campaign_preparers (fixture_run_id) where fixture_run_id is not null;

create or replace function crm_private.reject_campaign_record_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception using errcode = '42501', message = 'campaign decisions and preparers are immutable';
end;
$$;

create or replace trigger reject_campaign_record_mutation
  before update or delete or truncate on public.crm_campaign_decisions
  for each statement execute function crm_private.reject_campaign_record_mutation();

create or replace trigger reject_campaign_record_mutation
  before update or delete or truncate on public.crm_campaign_preparers
  for each statement execute function crm_private.reject_campaign_record_mutation();

alter table public.crm_campaigns enable row level security;
alter table public.crm_campaign_steps enable row level security;
alter table public.crm_campaign_people enable row level security;
alter table public.crm_campaign_messages enable row level security;
alter table public.crm_campaign_decisions enable row level security;
alter table public.crm_campaign_preparers enable row level security;

create policy "CRM members read campaigns" on public.crm_campaigns
  for select to authenticated
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

create policy "CRM members read campaign steps" on public.crm_campaign_steps
  for select to authenticated
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

create policy "CRM members read campaign people" on public.crm_campaign_people
  for select to authenticated
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

create policy "CRM members read campaign messages" on public.crm_campaign_messages
  for select to authenticated
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

create policy "CRM members read campaign decisions" on public.crm_campaign_decisions
  for select to authenticated
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

create policy "CRM members read campaign preparers" on public.crm_campaign_preparers
  for select to authenticated
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

revoke all on table
  public.crm_campaigns,
  public.crm_campaign_steps,
  public.crm_campaign_people,
  public.crm_campaign_messages,
  public.crm_campaign_decisions,
  public.crm_campaign_preparers
from public, anon, authenticated, service_role;
revoke all on sequence
  public.crm_campaigns_id_seq,
  public.crm_campaign_steps_id_seq,
  public.crm_campaign_people_id_seq,
  public.crm_campaign_messages_id_seq,
  public.crm_campaign_decisions_id_seq,
  public.crm_campaign_preparers_id_seq
from public, anon, authenticated, service_role;
grant select on table
  public.crm_campaigns,
  public.crm_campaign_steps,
  public.crm_campaign_people,
  public.crm_campaign_messages,
  public.crm_campaign_decisions,
  public.crm_campaign_preparers
to authenticated;
grant select (fixture_run_id) on table
  public.crm_campaigns,
  public.crm_campaign_steps,
  public.crm_campaign_people,
  public.crm_campaign_messages,
  public.crm_campaign_decisions,
  public.crm_campaign_preparers
to service_role;
revoke all on function
  crm_private.is_campaign_account_ids(text[]),
  crm_private.reject_campaign_record_mutation()
from public, anon, authenticated, service_role;

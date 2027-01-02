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

-- Covers what an approver signs off. A person's state is left out, so taking someone out keeps the approval.
create or replace function crm_private.campaign_content_hash(p_campaign_id bigint)
returns text
language sql
stable
set search_path = ''
as $$
  select encode(sha256(convert_to(jsonb_build_object(
    'daily_new_people', campaign.daily_new_people,
    'postal_address', campaign.postal_address,
    'unsubscribe_line', campaign.unsubscribe_line,
    'sending_account_ids', (
      select jsonb_agg(account_id order by account_id) from unnest(campaign.sending_account_ids) as account_id
    ),
    'steps', (
      select jsonb_agg(jsonb_build_array(step.step_order, step.day_offset) order by step.step_order)
      from public.crm_campaign_steps as step
      where step.campaign_id = campaign.id
    ),
    'people', (
      select jsonb_agg(
        jsonb_build_array(person.contact_id, person.chosen_address, person.assigned_account_id) order by person.contact_id
      )
      from public.crm_campaign_people as person
      where person.campaign_id = campaign.id
    ),
    'messages', (
      select jsonb_agg(
        jsonb_build_array(person.contact_id, step.step_order, message.subject, message.body)
        order by person.contact_id, step.step_order
      )
      from public.crm_campaign_messages as message
      join public.crm_campaign_people as person on person.id = message.person_id
      join public.crm_campaign_steps as step on step.id = message.step_id
      where message.campaign_id = campaign.id
    )
  )::text, 'UTF8')), 'hex')
  from public.crm_campaigns as campaign
  where campaign.id = p_campaign_id;
$$;

-- With p_chosen_address, checks that saved address again instead of picking one. Callers bypass RLS, so lookups
-- that are not tied to the contact's own record are limited to the campaign's fixture run, or without a campaign to
-- the caller's.
create or replace function crm_private.campaign_person_exclusion(
  p_campaign_id bigint,
  p_contact_id bigint,
  p_chosen_address text default null
)
returns table (chosen_address text, exclusion_reason text)
language plpgsql
stable
set search_path = ''
as $$
declare
  v_fixture_run_id constant text := case
    when p_campaign_id is null then crm_private.current_fixture_run_id()
    else (select fixture_run_id from public.crm_campaigns where id = p_campaign_id)
  end;
  v_wanted constant text := lower(btrim(p_chosen_address));
  v_has_office boolean;
begin
  select
    min(direct.address collate "C") filter (where not direct.is_office),
    coalesce(bool_or(direct.is_office), false)
  into chosen_address, v_has_office
  from (
    select
      listed.address,
      exists (
        select 1
        from public.contact_channels as office
        join public.companies as company on company.id = office.company_id
        where office.kind = 'email'
          and office.retired_at is null
          and lower(btrim(office.value)) = listed.address
          and company.fixture_run_id is not distinct from v_fixture_run_id
      ) as is_office
    from (
      select lower(btrim(channel.value)) as address
      from public.contact_outreach_eligibility as channel
      where channel.contact_id = p_contact_id
        and channel.scope = 'direct'
        and channel.kind = 'email'
        and channel.is_eligible
    ) as listed
    where length(listed.address) <= 320
      and listed.address ~ '^[^[:space:]@,;<>]+@[^[:space:]@,;<>]+\.[^[:space:]@,;<>]+$'
      and (v_wanted is null or listed.address = v_wanted)
  ) as direct;

  -- Not read from contact_outreach_eligibility: its shared scope scans every contact on each lookup.
  if chosen_address is null and not v_has_office then
    v_has_office := exists (
      select 1
      from (
        select contact.company_id from public.contacts as contact where contact.id = p_contact_id
        union all
        select membership.company_id
        from public.contact_company_memberships as membership
        where membership.contact_id = p_contact_id
      ) as link
      join public.contact_channels as office on office.company_id = link.company_id
      where office.kind = 'email'
        and office.retired_at is null
        and (v_wanted is null or lower(btrim(office.value)) = v_wanted)
        and not crm_private.is_restricted_channel(office.kind, office.value)
    );
  end if;

  exclusion_reason := case
    when exists (
      select 1
      from public.contact_restrictions as restriction
      where restriction.contact_id in (select crm_private.contact_merge_chain(p_contact_id))
    ) then 'do_not_contact'
    when chosen_address is null and v_has_office then 'shared_address'
    when chosen_address is null then 'no_direct_address'
    when exists (
      select 1
      from public.crm_activity_events as event
      where event.id in (
          select own.id from public.crm_activity_events as own where own.contact_id = p_contact_id
          union all
          select participant.event_id
          from public.crm_activity_participants as participant
          where participant.contact_id = p_contact_id
        )
        and event.direction = 'outbound'
        and event.occurred_at >= now() - interval '30 days'
        and event.fixture_run_id is not distinct from v_fixture_run_id
    ) then 'contacted_recently'
    when exists (
      select 1
      from public.crm_campaign_people as person
      join public.crm_campaigns as other on other.id = person.campaign_id
      where person.contact_id = p_contact_id
        and person.state = 'included'
        and other.id is distinct from p_campaign_id
        and other.status in ('approved', 'running', 'paused')
        and other.fixture_run_id is not distinct from v_fixture_run_id
    ) then 'in_running_campaign'
    when exists (
      select 1
      from public.deals as deal
      where deal.stage in ('won', 'lost')
        and deal.contact_ids @> array[p_contact_id]
        and deal.fixture_run_id is not distinct from v_fixture_run_id
    ) then 'closed_deal'
  end;
  return next;
end;
$$;

-- Replaces the list, which drops the messages written for the old one, so the campaign needs approval again.
-- SECURITY DEFINER: API roles have no write grant, so the actor, fixture run and exclusions cannot be forged.
create or replace function public.build_campaign_people(p_campaign_id bigint, p_contact_ids bigint[])
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_max_people constant integer := 1000;
  v_actor constant record := crm_private.current_outreach_actor();
  v_campaign public.crm_campaigns;
  v_people jsonb;
  v_excluded jsonb;
  v_included jsonb;
begin
  if p_contact_ids is null or array_ndims(p_contact_ids) > 1 or array_position(p_contact_ids, null) is not null then
    raise exception using errcode = '22023', message = 'invalid campaign people', hint = 'crm_campaign_invalid';
  end if;

  select * into v_campaign
  from public.crm_campaigns as campaign
  where campaign.id = p_campaign_id
    and (
      v_actor.actor_sales_id is null
      or campaign.fixture_run_id is not distinct from crm_private.current_fixture_run_id()
    )
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'campaign not found', hint = 'crm_campaign_not_found';
  end if;
  if v_campaign.status = 'finished' then
    raise exception using
      errcode = '22023', message = 'a finished campaign cannot change', hint = 'crm_campaign_status_invalid';
  end if;
  if exists (
    select 1
    from unnest(v_campaign.sending_account_ids) as sending(account_id)
    where not exists (
      select 1
      from public.crm_google_accounts as account
      where account.account_id = sending.account_id
        and account.fixture_run_id is not distinct from v_campaign.fixture_run_id
    )
  ) then
    raise exception using
      errcode = '22023', message = 'unknown sending inbox', hint = 'crm_campaign_account_invalid';
  end if;
  perform crm_private.assert_fixture_scope('public.contacts'::regclass, p_contact_ids, v_campaign.fixture_run_id);

  with candidate as (
    select listed.contact_id, min(listed.position) as position
    from unnest(p_contact_ids) with ordinality as listed(contact_id, position)
    group by listed.contact_id
  ), checked as (
    select candidate.contact_id, candidate.position, verdict.chosen_address, verdict.exclusion_reason
    from candidate
    cross join lateral crm_private.campaign_person_exclusion(p_campaign_id, candidate.contact_id) as verdict
  ), judged as (
    select
      checked.contact_id, checked.position, checked.chosen_address,
      case
        when checked.exclusion_reason is null and row_number() over (
          partition by checked.chosen_address, checked.exclusion_reason order by checked.position
        ) > 1 then 'duplicate_address'
        else checked.exclusion_reason
      end as reason
    from checked
  )
  select
    coalesce(
      jsonb_agg(
        jsonb_build_object('contact_id', contact_id, 'chosen_address', chosen_address) order by position
      ) filter (where reason is null),
      '[]'
    ),
    jsonb_build_object(
      'do_not_contact', count(*) filter (where reason = 'do_not_contact'),
      'no_direct_address', count(*) filter (where reason = 'no_direct_address'),
      'shared_address', count(*) filter (where reason = 'shared_address'),
      'contacted_recently', count(*) filter (where reason = 'contacted_recently'),
      'in_running_campaign', count(*) filter (where reason = 'in_running_campaign'),
      'closed_deal', count(*) filter (where reason = 'closed_deal'),
      'duplicate_address', count(*) filter (where reason = 'duplicate_address')
    )
  into v_people, v_excluded
  from judged;

  if jsonb_array_length(v_people) > c_max_people then
    raise exception using
      errcode = '22023',
      message = format('a campaign holds at most %s people', c_max_people),
      hint = 'crm_campaign_limit_exceeded';
  end if;

  delete from public.crm_campaign_people where campaign_id = p_campaign_id;

  with added as (
    insert into public.crm_campaign_people (
      campaign_id, contact_id, chosen_address, assigned_account_id, fixture_run_id
    )
    select
      p_campaign_id, (entry.person ->> 'contact_id')::bigint, entry.person ->> 'chosen_address',
      v_campaign.sending_account_ids[
        (entry.position - 1) % nullif(cardinality(v_campaign.sending_account_ids), 0) + 1
      ],
      v_campaign.fixture_run_id
    from jsonb_array_elements(v_people) with ordinality as entry(person, position)
    order by entry.position
    returning id, contact_id, chosen_address, assigned_account_id
  )
  select coalesce(
    jsonb_agg(jsonb_build_object(
      'person_id', added.id, 'contact_id', added.contact_id,
      'chosen_address', added.chosen_address, 'assigned_account_id', added.assigned_account_id
    ) order by added.id),
    '[]'
  )
  into v_included
  from added;

  insert into public.crm_campaign_preparers (campaign_id, actor_type, actor_id, sales_id, fixture_run_id)
  values (
    p_campaign_id, v_actor.actor_type, v_actor.actor_id, v_actor.actor_sales_id, v_campaign.fixture_run_id
  )
  on conflict (campaign_id, actor_type, actor_id) do nothing;

  update public.crm_campaigns
  set status = 'draft', content_hash = crm_private.campaign_content_hash(p_campaign_id), updated_at = now()
  where id = p_campaign_id;

  return jsonb_build_object('campaign_id', p_campaign_id, 'included', v_included, 'excluded', v_excluded);
end;
$$;

-- Holds the contact and address the email went to, not the campaign person, because rebuilding a
-- campaign's list deletes its people and a link in a sent email must keep working.
create table crm_private.campaign_unsubscribe_tokens (
  token_hash text primary key
    constraint campaign_unsubscribe_tokens_token_hash_check check (token_hash ~ '^[0-9a-f]{64}$'),
  contact_id bigint not null references public.contacts(id) on delete cascade,
  chosen_address text not null,
  created_at timestamptz not null default now(),
  used_at timestamptz,
  fixture_run_id text references public.fixture_runs(run_id)
);

create table crm_private.unsubscribe_request_counts (
  token_hash text not null
    constraint unsubscribe_request_counts_token_hash_check check (token_hash ~ '^[0-9a-f]{64}$'),
  window_start timestamptz not null,
  request_count integer not null default 1,
  primary key (token_hash, window_start)
);

create index campaign_unsubscribe_tokens_contact_idx on crm_private.campaign_unsubscribe_tokens (contact_id);
create index campaign_unsubscribe_tokens_fixture_run_idx
  on crm_private.campaign_unsubscribe_tokens (fixture_run_id) where fixture_run_id is not null;
create index unsubscribe_request_counts_window_idx on crm_private.unsubscribe_request_counts (window_start);

alter table crm_private.campaign_unsubscribe_tokens enable row level security;
alter table crm_private.unsubscribe_request_counts enable row level security;
revoke all on table crm_private.campaign_unsubscribe_tokens, crm_private.unsubscribe_request_counts
from public, anon, authenticated, service_role;

-- Judges people as build_campaign_people does but takes no lock and writes nothing, so it runs in a read-only
-- transaction.
create or replace function public.preview_campaign_people(p_contact_ids bigint[], p_campaign_id bigint default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor constant record := crm_private.current_outreach_actor();
  v_fixture_run_id text := crm_private.current_fixture_run_id();
  v_expected_count bigint;
  v_found_count bigint;
  v_in_scope_count bigint;
begin
  if p_contact_ids is null or array_ndims(p_contact_ids) > 1 or array_position(p_contact_ids, null) is not null then
    raise exception using errcode = '22023', message = 'invalid campaign people', hint = 'crm_campaign_invalid';
  end if;

  if p_campaign_id is not null then
    select campaign.fixture_run_id into v_fixture_run_id
    from public.crm_campaigns as campaign
    where campaign.id = p_campaign_id
      and (v_actor.actor_sales_id is null or campaign.fixture_run_id is not distinct from v_fixture_run_id);
    if not found then
      raise exception using errcode = 'P0002', message = 'campaign not found', hint = 'crm_campaign_not_found';
    end if;
  end if;

  select count(distinct listed.contact_id) into v_expected_count from unnest(p_contact_ids) as listed(contact_id);
  select count(*), count(*) filter (where contact.fixture_run_id is not distinct from v_fixture_run_id)
  into v_found_count, v_in_scope_count
  from public.contacts as contact
  where contact.id = any(p_contact_ids);
  if v_in_scope_count < v_found_count then
    raise exception 'Cross-scope reference to contacts' using errcode = '42501';
  end if;
  if v_found_count < v_expected_count then
    raise exception 'Missing parent reference to contacts' using errcode = '23503';
  end if;

  return (
    with candidate as (
      select listed.contact_id, min(listed.position) as position
      from unnest(p_contact_ids) with ordinality as listed(contact_id, position)
      group by listed.contact_id
    ), checked as (
      select candidate.contact_id, candidate.position, verdict.chosen_address, verdict.exclusion_reason
      from candidate
      cross join lateral crm_private.campaign_person_exclusion(p_campaign_id, candidate.contact_id) as verdict
    ), judged as (
      select
        checked.contact_id, checked.position, checked.chosen_address,
        case
          when checked.exclusion_reason is null and row_number() over (
            partition by checked.chosen_address, checked.exclusion_reason order by checked.position
          ) > 1 then 'duplicate_address'
          else checked.exclusion_reason
        end as reason
      from checked
    )
    select jsonb_build_object(
      'included', coalesce(
        jsonb_agg(
          jsonb_build_object('contact_id', contact_id, 'chosen_address', chosen_address) order by position
        ) filter (where reason is null),
        '[]'
      ),
      'excluded', coalesce(
        jsonb_agg(
          jsonb_build_object('contact_id', contact_id, 'reason', reason) order by position
        ) filter (where reason is not null),
        '[]'
      ),
      'excluded_counts', jsonb_build_object(
        'do_not_contact', count(*) filter (where reason = 'do_not_contact'),
        'no_direct_address', count(*) filter (where reason = 'no_direct_address'),
        'shared_address', count(*) filter (where reason = 'shared_address'),
        'contacted_recently', count(*) filter (where reason = 'contacted_recently'),
        'in_running_campaign', count(*) filter (where reason = 'in_running_campaign'),
        'closed_deal', count(*) filter (where reason = 'closed_deal'),
        'duplicate_address', count(*) filter (where reason = 'duplicate_address')
      )
    )
    from judged
  );
end;
$$;

-- SECURITY DEFINER: members cannot write campaign people. They reach it through a merge, so it repeats the member's scope.
create or replace function crm_private.move_campaign_people(p_loser_id bigint, p_winner_id bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_is_member constant boolean := crm_private.current_request_principal() like 'user:%';
  v_changed_campaign_ids bigint[];
begin
  perform crm_private.assert_fixture_scope(
    'public.contacts'::regclass,
    array[p_loser_id, p_winner_id],
    case when v_is_member then crm_private.current_fixture_run_id()
      else (select fixture_run_id from public.contacts where id = p_winner_id)
    end
  );

  -- Campaigns before people, as in build_campaign_people, so a merge and a rebuild cannot deadlock.
  perform 1
  from public.crm_campaigns as campaign
  where campaign.id in (
    select person.campaign_id
    from public.crm_campaign_people as person
    where person.contact_id in (p_loser_id, p_winner_id)
  )
  order by campaign.id
  for update;

  update crm_private.campaign_unsubscribe_tokens set contact_id = p_winner_id where contact_id = p_loser_id;

  v_changed_campaign_ids := array(
    select person.campaign_id from public.crm_campaign_people as person where person.contact_id = p_loser_id
  );

  update public.crm_campaign_people as kept
  set state = moved.state, stop_reason = moved.stop_reason
  from public.crm_campaign_people as moved
  where moved.contact_id = p_loser_id
    and moved.state <> 'included'
    and kept.contact_id = p_winner_id
    and kept.campaign_id = moved.campaign_id
    and kept.state = 'included';

  delete from public.crm_campaign_people as moved
  using public.crm_campaign_people as kept
  where moved.contact_id = p_loser_id
    and kept.contact_id = p_winner_id
    and kept.campaign_id = moved.campaign_id;

  update public.crm_campaign_people set contact_id = p_winner_id where contact_id = p_loser_id;

  if exists (
    select 1
    from public.contact_restrictions as restriction
    where restriction.contact_id in (
      select crm_private.contact_merge_chain(p_loser_id)
      union all
      select crm_private.contact_merge_chain(p_winner_id)
    )
  ) then
    update public.crm_campaign_people
    set state = 'stopped', stop_reason = 'restricted'
    where contact_id = p_winner_id and state = 'included';
  end if;

  -- Losing or swapping the merged contact changes what was approved. Only stopping the kept person does not.
  update public.crm_campaigns
  set status = 'draft', content_hash = crm_private.campaign_content_hash(id), updated_at = now()
  where id = any(v_changed_campaign_ids) and status <> 'finished';
end;
$$;

revoke all on function
  crm_private.campaign_content_hash(bigint),
  crm_private.campaign_person_exclusion(bigint, bigint, text)
from public, anon, authenticated, service_role;
revoke all on function
  public.build_campaign_people(bigint, bigint[]),
  crm_private.move_campaign_people(bigint, bigint)
from public, anon, authenticated, service_role;
grant execute on function
  public.build_campaign_people(bigint, bigint[]),
  crm_private.move_campaign_people(bigint, bigint)
to authenticated, service_role;

revoke all on function public.preview_campaign_people(bigint[], bigint)
from public, anon, authenticated, service_role;
grant execute on function public.preview_campaign_people(bigint[], bigint) to authenticated, service_role;

-- An agent account may carry only crm_role, which current_outreach_actor does not read.
create or replace function crm_private.is_campaign_agent()
returns boolean
language plpgsql
stable
set search_path = ''
as $$
declare
  v_actor constant record := crm_private.current_outreach_actor();
begin
  return v_actor.actor_type = 'agent' or (
    v_actor.actor_sales_id is not null and exists (
      select 1
      from (
        select auth.jwt() -> 'app_metadata' as app_metadata
        union all
        select account.raw_app_meta_data from auth.users as account where account.id = auth.uid()
      ) as source
      where 'agent' in (source.app_metadata ->> 'crm_role', source.app_metadata ->> 'actor_type')
    )
  );
end;
$$;

create or replace function crm_private.check_campaign_status_move()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_is_allowed boolean;
begin
  if new.status is not distinct from old.status then
    return new;
  end if;

  v_is_allowed := case new.status
    when 'draft' then tg_op = 'INSERT' or old.status <> 'finished'
    when 'needs_approval' then old.status = 'draft'
    when 'running' then old.status in ('approved', 'paused') and new.content_hash = new.approved_content_hash
    when 'paused' then old.status = 'running'
    when 'finished' then old.status in ('running', 'paused')
    else old.status = 'needs_approval' and exists (
      select 1
      from public.crm_campaign_decisions as decision
      where decision.campaign_id = new.id
        and decision.approval_round = new.approval_round
        and decision.content_hash = new.content_hash
        and decision.decision = new.status
    )
  end;
  if v_is_allowed is not true then
    raise exception using
      errcode = '22023', message = 'campaign status move not allowed', hint = 'crm_campaign_status_invalid';
  end if;

  if new.status = 'approved' then
    new.approved_content_hash := new.content_hash;
  end if;

  if new.status = 'running' and crm_private.is_campaign_agent() then
    raise exception using
      errcode = '42501',
      message = 'an agent cannot start or resume a campaign',
      hint = 'crm_campaign_agent_forbidden';
  end if;
  return new;
end;
$$;

create or replace trigger check_campaign_status_move
  before insert or update of status on public.crm_campaigns
  for each row execute function crm_private.check_campaign_status_move();

create or replace function crm_private.lock_campaign(p_campaign_id bigint)
returns public.crm_campaigns
language plpgsql
set search_path = ''
as $$
declare
  v_actor constant record := crm_private.current_outreach_actor();
  v_campaign public.crm_campaigns;
begin
  select * into v_campaign
  from public.crm_campaigns as campaign
  where campaign.id = p_campaign_id
    and (
      v_actor.actor_sales_id is null
      or campaign.fixture_run_id is not distinct from crm_private.current_fixture_run_id()
    )
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'campaign not found', hint = 'crm_campaign_not_found';
  end if;
  return v_campaign;
end;
$$;

-- The caller must hold the lock on the campaign row.
create or replace function crm_private.note_campaign_change(p_campaign_id bigint)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_actor constant record := crm_private.current_outreach_actor();
  v_content_hash constant text := crm_private.campaign_content_hash(p_campaign_id);
begin
  update public.crm_campaigns
  set
    status = case when content_hash is distinct from v_content_hash then 'draft' else status end,
    content_hash = v_content_hash,
    updated_at = now()
  where id = p_campaign_id and status <> 'finished';
  if not found then
    raise exception using
      errcode = '22023', message = 'a finished campaign cannot change', hint = 'crm_campaign_status_invalid';
  end if;

  insert into public.crm_campaign_preparers (campaign_id, actor_type, actor_id, sales_id, fixture_run_id)
  select
    campaign.id,
    case when crm_private.is_campaign_agent() then 'agent' else v_actor.actor_type end,
    v_actor.actor_id,
    v_actor.actor_sales_id,
    campaign.fixture_run_id
  from public.crm_campaigns as campaign
  where campaign.id = p_campaign_id
  on conflict (campaign_id, actor_type, actor_id) do nothing;
end;
$$;

-- Saving the same content again moves only updated_at, and a timestamp's text depends on the session time zone,
-- so neither timestamp counts.
create or replace function crm_private.campaign_version_of(p_campaign public.crm_campaigns)
returns text
language sql
stable
set search_path = ''
as $$
  select encode(extensions.digest(convert_to(jsonb_build_object(
    'campaign', to_jsonb(p_campaign) - array['created_at', 'updated_at'],
    'steps', (
      select jsonb_agg(to_jsonb(step) order by step.id)
      from public.crm_campaign_steps as step
      where step.campaign_id = p_campaign.id
    ),
    'people', (
      select jsonb_agg(to_jsonb(person) order by person.id)
      from public.crm_campaign_people as person
      where person.campaign_id = p_campaign.id
    ),
    'messages', (
      select jsonb_agg(to_jsonb(message) order by message.id)
      from public.crm_campaign_messages as message
      where message.campaign_id = p_campaign.id
    )
  )::text, 'UTF8'), 'sha256'), 'hex');
$$;

create or replace function public.campaign_version(p_campaign_id bigint)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor constant record := crm_private.current_outreach_actor();
  v_campaign public.crm_campaigns;
begin
  select * into v_campaign
  from public.crm_campaigns as campaign
  where campaign.id = p_campaign_id
    and (
      v_actor.actor_sales_id is null
      or campaign.fixture_run_id is not distinct from crm_private.current_fixture_run_id()
    );
  if not found then
    raise exception using errcode = 'P0002', message = 'campaign not found', hint = 'crm_campaign_not_found';
  end if;
  return crm_private.campaign_version_of(v_campaign);
end;
$$;

create or replace function public.assert_campaign_version(p_campaign_id bigint, p_expected_version text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_campaign constant public.crm_campaigns := crm_private.lock_campaign(p_campaign_id);
  v_version constant text := crm_private.campaign_version_of(v_campaign);
begin
  if (p_expected_version ~ '\S') is not true then
    raise exception using
      errcode = '22023', message = 'a campaign version is required', hint = 'crm_campaign_invalid';
  end if;
  if p_expected_version <> v_version then
    raise exception using
      errcode = '40001',
      message = 'the campaign changed since it was read',
      detail = v_version,
      hint = 'crm_campaign_version_stale';
  end if;
end;
$$;

create or replace function public.submit_campaign(p_campaign_id bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_campaign constant public.crm_campaigns := crm_private.lock_campaign(p_campaign_id);
  v_postal_address text := v_campaign.postal_address;
  v_missing text;
begin
  if v_campaign.status <> 'draft' then
    raise exception using
      errcode = '22023', message = 'only a draft campaign can be submitted', hint = 'crm_campaign_status_invalid';
  end if;

  if v_postal_address is null then
    select settings.postal_address into v_postal_address
    from public.crm_campaign_sending_settings as settings
    where settings.fixture_run_id is not distinct from v_campaign.fixture_run_id;
  end if;

  select concat_ws(
    ', ',
    case when cardinality(v_campaign.sending_account_ids) = 0 or exists (
      select 1
      from unnest(v_campaign.sending_account_ids) as sending(account_id)
      where not exists (
        select 1
        from public.crm_google_accounts as account
        where account.account_id = sending.account_id
          and account.status = 'connected'
          and 'https://www.googleapis.com/auth/gmail.send' = any(account.capabilities)
          and account.fixture_run_id is not distinct from v_campaign.fixture_run_id
      )
    ) then 'sending_account_ids' end,
    case when v_campaign.start_date is null then 'start_date' end,
    case when v_campaign.daily_new_people is null then 'daily_new_people' end,
    case when v_campaign.sending_start_hour is null then 'sending_start_hour' end,
    case when v_campaign.sending_end_hour is null then 'sending_end_hour' end,
    case when v_campaign.time_zone is null then 'time_zone' end,
    case when v_postal_address is null then 'postal_address' end,
    case when v_campaign.unsubscribe_line is null then 'unsubscribe_line' end,
    case when not exists (
      select 1 from public.crm_campaign_steps as step where step.campaign_id = p_campaign_id
    ) then 'steps' end,
    case when count(*) = 0 then 'people' end,
    case when bool_or((person.assigned_account_id = any(v_campaign.sending_account_ids)) is not true)
      then 'person_inboxes' end,
    case when bool_or(exists (
      select 1
      from public.crm_campaign_steps as step
      where step.campaign_id = p_campaign_id
        and not exists (
          select 1
          from public.crm_campaign_messages as message
          where message.person_id = person.id and message.step_id = step.id
        )
    )) then 'messages' end
  )
  into v_missing
  from public.crm_campaign_people as person
  where person.campaign_id = p_campaign_id and person.state = 'included';

  if v_missing <> '' then
    raise exception using
      errcode = '22023', message = 'campaign is incomplete', detail = v_missing, hint = 'crm_campaign_incomplete';
  end if;

  update public.crm_campaigns
  set postal_address = v_postal_address
  where id = p_campaign_id and postal_address is null;
  perform crm_private.note_campaign_change(p_campaign_id);
  update public.crm_campaigns
  set status = 'needs_approval', approval_round = approval_round + 1
  where id = p_campaign_id;
end;
$$;

create or replace function public.set_campaign_status(p_campaign_id bigint, p_action text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_campaign constant public.crm_campaigns := crm_private.lock_campaign(p_campaign_id);
  v_from text[];
  v_to text;
begin
  select move.from_statuses, move.to_status into v_from, v_to
  from (values
    ('start', array['approved'], 'running'),
    ('pause', array['running'], 'paused'),
    ('resume', array['paused'], 'running'),
    ('finish', array['running', 'paused'], 'finished'),
    ('withdraw', array['needs_approval', 'approved', 'rejected'], 'draft')
  ) as move(action, from_statuses, to_status)
  where move.action = p_action;
  if not found then
    raise exception using errcode = '22023', message = 'unknown campaign action', hint = 'crm_campaign_invalid';
  end if;
  if v_to = 'running' and crm_private.is_campaign_agent() then
    raise exception using
      errcode = '42501',
      message = 'an agent cannot start or resume a campaign',
      hint = 'crm_campaign_agent_forbidden';
  end if;
  if v_campaign.status <> all(v_from) then
    raise exception using
      errcode = '22023',
      message = format('cannot %s a campaign that is %s', p_action, v_campaign.status),
      hint = 'crm_campaign_status_invalid';
  end if;

  update public.crm_campaigns set status = v_to, updated_at = now() where id = p_campaign_id;
  return v_to;
end;
$$;

create or replace function public.remove_campaign_person(p_campaign_id bigint, p_person_id bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform crm_private.lock_campaign(p_campaign_id);

  if not exists (
    select 1
    from public.crm_campaign_people as person
    where person.id = p_person_id and person.campaign_id = p_campaign_id
  ) then
    raise exception using
      errcode = 'P0002', message = 'campaign person not found', hint = 'crm_campaign_person_not_found';
  end if;

  update public.crm_campaign_people set state = 'removed' where id = p_person_id and state = 'included';
  if found then
    perform crm_private.note_campaign_change(p_campaign_id);
  end if;
end;
$$;

revoke all on function
  crm_private.is_campaign_agent(),
  crm_private.check_campaign_status_move(),
  crm_private.lock_campaign(bigint),
  crm_private.note_campaign_change(bigint),
  crm_private.campaign_version_of(public.crm_campaigns)
from public, anon, authenticated, service_role;
revoke all on function
  public.campaign_version(bigint),
  public.assert_campaign_version(bigint, text)
from public, anon, authenticated, service_role;
grant execute on function
  public.campaign_version(bigint),
  public.assert_campaign_version(bigint, text)
to authenticated, service_role;
revoke all on function
  public.submit_campaign(bigint),
  public.set_campaign_status(bigint, text),
  public.remove_campaign_person(bigint, bigint)
from public, anon, authenticated, service_role;
grant execute on function
  public.submit_campaign(bigint),
  public.set_campaign_status(bigint, text),
  public.remove_campaign_person(bigint, bigint)
to authenticated, service_role;

create or replace function public.save_campaign(p_campaign jsonb)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_editable_keys constant text[] := array[
    'id', 'name', 'audience_filter', 'goal', 'start_date', 'daily_new_people', 'sending_start_hour',
    'sending_end_hour', 'time_zone', 'sending_account_ids', 'postal_address', 'unsubscribe_line'
  ];
  c_agent_forbidden_keys constant text[] := array[
    'sending_account_ids', 'start_date', 'daily_new_people', 'sending_start_hour', 'sending_end_hour',
    'time_zone', 'postal_address', 'unsubscribe_line'
  ];
  v_actor constant record := crm_private.current_outreach_actor();
  v_is_valid boolean;
  v_campaign public.crm_campaigns;
begin
  if jsonb_typeof(p_campaign) = 'object'
    and p_campaign ?| c_agent_forbidden_keys
    and crm_private.is_campaign_agent()
  then
    raise exception using
      errcode = '42501',
      message = 'an agent cannot change a campaign''s inboxes or sending settings',
      hint = 'crm_campaign_agent_forbidden';
  end if;

  v_is_valid := case when jsonb_typeof(p_campaign) = 'object' then
    p_campaign - c_editable_keys = '{}'
    and (not p_campaign ? 'id' or p_campaign ->> 'id' ~ '^[0-9]{1,18}$')
    and (
      p_campaign ->> 'time_zone' is null
      or exists (select 1 from pg_catalog.pg_timezone_names as zone where zone.name = p_campaign ->> 'time_zone')
    )
  end;
  if v_is_valid is not true then
    raise exception using errcode = '22023', message = 'invalid campaign settings', hint = 'crm_campaign_invalid';
  end if;

  if p_campaign ? 'id' then
    v_campaign := crm_private.lock_campaign((p_campaign ->> 'id')::bigint);
  elsif v_actor.actor_sales_id is null then
    raise exception using
      errcode = '42501', message = 'a campaign needs an owner', hint = 'crm_campaign_owner_required';
  else
    v_campaign.owner_sales_id := v_actor.actor_sales_id;
    v_campaign.fixture_run_id := crm_private.current_fixture_run_id();
    v_campaign.sending_account_ids := '{}';
  end if;

  -- Raised again with a fixed message, because PostgreSQL's own detail echoes the refused content.
  begin
    v_campaign := jsonb_populate_record(v_campaign, p_campaign);
    if p_campaign ? 'id' then
      update public.crm_campaigns
      set
        name = v_campaign.name,
        audience_filter = v_campaign.audience_filter,
        goal = v_campaign.goal,
        start_date = v_campaign.start_date,
        daily_new_people = v_campaign.daily_new_people,
        sending_start_hour = v_campaign.sending_start_hour,
        sending_end_hour = v_campaign.sending_end_hour,
        time_zone = v_campaign.time_zone,
        sending_account_ids = v_campaign.sending_account_ids,
        postal_address = v_campaign.postal_address,
        unsubscribe_line = v_campaign.unsubscribe_line
      where id = v_campaign.id;
    else
      insert into public.crm_campaigns (
        name, audience_filter, goal, start_date, daily_new_people, sending_start_hour, sending_end_hour, time_zone,
        sending_account_ids, postal_address, unsubscribe_line, owner_sales_id, fixture_run_id
      ) values (
        v_campaign.name, v_campaign.audience_filter, v_campaign.goal, v_campaign.start_date,
        v_campaign.daily_new_people, v_campaign.sending_start_hour, v_campaign.sending_end_hour, v_campaign.time_zone,
        v_campaign.sending_account_ids, v_campaign.postal_address, v_campaign.unsubscribe_line,
        v_campaign.owner_sales_id, v_campaign.fixture_run_id
      )
      returning id into v_campaign.id;
    end if;
  exception when check_violation or not_null_violation or data_exception then
    raise exception using errcode = '22023', message = 'invalid campaign settings', hint = 'crm_campaign_invalid';
  end;

  if exists (
    select 1
    from unnest(v_campaign.sending_account_ids) as sending(account_id)
    where not exists (
      select 1
      from public.crm_google_accounts as account
      where account.account_id = sending.account_id
        and account.fixture_run_id is not distinct from v_campaign.fixture_run_id
    )
  ) then
    raise exception using
      errcode = '22023', message = 'unknown sending inbox', hint = 'crm_campaign_account_invalid';
  end if;

  update public.crm_campaign_people as person
  set assigned_account_id = v_campaign.sending_account_ids[
    (orphan.position - 1) % nullif(cardinality(v_campaign.sending_account_ids), 0) + 1
  ]
  from (
    select listed.id, row_number() over (order by listed.id) as position
    from public.crm_campaign_people as listed
    where listed.campaign_id = v_campaign.id
      and listed.state = 'included'
      and (listed.assigned_account_id = any(v_campaign.sending_account_ids)) is not true
  ) as orphan
  where person.id = orphan.id;

  perform crm_private.note_campaign_change(v_campaign.id);

  -- The content hash leaves the schedule out, so clearing it would not return the campaign to draft.
  if exists (
    select 1
    from public.crm_campaigns as saved
    where saved.id = v_campaign.id
      and saved.status in ('needs_approval', 'approved', 'running', 'paused')
      and num_nulls(saved.start_date, saved.sending_start_hour, saved.sending_end_hour, saved.time_zone) > 0
  ) then
    raise exception using
      errcode = '22023', message = 'a submitted campaign needs its whole schedule', hint = 'crm_campaign_invalid';
  end if;
  return v_campaign.id;
end;
$$;

-- One transaction for the version check, the settings and the people, so a failure or a teammate's save cannot land
-- between them. A new campaign needs a request key: a retry finds the campaign the first try made and changes nothing.
-- is_conflict says that the retry carried other content than that first try.
create or replace function public.save_campaign_draft(
  p_campaign jsonb,
  p_contact_ids bigint[] default null,
  p_expected_version text default null,
  p_request_key text default null
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  c_operation constant text := 'save_campaign';
  v_request_hash text;
  v_claim record;
  v_campaign_id bigint;
begin
  if p_campaign ? 'id' then
    perform public.assert_campaign_version((p_campaign ->> 'id')::bigint, p_expected_version);
  else
    v_request_hash := crm_private.request_payload_hash(
      jsonb_build_object('campaign', p_campaign, 'contact_ids', p_contact_ids)
    );
    begin
      select * into v_claim from crm_private.claim_request_key(c_operation, p_request_key, v_request_hash);
    exception when unique_violation then
      select keys.result_entity_id into strict v_campaign_id
      from public.crm_request_keys as keys
      where keys.principal_id = crm_private.current_request_principal()
        and keys.operation = c_operation
        and keys.request_key = p_request_key;
      return jsonb_build_object('campaign_id', v_campaign_id, 'is_conflict', true);
    end;
    if v_claim.replayed then
      return jsonb_build_object('campaign_id', v_claim.result_entity_id, 'is_conflict', false);
    end if;
  end if;

  v_campaign_id := public.save_campaign(p_campaign);
  if p_contact_ids is not null then
    perform public.build_campaign_people(v_campaign_id, p_contact_ids);
  end if;
  if v_request_hash is not null then
    perform crm_private.complete_request_key(
      c_operation, p_request_key, v_request_hash, 'crm_campaigns', v_campaign_id, gen_random_uuid()
    );
  end if;
  return jsonb_build_object('campaign_id', v_campaign_id, 'is_conflict', false);
end;
$$;

revoke all on function public.save_campaign_draft(jsonb, bigint[], text, text)
from public, anon, authenticated, service_role;
grant execute on function public.save_campaign_draft(jsonb, bigint[], text, text) to authenticated, service_role;

-- The caller names the owner but never the inbox, so an agent can prepare a campaign for a teammate to approve.
-- One refusal for every ineligible owner, so it does not tell which sales ids exist in another fixture run.
create or replace function public.create_campaign_for_owner(
  p_owner_sales_id bigint,
  p_name text,
  p_audience_filter jsonb default '{}',
  p_goal text default null
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_fixture_run_id constant text := crm_private.current_fixture_run_id();
  v_account_id text;
  v_campaign_id bigint;
begin
  perform crm_private.current_request_principal();

  select inbox.account_id into v_account_id
  from public.sales as member
  join auth.users as account on account.id = member.user_id
  join public.crm_google_accounts as inbox on inbox.owner_sales_id = member.id
  where member.id = p_owner_sales_id
    and not member.disabled
    and member.fixture_run_id is not distinct from v_fixture_run_id
    and account.deleted_at is null
    and (account.banned_until is null or account.banned_until <= now())
    and 'agent' is distinct from account.raw_app_meta_data ->> 'crm_role'
    and 'agent' is distinct from account.raw_app_meta_data ->> 'actor_type'
    and inbox.status = 'connected'
    and 'https://www.googleapis.com/auth/gmail.send' = any(inbox.capabilities)
    and inbox.fixture_run_id is not distinct from v_fixture_run_id
  order by inbox.connected_at, inbox.account_id
  limit 1;
  if not found then
    raise exception using
      errcode = '22023',
      message = 'the owner is not an active teammate with a connected sending inbox',
      hint = 'crm_campaign_owner_not_connected';
  end if;

  -- Raised again with a fixed message, because PostgreSQL's own detail echoes the refused content.
  begin
    insert into public.crm_campaigns (
      name, audience_filter, goal, sending_account_ids, owner_sales_id, fixture_run_id
    ) values (
      p_name, p_audience_filter, p_goal, array[v_account_id], p_owner_sales_id, v_fixture_run_id
    )
    returning id into v_campaign_id;
  exception when check_violation or not_null_violation or data_exception then
    raise exception using errcode = '22023', message = 'invalid campaign settings', hint = 'crm_campaign_invalid';
  end;

  perform crm_private.note_campaign_change(v_campaign_id);
  return v_campaign_id;
end;
$$;

revoke all on function public.create_campaign_for_owner(bigint, text, jsonb, text)
from public, anon, authenticated, service_role;
grant execute on function public.create_campaign_for_owner(bigint, text, jsonb, text) to authenticated, service_role;

create or replace function public.set_campaign_person_address(
  p_campaign_id bigint,
  p_person_id bigint,
  p_address text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_person public.crm_campaign_people;
  v_address text;
  v_reason text;
begin
  perform crm_private.lock_campaign(p_campaign_id);

  select * into v_person
  from public.crm_campaign_people as person
  where person.id = p_person_id and person.campaign_id = p_campaign_id;
  if not found then
    raise exception using
      errcode = 'P0002', message = 'campaign person not found', hint = 'crm_campaign_person_not_found';
  end if;
  if v_person.state <> 'included' or (p_address ~ '\S') is not true then
    raise exception using errcode = '22023', message = 'invalid campaign person', hint = 'crm_campaign_invalid';
  end if;

  select verdict.chosen_address, verdict.exclusion_reason into v_address, v_reason
  from crm_private.campaign_person_exclusion(p_campaign_id, v_person.contact_id, p_address) as verdict;
  if v_reason is null and exists (
    select 1
    from public.crm_campaign_people as other
    where other.campaign_id = p_campaign_id and other.id <> p_person_id and other.chosen_address = v_address
  ) then
    v_reason := 'duplicate_address';
  end if;
  if v_reason is not null then
    raise exception using
      errcode = '22023',
      message = 'this address cannot be used in the campaign',
      detail = v_reason,
      hint = 'crm_campaign_person_excluded';
  end if;

  if v_address <> v_person.chosen_address then
    update public.crm_campaign_people set chosen_address = v_address where id = p_person_id;
    perform crm_private.note_campaign_change(p_campaign_id);
  end if;
end;
$$;

revoke all on function
  public.save_campaign(jsonb),
  public.set_campaign_person_address(bigint, bigint, text)
from public, anon, authenticated, service_role;
grant execute on function
  public.save_campaign(jsonb),
  public.set_campaign_person_address(bigint, bigint, text)
to authenticated, service_role;

create or replace function public.set_campaign_steps(p_campaign_id bigint, p_steps jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_campaign constant public.crm_campaigns := crm_private.lock_campaign(p_campaign_id);
  v_count constant integer := case when jsonb_typeof(p_steps) = 'array' then jsonb_array_length(p_steps) end;
  v_is_valid boolean;
  v_is_unchanged boolean;
begin
  if v_campaign.status = 'finished' then
    raise exception using
      errcode = '22023', message = 'a finished campaign cannot change', hint = 'crm_campaign_status_invalid';
  end if;
  if v_count > 5 then
    raise exception using
      errcode = '22023', message = 'a campaign holds at most 5 steps', hint = 'crm_campaign_limit_exceeded';
  end if;

  if v_count > 0 then
    select bool_and((ordered.day_offset > ordered.previous_day_offset) is true) into v_is_valid
    from (
      select parsed.day_offset, lag(parsed.day_offset, 1, -1) over (order by parsed.position) as previous_day_offset
      from (
        select
          listed.position,
          case when jsonb_typeof(listed.step) = 'object' then
            case when listed.step - array['day_offset', 'purpose'] = '{}'
              and jsonb_typeof(listed.step -> 'day_offset') = 'number'
              and listed.step ->> 'day_offset' ~ '^[0-9]{1,3}$'
              and jsonb_typeof(listed.step -> 'purpose') = 'string'
            then (listed.step ->> 'day_offset')::integer end
          end as day_offset
        from jsonb_array_elements(p_steps) with ordinality as listed(step, position)
      ) as parsed
    ) as ordered;
  end if;
  if v_is_valid is not true then
    raise exception using errcode = '22023', message = 'invalid campaign steps', hint = 'crm_campaign_invalid';
  end if;

  select jsonb_agg(
    jsonb_build_object('day_offset', step.day_offset, 'purpose', step.purpose) order by step.step_order
  ) is not distinct from p_steps
  into v_is_unchanged
  from public.crm_campaign_steps as step
  where step.campaign_id = p_campaign_id;

  if not v_is_unchanged then
    delete from public.crm_campaign_steps where campaign_id = p_campaign_id;
    begin
      insert into public.crm_campaign_steps (campaign_id, step_order, day_offset, purpose, fixture_run_id)
      select
        p_campaign_id, listed.position, (listed.step ->> 'day_offset')::smallint, listed.step ->> 'purpose',
        v_campaign.fixture_run_id
      from jsonb_array_elements(p_steps) with ordinality as listed(step, position);
    exception when check_violation or not_null_violation or data_exception then
      raise exception using errcode = '22023', message = 'invalid campaign steps', hint = 'crm_campaign_invalid';
    end;
    perform crm_private.note_campaign_change(p_campaign_id);
  end if;

  return (
    select jsonb_agg(
      jsonb_build_object('step_id', step.id, 'step_order', step.step_order) order by step.step_order
    )
    from public.crm_campaign_steps as step
    where step.campaign_id = p_campaign_id
  );
end;
$$;

create or replace function public.set_campaign_messages(p_campaign_id bigint, p_messages jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_bulk_mail_wording constant text :=
    'unsubscribe|out of office|automatic reply|auto-?reply|mailer-daemon|delivery status notification';
  v_campaign constant public.crm_campaigns := crm_private.lock_campaign(p_campaign_id);
  v_count constant integer := case when jsonb_typeof(p_messages) = 'array' then jsonb_array_length(p_messages) end;
  v_is_valid boolean;
begin
  if v_campaign.status = 'finished' then
    raise exception using
      errcode = '22023', message = 'a finished campaign cannot change', hint = 'crm_campaign_status_invalid';
  end if;
  if v_count > 5000 then
    raise exception using
      errcode = '22023', message = 'a campaign holds at most 5000 messages', hint = 'crm_campaign_limit_exceeded';
  end if;
  if v_count = 0 then
    return;
  end if;

  if v_count > 0 then
    select bool_and(
      case when jsonb_typeof(message) = 'object' then
        message - array['person_id', 'step_id', 'subject', 'body'] = '{}'
        and jsonb_typeof(message -> 'person_id') = 'number'
        and message ->> 'person_id' ~ '^[0-9]{1,18}$'
        and jsonb_typeof(message -> 'step_id') = 'number'
        and message ->> 'step_id' ~ '^[0-9]{1,18}$'
        and jsonb_typeof(message -> 'subject') = 'string'
        and message ->> 'subject' !~* c_bulk_mail_wording
        and jsonb_typeof(message -> 'body') = 'string'
        and message ->> 'body' !~* c_bulk_mail_wording
      end is true
    ) into v_is_valid
    from jsonb_array_elements(p_messages) as message;
  end if;
  if v_is_valid then
    select count(distinct (person.id, step.id)) = v_count into v_is_valid
    from jsonb_to_recordset(p_messages) as entry(person_id bigint, step_id bigint)
    join public.crm_campaign_people as person
      on person.id = entry.person_id and person.campaign_id = p_campaign_id and person.state = 'included'
    join public.crm_campaign_steps as step
      on step.id = entry.step_id and step.campaign_id = p_campaign_id;
  end if;
  if v_is_valid is not true then
    raise exception using errcode = '22023', message = 'invalid campaign message', hint = 'crm_campaign_invalid';
  end if;

  begin
    insert into public.crm_campaign_messages as saved
      (campaign_id, person_id, step_id, subject, body, fixture_run_id)
    select p_campaign_id, entry.person_id, entry.step_id, entry.subject, entry.body, v_campaign.fixture_run_id
    from jsonb_to_recordset(p_messages) as entry(person_id bigint, step_id bigint, subject text, body text)
    on conflict (person_id, step_id) do update
    set subject = excluded.subject, body = excluded.body
    where (saved.subject, saved.body) is distinct from (excluded.subject, excluded.body);
  exception when check_violation or not_null_violation or data_exception then
    raise exception using errcode = '22023', message = 'invalid campaign message', hint = 'crm_campaign_invalid';
  end;
  if found then
    perform crm_private.note_campaign_change(p_campaign_id);
  end if;
end;
$$;

revoke all on function
  public.set_campaign_steps(bigint, jsonb),
  public.set_campaign_messages(bigint, jsonb)
from public, anon, authenticated, service_role;
grant execute on function
  public.set_campaign_steps(bigint, jsonb),
  public.set_campaign_messages(bigint, jsonb)
to authenticated, service_role;

create or replace function crm_private.has_usable_campaign_inboxes(
  p_campaign public.crm_campaigns,
  p_owner_sales_id bigint default null
)
returns boolean
language sql
stable
set search_path = ''
as $$
  select count(*) > 0 and bool_and(exists (
    select 1
    from public.crm_google_accounts as account
    where account.account_id = sending.account_id
      and account.status = 'connected'
      and 'https://www.googleapis.com/auth/gmail.send' = any(account.capabilities)
      and account.owner_sales_id = coalesce(p_owner_sales_id, account.owner_sales_id)
      and account.fixture_run_id is not distinct from p_campaign.fixture_run_id
  ))
  from unnest(p_campaign.sending_account_ids) as sending(account_id);
$$;

-- The approver role comes from auth.users, because a JWT outlives a revoked role.
create or replace function crm_private.assert_campaign_approver(
  p_campaign public.crm_campaigns,
  out user_id uuid,
  out sales_id bigint
)
language plpgsql
stable
set search_path = ''
as $$
declare
  v_actor constant record := crm_private.current_outreach_actor();
begin
  if v_actor.actor_type <> 'human'
    or auth.jwt() -> 'app_metadata' ->> 'crm_role' = 'agent'
    or not exists (
      select 1
      from auth.users as account
      where account.id = auth.uid()
        and account.raw_app_meta_data ->> 'crm_role' = 'approver'
        and account.raw_app_meta_data ->> 'actor_type' is distinct from 'agent'
        and account.deleted_at is null
        and (account.banned_until is null or account.banned_until <= now())
    )
    or (
      (
        p_campaign.owner_sales_id = v_actor.actor_sales_id
        or exists (
          select 1
          from public.crm_campaign_preparers as preparer
          where preparer.campaign_id = p_campaign.id
            and (preparer.actor_id = v_actor.actor_id or preparer.sales_id = v_actor.actor_sales_id)
        )
      )
      and not crm_private.has_usable_campaign_inboxes(p_campaign, v_actor.actor_sales_id)
    )
  then
    raise exception using
      errcode = '42501',
      message = 'only a designated human can decide a campaign, and its preparer only when every inbox is their own',
      hint = 'crm_campaign_approval_forbidden';
  end if;

  user_id := auth.uid();
  sales_id := v_actor.actor_sales_id;
end;
$$;

create or replace function public.decide_campaign(
  p_campaign_id bigint,
  p_approval_round integer,
  p_content_hash text,
  p_decision text,
  p_reason text default null
)
returns public.crm_campaign_decisions
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_campaign public.crm_campaigns;
  v_decider record;
  v_decision public.crm_campaign_decisions;
  v_missing text;
  v_excluded jsonb;
begin
  if p_campaign_id is null
    or (p_approval_round >= 1) is not true
    or (p_content_hash ~ '^[0-9a-f]{64}$') is not true
    or (p_decision in ('approved', 'rejected')) is not true
    or (p_reason is not null and (length(p_reason) > 500 or not crm_private.is_safe_outreach_text(p_reason)))
  then
    raise exception using errcode = '22023', message = 'invalid campaign decision', hint = 'crm_campaign_invalid';
  end if;

  v_campaign := crm_private.lock_campaign(p_campaign_id);
  v_decider := crm_private.assert_campaign_approver(v_campaign);

  if v_campaign.status = 'draft'
    or v_campaign.approval_round <> p_approval_round
    or v_campaign.content_hash is distinct from p_content_hash
    or crm_private.campaign_content_hash(p_campaign_id) is distinct from p_content_hash
  then
    raise exception using
      errcode = '40001', message = 'the campaign changed since it was submitted', hint = 'crm_campaign_stale';
  end if;

  select * into v_decision
  from public.crm_campaign_decisions as decision
  where decision.campaign_id = p_campaign_id and decision.approval_round = p_approval_round;
  if found then
    if (v_decision.decider_user_id, v_decision.decision, v_decision.reason)
      is distinct from (v_decider.user_id, p_decision, p_reason)
    then
      raise exception using
        errcode = '23505',
        message = 'this approval round already has a decision',
        hint = 'crm_campaign_decision_conflict';
    end if;
    return v_decision;
  end if;

  if p_decision = 'approved' then
    -- One approval at a time, so two campaigns that share a contact cannot both pass the check below.
    perform pg_advisory_xact_lock(hashtext('crm_campaign_approval'));

    v_missing := concat_ws(
      ', ',
      case when not crm_private.has_usable_campaign_inboxes(v_campaign) then 'sending_account_ids' end,
      case when not exists (
        select 1
        from public.crm_campaign_people as person
        where person.campaign_id = p_campaign_id and person.state = 'included'
      ) then 'people' end
    );
    if v_missing <> '' then
      raise exception using
        errcode = '22023', message = 'campaign is incomplete', detail = v_missing, hint = 'crm_campaign_incomplete';
    end if;

    select jsonb_object_agg(excluded.exclusion_reason, excluded.people) into v_excluded
    from (
      select verdict.exclusion_reason, count(*) as people
      from public.crm_campaign_people as person
      cross join lateral crm_private.campaign_person_exclusion(
        p_campaign_id, person.contact_id, person.chosen_address
      ) as verdict
      where person.campaign_id = p_campaign_id
        and person.state = 'included'
        and verdict.exclusion_reason is not null
      group by verdict.exclusion_reason
    ) as excluded;
    if v_excluded is not null then
      raise exception using
        errcode = '22023',
        message = 'some people can no longer be in the campaign',
        detail = v_excluded::text,
        hint = 'crm_campaign_people_excluded';
    end if;
  end if;

  insert into public.crm_campaign_decisions (
    campaign_id, approval_round, content_hash, decision, reason, decided_at,
    decider_user_id, decider_sales_id, fixture_run_id
  ) values (
    p_campaign_id, p_approval_round, p_content_hash, p_decision, p_reason, clock_timestamp(),
    v_decider.user_id, v_decider.sales_id, v_campaign.fixture_run_id
  )
  returning * into v_decision;

  update public.crm_campaigns set status = p_decision, updated_at = now() where id = p_campaign_id;
  return v_decision;
end;
$$;

revoke all on function
  crm_private.has_usable_campaign_inboxes(public.crm_campaigns, bigint),
  crm_private.assert_campaign_approver(public.crm_campaigns)
from public, anon, authenticated, service_role;
revoke all on function public.decide_campaign(bigint, integer, text, text, text)
from public, anon, authenticated, service_role;
grant execute on function public.decide_campaign(bigint, integer, text, text, text) to authenticated;

create or replace function crm_private.issue_campaign_unsubscribe_token(p_person_id bigint)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_token constant text := translate(
    rtrim(encode(extensions.gen_random_bytes(32), 'base64'), '='), '+/', '-_'
  );
begin
  insert into crm_private.campaign_unsubscribe_tokens (token_hash, contact_id, chosen_address, fixture_run_id)
  select
    encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), person.contact_id, person.chosen_address, person.fixture_run_id
  from public.crm_campaign_people as person
  where person.id = p_person_id;
  if not found then
    raise exception using
      errcode = 'P0002', message = 'campaign person not found', hint = 'crm_campaign_person_not_found';
  end if;
  return v_token;
end;
$$;

create or replace function crm_private.count_unsubscribe_request(p_token_hash text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_hourly_limit constant integer := 10;
  v_window_start constant timestamptz := date_trunc('hour', now());
  v_count integer;
begin
  delete from crm_private.unsubscribe_request_counts where window_start < v_window_start;

  insert into crm_private.unsubscribe_request_counts as counted (token_hash, window_start)
  values (p_token_hash, v_window_start)
  on conflict (token_hash, window_start) do update
  set request_count = least(counted.request_count, c_hourly_limit) + 1
  returning request_count into v_count;
  return v_count <= c_hourly_limit;
end;
$$;

create or replace function public.unsubscribe_campaign_person(p_token_hash text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_token crm_private.campaign_unsubscribe_tokens;
  v_restriction_id bigint;
begin
  -- Campaigns before contacts, as in a merge, so the two cannot deadlock. The token is claimed after
  -- the lock, because a merge that held it may have moved the token.
  perform 1
  from public.crm_campaigns as campaign
  where campaign.id in (
    select person.campaign_id
    from crm_private.campaign_unsubscribe_tokens as token
    join public.crm_campaign_people as person
      on person.fixture_run_id is not distinct from token.fixture_run_id
      and (person.contact_id = token.contact_id or person.chosen_address = token.chosen_address)
    where token.token_hash = p_token_hash
  )
  order by campaign.id
  for update;

  update crm_private.campaign_unsubscribe_tokens as token
  set used_at = now()
  where token.token_hash = p_token_hash and token.used_at is null
  returning * into v_token;
  if not found then
    return;
  end if;

  insert into public.contact_restrictions (contact_id, source, reason_code, restricted_by)
  values (v_token.contact_id, 'unsubscribe_link', 'unsubscribe', null)
  on conflict (contact_id, source, reason_code) do nothing
  returning id into v_restriction_id;

  -- Another link of this contact may have added the restriction, but this link's address still has to stop.
  if v_restriction_id is not null then
    insert into public.crm_activity_events (
      source, source_event_id, channel, direction, occurred_at, summary,
      contact_id, actor_type, actor_id, fixture_run_id
    ) values (
      'campaign_unsubscribe', 'restriction:' || v_restriction_id, 'email', 'inbound', now(),
      'Opted out of campaign emails', v_token.contact_id, 'system', 'unsubscribe_link', v_token.fixture_run_id
    );
  end if;

  update public.crm_campaign_people as person
  set state = 'stopped', stop_reason = 'unsubscribe'
  from public.crm_campaigns as campaign
  where campaign.id = person.campaign_id
    and campaign.status <> 'finished'
    and person.state = 'included'
    and person.fixture_run_id is not distinct from v_token.fixture_run_id
    and (person.contact_id = v_token.contact_id or person.chosen_address = v_token.chosen_address);
end;
$$;

revoke all on function
  crm_private.issue_campaign_unsubscribe_token(bigint),
  crm_private.count_unsubscribe_request(text),
  public.unsubscribe_campaign_person(text)
from public, anon, authenticated, service_role;
grant execute on function
  crm_private.issue_campaign_unsubscribe_token(bigint),
  crm_private.count_unsubscribe_request(text),
  public.unsubscribe_campaign_person(text)
to service_role;

grant execute on function public.decide_campaign(bigint, integer, text, text, text) to authenticated;

create table public.crm_campaign_sending_settings (
  id bigint generated always as identity primary key,
  postal_address text
    constraint crm_campaign_sending_settings_postal_address_check
    check (postal_address is null or (length(postal_address) <= 300 and crm_private.is_safe_outreach_text(postal_address))),
  sending_start_hour smallint not null default 8
    constraint crm_campaign_sending_settings_start_hour_check check (sending_start_hour between 0 and 23),
  sending_end_hour smallint not null default 17
    constraint crm_campaign_sending_settings_end_hour_check check (sending_end_hour between 1 and 24),
  weekdays_only boolean not null default true,
  updated_at timestamptz not null default now(),
  fixture_run_id text references public.fixture_runs(run_id),
  constraint crm_campaign_sending_settings_hours_check check (sending_start_hour < sending_end_hour),
  constraint crm_campaign_sending_settings_fixture_run_key unique nulls not distinct (fixture_run_id)
);

-- No foreign key to the inbox: it can move to another scope, and the limit stays with the scope that saved it.
create table public.crm_campaign_inbox_limits (
  account_id text not null
    constraint crm_campaign_inbox_limits_account_id_check check (account_id ~ '^[0-9a-f]{64}$'),
  daily_limit smallint not null default 40
    constraint crm_campaign_inbox_limits_daily_limit_check check (daily_limit between 1 and 200),
  updated_at timestamptz not null default now(),
  fixture_run_id text references public.fixture_runs(run_id),
  constraint crm_campaign_inbox_limits_account_key unique nulls not distinct (account_id, fixture_run_id)
);

create index crm_campaign_inbox_limits_fixture_run_idx
  on public.crm_campaign_inbox_limits (fixture_run_id) where fixture_run_id is not null;

alter table public.crm_campaign_sending_settings enable row level security;
alter table public.crm_campaign_inbox_limits enable row level security;

create policy "CRM members read campaign sending settings" on public.crm_campaign_sending_settings
  for select to authenticated
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

create policy "CRM members read campaign inbox limits" on public.crm_campaign_inbox_limits
  for select to authenticated
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

revoke all on table
  public.crm_campaign_sending_settings,
  public.crm_campaign_inbox_limits
from public, anon, authenticated, service_role;
revoke all on sequence public.crm_campaign_sending_settings_id_seq
from public, anon, authenticated, service_role;
grant select on table
  public.crm_campaign_sending_settings,
  public.crm_campaign_inbox_limits
to authenticated;
grant select (fixture_run_id) on table
  public.crm_campaign_sending_settings,
  public.crm_campaign_inbox_limits
to service_role;

create or replace function crm_private.is_campaign_settings_admin()
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1
    from public.sales as member
    join auth.users as account on account.id = member.user_id
    where member.user_id = auth.uid()
      and member.administrator
      and not member.disabled
      and account.deleted_at is null
      and (account.banned_until is null or account.banned_until <= now())
      and 'agent' is distinct from account.raw_app_meta_data ->> 'crm_role'
      and 'agent' is distinct from account.raw_app_meta_data ->> 'actor_type'
      and 'agent' is distinct from auth.jwt() -> 'app_metadata' ->> 'crm_role'
      and 'agent' is distinct from auth.jwt() -> 'app_metadata' ->> 'actor_type'
  );
$$;

create or replace function public.get_campaign_sending(p_day_start timestamptz default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_day_start constant timestamptz := coalesce(p_day_start, date_trunc('day', now(), 'UTC'));
  v_fixture_run_id constant text := crm_private.current_fixture_run_id();
begin
  if not crm_private.is_crm_member() then
    raise exception using
      errcode = '42501', message = 'only a CRM member can read campaign sending', hint = 'crm_campaign_forbidden';
  end if;
  if v_day_start not between now() - interval '48 hours' and now() + interval '15 minutes' then
    raise exception using errcode = '22023', message = 'invalid start of day', hint = 'crm_campaign_invalid';
  end if;

  return (
    select jsonb_build_object(
      'postal_address', settings.postal_address,
      'sending_start_hour', coalesce(settings.sending_start_hour, 8),
      'sending_end_hour', coalesce(settings.sending_end_hour, 17),
      'weekdays_only', coalesce(settings.weekdays_only, true),
      'can_edit', crm_private.is_campaign_settings_admin(),
      'default_inbox', (
        select jsonb_build_object(
          'account_id', account.account_id,
          'account_email', account.account_email,
          'daily_limit', coalesce(inbox.daily_limit, 40),
          'sent_today', (
            select count(*)
            from public.crm_delivery_attempts as attempt
            join public.crm_outreach_draft_revisions as revision on revision.id = attempt.revision_id
            where revision.sender_account_id = account.account_id
              and attempt.state = 'sent'
              and attempt.settled_at >= v_day_start
              and attempt.fixture_run_id is not distinct from v_fixture_run_id
          )
        )
        from public.crm_google_accounts as account
        join public.sales as owner on owner.id = account.owner_sales_id
        left join public.crm_campaign_inbox_limits as inbox
          on inbox.account_id = account.account_id and inbox.fixture_run_id is not distinct from v_fixture_run_id
        where owner.user_id = auth.uid()
          and account.status = 'connected'
          and 'https://www.googleapis.com/auth/gmail.send' = any(account.capabilities)
          and account.fixture_run_id is not distinct from v_fixture_run_id
        order by account.connected_at, account.account_id
        limit 1
      ),
      'inbox_limits', (
        select coalesce(jsonb_agg(
          jsonb_build_object('account_id', inbox.account_id, 'daily_limit', inbox.daily_limit) order by inbox.account_id
        ), '[]')
        from public.crm_campaign_inbox_limits as inbox
        join public.crm_google_accounts as account on account.account_id = inbox.account_id
        where inbox.fixture_run_id is not distinct from v_fixture_run_id
          and account.fixture_run_id is not distinct from v_fixture_run_id
      )
    )
    from (values (v_fixture_run_id)) as caller(fixture_run_id)
    left join public.crm_campaign_sending_settings as settings
      on settings.fixture_run_id is not distinct from caller.fixture_run_id
  );
end;
$$;

create or replace function public.save_campaign_sending(p_settings jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_settings_keys constant text[] := array['postal_address', 'sending_start_hour', 'sending_end_hour', 'weekdays_only'];
  c_inbox_keys constant text[] := array['account_id', 'daily_limit'];
  v_fixture_run_id constant text := crm_private.current_fixture_run_id();
  v_is_valid boolean;
begin
  if not crm_private.is_campaign_settings_admin() then
    raise exception using
      errcode = '42501',
      message = 'only an administrator can change campaign sending',
      hint = 'crm_campaign_sending_forbidden';
  end if;

  v_is_valid := case when jsonb_typeof(p_settings) = 'object' then
    p_settings - c_settings_keys - c_inbox_keys = '{}'
    and coalesce(jsonb_typeof(p_settings -> 'postal_address') in ('string', 'null'), true)
    and coalesce(jsonb_typeof(p_settings -> 'sending_start_hour') = 'number', true)
    and coalesce(jsonb_typeof(p_settings -> 'sending_end_hour') = 'number', true)
    and coalesce(jsonb_typeof(p_settings -> 'weekdays_only') = 'boolean', true)
    and (p_settings ? 'account_id') = (p_settings ? 'daily_limit')
    and coalesce(jsonb_typeof(p_settings -> 'account_id') = 'string', true)
    and coalesce(p_settings ->> 'account_id' ~ '^[0-9a-f]{64}$', true)
    and coalesce(jsonb_typeof(p_settings -> 'daily_limit') = 'number', true)
  end;
  if v_is_valid is not true then
    raise exception using
      errcode = '22023', message = 'invalid campaign sending settings', hint = 'crm_campaign_invalid';
  end if;

  if p_settings ? 'account_id' and not exists (
    select 1
    from public.crm_google_accounts as account
    where account.account_id = p_settings ->> 'account_id'
      and account.fixture_run_id is not distinct from v_fixture_run_id
  ) then
    raise exception using
      errcode = '22023', message = 'unknown sending inbox', hint = 'crm_campaign_account_invalid';
  end if;

  -- Raised again with a fixed message, because PostgreSQL's own detail echoes the refused content.
  begin
    if p_settings ?| c_settings_keys then
      insert into public.crm_campaign_sending_settings (fixture_run_id) values (v_fixture_run_id)
      on conflict on constraint crm_campaign_sending_settings_fixture_run_key do nothing;

      update public.crm_campaign_sending_settings
      set
        postal_address = case
          when p_settings ? 'postal_address' then p_settings ->> 'postal_address' else postal_address
        end,
        sending_start_hour = coalesce((p_settings ->> 'sending_start_hour')::smallint, sending_start_hour),
        sending_end_hour = coalesce((p_settings ->> 'sending_end_hour')::smallint, sending_end_hour),
        weekdays_only = coalesce((p_settings ->> 'weekdays_only')::boolean, weekdays_only),
        updated_at = now()
      where fixture_run_id is not distinct from v_fixture_run_id;
    end if;

    if p_settings ? 'account_id' then
      insert into public.crm_campaign_inbox_limits (account_id, daily_limit, fixture_run_id)
      values (p_settings ->> 'account_id', (p_settings ->> 'daily_limit')::smallint, v_fixture_run_id)
      on conflict on constraint crm_campaign_inbox_limits_account_key do update
      set daily_limit = excluded.daily_limit, updated_at = now();
    end if;
  exception when check_violation or data_exception then
    raise exception using
      errcode = '22023', message = 'invalid campaign sending settings', hint = 'crm_campaign_invalid';
  end;
end;
$$;

revoke all on function crm_private.is_campaign_settings_admin()
from public, anon, authenticated, service_role;
revoke all on function
  public.get_campaign_sending(timestamptz),
  public.save_campaign_sending(jsonb)
from public, anon, authenticated, service_role;
grant execute on function
  public.get_campaign_sending(timestamptz),
  public.save_campaign_sending(jsonb)
to authenticated;

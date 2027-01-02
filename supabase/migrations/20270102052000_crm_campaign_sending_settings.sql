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

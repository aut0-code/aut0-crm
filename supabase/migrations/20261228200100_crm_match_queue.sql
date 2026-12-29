-- One row for each email that Gmail capture could not link to one person. It stays as the audit
-- record once a teammate resolves it, so the ids it names have no foreign key: merging or deleting
-- a contact, practice or member does not change who was chosen, or by whom.
create table if not exists public.crm_match_queue (
  id bigint generated always as identity primary key,
  source text not null
    constraint crm_match_queue_source_check check (source = 'gmail'),
  source_event_id text not null
    constraint crm_match_queue_source_event_id_check check (source_event_id ~ '^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,254}$'),
  channel text not null
    constraint crm_match_queue_channel_check check (channel = 'email'),
  direction text not null
    constraint crm_match_queue_direction_check check (direction in ('inbound', 'outbound')),
  occurred_at timestamptz not null,
  summary text not null
    constraint crm_match_queue_summary_check check (crm_private.is_sales_summary(summary)),
  source_url text
    constraint crm_match_queue_source_url_check
    check (length(source_url) <= 2048 and source_url ~ '^https://mail\.google\.com/mail/u/0/#all/[0-9a-f]+$'),
  held_at timestamptz not null default now(),
  fixture_run_id text references public.fixture_runs(run_id),
  event_id bigint references public.crm_activity_events(id) on delete set null,
  -- Stays true when the event is deleted with its contact or practice, so the message is never logged again.
  has_logged_event boolean not null default false,
  resolved_contact_id bigint,
  resolved_company_id bigint,
  reason text
    constraint crm_match_queue_reason_check check (crm_private.is_sales_summary(reason)),
  resolved_by_user_id uuid,
  resolved_by_sales_id bigint,
  resolved_at timestamptz,
  constraint crm_match_queue_source_event_key
    unique nulls not distinct (fixture_run_id, source, source_event_id),
  constraint crm_match_queue_resolution_check check (
    case when resolved_at is null
      then num_nonnulls(event_id, resolved_contact_id, resolved_company_id, reason, resolved_by_user_id, resolved_by_sales_id) = 0
        and not has_logged_event
      else num_nonnulls(resolved_contact_id, resolved_company_id) = 1
        and num_nonnulls(reason, resolved_by_user_id, resolved_by_sales_id) = 3
        and (event_id is null or has_logged_event)
    end
  )
);

create index if not exists crm_match_queue_event_id_idx on public.crm_match_queue (event_id);

create or replace function crm_private.refuse_unresolved_match()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- The lock of Gmail capture: a message that is being held commits its item first.
  perform pg_advisory_xact_lock(hashtext('crm_gmail_capture'));
  if exists (
    select 1
    from public.crm_match_queue as item
    where item.source = new.source
      and item.source_event_id = new.source_event_id
      and item.fixture_run_id is not distinct from new.fixture_run_id
      and item.resolved_at is null
  ) then
    raise exception using
      errcode = '42501',
      message = 'this message waits for review: resolve its match before logging it',
      hint = 'crm_match_unresolved';
  end if;
  return new;
end;
$$;

create or replace trigger refuse_unresolved_match
  before insert on public.crm_activity_events
  for each row
  when (new.source = 'gmail')
  execute function crm_private.refuse_unresolved_match();

create or replace function crm_private.refuse_relogged_match()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1
    from public.crm_match_queue as item
    where item.source = new.source
      and item.source_event_id = new.source_event_id
      and item.fixture_run_id is not distinct from new.fixture_run_id
      and item.has_logged_event
  ) then
    raise exception using
      errcode = '42501',
      message = 'this message was already resolved and its activity was deleted',
      hint = 'crm_match_resolved';
  end if;
  return null;
end;
$$;

-- After insert, because a replay of an event that still exists inserts nothing and must succeed.
create or replace trigger refuse_relogged_match
  after insert on public.crm_activity_events
  for each row
  when (new.source = 'gmail')
  execute function crm_private.refuse_relogged_match();

-- Links a held message to one person or one practice and logs it as activity. The first resolution
-- is final: a repeat returns its event, and another target is refused. It opens no deal.
create or replace function public.resolve_crm_match(
  p_item_id bigint,
  p_contact_id bigint,
  p_company_id bigint,
  p_reason text
)
returns table (event_id bigint, replayed boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_item public.crm_match_queue;
  v_event_id bigint;
begin
  if not crm_private.is_crm_member()
    or 'agent' in (auth.jwt() -> 'app_metadata' ->> 'actor_type', auth.jwt() -> 'app_metadata' ->> 'crm_role')
  then
    raise exception using
      errcode = '42501', message = 'only a CRM teammate can resolve a match', hint = 'crm_match_forbidden';
  end if;

  if num_nonnulls(p_contact_id, p_company_id) <> 1 or crm_private.is_sales_summary(p_reason) is not true then
    raise exception using
      errcode = '22023',
      message = 'a resolution names one person or one practice and a reason without sensitive details',
      hint = 'crm_match_invalid';
  end if;

  -- Gmail capture takes this lock before any row lock, so the same order here cannot deadlock with it.
  perform pg_advisory_xact_lock(hashtext('crm_gmail_capture'));
  select * into v_item
  from public.crm_match_queue as item
  where item.id = p_item_id
    and item.fixture_run_id is not distinct from crm_private.current_fixture_run_id()
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'match item not found', hint = 'crm_match_not_found';
  end if;

  if v_item.resolved_at is not null then
    if (v_item.resolved_contact_id, v_item.resolved_company_id) is distinct from (p_contact_id, p_company_id) then
      raise exception using
        errcode = '23505', message = 'this match was already resolved to another target', hint = 'crm_match_conflict';
    end if;
    return query select v_item.event_id, true;
    return;
  end if;

  update public.crm_match_queue as item
  set resolved_contact_id = p_contact_id,
    resolved_company_id = p_company_id,
    reason = btrim(p_reason, E' \t\r\n'),
    resolved_by_user_id = auth.uid(),
    resolved_by_sales_id = (select sale.id from public.sales as sale where sale.user_id = auth.uid()),
    resolved_at = now()
  where item.id = v_item.id;

  select logged.event_id into strict v_event_id
  from public.log_crm_activity(jsonb_build_object(
    'source', v_item.source,
    'source_event_id', v_item.source_event_id,
    'channel', v_item.channel,
    'direction', v_item.direction,
    'occurred_at', v_item.occurred_at,
    'summary', v_item.summary,
    'source_url', v_item.source_url,
    'contact_id', p_contact_id,
    'company_id', p_company_id
  )) as logged;

  if p_contact_id is not null then
    insert into public.crm_activity_participants (event_id, contact_id)
    values (v_event_id, p_contact_id)
    on conflict do nothing;
  end if;

  update public.crm_match_queue as item set event_id = v_event_id, has_logged_event = true where item.id = v_item.id;
  return query select v_event_id, false;
end;
$$;

alter table public.crm_match_queue enable row level security;

revoke all on table public.crm_match_queue from public, anon, authenticated, service_role;
revoke all on sequence public.crm_match_queue_id_seq from public, anon, authenticated, service_role;
grant select on table public.crm_match_queue to authenticated, service_role;

drop policy if exists "CRM members read match queue" on public.crm_match_queue;
create policy "CRM members read match queue" on public.crm_match_queue
  for select to authenticated
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

revoke all on function crm_private.refuse_unresolved_match() from public, anon, authenticated, service_role;
revoke all on function crm_private.refuse_relogged_match() from public, anon, authenticated, service_role;

revoke all on function public.resolve_crm_match(bigint, bigint, bigint, text)
from public, anon, authenticated, service_role;
grant execute on function public.resolve_crm_match(bigint, bigint, bigint, text) to authenticated;

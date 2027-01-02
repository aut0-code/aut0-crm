alter table public.contact_restrictions
  drop constraint contact_restrictions_source_check,
  drop constraint contact_restrictions_reason_code_check,
  add constraint contact_restrictions_source_check
    check (source in ('manual', 'import', 'inbound_reply', 'unsubscribe_link')),
  add constraint contact_restrictions_reason_code_check
    check (reason_code in ('requested', 'dispute', 'legal', 'source_flag', 'unsubscribe'));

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

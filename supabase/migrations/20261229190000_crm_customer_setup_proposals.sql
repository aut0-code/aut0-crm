create table if not exists public.crm_customers (
  id bigint generated always as identity primary key,
  company_id bigint
    constraint crm_customers_company_id_key unique
    references public.companies(id) on update cascade on delete cascade,
  contact_id bigint
    constraint crm_customers_contact_id_key unique
    references public.contacts(id) on update cascade on delete cascade,
  name text
    constraint crm_customers_name_check check (name ~ '\S'),
  name_confirmed_at timestamptz,
  fixture_run_id text references public.fixture_runs(run_id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint crm_customers_account_check check (num_nonnulls(company_id, contact_id) = 1),
  constraint crm_customers_confirmed_name_check check (name_confirmed_at is null or name is not null)
);

alter table public.crm_customer_setups
  add column if not exists customer_id bigint references public.crm_customers(id) on update cascade on delete set null,
  add column if not exists draft jsonb not null default '{}'
    constraint crm_customer_setups_draft_check check (jsonb_typeof(draft) = 'object'),
  add column if not exists version integer not null default 1
    constraint crm_customer_setups_version_check check (version >= 1),
  add column if not exists invited_at timestamptz,
  add column if not exists onboarded_on date
    constraint crm_customer_setups_onboarded_on_check check (onboarded_on between '1900-01-01' and '2900-12-31'),
  add column if not exists first_used_on date
    constraint crm_customer_setups_first_used_on_check check (first_used_on between '1900-01-01' and '2900-12-31');
alter table public.crm_customer_setups drop constraint if exists crm_customer_setups_status_check;
alter table public.crm_customer_setups add constraint crm_customer_setups_status_check
  check (status in ('open', 'needs_confirmation', 'pending_review'));

create index if not exists crm_customers_fixture_run_id_idx
  on public.crm_customers (fixture_run_id) where fixture_run_id is not null;
create index if not exists crm_customer_setups_customer_id_idx on public.crm_customer_setups (customer_id);

alter table public.crm_request_keys
  drop constraint if exists crm_request_keys_result_entity_type_check;
alter table public.crm_request_keys
  add constraint crm_request_keys_result_entity_type_check
  check (result_entity_type in (
    'companies', 'contacts', 'contact_notes', 'deals', 'deal_notes',
    'tasks', 'tags', 'sales', 'configuration', 'crm_activity_events', 'crm_outreach_draft_revisions',
    'crm_customer_setups'
  ));

alter table public.crm_customers enable row level security;
drop policy if exists "CRM members read customers" on public.crm_customers;
create policy "CRM members read customers" on public.crm_customers
  for select to authenticated
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

create or replace view public.crm_customer_setups_summary with (security_invoker = on) as
select
  setup.*,
  customer.name as customer_name,
  customer.name_confirmed_at as customer_name_confirmed_at,
  candidates.contact_ids as candidate_contact_ids,
  candidates.contacts as candidate_contacts
from public.crm_customer_setups as setup
join public.deals as deal on deal.id = setup.deal_id
left join public.crm_customers as customer on customer.id = setup.customer_id
cross join lateral (
  select
    coalesce(array_agg(contact.id order by listed.position, contact.id), '{}') as contact_ids,
    coalesce(jsonb_agg(jsonb_build_object(
      'id', contact.id, 'first_name', contact.first_name, 'last_name', contact.last_name, 'title', contact.title
    ) order by listed.position, contact.id), '[]') as contacts
  from (
    select unnest(deal.contact_ids)
    union
    select id from public.contacts where company_id = setup.company_id
    union
    select contact_id from public.contact_company_memberships where company_id = setup.company_id
  ) as candidate(id)
  join public.contacts as contact on contact.id = candidate.id
  cross join lateral (select array_position(deal.contact_ids, contact.id) as position) as listed
  where contact.fixture_run_id is not distinct from setup.fixture_run_id
) as candidates;

revoke all on table public.crm_customers, public.crm_customer_setups_summary
  from public, anon, authenticated, service_role;
revoke all on sequence public.crm_customers_id_seq from public, anon, authenticated, service_role;
grant select on table public.crm_customers, public.crm_customer_setups_summary to authenticated, service_role;
grant all on table public.crm_customers to service_role;

create or replace function crm_private.lock_deal_participants(p_contact_ids bigint[], p_fixture_run_id text)
returns bigint[]
language sql
security definer
set search_path = ''
as $$
  select array_agg(contact.id order by array_position(p_contact_ids, contact.id))
  from (
    select id
    from public.contacts
    where id = any(p_contact_ids) and fixture_run_id is not distinct from p_fixture_run_id
    order by id
    for key share
  ) as contact;
$$;

-- Locks the customer, so a confirmation cannot miss the setup that is about to reference it.
create or replace function crm_private.propose_customer(
  p_company_id bigint,
  p_contact_ids bigint[],
  p_fixture_run_id text
)
returns public.crm_customers
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_customer public.crm_customers;
begin
  if p_contact_ids is null then
    return null;
  elsif p_company_id is not null then
    insert into public.crm_customers (company_id, name, fixture_run_id)
    select company.id, case when company.name ~ '\S' then company.name end, p_fixture_run_id
    from public.companies as company
    where company.id = p_company_id
      and company.fixture_run_id is not distinct from p_fixture_run_id
      and not exists (select from public.rcm_practice_links where rcm_company_id = company.id)
    on conflict (company_id) do nothing;
    select customer.* into v_customer
    from public.crm_customers as customer
    where customer.company_id = p_company_id
      and not exists (select from public.rcm_practice_links where rcm_company_id = p_company_id)
    for share;
  elsif cardinality(p_contact_ids) = 1 then
    insert into public.crm_customers (contact_id, name, fixture_run_id)
    select contact.id, case when full_name ~ '\S' then btrim(full_name) end, p_fixture_run_id
    from public.contacts as contact, concat_ws(' ', contact.first_name, contact.last_name) as full_name
    where contact.id = p_contact_ids[1]
    on conflict (contact_id) do nothing;
    select customer.* into v_customer
    from public.crm_customers as customer
    where customer.contact_id = p_contact_ids[1]
    for share;
  end if;
  return v_customer;
end;
$$;

create or replace function crm_private.customer_setup_status(p_customer public.crm_customers)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_customer.id is null then 'pending_review'
    when p_customer.name_confirmed_at is not null
      or (p_customer.company_id is not null and p_customer.name is not null) then 'open'
    else 'needs_confirmation'
  end;
$$;

create or replace function crm_private.open_customer_setup()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_prior_reason constant text := coalesce(current_setting('crm.audit_reason', true), '');
  v_owner_id bigint;
  v_participants bigint[];
  v_customer public.crm_customers;
  v_setup_id bigint;
  v_task_id bigint;
begin
  if tg_op = 'UPDATE' and (
    old.stage = 'won' or exists (select from public.crm_customer_setups where deal_id = new.id)
  ) then
    return null;
  end if;

  select member.id into v_owner_id
  from public.sales as member
  where (member.id = new.sales_id or member.user_id = auth.uid())
    and not member.disabled
    and member.fixture_run_id is not distinct from new.fixture_run_id
  order by member.id is not distinct from new.sales_id desc
  limit 1;

  v_participants := crm_private.lock_deal_participants(new.contact_ids, new.fixture_run_id);
  if v_owner_id is not null then
    v_customer := crm_private.propose_customer(new.company_id, v_participants, new.fixture_run_id);
  end if;

  insert into public.crm_customer_setups (deal_id, company_id, customer_id, status, fixture_run_id)
  values (
    new.id, new.company_id, v_customer.id, crm_private.customer_setup_status(v_customer), new.fixture_run_id
  )
  on conflict (deal_id) do nothing
  returning id into v_setup_id;
  if v_setup_id is null or v_owner_id is null or v_participants is null then
    return null;
  end if;

  perform set_config('crm.audit_reason', 'followup_scheduled', true);
  insert into public.tasks (contact_id, deal_id, sales_id, type, text, due_date, fixture_run_id)
  values (
    v_participants[1], new.id, v_owner_id, 'follow-up', 'Start customer setup: ' || new.name,
    now() + interval '1 day', new.fixture_run_id
  )
  returning id into v_task_id;
  perform set_config('crm.audit_reason', v_prior_reason, true);

  update public.crm_customer_setups set followup_task_id = v_task_id where id = v_setup_id;
  return null;
end;
$$;

-- Proposes the customer again from the deal as it is now. A change of version refuses saves read before it.
create or replace function crm_private.reconcile_customer_setups(p_deal_ids bigint[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_deal record;
  v_setup public.crm_customer_setups;
  v_customer public.crm_customers;
begin
  for v_deal in
    select deal.id, deal.company_id, deal.contact_ids, deal.fixture_run_id
    from public.deals as deal
    where deal.id = any(p_deal_ids)
      -- Deleting a practice deletes its contacts before its deals, so the deal is still here but not surviving.
      and (deal.company_id is null or exists (select from public.companies where id = deal.company_id))
    order by deal.id
    for no key update
  loop
    select * into v_setup from public.crm_customer_setups where deal_id = v_deal.id;
    continue when not found;

    v_customer := null;
    -- Without a follow-up the deal closed with no owner or participant, so it stays in review.
    if v_setup.status <> 'pending_review' or v_setup.followup_task_id is not null then
      v_customer := crm_private.propose_customer(
        v_deal.company_id,
        crm_private.lock_deal_participants(v_deal.contact_ids, v_deal.fixture_run_id),
        v_deal.fixture_run_id
      );
    end if;

    update public.crm_customer_setups as setup
    set company_id = v_deal.company_id,
      customer_id = v_customer.id,
      status = crm_private.customer_setup_status(v_customer),
      -- A follow-up deleted with its contact is still referenced here, and the write would be refused.
      followup_task_id = (select id from public.tasks where id = setup.followup_task_id),
      -- The draft names the contacts and customer of the account it was saved for.
      draft = case
        when setup.company_id is distinct from v_deal.company_id
          or (v_deal.company_id is null and setup.customer_id is distinct from v_customer.id) then '{}'
        else setup.draft
      end,
      version = setup.version + 1,
      updated_at = now()
    where setup.id = v_setup.id
      and (setup.company_id, setup.customer_id, setup.status)
        is distinct from (v_deal.company_id, v_customer.id, crm_private.customer_setup_status(v_customer));
  end loop;
end;
$$;

create or replace function crm_private.reconcile_changed_account()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_table_name = 'deals' then
    perform crm_private.reconcile_customer_setups(array[new.id]);
  elsif tg_table_name = 'contacts' then
    perform crm_private.reconcile_customer_setups(array(
      select deal.id
      from public.crm_customer_setups as setup
      join public.deals as deal on deal.id = setup.deal_id
      where deal.contact_ids @> array[old.id]
    ));
  else
    perform crm_private.reconcile_customer_setups(array(
      select setup.deal_id
      from public.crm_customer_setups as setup
      where setup.company_id in (old.rcm_company_id, new.rcm_company_id)
    ));
  end if;
  return null;
end;
$$;

create or replace trigger reconcile_customer_setup
  after update on public.deals
  for each row
  when (new.stage = 'won' and (old.company_id, old.contact_ids) is distinct from (new.company_id, new.contact_ids))
  execute function crm_private.reconcile_changed_account();

create or replace trigger reconcile_customer_setups
  after delete on public.contacts
  for each row execute function crm_private.reconcile_changed_account();

create or replace trigger reconcile_customer_setups
  after insert or update or delete on public.rcm_practice_links
  for each row execute function crm_private.reconcile_changed_account();

-- SECURITY DEFINER: members cannot write customers. They reach it through a merge, so it repeats the member's scope.
create or replace function crm_private.move_solo_customer(p_loser_id bigint, p_winner_id bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_moved public.crm_customers;
  v_kept public.crm_customers;
begin
  select customer.* into v_moved
  from public.crm_customers as customer
  join public.contacts as winner
    on winner.id = p_winner_id and winner.fixture_run_id is not distinct from customer.fixture_run_id
  where customer.contact_id = p_loser_id
    and (
      auth.uid() is null
      or (crm_private.is_crm_member() and customer.fixture_run_id is not distinct from crm_private.current_fixture_run_id())
    )
  for update of customer;
  if not found then
    return;
  end if;

  select * into v_kept from public.crm_customers where contact_id = p_winner_id for update;
  if not found then
    update public.crm_customers set contact_id = p_winner_id, updated_at = now() where id = v_moved.id;
    return;
  end if;

  if v_kept.name_confirmed_at is null and v_moved.name_confirmed_at is not null then
    update public.crm_customers
    set name = v_moved.name, name_confirmed_at = v_moved.name_confirmed_at, updated_at = now()
    where id = v_kept.id
    returning * into v_kept;
  end if;
  update public.crm_customer_setups as setup
  set customer_id = v_kept.id, status = crm_private.customer_setup_status(v_kept),
    draft = case when setup.customer_id = v_kept.id then setup.draft else '{}' end,
    version = setup.version + 1, updated_at = now()
  where setup.customer_id = v_moved.id
    or (setup.customer_id = v_kept.id and setup.status <> crm_private.customer_setup_status(v_kept));
end;
$$;

-- Gives the winner of a merge the practice links, channels, activity, research edits and solo customer of the loser.
-- Both merge paths call it before they update the winner and delete the loser.
create or replace function crm_private.copy_contact_reach(p_loser_id bigint, p_winner_id bigint)
returns void
language plpgsql
set search_path = ''
as $$
begin
  insert into public.contact_company_memberships (contact_id, company_id, role)
  select p_winner_id, company_id, role
  from public.contact_company_memberships
  where contact_id = p_loser_id
  on conflict (contact_id, company_id) do nothing;

  -- The winner's record keeps its own company, so the loser's becomes a membership.
  insert into public.contact_company_memberships (contact_id, company_id, role)
  select winner.id, loser.company_id, case when loser.title ~ '[^[:space:]]' then loser.title else 'contact' end
  from public.contacts loser
  join public.contacts winner on winner.company_id <> loser.company_id
  where loser.id = p_loser_id and winner.id = p_winner_id
  on conflict (contact_id, company_id) do nothing;

  insert into public.contact_channels (contact_id, kind, value, created_at)
  select p_winner_id, kind, value, created_at
  from public.contact_channels
  where contact_id = p_loser_id and retired_at is null
  on conflict do nothing;

  -- A retired entry overrides the record, so a listed value that either contact can
  -- still use needs a current entry before the retired ones meet on the winner.
  insert into public.contact_channels (contact_id, kind, value)
  select p_winner_id, entry.kind, entry.value
  from public.contact_channel_entries entry
  where entry.contact_id in (p_loser_id, p_winner_id)
    and entry.retired_at is null
    and exists (
      select 1
      from public.contact_channels retired
      where retired.contact_id in (p_loser_id, p_winner_id)
        and retired.kind = entry.kind
        and crm_private.channel_key(retired.kind, retired.value) = entry.channel_key
        and retired.retired_at is not null
        and not retired.removed_from_record
    )
  on conflict do nothing;

  insert into public.contact_channels (contact_id, kind, value, created_at, retired_at, removed_from_record)
  select p_winner_id, kind, value, created_at, retired_at, removed_from_record
  from public.contact_channels
  where contact_id = p_loser_id and retired_at is not null;

  update public.crm_activity_events set contact_id = p_winner_id where contact_id = p_loser_id;

  -- Where the winner is already a participant, deleting the loser removes the loser's row.
  update public.crm_activity_participants as moved
  set contact_id = p_winner_id
  where moved.contact_id = p_loser_id
    and not exists (
      select 1
      from public.crm_activity_participants kept
      where kept.event_id = moved.event_id and kept.contact_id = p_winner_id
    );

  update crm_private.gmail_held_participants as moved
  set contact_id = p_winner_id
  where moved.contact_id = p_loser_id
    and not exists (
      select 1
      from crm_private.gmail_held_participants kept
      where kept.fixture_run_id is not distinct from moved.fixture_run_id
        and kept.source_event_id = moved.source_event_id
        and kept.contact_id = p_winner_id
    );

  -- Guarded because service_role cannot write edits but can merge contacts that have none.
  if exists (select 1 from public.contact_research_edits where contact_id = p_loser_id) then
    insert into public.contact_research_edits as winner (contact_id, sales_profile, in_working_cohort, relationship_flags)
    select p_winner_id, sales_profile, in_working_cohort, relationship_flags
    from public.contact_research_edits
    where contact_id = p_loser_id
    on conflict (contact_id) do update set
      sales_profile = coalesce(winner.sales_profile, excluded.sales_profile),
      in_working_cohort = coalesce(winner.in_working_cohort, excluded.in_working_cohort),
      relationship_flags = excluded.relationship_flags || winner.relationship_flags;
  end if;

  perform crm_private.move_solo_customer(p_loser_id, p_winner_id);
end;
$$;

create or replace function public.save_customer_setup(
  p_request_key text,
  p_setup_id bigint,
  p_expected_version integer,
  p_draft jsonb
)
returns table (
  setup_id bigint, customer_id bigint, status text, version integer, draft jsonb, replayed boolean
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_is_service constant boolean := crm_private.current_request_principal() like 'service:%';
  v_request_hash text;
  v_claim record;
  v_setup public.crm_customer_setups;
  v_customer public.crm_customers;
  v_name text;
begin
  if (p_setup_id is not null and p_expected_version >= 1) is not true then
    raise exception using errcode = '22023', message = 'invalid customer setup version';
  end if;
  if (
    jsonb_typeof(p_draft) = 'object'
    and octet_length(p_draft::text) <= 16384
    and jsonb_typeof(coalesce(p_draft -> 'customer_name', 'null')) in ('string', 'null')
    and length(coalesce(p_draft ->> 'customer_name', '')) <= 200
    and jsonb_typeof(coalesce(p_draft -> 'confirm_customer_name', 'false')) = 'boolean'
    and jsonb_typeof(coalesce(p_draft -> 'selected_contact_ids', 'null')) in ('array', 'null')
    and not exists (
      select
      from jsonb_array_elements(
        case jsonb_typeof(p_draft -> 'selected_contact_ids')
          when 'array' then p_draft -> 'selected_contact_ids' else '[]'
        end
      ) as selected(contact_id)
      where selected.contact_id::text !~ '^-?[0-9]{1,18}$'
    )
  ) is not true then
    raise exception using
      errcode = '22023', message = 'invalid customer setup draft', hint = 'crm_customer_setup_draft';
  end if;

  v_request_hash := crm_private.request_payload_hash(jsonb_build_object(
    'setup_id', p_setup_id, 'expected_version', p_expected_version, 'draft', p_draft
  ));
  select * into v_claim
  from crm_private.claim_request_key('save_customer_setup', p_request_key, v_request_hash);

  if (p_draft ->> 'confirm_customer_name')::boolean then
    -- Locked before the setup, so overlapping confirmations of one customer queue instead of deadlocking.
    perform
    from public.crm_customers as customer
    where customer.id = (select setup.customer_id from public.crm_customer_setups as setup where setup.id = p_setup_id)
    for update;
  end if;

  select setup.* into v_setup
  from public.crm_customer_setups as setup
  where setup.id = p_setup_id
    and (v_is_service or setup.fixture_run_id is not distinct from crm_private.current_fixture_run_id())
  for update;
  if not found then
    raise exception using
      errcode = '22023', message = 'customer setup not found', hint = 'crm_customer_setup_not_found';
  end if;

  if v_claim.replayed then
    return query select
      v_setup.id, v_setup.customer_id, v_setup.status, v_setup.version, v_setup.draft, true;
    return;
  end if;

  if v_setup.version <> p_expected_version then
    raise exception using
      errcode = '22023', message = 'customer setup changed since it was read', hint = 'crm_customer_setup_conflict';
  end if;

  if (p_draft ->> 'confirm_customer_name')::boolean then
    if v_setup.status = 'pending_review' or v_setup.customer_id is null then
      raise exception using
        errcode = '22023', message = 'customer setup is pending review', hint = 'crm_customer_setup_pending_review';
    end if;

    select customer.* into v_customer
    from public.crm_customers as customer
    where customer.id = v_setup.customer_id
    for update;
    v_name := btrim(case when p_draft ? 'customer_name' then p_draft ->> 'customer_name' else v_customer.name end, E' \t\r\n');
    if (v_name ~ '\S') is not true then
      raise exception using
        errcode = '22023', message = 'customer name is required', hint = 'crm_customer_setup_name_required';
    end if;

    update public.crm_customers as customer
    set name = v_name, name_confirmed_at = now(), updated_at = now()
    where customer.id = v_setup.customer_id;
    v_setup.status := 'open';

    if v_customer.name_confirmed_at is null or v_customer.name <> v_name then
      update public.crm_customer_setups as sibling
      set status = 'open', version = sibling.version + 1, updated_at = now()
      where sibling.customer_id = v_setup.customer_id and sibling.id <> v_setup.id;
    end if;
  end if;

  update public.crm_customer_setups as setup
  set draft = p_draft, status = v_setup.status, version = setup.version + 1, updated_at = now()
  where setup.id = v_setup.id
  returning setup.* into v_setup;

  perform crm_private.complete_request_key(
    'save_customer_setup', p_request_key, v_request_hash, 'crm_customer_setups', v_setup.id, gen_random_uuid()
  );
  return query select
    v_setup.id, v_setup.customer_id, v_setup.status, v_setup.version, v_setup.draft, false;
end;
$$;

revoke all on function
  crm_private.lock_deal_participants(bigint[], text),
  crm_private.propose_customer(bigint, bigint[], text),
  crm_private.customer_setup_status(public.crm_customers),
  crm_private.reconcile_customer_setups(bigint[]),
  crm_private.reconcile_changed_account()
from public, anon, authenticated, service_role;

revoke all on function crm_private.move_solo_customer(bigint, bigint) from public, anon;
grant execute on function crm_private.move_solo_customer(bigint, bigint) to authenticated, service_role;

revoke all on function public.save_customer_setup(text, bigint, integer, jsonb) from public, anon;
grant execute on function public.save_customer_setup(text, bigint, integer, jsonb) to authenticated, service_role;

-- Setups opened before customers existed. Earlier wins without a setup are left alone.
select crm_private.reconcile_customer_setups(array(
  select deal_id from public.crm_customer_setups where status <> 'pending_review' and customer_id is null
));

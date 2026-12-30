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
  if p_company_id is not null then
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
      and not exists (select from public.rcm_practice_links where rcm_company_id = p_company_id);
  elsif cardinality(p_contact_ids) = 1 then
    insert into public.crm_customers (contact_id, name, fixture_run_id)
    select contact.id, case when full_name ~ '\S' then btrim(full_name) end, p_fixture_run_id
    from public.contacts as contact, concat_ws(' ', contact.first_name, contact.last_name) as full_name
    where contact.id = p_contact_ids[1]
    on conflict (contact_id) do nothing;
    select customer.* into v_customer
    from public.crm_customers as customer
    where customer.contact_id = p_contact_ids[1];
  end if;
  return v_customer;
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

  select array_agg(contact.id order by array_position(new.contact_ids, contact.id)) into v_participants
  from (
    select id
    from public.contacts
    where id = any(new.contact_ids) and fixture_run_id is not distinct from new.fixture_run_id
    order by id
    for key share
  ) as contact;

  if v_owner_id is not null and cardinality(v_participants) > 0 then
    v_customer := crm_private.propose_customer(new.company_id, v_participants, new.fixture_run_id);
  end if;

  insert into public.crm_customer_setups (deal_id, company_id, customer_id, status, fixture_run_id)
  values (
    new.id, new.company_id, v_customer.id,
    case
      when v_customer.id is null then 'pending_review'
      when v_customer.name_confirmed_at is not null
        or (v_customer.company_id is not null and v_customer.name is not null) then 'open'
      else 'needs_confirmation'
    end,
    new.fixture_run_id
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

create or replace function crm_private.keep_solo_customer()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_customer public.crm_customers;
  v_contact_id bigint;
  v_existing_id bigint;
begin
  select * into v_customer from public.crm_customers where contact_id = old.id for update;
  if not found then
    return old;
  end if;

  select contact.id into v_contact_id
  from public.crm_customer_setups as setup
  join public.deals as deal on deal.id = setup.deal_id
  join public.contacts as contact on contact.id = any(deal.contact_ids)
  where setup.customer_id = v_customer.id
    and contact.id <> old.id
    and contact.fixture_run_id is not distinct from v_customer.fixture_run_id
  order by setup.id, array_position(deal.contact_ids, contact.id)
  limit 1
  for key share of contact;
  if not found then
    return old;
  end if;

  select id into v_existing_id from public.crm_customers where contact_id = v_contact_id for update;
  if not found then
    update public.crm_customers set contact_id = v_contact_id, updated_at = now() where id = v_customer.id;
    return old;
  end if;

  update public.crm_customer_setups set customer_id = v_existing_id where customer_id = v_customer.id;
  update public.crm_customers
  set name = v_customer.name, name_confirmed_at = v_customer.name_confirmed_at, updated_at = now()
  where id = v_existing_id and name_confirmed_at is null and v_customer.name_confirmed_at is not null;
  return old;
end;
$$;

create or replace trigger keep_solo_customer
  before delete on public.contacts
  for each row execute function crm_private.keep_solo_customer();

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

    select case when p_draft ? 'customer_name' then p_draft ->> 'customer_name' else customer.name end into v_name
    from public.crm_customers as customer
    where customer.id = v_setup.customer_id
    for update;
    if (v_name ~ '\S') is not true then
      raise exception using
        errcode = '22023', message = 'customer name is required', hint = 'crm_customer_setup_name_required';
    end if;

    update public.crm_customers as customer
    set name = btrim(v_name, E' \t\r\n'), name_confirmed_at = now(), updated_at = now()
    where customer.id = v_setup.customer_id;
    v_setup.status := 'open';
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
  crm_private.propose_customer(bigint, bigint[], text),
  crm_private.keep_solo_customer()
from public, anon, authenticated, service_role;

revoke all on function public.save_customer_setup(text, bigint, integer, jsonb) from public, anon;
grant execute on function public.save_customer_setup(text, bigint, integer, jsonb) to authenticated, service_role;

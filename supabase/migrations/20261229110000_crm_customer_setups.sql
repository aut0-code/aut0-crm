create table if not exists public.crm_customer_setups (
  id bigint generated always as identity primary key,
  deal_id bigint not null
    constraint crm_customer_setups_deal_id_key unique
    references public.deals(id) on update cascade on delete cascade,
  company_id bigint references public.companies(id) on update cascade on delete set null,
  status text not null
    constraint crm_customer_setups_status_check check (status in ('open', 'pending_review')),
  followup_task_id bigint references public.tasks(id) on update cascade on delete set null,
  fixture_run_id text references public.fixture_runs(run_id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists crm_customer_setups_company_id_idx on public.crm_customer_setups (company_id);
create index if not exists crm_customer_setups_followup_task_id_idx on public.crm_customer_setups (followup_task_id);
create index if not exists crm_customer_setups_fixture_run_id_idx
  on public.crm_customer_setups (fixture_run_id) where fixture_run_id is not null;

alter table public.crm_customer_setups enable row level security;
drop policy if exists "CRM members read customer setups" on public.crm_customer_setups;
create policy "CRM members read customer setups" on public.crm_customer_setups
  for select to authenticated
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

revoke all on table public.crm_customer_setups from public, anon, authenticated, service_role;
revoke all on sequence public.crm_customer_setups_id_seq from public, anon, authenticated, service_role;
grant select on table public.crm_customer_setups to authenticated;
grant all on table public.crm_customer_setups to service_role;

-- SECURITY DEFINER: members cannot write setups.
create or replace function crm_private.open_customer_setup()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_prior_reason constant text := coalesce(current_setting('crm.audit_reason', true), '');
  v_owner_id bigint;
  v_contact_id bigint;
  v_setup_id bigint;
  v_task_id bigint;
begin
  if tg_op = 'UPDATE' and old.stage = 'won' then
    return null;
  end if;

  select member.id into v_owner_id
  from public.sales as member
  where (member.id = new.sales_id or member.user_id = auth.uid())
    and not member.disabled
    and member.fixture_run_id is not distinct from new.fixture_run_id
  order by member.id is not distinct from new.sales_id desc
  limit 1;

  select contact.id into v_contact_id
  from unnest(new.contact_ids) with ordinality as participant(id, position)
  join public.contacts as contact on contact.id = participant.id
  where contact.fixture_run_id is not distinct from new.fixture_run_id
  order by participant.position
  limit 1
  for key share of contact;

  insert into public.crm_customer_setups (deal_id, company_id, status, fixture_run_id)
  values (
    new.id, new.company_id,
    case when num_nonnulls(v_owner_id, v_contact_id) = 2 then 'open' else 'pending_review' end,
    new.fixture_run_id
  )
  on conflict (deal_id) do nothing
  returning id into v_setup_id;
  if v_setup_id is null or v_owner_id is null or v_contact_id is null then
    return null;
  end if;

  perform set_config('crm.audit_reason', 'followup_scheduled', true);
  insert into public.tasks (contact_id, deal_id, sales_id, type, text, due_date, fixture_run_id)
  values (
    v_contact_id, new.id, v_owner_id, 'follow-up', 'Start customer setup: ' || new.name,
    now() + interval '1 day', new.fixture_run_id
  )
  returning id into v_task_id;
  perform set_config('crm.audit_reason', v_prior_reason, true);

  update public.crm_customer_setups set followup_task_id = v_task_id where id = v_setup_id;
  return null;
end;
$$;

revoke all on function crm_private.open_customer_setup() from public, anon, authenticated, service_role;

create or replace trigger open_customer_setup
  after insert or update of stage on public.deals
  for each row
  when (new.stage = 'won' and new.signed_on is not null)
  execute function crm_private.open_customer_setup();

-- Runs before the contact's tasks are deleted with it. SECURITY DEFINER: the move must not depend on the caller's access.
create or replace function crm_private.keep_customer_setup_followup()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_setup record;
  v_contact_id bigint;
begin
  for v_setup in
    select task.id as task_id, deal.contact_ids, deal.fixture_run_id
    from public.crm_customer_setups as setup
    join public.tasks as task on task.id = setup.followup_task_id
    join public.deals as deal on deal.id = setup.deal_id
    where task.contact_id = old.id
      and task.done_date is null
      -- Deleting a practice deletes its contacts before its deals, so the deal is still here but not surviving.
      and (deal.company_id is null or exists (select from public.companies where id = deal.company_id))
  loop
    select contact.id into v_contact_id
    from unnest(v_setup.contact_ids) with ordinality as participant(id, position)
    join public.contacts as contact on contact.id = participant.id
    where contact.id <> old.id and contact.fixture_run_id is not distinct from v_setup.fixture_run_id
    order by participant.position
    limit 1
    for key share of contact;

    if found then
      update public.tasks set contact_id = v_contact_id where id = v_setup.task_id;
    end if;
  end loop;
  return old;
end;
$$;

revoke all on function crm_private.keep_customer_setup_followup() from public, anon, authenticated, service_role;

create or replace trigger keep_customer_setup_followup
  before delete on public.contacts
  for each row execute function crm_private.keep_customer_setup_followup();

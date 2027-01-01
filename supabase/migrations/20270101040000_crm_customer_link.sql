alter table public.crm_customers
  add column app_org_id text
    constraint crm_customers_app_org_id_key unique,
  add column app_linked_at timestamptz,
  add constraint crm_customers_app_link_check check (num_nonnulls(app_org_id, app_linked_at) in (0, 2));

create table public.crm_customer_setup_requests (
  id bigint generated always as identity primary key,
  setup_id bigint not null references public.crm_customer_setups(id) on update cascade on delete restrict,
  customer_id bigint not null references public.crm_customers(id) on update cascade on delete restrict,
  kind text not null
    constraint crm_customer_setup_requests_kind_check check (kind = 'link_customer'),
  request_id uuid not null default gen_random_uuid()
    constraint crm_customer_setup_requests_request_id_key unique,
  attempt integer not null
    constraint crm_customer_setup_requests_attempt_check check (attempt >= 1),
  state text not null default 'pending'
    constraint crm_customer_setup_requests_state_check check (state in ('pending', 'succeeded', 'failed')),
  failure_code text,
  app_org_id text,
  org_status text
    constraint crm_customer_setup_requests_org_status_check check (org_status in ('existing', 'created')),
  requested_by_sales_id bigint references public.sales(id),
  requested_at timestamptz not null default now(),
  settled_at timestamptz,
  fixture_run_id text references public.fixture_runs(run_id),
  constraint crm_customer_setup_requests_customer_id_kind_attempt_key unique (customer_id, kind, attempt),
  constraint crm_customer_setup_requests_outcome_check check (
    case state
      when 'pending' then num_nonnulls(settled_at, failure_code, app_org_id, org_status) = 0
      when 'succeeded' then num_nonnulls(settled_at, app_org_id, org_status) = 3 and failure_code is null
      when 'failed' then num_nonnulls(settled_at, failure_code) = 2 and num_nonnulls(app_org_id, org_status) = 0
    end
  )
);

create unique index crm_customer_setup_requests_live_link_key
  on public.crm_customer_setup_requests (customer_id)
  where kind = 'link_customer' and state in ('pending', 'succeeded');
create index crm_customer_setup_requests_setup_id_idx on public.crm_customer_setup_requests (setup_id);
create index crm_customer_setup_requests_requested_by_sales_id_idx
  on public.crm_customer_setup_requests (requested_by_sales_id);
create index crm_customer_setup_requests_fixture_run_id_idx
  on public.crm_customer_setup_requests (fixture_run_id) where fixture_run_id is not null;

CREATE OR REPLACE FUNCTION "public"."record_aut0_app_response"("p_response" "jsonb") RETURNS "public"."crm_customer_setup_requests"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_customer_id bigint;
  v_customer public.crm_customers;
  v_request public.crm_customer_setup_requests;
  v_org_id constant text := p_response ->> 'org_id';
begin
  if not crm_private.is_aut0_app_response(p_response) then
    raise exception using
      errcode = '22023', message = 'invalid aut0-app response', hint = 'crm_aut0_app_contract';
  end if;

  select request.customer_id into v_customer_id
  from public.crm_customer_setup_requests as request
  where request.request_id = (p_response ->> 'request_id')::uuid
    and request.kind = p_response ->> 'operation';
  if not found then
    raise exception using
      errcode = '22023', message = 'aut0-app response has no matching request', hint = 'crm_aut0_app_request_unknown';
  end if;

  select * into v_customer from public.crm_customers where id = v_customer_id for update;
  select * into v_request
  from public.crm_customer_setup_requests
  where request_id = (p_response ->> 'request_id')::uuid
  for update;
  if coalesce(v_request.app_org_id, v_customer.app_org_id) <> v_org_id then
    raise exception using
      errcode = '22023', message = 'customer is linked to another aut0-app org', hint = 'crm_aut0_app_org_conflict';
  end if;
  if v_request.state <> 'pending' then
    return v_request;
  end if;

  if p_response ->> 'result' = 'succeeded' then
    begin
      update public.crm_customers
      set app_org_id = v_org_id, app_linked_at = now(), updated_at = now()
      where id = v_customer.id and app_org_id is null;
    exception when unique_violation then
      raise exception using
        errcode = '22023', message = 'aut0-app org is linked to another customer', hint = 'crm_aut0_app_org_conflict';
    end;
  end if;

  update public.crm_customer_setup_requests
  set state = p_response ->> 'result',
    failure_code = p_response ->> 'failure_code',
    app_org_id = v_org_id,
    org_status = p_response ->> 'org_status',
    settled_at = now()
  where id = v_request.id
  returning * into v_request;
  return v_request;
end;
$$;

alter table public.crm_customer_setup_requests enable row level security;
create policy "CRM members read customer setup requests" on public.crm_customer_setup_requests
  for select to authenticated
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

revoke all on function public.record_aut0_app_response(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.record_aut0_app_response(jsonb) to service_role;

revoke all on table public.crm_customer_setup_requests from public, anon, authenticated, service_role;
revoke all on sequence public.crm_customer_setup_requests_id_seq from public, anon, authenticated, service_role;
grant select on table public.crm_customer_setup_requests to authenticated, service_role;

CREATE OR REPLACE FUNCTION "crm_private"."apply_aut0_app_progress"("p_response" "jsonb", "p_expected_customer_id" bigint DEFAULT NULL::bigint) RETURNS TABLE("customer_id" bigint, "app_org_id" "text", "app_progress_seq" bigint, "applied" boolean)
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
declare
  v_org_id constant text := p_response ->> 'org_id';
  v_sequence bigint;
  v_customer public.crm_customers;
begin
  if (
    crm_private.is_aut0_app_response(p_response)
    and p_response ->> 'operation' = 'progress' and p_response ->> 'result' = 'succeeded'
  ) is not true then
    raise exception using
      errcode = '22023', message = 'invalid aut0-app progress', hint = 'crm_aut0_app_contract';
  end if;
  v_sequence := (p_response ->> 'sequence')::bigint;

  if p_expected_customer_id is null then
    select customer.* into v_customer
    from public.crm_customers as customer
    where customer.app_org_id = v_org_id
    for update;
    if not found then
      raise exception using
        errcode = '22023', message = 'aut0-app org is not linked to a customer', hint = 'crm_aut0_app_org_unknown';
    end if;
  else
    select customer.* into v_customer
    from public.crm_customers as customer
    where customer.id = p_expected_customer_id
    for update;
    if v_customer.app_org_id is distinct from v_org_id then
      raise exception using
        errcode = '22023', message = 'aut0-app progress is for another org', hint = 'crm_aut0_app_org_conflict';
    end if;
  end if;

  if v_sequence <= v_customer.app_progress_seq then
    return query select v_customer.id, v_customer.app_org_id, v_customer.app_progress_seq, false;
    return;
  end if;

  perform
  from public.crm_customer_setups as setup
  where setup.customer_id = v_customer.id
  order by setup.id
  for update;
  perform
  from public.crm_customer_setup_requests as request
  where request.customer_id = v_customer.id and request.kind = 'invite' and request.state = 'succeeded'
  order by request.id
  for update;

  update public.crm_customers as customer
  set app_progress_seq = v_sequence, updated_at = now()
  where customer.id = v_customer.id;

  update public.crm_customer_setup_requests as request
  set accepted_at = merged.accepted_at, onboarded_at = merged.onboarded_at, first_used_at = merged.first_used_at
  from (
    select
      invite.id,
      least(invite.accepted_at, case when person.accepted_at >= invite.requested_at then person.accepted_at end)
        as accepted_at,
      least(invite.onboarded_at, case when person.onboarded_at >= invite.requested_at then person.onboarded_at end)
        as onboarded_at,
      least(invite.first_used_at, case when person.first_used_at >= invite.requested_at then person.first_used_at end)
        as first_used_at
    from jsonb_to_recordset(p_response -> 'progress') as person(
      contact_id bigint, accepted_at timestamptz, onboarded_at timestamptz, first_used_at timestamptz
    )
    join public.crm_customer_setup_requests as invite on invite.contact_id = person.contact_id
    where invite.customer_id = v_customer.id and invite.kind = 'invite' and invite.state = 'succeeded'
  ) as merged
  where request.id = merged.id
    and (request.accepted_at, request.onboarded_at, request.first_used_at)
      is distinct from (merged.accepted_at, merged.onboarded_at, merged.first_used_at);

  update public.crm_customer_setups as setup
  set invited_at = reached.invited_at, accepted_at = reached.accepted_at, onboarded_on = reached.onboarded_on,
    first_used_on = reached.first_used_on, updated_at = now()
  from (
    select
      invited.id,
      least(invited.invited_at, min(invite.settled_at)) as invited_at,
      least(invited.accepted_at, min(invite.accepted_at)) as accepted_at,
      least(invited.onboarded_on, min((invite.onboarded_at at time zone 'UTC')::date)) as onboarded_on,
      least(invited.first_used_on, min((invite.first_used_at at time zone 'UTC')::date)) as first_used_on
    from public.crm_customer_setups as invited
    join public.crm_customer_setup_requests as invite
      on invite.setup_id = invited.id and invite.customer_id = invited.customer_id
    where invited.customer_id = v_customer.id and invite.kind = 'invite' and invite.state = 'succeeded'
    group by invited.id
  ) as reached
  where setup.id = reached.id
    and (setup.invited_at, setup.accepted_at, setup.onboarded_on, setup.first_used_on)
      is distinct from (reached.invited_at, reached.accepted_at, reached.onboarded_on, reached.first_used_on);

  return query select v_customer.id, v_customer.app_org_id, v_sequence, true;
end;
$$;

CREATE OR REPLACE FUNCTION "public"."record_aut0_app_progress"("p_response" "jsonb") RETURNS TABLE("customer_id" bigint, "app_org_id" "text", "app_progress_seq" bigint, "applied" boolean)
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  select progress.customer_id, progress.app_org_id, progress.app_progress_seq, progress.applied
  from crm_private.apply_aut0_app_progress(p_response) as progress;
$$;

CREATE OR REPLACE FUNCTION "crm_private"."derive_customer_setup_milestones"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  select
    min(invite.settled_at),
    min(invite.accepted_at),
    min((invite.onboarded_at at time zone 'UTC')::date),
    min((invite.first_used_at at time zone 'UTC')::date)
  into new.invited_at, new.accepted_at, new.onboarded_on, new.first_used_on
  from public.crm_customer_setup_requests as invite
  join public.crm_customers as customer on customer.id = invite.customer_id
  where invite.setup_id = new.id and invite.customer_id = new.customer_id and invite.kind = 'invite'
    and invite.state = 'succeeded' and customer.app_progress_seq > 0;
  return new;
end;
$$;

create or replace trigger derive_customer_setup_milestones
    before update of customer_id on public.crm_customer_setups
    for each row when (old.customer_id is distinct from new.customer_id)
    execute function crm_private.derive_customer_setup_milestones();

create or replace view public.crm_customer_setups_summary with (security_invoker = on) as
select
  setup.id,
  setup.deal_id,
  setup.company_id,
  setup.status,
  setup.followup_task_id,
  setup.fixture_run_id,
  setup.created_at,
  setup.updated_at,
  setup.customer_id,
  setup.draft,
  setup.version,
  setup.invited_at,
  setup.onboarded_on,
  setup.first_used_on,
  customer.name as customer_name,
  customer.name_confirmed_at as customer_name_confirmed_at,
  candidates.contact_ids as candidate_contact_ids,
  candidates.contacts as candidate_contacts,
  invitations.entries as invitations,
  customer.app_org_id,
  customer.app_linked_at,
  customer.app_progress_seq,
  setup.accepted_at,
  invitation_progress.entries as invitation_progress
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
) as candidates
cross join lateral (
  select coalesce(jsonb_agg(jsonb_build_object(
    'contact_id', person.contact_id,
    'state', coalesce(latest.state, 'not_sent'),
    'attempt', latest.attempt,
    'failure_code', latest.failure_code,
    'settled_at', latest.settled_at
  ) order by person.contact_id), '[]') as entries
  from (
    select case when selected.contact_id::text ~ '^-?[0-9]{1,18}$' then selected.contact_id::bigint end
    from jsonb_array_elements(
      case jsonb_typeof(setup.draft -> 'selected_contact_ids')
        when 'array' then setup.draft -> 'selected_contact_ids' else '[]'
      end
    ) as selected(contact_id)
    union
    select contact_id from public.crm_customer_setup_requests
    where setup_id = setup.id and customer_id = setup.customer_id and kind = 'invite'
  ) as person(contact_id)
  left join lateral (
    select request.state, request.attempt, request.failure_code, request.settled_at
    from public.crm_customer_setup_requests as request
    where request.setup_id = setup.id and request.customer_id = setup.customer_id and request.kind = 'invite'
      and request.contact_id = person.contact_id
    order by request.attempt desc
    limit 1
  ) as latest on true
  where person.contact_id is not null
) as invitations
cross join lateral (
  select coalesce(jsonb_agg(jsonb_build_object(
    'contact_id', request.contact_id,
    'accepted_at', request.accepted_at,
    'onboarded_at', request.onboarded_at,
    'first_used_at', request.first_used_at
  ) order by request.contact_id), '[]') as entries
  from public.crm_customer_setup_requests as request
  where request.setup_id = setup.id and request.customer_id = setup.customer_id and request.kind = 'invite'
    and request.state = 'succeeded'
) as invitation_progress;

revoke all on function
  crm_private.apply_aut0_app_progress(jsonb, bigint),
  crm_private.derive_customer_setup_milestones()
from public, anon, authenticated, service_role;

revoke all on function public.record_aut0_app_progress(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.record_aut0_app_progress(jsonb) to service_role;

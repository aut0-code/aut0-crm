alter table public.deals
  add column if not exists fee_percent numeric,
  add column if not exists term_months numeric,
  add column if not exists cases_per_month numeric,
  add column if not exists win_rate_percent numeric,
  add column if not exists average_award numeric,
  alter column amount type numeric;

comment on column public.deals.amount is 'Yearly estimate in whole dollars';

-- A trigger, because a failed CHECK constraint echoes the refused row.
create or replace function crm_private.set_deal_estimate()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  -- Upper limits, because numeric also holds NaN and Infinity, which sort above every number.
  v_max_integer constant numeric := 2147483647;
  v_max_bigint constant numeric := 9223372036854775807;
begin
  if (new.fee_percent is distinct from old.fee_percent and new.fee_percent not between 0 and 100)
    or (new.win_rate_percent is distinct from old.win_rate_percent and new.win_rate_percent not between 0 and 100)
    or (new.term_months is distinct from old.term_months and new.term_months not between 1 and v_max_integer)
    or (new.cases_per_month is distinct from old.cases_per_month
      and new.cases_per_month not between 0 and v_max_integer)
    or (new.average_award is distinct from old.average_award and new.average_award not between 0 and v_max_bigint)
    or (new.amount is distinct from old.amount and new.amount not between 0 and v_max_bigint)
  then
    raise exception using errcode = '22023', message = 'invalid deal estimate', hint = 'crm_deal_estimate_invalid';
  end if;

  -- Rounded here, because a numeric(5,2) or integer column would round 100.001 to 100, or -0.4 to 0, before the check.
  new.fee_percent := round(new.fee_percent, 2);
  new.win_rate_percent := round(new.win_rate_percent, 2);
  new.term_months := round(new.term_months);
  new.cases_per_month := round(new.cases_per_month);
  new.average_award := round(new.average_award);
  new.amount := round(new.amount);

  if num_nulls(new.cases_per_month, new.win_rate_percent, new.average_award, new.fee_percent) = 0 then
    new.amount := round(
      new.fee_percent * new.win_rate_percent * new.average_award * new.cases_per_month * 12 / 10000
    )::bigint;
  elsif tg_op = 'UPDATE'
    and num_nulls(old.cases_per_month, old.win_rate_percent, old.average_award, old.fee_percent) = 0
    and new.amount is not distinct from old.amount
  then
    new.amount := null;
  end if;

  return new;
end;
$$;

revoke all on function crm_private.set_deal_estimate() from public, anon, authenticated, service_role;

create or replace trigger zzb_set_deal_estimate
    before insert or update on public.deals
    for each row execute function crm_private.set_deal_estimate();

create or replace function public.link_deal_participant(
  p_request_key text,
  p_deal_id bigint,
  p_contact_id bigint,
  p_from_deal_id bigint default null
)
returns table (deal_id bigint, replayed boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_operation constant text := 'link_deal_participant';
  v_is_member constant boolean := crm_private.current_request_principal() like 'user:%';
  v_request_hash constant text := crm_private.request_payload_hash(
    jsonb_build_object('deal_id', p_deal_id, 'contact_id', p_contact_id, 'from_deal_id', p_from_deal_id)
  );
  v_claim record;
  v_deal public.deals;
  v_from public.deals;
  v_estimate public.deals;
begin
  select * into v_claim from crm_private.claim_request_key(v_operation, p_request_key, v_request_hash);
  if v_claim.replayed then
    return query select v_claim.result_entity_id, true;
    return;
  end if;

  -- Same lock as log_crm_interest, so interest from this contact cannot open or pick a deal meanwhile.
  perform from public.contacts where id = p_contact_id for no key update;
  perform from public.deals where id in (p_deal_id, p_from_deal_id) order by id for update;

  select * into v_deal from public.deals as deal
  where deal.id = p_deal_id
    and (not v_is_member or deal.fixture_run_id is not distinct from crm_private.current_fixture_run_id());
  if not found then
    raise exception using errcode = '22023', message = 'deal not found', hint = 'crm_deal_not_found';
  end if;
  if not exists (
    select 1 from public.contacts as contact
    where contact.id = p_contact_id and contact.fixture_run_id is not distinct from v_deal.fixture_run_id
  ) then
    raise exception using errcode = '22023', message = 'contact not found', hint = 'crm_contact_not_found';
  end if;

  select * into v_from from public.deals as deal
  where deal.id = p_from_deal_id
    and deal.id <> v_deal.id
    and deal.fixture_run_id is not distinct from v_deal.fixture_run_id
    and deal.contact_ids @> array[p_contact_id];

  if v_from.id is null and v_deal.contact_ids @> array[p_contact_id] then
    -- Nothing is written, so there is no audit event to correlate with.
    perform crm_private.complete_request_key(
      v_operation, p_request_key, v_request_hash, 'deals', v_deal.id, gen_random_uuid()
    );
    return query select v_deal.id, true;
    return;
  end if;
  if v_from.id is null and p_from_deal_id is not null then
    raise exception using
      errcode = '22023', message = 'contact is not on the deal to move from', hint = 'crm_deal_participant_not_found';
  end if;
  if v_deal.archived_at is not null or v_deal.stage in ('won', 'lost')
    or v_from.archived_at is not null or v_from.stage in ('won', 'lost')
  then
    raise exception using errcode = '22023', message = 'deal is closed or archived', hint = 'crm_deal_not_open';
  end if;
  if v_from.id is null and exists (
    select 1 from public.deals as other
    where other.contact_ids @> array[p_contact_id]
      and (other.company_id = v_deal.company_id) is not false
      and other.archived_at is null
      and other.stage not in ('won', 'lost')
  ) then
    raise exception using
      errcode = '22023',
      message = 'contact has another open deal for this practice: name it as p_from_deal_id',
      hint = 'crm_deal_move_required';
  end if;

  update public.deals as deal
  set contact_ids = array_append(array_remove(deal.contact_ids, p_contact_id), p_contact_id), updated_at = now()
  where deal.id = v_deal.id;

  -- The audit trigger set the correlation id when the deal was updated.
  perform crm_private.complete_request_key(
    v_operation, p_request_key, v_request_hash, 'deals', v_deal.id,
    current_setting('crm.audit_correlation_id')::uuid
  );

  if v_from.id is null then
    return query select v_deal.id, false;
    return;
  end if;

  if exists (select 1 from public.contacts where id = any (v_from.contact_ids) and id <> p_contact_id) then
    perform crm_private.move_deal_activity(v_from.id, v_deal.id, p_contact_id);
    update public.deals as deal
    set contact_ids = array_remove(deal.contact_ids, p_contact_id), updated_at = now()
    where deal.id = v_from.id;
  else
    if v_deal.onboarded_on <> v_from.onboarded_on or v_deal.first_used_on <> v_from.first_used_on then
      raise exception using
        errcode = '22023',
        message = 'the deals record different onboarding or first-use dates',
        hint = 'crm_deal_date_conflict';
    end if;
    perform crm_private.move_deal_activity(v_from.id, v_deal.id, null);
    update public.deal_notes as note set deal_id = v_deal.id where note.deal_id = v_from.id;
    v_estimate := case
      when num_nonnulls(
        nullif(v_deal.amount, 0), v_deal.cases_per_month, v_deal.win_rate_percent, v_deal.average_award
      ) > 0 then v_deal
      else v_from
    end;
    update public.deals as deal
    set amount = v_estimate.amount,
      cases_per_month = v_estimate.cases_per_month,
      win_rate_percent = v_estimate.win_rate_percent,
      average_award = v_estimate.average_award,
      fee_percent = coalesce(deal.fee_percent, v_from.fee_percent),
      term_months = coalesce(deal.term_months, v_from.term_months),
      expected_closing_date = coalesce(deal.expected_closing_date, v_from.expected_closing_date),
      onboarded_on = coalesce(deal.onboarded_on, v_from.onboarded_on),
      first_used_on = coalesce(deal.first_used_on, v_from.first_used_on),
      categories = coalesce(nullif(deal.categories, '{}'), v_from.categories),
      description = nullif(concat_ws(E'\n\n', nullif(deal.description, ''), nullif(v_from.description, '')), '')
    where deal.id = v_deal.id;
    delete from public.deals as deal where deal.id = v_from.id;
  end if;

  return query select v_deal.id, false;
end;
$$;

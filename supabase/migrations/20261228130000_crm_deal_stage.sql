alter table public.deals
  add column if not exists signed_on date,
  add column if not exists signature_evidence text,
  add column if not exists lost_reason text,
  add column if not exists onboarded_on date,
  add column if not exists first_used_on date;

do $$
declare
  v_prior_reason constant text := coalesce(current_setting('crm.audit_reason', true), '');
begin
  perform set_config('crm.audit_reason', 'system_sync', true);
  -- Merged columns are renumbered, because the board can only reorder cards with distinct positions.
  update public.deals as deal
  set stage = moved.stage, index = moved.position
  from (
    select open_deal.id, open_deal.stage,
      row_number() over (
        partition by open_deal.stage, open_deal.fixture_run_id
        order by coalesce(open_deal.index, 0), open_deal.id
      ) - 1 as position
    from (
      select id, index, fixture_run_id,
        case when stage in ('opportunity', 'initial') then 'initial' else 'in-discussion' end as stage
      from public.deals
      where stage in ('opportunity', 'proposal-sent', 'in-negociation', 'delayed', 'initial', 'in-discussion')
    ) as open_deal
  ) as moved
  where deal.id = moved.id and (deal.stage, deal.index) is distinct from (moved.stage, moved.position);
  perform set_config('crm.audit_reason', v_prior_reason, true);
end;
$$;

-- A trigger, because a failed CHECK constraint echoes the refused row, which could hold sensitive text.
create or replace function crm_private.enforce_deal_stage()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (new.onboarded_on is distinct from old.onboarded_on
      and new.onboarded_on not between date '1900-01-01' and date '2900-12-31')
    or (new.first_used_on is distinct from old.first_used_on
      and new.first_used_on not between date '1900-01-01' and date '2900-12-31')
  then
    raise exception using errcode = '22023', message = 'invalid deal date', hint = 'crm_deal_date_invalid';
  end if;

  new.signature_evidence := btrim(new.signature_evidence, E' \t\r\n');
  new.lost_reason := btrim(new.lost_reason, E' \t\r\n');

  if tg_op = 'UPDATE'
    and (new.stage, new.signed_on, new.signature_evidence, new.lost_reason)
      is not distinct from (old.stage, old.signed_on, old.signature_evidence, old.lost_reason)
  then
    return new;
  end if;

  if (new.stage in ('initial', 'in-discussion', 'won', 'lost')) is not true then
    raise exception using errcode = '22023', message = 'invalid deal stage', hint = 'crm_deal_stage_invalid';
  end if;

  if tg_op = 'UPDATE' then
    if old.stage in ('won', 'lost') then
      raise exception using errcode = '22023', message = 'closed deal stage cannot change', hint = 'crm_deal_closed';
    end if;

    if new.stage <> old.stage and not (case old.stage
      when 'initial' then new.stage in ('in-discussion', 'lost')
      when 'in-discussion' then new.stage in ('won', 'lost')
      else new.stage <> 'won'
    end) then
      raise exception using
        errcode = '22023', message = 'invalid deal stage transition', hint = 'crm_deal_stage_transition';
    end if;
  end if;

  if (case new.stage
    when 'won' then new.signed_on between date '1900-01-01' and current_date
      and crm_private.is_sales_summary(new.signature_evidence)
      and new.lost_reason is null
    when 'lost' then crm_private.is_sales_summary(new.lost_reason)
      and num_nonnulls(new.signed_on, new.signature_evidence) = 0
    else num_nonnulls(new.signed_on, new.signature_evidence, new.lost_reason) = 0
  end) is not true then
    raise exception using
      errcode = '22023', message = 'invalid deal close evidence', hint = 'crm_deal_close_evidence';
  end if;

  return new;
end;
$$;

revoke all on function crm_private.enforce_deal_stage() from public, anon, authenticated, service_role;

-- "zza_" runs after the fixture scope checks, so a cross-scope or missing parent is reported first.
create or replace trigger zza_enforce_deal_stage
  before insert or update on public.deals
  for each row execute function crm_private.enforce_deal_stage();

-- Replaced so a merge keeps the onboarding and first-use dates.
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
    update public.deals as deal
    set amount = coalesce(deal.amount, v_from.amount),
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

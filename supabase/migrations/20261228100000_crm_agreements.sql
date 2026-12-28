create or replace function crm_private.move_deal_activity(p_from_deal_id bigint, p_to_deal_id bigint, p_contact_id bigint)
returns void
language sql
set search_path = ''
as $$
  update public.crm_activity_events
  set deal_id = p_to_deal_id
  where deal_id = p_from_deal_id and (p_contact_id is null or contact_id = p_contact_id);

  update public.tasks
  set deal_id = p_to_deal_id
  where deal_id = p_from_deal_id and (p_contact_id is null or contact_id = p_contact_id);
$$;

-- Adds a contact to the deal that stands for a shared agreement. p_from_deal_id is the deal they
-- leave: their events and follow-ups move with them, and a deal left without participants is merged
-- into p_deal_id and deleted, because reports count every deal, archived ones included.
-- A contact with another open deal for the same practice must name it, or one agreement would count
-- twice. A retry finds the contact already linked and changes nothing.
-- SECURITY DEFINER: API roles cannot write deal_id on an event.
create or replace function public.link_deal_participant(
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
  v_is_member constant boolean := crm_private.current_request_principal() like 'user:%';
  v_deal public.deals;
  v_from public.deals;
begin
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
    perform crm_private.move_deal_activity(v_from.id, v_deal.id, null);
    update public.deal_notes as note set deal_id = v_deal.id where note.deal_id = v_from.id;
    update public.deals as deal
    set amount = coalesce(deal.amount, v_from.amount),
      expected_closing_date = coalesce(deal.expected_closing_date, v_from.expected_closing_date),
      categories = coalesce(nullif(deal.categories, '{}'), v_from.categories),
      description = nullif(concat_ws(E'\n\n', nullif(deal.description, ''), nullif(v_from.description, '')), '')
    where deal.id = v_deal.id;
    delete from public.deals as deal where deal.id = v_from.id;
  end if;

  return query select v_deal.id, false;
end;
$$;

-- Opens an Initial deal for one participant who decides independently of the others on p_deal_id.
-- Their events and follow-ups move with them. The request key makes a retry return the same deal.
-- SECURITY DEFINER: API roles cannot write deal_id on an event.
create or replace function public.split_deal_participant(p_request_key text, p_deal_id bigint, p_contact_id bigint)
returns table (deal_id bigint, replayed boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_operation constant text := 'split_deal_participant';
  v_is_member constant boolean := crm_private.current_request_principal() like 'user:%';
  v_request_hash constant text := crm_private.request_payload_hash(
    jsonb_build_object('deal_id', p_deal_id, 'contact_id', p_contact_id)
  );
  v_claim record;
  v_contact public.contacts;
  v_from public.deals;
  v_new_deal_id bigint;
begin
  select * into v_claim from crm_private.claim_request_key(v_operation, p_request_key, v_request_hash);
  if v_claim.replayed then
    return query select v_claim.result_entity_id, true;
    return;
  end if;

  select * into v_contact from public.contacts where id = p_contact_id for no key update;
  select * into v_from from public.deals as deal
  where deal.id = p_deal_id
    and (not v_is_member or deal.fixture_run_id is not distinct from crm_private.current_fixture_run_id())
  for update;
  if not found then
    raise exception using errcode = '22023', message = 'deal not found', hint = 'crm_deal_not_found';
  end if;
  if v_contact.id is null or (v_from.contact_ids @> array[v_contact.id]) is not true then
    raise exception using
      errcode = '22023', message = 'contact is not on this deal', hint = 'crm_deal_participant_not_found';
  end if;
  if v_from.archived_at is not null or v_from.stage in ('won', 'lost') then
    raise exception using errcode = '22023', message = 'deal is closed or archived', hint = 'crm_deal_not_open';
  end if;
  if not exists (select 1 from public.contacts where id = any (v_from.contact_ids) and id <> v_contact.id) then
    raise exception using
      errcode = '22023', message = 'contact is the only participant on this deal', hint = 'crm_deal_split_needs_others';
  end if;

  insert into public.deals (name, stage, company_id, contact_ids, sales_id, index, fixture_run_id)
  values (
    concat_ws(' - ', v_from.name, nullif(btrim(concat_ws(' ', v_contact.first_name, v_contact.last_name)), '')),
    'initial', v_from.company_id, array[v_contact.id],
    coalesce(v_contact.sales_id, v_from.sales_id), 0, v_from.fixture_run_id
  )
  returning id into v_new_deal_id;

  perform crm_private.move_deal_activity(v_from.id, v_new_deal_id, v_contact.id);
  update public.deals as deal
  set contact_ids = array_remove(deal.contact_ids, v_contact.id), updated_at = now()
  where deal.id = v_from.id;

  -- The audit trigger set the correlation id when the deal was inserted.
  perform crm_private.complete_request_key(
    v_operation, p_request_key, v_request_hash, 'deals', v_new_deal_id,
    current_setting('crm.audit_correlation_id')::uuid
  );

  return query select v_new_deal_id, false;
end;
$$;

revoke all on function crm_private.move_deal_activity(bigint, bigint, bigint)
  from public, anon, authenticated, service_role;

revoke all on function
  public.link_deal_participant(bigint, bigint, bigint),
  public.split_deal_participant(text, bigint, bigint)
from public, anon;
grant execute on function
  public.link_deal_participant(bigint, bigint, bigint),
  public.split_deal_participant(text, bigint, bigint)
to authenticated, service_role;

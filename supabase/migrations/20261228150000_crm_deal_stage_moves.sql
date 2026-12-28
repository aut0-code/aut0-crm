create or replace function public.move_deal_stage(
  p_deal_id bigint,
  p_expected_stage text,
  p_stage text,
  p_signed_on date default null,
  p_signature_evidence text default null,
  p_lost_reason text default null
)
returns table (deal_id bigint, stage text, replayed boolean)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_prior_reason constant text := coalesce(current_setting('crm.audit_reason', true), '');
  v_signature_evidence constant text := btrim(p_signature_evidence, E' \t\r\n');
  v_lost_reason constant text := btrim(p_lost_reason, E' \t\r\n');
  v_deal public.deals;
begin
  select * into v_deal from public.deals as deal where deal.id = p_deal_id for update;
  if not found then
    raise exception using errcode = '22023', message = 'deal not found', hint = 'crm_deal_not_found';
  end if;

  if (v_deal.stage, v_deal.signed_on, v_deal.signature_evidence, v_deal.lost_reason)
    is not distinct from (p_stage, p_signed_on, v_signature_evidence, v_lost_reason)
  then
    return query select v_deal.id, v_deal.stage, true;
    return;
  end if;

  -- Not 40001, because PostgREST 14 retries that code without end:
  -- https://supabase.com/docs/guides/troubleshooting/high-cpu-and-infinite-transaction-retries-when-using-custom-error-codes-in-rpc-functions-77326b
  if v_deal.stage is distinct from p_expected_stage then
    raise exception using
      errcode = '22023', message = 'deal stage changed since it was read', hint = 'crm_deal_stage_conflict';
  end if;

  perform set_config('crm.audit_reason', 'deal_stage_change', true);
  update public.deals as deal
  set stage = p_stage,
    signed_on = p_signed_on,
    signature_evidence = v_signature_evidence,
    lost_reason = v_lost_reason,
    updated_at = now()
  where deal.id = v_deal.id;
  perform set_config('crm.audit_reason', v_prior_reason, true);

  return query select v_deal.id, p_stage, false;
end;
$$;

revoke all on function public.move_deal_stage(bigint, text, text, date, text, text) from public, anon;
grant execute on function public.move_deal_stage(bigint, text, text, date, text, text) to authenticated, service_role;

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
  update public.deals
  set stage = case when stage = 'opportunity' then 'initial' else 'in-discussion' end
  where stage in ('opportunity', 'proposal-sent', 'in-negociation', 'delayed');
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

create or replace function crm_private.enforce_outreach_decision_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_decider constant record := crm_private.assert_outreach_decider(new.draft_id);
begin
  if new.decider_user_id is distinct from v_decider.user_id
    or new.fixture_run_id is distinct from crm_private.current_fixture_run_id()
    or not exists (
      select 1
      from public.crm_outreach_drafts as draft
      join public.crm_outreach_draft_revisions as revision on revision.id = draft.current_revision_id
      where draft.id = new.draft_id
        and draft.fixture_run_id is not distinct from new.fixture_run_id
        and revision.id = new.revision_id
        and revision.content_hash = new.content_hash
        and revision.recipient_count = new.recipient_count
      for update of draft
    )
  then
    raise exception using
      errcode = '42501',
      message = 'a decision must match its decider and the current draft revision',
      hint = 'crm_approval_forbidden';
  end if;

  if new.decision = 'approved' and exists (
    select 1
    from public.crm_outreach_draft_recipients as recipient
    join public.contact_restrictions as restriction on restriction.contact_id = recipient.contact_id
    where recipient.revision_id = new.revision_id
  ) then
    raise exception using
      errcode = '42501',
      message = 'cannot approve an outreach draft for a do-not-contact recipient',
      hint = 'crm_approval_recipient_restricted';
  end if;

  new.decider_sales_id := v_decider.sales_id;
  new.decided_at := clock_timestamp();
  return new;
end;
$$;

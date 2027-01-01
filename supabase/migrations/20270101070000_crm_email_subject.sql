-- Keep in sync with PATIENT_MENTIONS in supabase/functions/_shared/gmailCapture.ts.
-- A pattern cannot tell a name from other words, so only the words below may follow an inpatient or
-- outpatient business term or a "PT" time zone. April and May are also names, so a month needs a number.
create or replace function crm_private.is_email_subject(p_subject text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select length(p_subject) <= 200
    and p_subject !~ '[\u0001-\u001f\u007f-\u009f\u2028\u2029]'
    and crm_private.is_sales_summary(p_subject)
    and not exists (
      select 1
      from (values (
        '[\s().,;!?/|&+-]',
        'billing|coding|services?|clinics?|facilit(y|ies)|practices?|centers?|departments?|programs?|rates?|pricing|revenue|reimbursements?',
        'and|or|on|at|in|for|of|the|today|tomorrow|tonight|(mon|tues|wednes|thurs|fri|satur|sun)day|(january|february|march|april|may|june|july|august|september|october|november|december)\s+\d{1,4}|\d{1,2}(:[0-5]\d)?\s?[ap]\.?m|\d{1,2}:[0-5]\d|\d{1,4}|q[1-4]|[ecmp][sd]?t|utc|gmt|demo|call|meeting|webinar|review|update|(in|out)patients?'
      )) as safe(separator, term, word)
      cross join lateral unnest(array[
        '(?<!(^|[^a-z])(in|out))patient',
        'patient(?!s?\s+((and|or)\s+(in|out)patients?|' || safe.term || ')(' || safe.separator || '+(' || safe.term || '|' || safe.word || '))*' || safe.separator || '*$)',
        'patient.{0,200}(name|[:#=](?!\d))|name.{0,200}(patient|(?<![a-z])pts?(?![a-z]))|name\s*[:#=]',
        '(?<![a-z])((in|out)?pts?names?|(in|out)pts?|pts)(?![a-z])',
        '(?<![a-z])(?<!(^|\D)(\d{1,2}(:[0-5]\d)?\s?[ap]\.?m\.?|\d{1,2}:[0-5]\d)[\s(]{0,2})pt(?![a-z])',
        '(?<![a-z])pt(?![a-z])(?!(' || safe.separator || '+(' || safe.term || '|' || safe.word || '))*' || safe.separator || '*$)'
      ]) as patient_mention(pattern)
      where p_subject ~* patient_mention.pattern
    )
    and not (
      p_subject ~* '(?<![a-z])(claim|clm|dispute|appeal|idr|arbitration|eob|denial)'
      and p_subject ~ '\d'
    );
$$;

revoke all on function crm_private.is_email_subject(text) from public, anon, authenticated, service_role;
grant execute on function crm_private.is_email_subject(text) to authenticated, service_role;

alter table public.crm_activity_events
  add column subject text
    constraint crm_activity_events_email_subject_check
    check (subject is null or (channel = 'email' and crm_private.is_email_subject(subject)));

alter table public.crm_match_queue
  add column subject text
    constraint crm_match_queue_subject_check check (subject is null or crm_private.is_email_subject(subject));

create or replace function public.resolve_crm_match(
  p_item_id bigint,
  p_contact_id bigint,
  p_company_id bigint,
  p_reason text
)
returns table (event_id bigint, replayed boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_item public.crm_match_queue;
  v_event_id bigint;
begin
  if not crm_private.is_crm_member()
    or 'agent' in (auth.jwt() -> 'app_metadata' ->> 'actor_type', auth.jwt() -> 'app_metadata' ->> 'crm_role')
  then
    raise exception using
      errcode = '42501', message = 'only a CRM teammate can resolve a match', hint = 'crm_match_forbidden';
  end if;

  if num_nonnulls(p_contact_id, p_company_id) <> 1 or crm_private.is_sales_summary(p_reason) is not true then
    raise exception using
      errcode = '22023',
      message = 'a resolution names one person or one practice and a reason without sensitive details',
      hint = 'crm_match_invalid';
  end if;

  -- Gmail capture takes this lock before any row lock, so the same order here cannot deadlock with it.
  perform pg_advisory_xact_lock(hashtext('crm_gmail_capture'));
  select * into v_item
  from public.crm_match_queue as item
  where item.id = p_item_id
    and item.fixture_run_id is not distinct from crm_private.current_fixture_run_id()
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'match item not found', hint = 'crm_match_not_found';
  end if;

  if v_item.resolved_at is not null then
    if (v_item.resolved_contact_id, v_item.resolved_company_id) is distinct from (p_contact_id, p_company_id) then
      raise exception using
        errcode = '23505', message = 'this match was already resolved to another target', hint = 'crm_match_conflict';
    end if;
    return query select v_item.event_id, true;
    return;
  end if;

  update public.crm_match_queue as item
  set resolved_contact_id = p_contact_id,
    resolved_company_id = p_company_id,
    reason = btrim(p_reason, E' \t\r\n'),
    resolved_by_user_id = auth.uid(),
    resolved_by_sales_id = (select sale.id from public.sales as sale where sale.user_id = auth.uid()),
    resolved_at = now()
  where item.id = v_item.id;

  select logged.event_id into strict v_event_id
  from public.log_crm_activity(jsonb_build_object(
    'source', v_item.source,
    'source_event_id', v_item.source_event_id,
    'channel', v_item.channel,
    'direction', v_item.direction,
    'occurred_at', v_item.occurred_at,
    'summary', v_item.summary,
    'source_url', v_item.source_url,
    'contact_id', p_contact_id,
    'company_id', p_company_id
  )) as logged;

  update public.crm_activity_events as event
  set subject = v_item.subject
  where event.id = v_event_id
    and event.subject is null
    and v_item.subject is not null;

  if p_contact_id is not null then
    insert into public.crm_activity_participants (event_id, contact_id)
    values (v_event_id, p_contact_id)
    on conflict do nothing;
  end if;

  update public.crm_match_queue as item set event_id = v_event_id, has_logged_event = true where item.id = v_item.id;
  return query select v_event_id, false;
end;
$$;

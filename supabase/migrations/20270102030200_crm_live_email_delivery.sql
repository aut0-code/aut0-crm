-- The quote and reply patterns list Unicode blanks by code point, because \s depends on the database locale.
create or replace function crm_private.is_sales_summary(p_summary text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_summary ~ '\S'
    and length(p_summary) <= 500
    and p_summary !~ '(?<![\w+/-])(?=[\w+/-]*[A-Z])(?=[\w+/-]*[a-z])(?=[\w+/-]*[\d+/])[\w+/-]{64}'
    and not exists (
      select 1
      from unnest(array[
        '(?<![a-z])(MRN|DOB|SSN|date of birth|medical record (number|no))(?![a-z])',
        '(?<![a-z])patient(''s)?[\s_-]*(id|name|mrn|dob|record|chart)(?![a-z])',
        '(?<![a-z])((patient|pt)\s*[:#=]\s*\S|patients\s*[:#=]\s*[a-z])',
        '(?<![a-z])(ICD[- ]?(9|10)(-(CM|PCS))?|diagnosis|dx)( codes?)?(\s*[:#=]\s*\S|\s+[a-z]\d{2})',
        '(?<![a-z])(claim|dispute|appeal|idr|arbitration|eob|denial)([\s_-]*[:#=]\s*|[\s_-]+(id|no\.?|number|code|case|ref(erence)?)(?![a-z])[\s:#=]*)\S{0,40}\d',
        '(?<![a-z])(claim|dispute|appeal|idr|arbitration|eob|denial)[\s_-]+([a-z]{1,5}-?)?\d{4}',
        '(?<![a-z])(claim|dispute|appeal|idr|arbitration|eob|denial)[\s_-]*id(?![a-z])',
        '(?<![a-z])(claim|dispute|appeal|idr|arbitration|eob|denial)([\s_-]+(no|number|code|case|ref(erence)?|details?|reason|amount|status|outcome)\.?){1,3}\s*[:#=]\s*\S',
        '(?n)^[ \t]*(claim|dispute|appeal|denial)\s*[:#=]\s*\S',
        '(?n)^[ \t*]*(from|to|cc|bcc|subject|sender|reply-to|in-reply-to|references|message-id|return-path|delivered-to|received|mime-version|(content|x|arc|list|resent|dkim)-[a-z\d-]+)[ \t*]*:',
        '(?n)^[ \t*]*date[ \t*]*:[ \t*]*([a-z]{3},\s*)?\d{1,2}\s+[a-z]{3}\s+\d{4}',
        'data:[^,\s]{0,100};base64,',
        '\S\.(pdf|docx?|xlsx?|pptx?|csv|png|jpe?g|gif|tiff?|eml|msg|zip)(?![a-z\d])',
        '(?<![a-z])((see|find) attached(?![a-z])|attachments?\s*:)',
        '(?n)^[ \t\v\f\u0085\u00a0\u00ad\u1680\u180e\u2000-\u200f\u2028-\u202f\u205f-\u206f\u2800\u3000\ufeff]*>',
        '(?<![a-z])On[\s\u0085\u00a0\u00ad\u1680\u180e\u2000-\u200f\u2028-\u202f\u205f-\u206f\u2800\u3000\ufeff].{1,200}[\s\u0085\u00a0\u00ad\u1680\u180e\u2000-\u200f\u2028-\u202f\u205f-\u206f\u2800\u3000\ufeff]wrote:',
        '--[ \t]*original message|forwarded message',
        'unsubscribe|out of office|automatic reply|auto-?reply|mailer-daemon|delivery status notification'
      ]) as forbidden(pattern)
      where translate(p_summary, E'\r\u2028\u2029', E'\n\n\n') ~* forbidden.pattern
    );
$$;

create or replace function crm_private.is_safe_outreach_text(p_text text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_text ~ '\S', false)
    and p_text !~ '(?<![\w+/-])(?=[\w+/-]*[A-Z])(?=[\w+/-]*[a-z])(?=[\w+/-]*[\d+/])[\w+/-]{64}'
    and not exists (
      select 1
      from unnest(array[
        '(?<![a-z])(MRN|DOB|SSN|date of birth|birth[\s_-]?date|medical record (number|no|id|identifier)|(chart|social security) number)(?![a-z])',
        '(?<![a-z])patient([''\u2019]s)?([\s_-]+(account|acct|first|last|full|medical))?[\s_-]*(id|identifier|identification|name|number|mrn|dob|record|chart)(?![a-z])',
        '(?<![a-z])patient([''\u2019]s)?[\s_-]*(no|num|account|acct|ref(erence)?)(?![a-z])[\s.:#=]*\S{0,40}\d',
        '(?<![a-z])(patient|pt)s?([''\u2019]s?)?([\s_-]+(account|acct|ref(erence)?|first|last|full|medical))?[\s_-]*(ids?|identifiers?|identifications?|names?|mrns?|dobs?|numbers?|nos?\.?|nums?\.?|records?|charts?)\s*[:#=]\s*\S',
        '(?<![a-z])(patient|pt)s?([''\u2019]s?)?[\s_-]*(accounts?|accts?|ref(erence)?s?)\.?\s*[:#=]\s*\S{0,40}\d',
        '(?<![a-z])(mrns?|dobs?|ssns?|dates?[\s_-]of[\s_-]birth|birth[\s_-]?dates?|(medical[\s_-]record|chart|social[\s_-]security)[\s_-](numbers?|nos?\.?|ids?|identifiers?))\s*[:#=]\s*\S',
        '(?<![a-z])((patient|pt)\s*[:#=]\s*\S|(patients|pts)\s*[:#=]\s*[a-z])',
        '(?<![a-z])(ICD[- ]?(9|10)(-(CM|PCS))?|diagnosis|dx)( codes?)?(\s*[:#=]\s*\S|\s+[a-z]\d{2})',
        '(?<![a-z])(claim|dispute|appeal|idr|arbitration|eob|denial)([\s_-]*[:#=]\s*|[\s_-]+(id|no\.?|number|code|case|ref(erence)?)(?![a-z])[\s:#=]*)\S{0,40}\d',
        '(?<![a-z])(claim|dispute|appeal|idr|arbitration|eob|denial)[\s_-]+([a-z]{1,5}-?)?\d{4}',
        '(?<![a-z])(claim|dispute|appeal|idr|arbitration|eob|denial)[\s_-]*id(?![a-z])',
        '(?<![a-z])(claim|dispute|appeal|idr|arbitration|eob|denial)([\s_-]+(no|number|code|case|ref(erence)?|details?|reason|amount|status|outcome)\.?){1,3}\s*[:#=]\s*\S',
        '(?n)^[ \t]*(claim|dispute|appeal|denial)\s*[:#=]\s*\S',
        '(?n)^[ \t*]*(from|to|cc|bcc|subject|sender|reply-to|in-reply-to|references|message-id|return-path|delivered-to|received|mime-version|(content|x|arc|list|resent|dkim)-[a-z\d-]+)[ \t*]*:',
        '(?n)^[ \t*]*date[ \t*]*:[ \t*]*([a-z]{3},\s*)?\d{1,2}\s+[a-z]{3}\s+\d{4}',
        'data:[^,\s]{0,100};base64,',
        '\S\.(pdf|docx?|xlsx?|pptx?|csv|png|jpe?g|gif|tiff?|eml|msg|zip)(?![a-z\d])',
        '(?<![a-z])((see|find) attached(?![a-z])|attachments?\s*:)',
        '(?n)^[ \t\v\f\u0085\u00a0\u00ad\u1680\u180e\u2000-\u200f\u2028-\u202f\u205f-\u206f\u2800\u3000\ufeff]*>',
        '(?<![a-z])On[\s\u0085\u00a0\u00ad\u1680\u180e\u2000-\u200f\u2028-\u202f\u205f-\u206f\u2800\u3000\ufeff].{1,200}[\s\u0085\u00a0\u00ad\u1680\u180e\u2000-\u200f\u2028-\u202f\u205f-\u206f\u2800\u3000\ufeff]wrote:',
        '--[ \t]*original message|forwarded message'
      ]) as forbidden(pattern)
      where translate(p_text, E'\r\u2028\u2029', E'\n\n\n') ~* forbidden.pattern
    );
$$;

alter table public.crm_outreach_draft_revisions
  add column sender_account_id text
    constraint crm_outreach_draft_revisions_sender_account_id_check check (sender_account_id ~ '^[0-9a-f]{64}$')
    constraint crm_outreach_draft_revisions_sender_account_id_fkey
    references public.crm_google_accounts (account_id) on delete restrict;
create index crm_outreach_draft_revisions_sender_account_id_idx
  on public.crm_outreach_draft_revisions (sender_account_id) where sender_account_id is not null;

create or replace function crm_private.enforce_outreach_revision_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_account_run_id text;
begin
  if not exists (
    select 1
    from public.crm_outreach_drafts as draft
    where draft.id = new.draft_id
      and draft.fixture_run_id is not distinct from new.fixture_run_id
      and draft.current_revision_number + 1 = new.revision_number
      and draft.current_revision_id is not distinct from new.parent_revision_id
  ) then
    raise exception using errcode = '42501', message = 'an outreach revision must follow the current one';
  end if;

  if new.sender_account_id is null then
    return new;
  end if;
  if not exists (
    select 1 from public.crm_outreach_drafts as draft where draft.id = new.draft_id and draft.channel = 'email'
  ) then
    raise exception using errcode = '22023', message = 'invalid outreach draft', hint = 'crm_draft_invalid';
  end if;
  select account.fixture_run_id into v_account_run_id
  from public.crm_google_accounts as account
  where account.account_id = new.sender_account_id
  for key share;
  if not found then
    raise exception 'Missing parent reference to public.crm_google_accounts' using errcode = '23503';
  end if;
  if v_account_run_id is distinct from new.fixture_run_id then
    raise exception 'Cross-scope reference to public.crm_google_accounts' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop function crm_private.parse_outreach_recipients(text, jsonb);
create or replace function crm_private.parse_outreach_recipients(
  p_channel text,
  p_recipients jsonb,
  p_sender_account_id text default null,
  out recipients jsonb,
  out content_hash text
)
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_is_valid boolean;
begin
  v_is_valid := case when p_channel in ('email', 'text') and jsonb_typeof(p_recipients) = 'array' then
    jsonb_array_length(p_recipients) between 1 and 100
    and not exists (
      select 1
      from jsonb_array_elements(p_recipients) as entries(entry)
      where jsonb_typeof(entry) <> 'object'
        or not entry ?& array['contact_id', 'recipient_address', 'body']
        or exists (
          select 1
          from jsonb_each(case when jsonb_typeof(entry) = 'object' then entry else '{}' end) as field
          where not case
            when field.key = 'contact_id'
              then jsonb_typeof(field.value) = 'number' and field.value::text ~ '^-?[0-9]{1,18}$'
            when field.key in ('company_id', 'deal_id')
              then field.value = 'null' or (jsonb_typeof(field.value) = 'number' and field.value::text ~ '^-?[0-9]{1,18}$')
            when field.key in ('recipient_address', 'body') then jsonb_typeof(field.value) = 'string'
            when field.key = 'subject' then jsonb_typeof(field.value) in ('string', 'null')
            when field.key = 'channel_scope' then field.value in ('"direct"', '"shared"')
            else false
          end
        )
    )
    and jsonb_array_length(p_recipients) = (
      select count(distinct entry -> 'contact_id') from jsonb_array_elements(p_recipients) as entries(entry)
    )
  end;
  if v_is_valid is not true
    or (p_sender_account_id is not null and (p_channel <> 'email' or p_sender_account_id !~ '^[0-9a-f]{64}$'))
  then
    raise exception using errcode = '22023', message = 'invalid outreach draft', hint = 'crm_draft_invalid';
  end if;

  select jsonb_agg(
    jsonb_build_object(
      'contact_id', entry -> 'contact_id',
      'channel_scope', coalesce(entry ->> 'channel_scope', 'direct'),
      'company_id', entry ->> 'company_id',
      'recipient_address', btrim(entry ->> 'recipient_address'),
      'subject', entry ->> 'subject',
      'body', entry ->> 'body',
      'deal_id', entry ->> 'deal_id'
    )
    order by (entry ->> 'contact_id')::bigint
  )
  into recipients
  from jsonb_array_elements(p_recipients) as entries(entry);

  -- Without an inbox the key is absent, not null, so the hashes that approvals already hold stay valid.
  content_hash := encode(extensions.digest(convert_to((
    jsonb_build_object('channel', p_channel, 'recipients', recipients)
      || case when p_sender_account_id is null then '{}' else jsonb_build_object('sender_account_id', p_sender_account_id) end
  )::text, 'UTF8'), 'sha256'), 'hex');
end;
$$;

drop function crm_private.append_outreach_revision(public.crm_outreach_drafts, jsonb, text);
create or replace function crm_private.append_outreach_revision(
  p_draft public.crm_outreach_drafts,
  p_recipients jsonb,
  p_content_hash text,
  p_sender_account_id text default null
)
returns public.crm_outreach_draft_revisions
language plpgsql
set search_path = ''
as $$
declare
  v_actor constant record := crm_private.current_outreach_actor();
  v_revision public.crm_outreach_draft_revisions;
begin
  insert into public.crm_outreach_draft_revisions (
    draft_id, revision_number, parent_revision_id, content_hash, recipient_count,
    actor_type, actor_id, actor_sales_id, fixture_run_id, sender_account_id
  ) values (
    p_draft.id, p_draft.current_revision_number + 1, p_draft.current_revision_id, p_content_hash,
    jsonb_array_length(p_recipients), v_actor.actor_type, v_actor.actor_id, v_actor.actor_sales_id, p_draft.fixture_run_id,
    p_sender_account_id
  )
  returning * into v_revision;

  -- Raised again with a fixed message, because PostgreSQL's own detail echoes the refused content.
  begin
    insert into public.crm_outreach_draft_recipients (
      revision_id, contact_id, channel_scope, company_id, recipient_address, subject, body, deal_id, fixture_run_id
    )
    select
      v_revision.id, entry.contact_id, entry.channel_scope, entry.company_id, entry.recipient_address,
      entry.subject, entry.body, entry.deal_id, p_draft.fixture_run_id
    from jsonb_populate_recordset(null::public.crm_outreach_draft_recipients, p_recipients) as entry
    order by entry.contact_id;
  exception when check_violation or not_null_violation or data_exception then
    raise exception using errcode = '22023', message = 'invalid outreach draft', hint = 'crm_draft_invalid';
  end;

  update public.crm_outreach_drafts
  set current_revision_id = v_revision.id, current_revision_number = v_revision.revision_number
  where id = p_draft.id;

  return v_revision;
end;
$$;

create or replace function public.create_outreach_draft(p_draft jsonb)
returns table (draft_id bigint, revision_id bigint, revision_number integer, content_hash text, recipient_count integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor constant record := crm_private.current_outreach_actor();
  v_channel text;
  v_parsed record;
  v_draft public.crm_outreach_drafts;
begin
  if jsonb_typeof(p_draft) is distinct from 'object'
    or p_draft - array['channel', 'recipients', 'sender_account_id'] <> '{}'
    or jsonb_typeof(p_draft -> 'channel') <> 'string'
    or jsonb_typeof(p_draft -> 'sender_account_id') not in ('string', 'null')
  then
    raise exception using errcode = '22023', message = 'invalid outreach draft', hint = 'crm_draft_invalid';
  end if;
  v_channel := coalesce(p_draft ->> 'channel', 'email');
  v_parsed := crm_private.parse_outreach_recipients(
    v_channel, p_draft -> 'recipients', p_draft ->> 'sender_account_id'
  );

  insert into public.crm_outreach_drafts (
    channel, created_by_actor_type, created_by_actor_id, created_by_sales_id, fixture_run_id
  ) values (
    v_channel, v_actor.actor_type, v_actor.actor_id, v_actor.actor_sales_id,
    case when v_actor.actor_sales_id is not null then crm_private.current_fixture_run_id()
      else (
        select fixture_run_id from public.contacts
        where id = (v_parsed.recipients -> 0 ->> 'contact_id')::bigint
      )
    end
  )
  returning * into v_draft;

  return query
  select revision.draft_id, revision.id, revision.revision_number, revision.content_hash, revision.recipient_count
  from crm_private.append_outreach_revision(
    v_draft, v_parsed.recipients, v_parsed.content_hash, p_draft ->> 'sender_account_id'
  ) as revision;
end;
$$;

drop function public.revise_outreach_draft(bigint, bigint, jsonb);
create or replace function public.revise_outreach_draft(
  p_draft_id bigint,
  p_expected_revision_id bigint,
  p_recipients jsonb,
  p_sender_account_id text default null
)
returns table (
  draft_id bigint,
  revision_id bigint,
  revision_number integer,
  parent_revision_id bigint,
  content_hash text,
  recipient_count integer
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_is_member constant boolean := crm_private.current_request_principal() like 'user:%';
  v_parsed record;
  v_draft public.crm_outreach_drafts;
  v_current public.crm_outreach_draft_revisions;
  v_sender_account_id text;
begin
  if p_draft_id is null or p_expected_revision_id is null then
    raise exception using errcode = '22023', message = 'invalid outreach draft', hint = 'crm_draft_invalid';
  end if;

  select * into v_draft
  from public.crm_outreach_drafts as draft
  where draft.id = p_draft_id
    and (not v_is_member or draft.fixture_run_id is not distinct from crm_private.current_fixture_run_id())
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'outreach draft not found', hint = 'crm_draft_not_found';
  end if;

  if v_draft.current_revision_id is distinct from p_expected_revision_id then
    raise exception using errcode = '40001', message = 'stale draft revision', hint = 'crm_draft_stale_revision';
  end if;

  select * into v_current
  from public.crm_outreach_draft_revisions as current_revision
  where current_revision.id = v_draft.current_revision_id;
  v_sender_account_id := coalesce(p_sender_account_id, v_current.sender_account_id);

  v_parsed := crm_private.parse_outreach_recipients(v_draft.channel, p_recipients, v_sender_account_id);
  if v_parsed.content_hash = v_current.content_hash then
    raise exception using errcode = '22023', message = 'outreach draft is unchanged', hint = 'crm_draft_unchanged';
  end if;

  return query
  select
    revision.draft_id, revision.id, revision.revision_number, revision.parent_revision_id,
    revision.content_hash, revision.recipient_count
  from crm_private.append_outreach_revision(
    v_draft, v_parsed.recipients, v_parsed.content_hash, v_sender_account_id
  ) as revision;
end;
$$;

revoke all on function
  crm_private.parse_outreach_recipients(text, jsonb, text),
  crm_private.append_outreach_revision(public.crm_outreach_drafts, jsonb, text, text)
from public, anon, authenticated, service_role;
revoke all on function public.revise_outreach_draft(bigint, bigint, jsonb, text) from public, anon;
grant execute on function public.revise_outreach_draft(bigint, bigint, jsonb, text) to authenticated, service_role;

alter table public.crm_delivery_attempts add column contact_id bigint;
-- Only drafts with one recipient could be delivered, so the smallest contact ID is that recipient.
alter table public.crm_delivery_attempts disable trigger guard_delivery_attempt_update;
update public.crm_delivery_attempts as attempt
set contact_id = (
  select min(recipient.contact_id)
  from public.crm_outreach_draft_recipients as recipient
  where recipient.revision_id = attempt.revision_id
);
alter table public.crm_delivery_attempts enable trigger guard_delivery_attempt_update;
alter table public.crm_delivery_attempts
  alter column contact_id set not null,
  add constraint crm_delivery_attempts_recipient_fkey
    foreign key (revision_id, contact_id)
    references public.crm_outreach_draft_recipients (revision_id, contact_id) on delete restrict;

-- A reconciling attempt may have reached the recipient, so it stays live and blocks another one.
drop index public.crm_delivery_attempts_live_key;
create unique index crm_delivery_attempts_live_key
  on public.crm_delivery_attempts (revision_id, contact_id) where state <> 'failed';

create or replace function crm_private.guard_delivery_attempt()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_settled constant text[] := array['state', 'failure_code', 'settled_at'];
begin
  if tg_op = 'UPDATE' then
    if (
        (old.state = 'claimed' and new.state in ('sent', 'failed', 'reconciling'))
        or (old.state = 'reconciling' and new.state = 'sent')
      )
      and to_jsonb(new) - v_settled = to_jsonb(old) - v_settled
    then
      return new;
    end if;
  end if;

  raise exception using
    errcode = '42501',
    message = 'a delivery attempt can only be settled once',
    hint = 'crm_delivery_attempt_immutable';
end;
$$;

drop function public.claim_delivery_attempt(bigint, bigint, text);
create or replace function public.claim_delivery_attempt(
  p_draft_id bigint,
  p_revision_id bigint,
  p_content_hash text,
  p_contact_id bigint default null
)
returns table (attempt_id bigint, state text, is_new boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_revision public.crm_outreach_draft_revisions;
  v_contact_id bigint;
begin
  -- Waits for a revision in progress, so the approval read below sees the draft it leaves.
  perform 1 from public.crm_outreach_drafts where id = p_draft_id for share;

  select revision.* into v_revision
  from public.crm_outreach_approval_state as approval
  join public.crm_outreach_draft_revisions as revision on revision.id = approval.current_revision_id
  where approval.draft_id = p_draft_id
    and approval.current_revision_id = p_revision_id
    and approval.current_content_hash = p_content_hash
    and approval.is_approved;
  if not found then
    raise exception using
      errcode = '42501',
      message = 'only the approved current draft revision can be delivered',
      hint = 'crm_delivery_not_approved';
  end if;

  if p_contact_id is null and v_revision.recipient_count > 1 then
    raise exception using
      errcode = '22023',
      message = 'name the recipient of a draft with more than one',
      hint = 'crm_delivery_recipient_required';
  end if;
  select recipient.contact_id into v_contact_id
  from public.crm_outreach_draft_recipients as recipient
  where recipient.revision_id = v_revision.id
    and (p_contact_id is null or recipient.contact_id = p_contact_id);
  if not found then
    raise exception using
      errcode = '22023',
      message = 'the contact is not a recipient of this revision',
      hint = 'crm_delivery_recipient_not_found';
  end if;

  begin
    return query
    insert into public.crm_delivery_attempts as attempt (
      draft_id, revision_id, contact_id, content_hash, state, fixture_run_id
    )
    values (
      v_revision.draft_id, v_revision.id, v_contact_id, v_revision.content_hash, 'claimed', v_revision.fixture_run_id
    )
    returning attempt.id, attempt.state, true;
  exception when unique_violation then
    return query
    select attempt.id, attempt.state, false
    from public.crm_delivery_attempts as attempt
    where attempt.revision_id = v_revision.id and attempt.contact_id = v_contact_id and attempt.state <> 'failed';
    -- No live attempt is visible: it failed meanwhile, or this snapshot predates it.
    if not found then
      raise;
    end if;
  end;
end;
$$;

revoke all on function public.claim_delivery_attempt(bigint, bigint, text, bigint)
from public, anon, authenticated, service_role;
grant execute on function public.claim_delivery_attempt(bigint, bigint, text, bigint) to service_role;

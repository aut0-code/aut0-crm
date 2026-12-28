-- The content rules of crm_private.is_sales_summary, without its length limit and unrelated-mail
-- rule: a draft runs longer than a summary and may offer to unsubscribe. It refuses more patient labels.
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
        '(?n)^[ \t]*>',
        '(?<![a-z])On\s.{1,200}\swrote:',
        '--[ \t]*original message|forwarded message'
      ]) as forbidden(pattern)
      where translate(p_text, E'\r', E'\n') ~* forbidden.pattern
    );
$$;

create table if not exists public.crm_outreach_drafts (
  id bigint generated always as identity primary key,
  channel text not null default 'email'
    constraint crm_outreach_drafts_channel_check check (channel in ('email', 'text')),
  current_revision_id bigint,
  current_revision_number integer not null default 0
    constraint crm_outreach_drafts_current_revision_number_check check (current_revision_number >= 0),
  created_at timestamptz not null default now(),
  created_by_actor_type text not null
    constraint crm_outreach_drafts_actor_type_check check (created_by_actor_type in ('human', 'agent', 'system')),
  created_by_actor_id text not null
    constraint crm_outreach_drafts_actor_id_check check (created_by_actor_id ~ '^[A-Za-z0-9][A-Za-z0-9._:@-]{0,63}$'),
  created_by_sales_id bigint,
  fixture_run_id text references public.fixture_runs(run_id),
  constraint crm_outreach_drafts_current_revision_check
    check ((current_revision_number = 0) = (current_revision_id is null))
);

create table if not exists public.crm_outreach_draft_revisions (
  id bigint generated always as identity primary key,
  draft_id bigint not null references public.crm_outreach_drafts(id) on delete restrict,
  revision_number integer not null
    constraint crm_outreach_draft_revisions_number_check check (revision_number >= 1),
  parent_revision_id bigint,
  content_hash text not null
    constraint crm_outreach_draft_revisions_content_hash_check check (content_hash ~ '^[0-9a-f]{64}$'),
  recipient_count integer not null
    constraint crm_outreach_draft_revisions_recipient_count_check check (recipient_count between 1 and 100),
  prepared_at timestamptz not null default now(),
  actor_type text not null
    constraint crm_outreach_draft_revisions_actor_type_check check (actor_type in ('human', 'agent', 'system')),
  actor_id text not null
    constraint crm_outreach_draft_revisions_actor_id_check check (actor_id ~ '^[A-Za-z0-9][A-Za-z0-9._:@-]{0,63}$'),
  actor_sales_id bigint,
  fixture_run_id text references public.fixture_runs(run_id),
  constraint crm_outreach_draft_revisions_first_check
    check ((revision_number = 1) = (parent_revision_id is null)),
  constraint crm_outreach_draft_revisions_id_draft_key unique (id, draft_id),
  constraint crm_outreach_draft_revisions_number_key unique (draft_id, revision_number),
  constraint crm_outreach_draft_revisions_parent_key unique nulls not distinct (draft_id, parent_revision_id),
  constraint crm_outreach_draft_revisions_parent_fkey
    foreign key (parent_revision_id, draft_id)
    references public.crm_outreach_draft_revisions (id, draft_id) on delete restrict
);

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'crm_outreach_drafts_current_revision_fkey'
      and conrelid = 'public.crm_outreach_drafts'::regclass
  ) then
    alter table public.crm_outreach_drafts
      add constraint crm_outreach_drafts_current_revision_fkey
      foreign key (current_revision_id, id)
      references public.crm_outreach_draft_revisions (id, draft_id) on delete restrict;
  end if;
end;
$$;

-- Contact, company and deal IDs are history, not foreign keys: the insert trigger checks that they
-- exist in scope, and a later merge or delete of the live record must not be blocked.
create table if not exists public.crm_outreach_draft_recipients (
  id bigint generated always as identity primary key,
  revision_id bigint not null references public.crm_outreach_draft_revisions(id) on delete restrict,
  contact_id bigint not null,
  channel_scope text not null
    constraint crm_outreach_draft_recipients_channel_scope_check check (channel_scope in ('direct', 'shared')),
  company_id bigint,
  recipient_address text not null
    constraint crm_outreach_draft_recipients_address_check
    check (length(recipient_address) <= 320 and recipient_address ~ '^[^\s,;<>]+( [^\s,;<>]+)*$'),
  channel_key text not null,
  subject text
    constraint crm_outreach_draft_recipients_subject_check
    check (subject is null or (length(subject) <= 200 and subject !~ '[\r\n]' and crm_private.is_safe_outreach_text(subject))),
  body text not null
    constraint crm_outreach_draft_recipients_body_check
    check (length(body) <= 4000 and crm_private.is_safe_outreach_text(body)),
  deal_id bigint,
  fixture_run_id text references public.fixture_runs(run_id),
  constraint crm_outreach_draft_recipients_shared_company_check
    check ((channel_scope = 'shared') = (company_id is not null)),
  constraint crm_outreach_draft_recipients_contact_key unique (revision_id, contact_id)
);

create index if not exists crm_outreach_drafts_fixture_run_id_idx
  on public.crm_outreach_drafts (fixture_run_id) where fixture_run_id is not null;
create index if not exists crm_outreach_draft_revisions_fixture_run_id_idx
  on public.crm_outreach_draft_revisions (fixture_run_id) where fixture_run_id is not null;
create index if not exists crm_outreach_draft_recipients_contact_id_idx
  on public.crm_outreach_draft_recipients (contact_id);
create index if not exists crm_outreach_draft_recipients_fixture_run_id_idx
  on public.crm_outreach_draft_recipients (fixture_run_id) where fixture_run_id is not null;

create or replace function crm_private.reject_outreach_draft_mutation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  raise exception using errcode = '42501', message = 'outreach draft revisions are immutable';
end;
$$;

create or replace function crm_private.guard_outreach_draft_head()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_head constant text[] := array['current_revision_id', 'current_revision_number'];
begin
  if tg_op = 'UPDATE'
    and to_jsonb(new) - v_head = to_jsonb(old) - v_head
    and new.current_revision_number = old.current_revision_number + 1
    and exists (
      select 1
      from public.crm_outreach_draft_revisions as revision
      where revision.id = new.current_revision_id
        and revision.draft_id = old.id
        and revision.revision_number = new.current_revision_number
        and revision.parent_revision_id is not distinct from old.current_revision_id
        and revision.recipient_count = (
          select count(*) from public.crm_outreach_draft_recipients where revision_id = revision.id
        )
    )
  then
    return new;
  end if;

  raise exception using errcode = '42501', message = 'an outreach draft can only advance to its next complete revision';
end;
$$;

create or replace function crm_private.enforce_outreach_revision_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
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
  return new;
end;
$$;

create or replace function crm_private.enforce_outreach_recipient_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_channel text;
begin
  select draft.channel into v_channel
  from public.crm_outreach_draft_revisions as revision
  join public.crm_outreach_drafts as draft on draft.id = revision.draft_id
  where revision.id = new.revision_id
    and revision.fixture_run_id is not distinct from new.fixture_run_id
    and revision.revision_number > draft.current_revision_number
    and revision.recipient_count > (
      select count(*) from public.crm_outreach_draft_recipients where revision_id = revision.id
    );
  if not found then
    raise exception using errcode = '42501', message = 'outreach recipients can only join an unsealed revision';
  end if;

  perform crm_private.assert_fixture_scope('public.contacts', array[new.contact_id], new.fixture_run_id);
  perform crm_private.assert_fixture_scope('public.companies', array[new.company_id], new.fixture_run_id);
  perform crm_private.assert_fixture_scope('public.deals', array[new.deal_id], new.fixture_run_id);

  new.channel_key := crm_private.channel_key(
    case v_channel when 'email' then 'email' else 'phone' end, new.recipient_address
  );
  if new.channel_key is null
    or (v_channel = 'email') <> (new.subject is not null)
    or (v_channel = 'text' and (length(new.body) > 1000 or new.recipient_address !~ '^[0-9+(). -]+$'))
  then
    raise exception using errcode = '22023', message = 'invalid outreach draft', hint = 'crm_draft_invalid';
  end if;
  return new;
end;
$$;

create or replace trigger reject_outreach_revision_mutation
  before update or delete on public.crm_outreach_draft_revisions
  for each row execute function crm_private.reject_outreach_draft_mutation();

create or replace trigger reject_outreach_recipient_mutation
  before update or delete on public.crm_outreach_draft_recipients
  for each row execute function crm_private.reject_outreach_draft_mutation();

create or replace trigger guard_outreach_draft_head
  before update or delete on public.crm_outreach_drafts
  for each row execute function crm_private.guard_outreach_draft_head();

create or replace trigger enforce_outreach_revision_insert
  before insert on public.crm_outreach_draft_revisions
  for each row execute function crm_private.enforce_outreach_revision_insert();

create or replace trigger enforce_outreach_recipient_insert
  before insert on public.crm_outreach_draft_recipients
  for each row execute function crm_private.enforce_outreach_recipient_insert();

create or replace function crm_private.parse_outreach_recipients(
  p_channel text,
  p_recipients jsonb,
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
  if v_is_valid is not true then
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

  content_hash := encode(extensions.digest(convert_to(
    jsonb_build_object('channel', p_channel, 'recipients', recipients)::text, 'UTF8'
  ), 'sha256'), 'hex');
end;
$$;

create or replace function crm_private.current_outreach_actor(
  out actor_type text,
  out actor_id text,
  out actor_sales_id bigint
)
language plpgsql
stable
set search_path = ''
as $$
declare
  v_principal constant text := crm_private.current_request_principal();
begin
  actor_id := substr(v_principal, strpos(v_principal, ':') + 1);
  if v_principal like 'user:%' then
    actor_type := case when auth.jwt() -> 'app_metadata' ->> 'actor_type' = 'agent' then 'agent' else 'human' end;
    actor_sales_id := (select id from public.sales where user_id = auth.uid());
    return;
  end if;

  actor_type := coalesce(nullif(current_setting('crm.audit_actor_type', true), ''), 'system');
  if actor_type not in ('agent', 'system') then
    raise exception using errcode = '22023', message = 'invalid crm.audit_actor_type';
  end if;
end;
$$;

-- The caller must hold the lock on the draft row.
create or replace function crm_private.append_outreach_revision(
  p_draft public.crm_outreach_drafts,
  p_recipients jsonb,
  p_content_hash text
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
    actor_type, actor_id, actor_sales_id, fixture_run_id
  ) values (
    p_draft.id, p_draft.current_revision_number + 1, p_draft.current_revision_id, p_content_hash,
    jsonb_array_length(p_recipients), v_actor.actor_type, v_actor.actor_id, v_actor.actor_sales_id, p_draft.fixture_run_id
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

-- SECURITY DEFINER: API roles have no write grant, so the actor and fixture run cannot be forged.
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
    or p_draft - array['channel', 'recipients'] <> '{}'
    or jsonb_typeof(p_draft -> 'channel') <> 'string'
  then
    raise exception using errcode = '22023', message = 'invalid outreach draft', hint = 'crm_draft_invalid';
  end if;
  v_channel := coalesce(p_draft ->> 'channel', 'email');
  v_parsed := crm_private.parse_outreach_recipients(v_channel, p_draft -> 'recipients');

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
  from crm_private.append_outreach_revision(v_draft, v_parsed.recipients, v_parsed.content_hash) as revision;
end;
$$;

create or replace function public.revise_outreach_draft(
  p_draft_id bigint,
  p_expected_revision_id bigint,
  p_recipients jsonb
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

  v_parsed := crm_private.parse_outreach_recipients(v_draft.channel, p_recipients);
  if v_parsed.content_hash = (
    select current_revision.content_hash
    from public.crm_outreach_draft_revisions as current_revision
    where current_revision.id = v_draft.current_revision_id
  ) then
    raise exception using errcode = '22023', message = 'outreach draft is unchanged', hint = 'crm_draft_unchanged';
  end if;

  return query
  select
    revision.draft_id, revision.id, revision.revision_number, revision.parent_revision_id,
    revision.content_hash, revision.recipient_count
  from crm_private.append_outreach_revision(v_draft, v_parsed.recipients, v_parsed.content_hash) as revision;
end;
$$;

alter table public.crm_outreach_drafts enable row level security;
alter table public.crm_outreach_draft_revisions enable row level security;
alter table public.crm_outreach_draft_recipients enable row level security;

drop policy if exists "CRM members read outreach drafts" on public.crm_outreach_drafts;
create policy "CRM members read outreach drafts" on public.crm_outreach_drafts
  for select to authenticated
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

drop policy if exists "CRM members read outreach draft revisions" on public.crm_outreach_draft_revisions;
create policy "CRM members read outreach draft revisions" on public.crm_outreach_draft_revisions
  for select to authenticated
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

drop policy if exists "CRM members read outreach draft recipients" on public.crm_outreach_draft_recipients;
create policy "CRM members read outreach draft recipients" on public.crm_outreach_draft_recipients
  for select to authenticated
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

revoke all on table
  public.crm_outreach_drafts,
  public.crm_outreach_draft_revisions,
  public.crm_outreach_draft_recipients
from public, anon, authenticated, service_role;
revoke all on sequence
  public.crm_outreach_drafts_id_seq,
  public.crm_outreach_draft_revisions_id_seq,
  public.crm_outreach_draft_recipients_id_seq
from public, anon, authenticated, service_role;
grant select on table
  public.crm_outreach_drafts,
  public.crm_outreach_draft_revisions,
  public.crm_outreach_draft_recipients
to authenticated, service_role;

revoke all on function
  crm_private.is_safe_outreach_text(text),
  crm_private.reject_outreach_draft_mutation(),
  crm_private.guard_outreach_draft_head(),
  crm_private.enforce_outreach_revision_insert(),
  crm_private.enforce_outreach_recipient_insert(),
  crm_private.parse_outreach_recipients(text, jsonb),
  crm_private.current_outreach_actor(),
  crm_private.append_outreach_revision(public.crm_outreach_drafts, jsonb, text)
from public, anon, authenticated, service_role;

revoke all on function
  public.create_outreach_draft(jsonb),
  public.revise_outreach_draft(bigint, bigint, jsonb)
from public, anon;
grant execute on function
  public.create_outreach_draft(jsonb),
  public.revise_outreach_draft(bigint, bigint, jsonb)
to authenticated, service_role;

-- Mirrors the content rules in supabase/functions/_shared/salesPrivacy.ts for callers that skip them.
-- That file stays the full contract: it also covers rare mail headers and invisible characters.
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
        '(?n)^[ \t]*>',
        '(?<![a-z])On\s.{1,200}\swrote:',
        '--[ \t]*original message|forwarded message',
        'unsubscribe|out of office|automatic reply|auto-?reply|mailer-daemon|delivery status notification'
      ]) as forbidden(pattern)
      where p_summary ~* forbidden.pattern
    );
$$;

create table if not exists public.crm_activity_events (
  id bigint generated always as identity primary key,
  source text not null
    constraint crm_activity_events_source_check
    check (source ~ '^[a-z][a-z0-9_]{0,62}$'),
  source_event_id text not null
    constraint crm_activity_events_source_event_id_check
    check (source_event_id ~ '^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,254}$'),
  channel text not null
    constraint crm_activity_events_channel_check
    check (channel in ('call', 'text', 'note', 'email', 'meeting')),
  direction text not null
    constraint crm_activity_events_direction_check
    check (direction in ('inbound', 'outbound')),
  occurred_at timestamptz not null,
  recorded_at timestamptz not null default now(),
  summary text not null
    constraint crm_activity_events_summary_check
    check (crm_private.is_sales_summary(summary)),
  source_url text
    constraint crm_activity_events_source_url_check
    check (
      length(source_url) <= 2048
      and source_url ~ '^https://(mail|calendar)\.google\.com/[!-~]*$'
      and source_url !~* '[?&#](token|sig|signature|key|access_token|x-amz-[^=]*)='
      and source_url !~* '/(ical|embed)([/?#]|$)'
    ),
  contact_id bigint references public.contacts(id) on update cascade on delete cascade,
  company_id bigint references public.companies(id) on update cascade on delete cascade,
  deal_id bigint references public.deals(id) on update cascade on delete set null,
  actor_type text not null
    constraint crm_activity_events_actor_type_check
    check (actor_type in ('human', 'agent', 'system')),
  actor_id text not null,
  actor_sales_id bigint,
  fixture_run_id text references public.fixture_runs(run_id),
  constraint crm_activity_events_subject_check check (num_nonnulls(contact_id, company_id) > 0),
  constraint crm_activity_events_occurred_at_check check (occurred_at <= recorded_at + interval '24 hours'),
  constraint crm_activity_events_source_event_key
    unique nulls not distinct (fixture_run_id, source, source_event_id)
);

create index if not exists crm_activity_events_contact_timeline_idx
  on public.crm_activity_events (contact_id, occurred_at, id);
create index if not exists crm_activity_events_company_timeline_idx
  on public.crm_activity_events (company_id, occurred_at, id);
create index if not exists crm_activity_events_deal_timeline_idx
  on public.crm_activity_events (deal_id, occurred_at, id);

create or replace function crm_private.enforce_activity_scope()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform crm_private.assert_fixture_scope('public.contacts', array[new.contact_id], new.fixture_run_id);
  perform crm_private.assert_fixture_scope('public.companies', array[new.company_id], new.fixture_run_id);
  perform crm_private.assert_fixture_scope('public.deals', array[new.deal_id], new.fixture_run_id);
  return new;
end;
$$;

create or replace trigger zz_enforce_activity_scope
  before insert or update on public.crm_activity_events
  for each row execute function crm_private.enforce_activity_scope();

-- SECURITY DEFINER: API roles have no insert grant, so the actor and fixture run cannot be forged.
create or replace function public.log_crm_activity(p_event jsonb)
returns table (event_id bigint, replayed boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_principal constant text := crm_private.current_request_principal();
  v_is_member constant boolean := v_principal like 'user:%';
  v_required constant text[] := array['source', 'source_event_id', 'channel', 'direction', 'occurred_at', 'summary'];
  v_links constant text[] := array['contact_id', 'company_id', 'deal_id'];
  v_event public.crm_activity_events;
  v_stored public.crm_activity_events;
begin
  if jsonb_typeof(p_event) is distinct from 'object'
    or not p_event ?& v_required
    or p_event ->> 'occurred_at' !~ '^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$'
    or exists (
      select 1
      from jsonb_each(case when jsonb_typeof(p_event) = 'object' then p_event else '{}' end) as field
      where not case
        when field.key = any (v_required) then jsonb_typeof(field.value) = 'string'
        when field.key = any (v_links) then jsonb_typeof(field.value) in ('number', 'null')
        when field.key = 'source_url' then jsonb_typeof(field.value) in ('string', 'null')
        else false
      end
    )
  then
    raise exception using errcode = '22023', message = 'invalid activity event', hint = 'crm_activity_invalid';
  end if;

  -- Constraint and cast failures are raised again with a fixed message, because PostgreSQL's own
  -- detail echoes the refused content.
  begin
    v_event := jsonb_populate_record(null::public.crm_activity_events, p_event);

    if v_is_member then
      v_event.actor_type := case
        when auth.jwt() -> 'app_metadata' ->> 'actor_type' = 'agent' then 'agent' else 'human'
      end;
      v_event.actor_sales_id := (select id from public.sales where user_id = auth.uid());
      v_event.fixture_run_id := crm_private.current_fixture_run_id();
    else
      v_event.actor_type := coalesce(nullif(current_setting('crm.audit_actor_type', true), ''), 'system');
      if v_event.actor_type not in ('agent', 'system') then
        raise exception using errcode = '22023', message = 'invalid crm.audit_actor_type';
      end if;
      v_event.fixture_run_id := coalesce(
        (select fixture_run_id from public.contacts where id = v_event.contact_id),
        (select fixture_run_id from public.companies where id = v_event.company_id)
      );
    end if;

    insert into public.crm_activity_events (
      source, source_event_id, channel, direction, occurred_at, summary, source_url,
      contact_id, company_id, deal_id, actor_type, actor_id, actor_sales_id, fixture_run_id
    ) values (
      v_event.source, v_event.source_event_id, v_event.channel, v_event.direction, v_event.occurred_at,
      btrim(v_event.summary, E' \t\r\n'), v_event.source_url,
      v_event.contact_id, v_event.company_id, v_event.deal_id,
      v_event.actor_type, substr(v_principal, strpos(v_principal, ':') + 1), v_event.actor_sales_id, v_event.fixture_run_id
    )
    on conflict do nothing
    returning * into v_stored;
  exception when check_violation or not_null_violation or data_exception then
    raise exception using errcode = '22023', message = 'invalid activity event', hint = 'crm_activity_invalid';
  end;

  if v_stored.id is not null then
    return query select v_stored.id, false;
    return;
  end if;

  select * into strict v_stored
  from public.crm_activity_events as stored
  where stored.source = v_event.source
    and stored.source_event_id = v_event.source_event_id
    and stored.fixture_run_id is not distinct from v_event.fixture_run_id;

  -- The summary and links are not compared: a retry can be reworded, and a merge moves the contact.
  if (v_stored.channel, v_stored.direction, v_stored.occurred_at)
    is distinct from (v_event.channel, v_event.direction, v_event.occurred_at)
  then
    raise exception using
      errcode = '23505',
      message = 'activity conflict: source event was logged with another channel, direction or time',
      hint = 'crm_activity_conflict';
  end if;

  return query select v_stored.id, true;
end;
$$;

-- Gives the winner of a merge the practice links, channels, activity and research edits of the loser.
-- Both merge paths call it before they update the winner and delete the loser.
create or replace function crm_private.copy_contact_reach(p_loser_id bigint, p_winner_id bigint)
returns void
language plpgsql
set search_path = ''
as $$
begin
  insert into public.contact_company_memberships (contact_id, company_id, role)
  select p_winner_id, company_id, role
  from public.contact_company_memberships
  where contact_id = p_loser_id
  on conflict (contact_id, company_id) do nothing;

  -- The winner's record keeps its own company, so the loser's becomes a membership.
  insert into public.contact_company_memberships (contact_id, company_id, role)
  select winner.id, loser.company_id, case when loser.title ~ '[^[:space:]]' then loser.title else 'contact' end
  from public.contacts loser
  join public.contacts winner on winner.company_id <> loser.company_id
  where loser.id = p_loser_id and winner.id = p_winner_id
  on conflict (contact_id, company_id) do nothing;

  insert into public.contact_channels (contact_id, kind, value, created_at)
  select p_winner_id, kind, value, created_at
  from public.contact_channels
  where contact_id = p_loser_id and retired_at is null
  on conflict do nothing;

  -- A retired entry overrides the record, so a listed value that either contact can
  -- still use needs a current entry before the retired ones meet on the winner.
  insert into public.contact_channels (contact_id, kind, value)
  select p_winner_id, entry.kind, entry.value
  from public.contact_channel_entries entry
  where entry.contact_id in (p_loser_id, p_winner_id)
    and entry.retired_at is null
    and exists (
      select 1
      from public.contact_channels retired
      where retired.contact_id in (p_loser_id, p_winner_id)
        and retired.kind = entry.kind
        and crm_private.channel_key(retired.kind, retired.value) = entry.channel_key
        and retired.retired_at is not null
        and not retired.removed_from_record
    )
  on conflict do nothing;

  insert into public.contact_channels (contact_id, kind, value, created_at, retired_at, removed_from_record)
  select p_winner_id, kind, value, created_at, retired_at, removed_from_record
  from public.contact_channels
  where contact_id = p_loser_id and retired_at is not null;

  update public.crm_activity_events set contact_id = p_winner_id where contact_id = p_loser_id;

  -- Guarded because service_role cannot write edits but can merge contacts that have none.
  if exists (select 1 from public.contact_research_edits where contact_id = p_loser_id) then
    insert into public.contact_research_edits as winner (contact_id, sales_profile, in_working_cohort, relationship_flags)
    select p_winner_id, sales_profile, in_working_cohort, relationship_flags
    from public.contact_research_edits
    where contact_id = p_loser_id
    on conflict (contact_id) do update set
      sales_profile = coalesce(winner.sales_profile, excluded.sales_profile),
      in_working_cohort = coalesce(winner.in_working_cohort, excluded.in_working_cohort),
      relationship_flags = excluded.relationship_flags || winner.relationship_flags;
  end if;
end;
$$;

alter table public.crm_activity_events enable row level security;

revoke all on table public.crm_activity_events from public, anon, authenticated, service_role;
revoke all on sequence public.crm_activity_events_id_seq from public, anon, authenticated, service_role;
grant select, update (contact_id) on table public.crm_activity_events to authenticated, service_role;

drop policy if exists "CRM members read activity events" on public.crm_activity_events;
create policy "CRM members read activity events" on public.crm_activity_events
  for select to authenticated
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()));

drop policy if exists "CRM members reassign activity events" on public.crm_activity_events;
create policy "CRM members reassign activity events" on public.crm_activity_events
  for update to authenticated
  using ((select crm_private.is_crm_member()) and fixture_run_id is not distinct from (select crm_private.current_fixture_run_id()))
  with check (exists (select 1 from public.contacts c where c.id = crm_activity_events.contact_id));

revoke all on function crm_private.is_sales_summary(text) from public, anon, authenticated, service_role;
grant execute on function crm_private.is_sales_summary(text) to authenticated, service_role;

revoke all on function crm_private.enforce_activity_scope() from public, anon, authenticated, service_role;

revoke all on function public.log_crm_activity(jsonb) from public, anon;
grant execute on function public.log_crm_activity(jsonb) to authenticated, service_role;

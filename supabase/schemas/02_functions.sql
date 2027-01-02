--
-- Functions
-- This file declares the functions of the public and crm_private schemas.
--

create schema if not exists crm_private;

-- SECURITY DEFINER avoids RLS recursion when public.sales SELECT evaluates membership.
CREATE OR REPLACE FUNCTION "crm_private"."is_crm_member"() RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  select exists (
    select 1
    from public.sales
    where user_id = (select auth.uid())
      and disabled = false
  );
$$;

-- Supabase Auth writes the Google identity on every Google sign-in, and a refusal here undoes the whole
-- sign-in. The email domain alone is not enough: only `hd` proves that Google Workspace manages the account.
create or replace function crm_private.enforce_google_identity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1
    from public.sales as member
    join auth.users as account on account.id = member.user_id
    where member.user_id = new.user_id
      and not member.disabled
      and account.deleted_at is null
      and (account.banned_until is null or account.banned_until <= now())
      and 'agent' is distinct from account.raw_app_meta_data ->> 'crm_role'
      and 'agent' is distinct from account.raw_app_meta_data ->> 'actor_type'
      and lower(account.email) like '_%@aut0.io'
      and lower(new.identity_data ->> 'email') = lower(account.email)
      and new.identity_data -> 'email_verified' = 'true'
      and new.identity_data -> 'custom_claims' ->> 'hd' = 'aut0.io'
  ) then
    raise exception 'Google sign-in is limited to invited aut0.io accounts';
  end if;
  return new;
end;
$$;

create or replace function crm_private.enforce_account_link_scope()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  same_scope boolean;
begin
  if tg_table_name = 'contact_company_memberships' then
    select exists (
      select 1
      from public.contacts contact
      join public.companies company on company.fixture_run_id is not distinct from contact.fixture_run_id
      where contact.id = new.contact_id and company.id = new.company_id
    ) into same_scope;
  else
    select exists (
      select 1
      from public.companies rcm
      join public.companies practice on practice.fixture_run_id is not distinct from rcm.fixture_run_id
      where rcm.id = new.rcm_company_id and practice.id = new.practice_company_id
    ) into same_scope;
  end if;

  if not same_scope then
    raise exception 'Cross-scope account link in %', tg_table_name using errcode = '42501';
  end if;

  return null;
end;
$$;

-- The history of the row the calling audit trigger fired for, or null when it has none yet.
create or replace function crm_private.current_audit_history(p_entity_type text, p_entity_id bigint, p_operation text)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_pending crm_private.pending_audit_histories;
  v_history_id uuid;
begin
  select * into v_pending
  from crm_private.pending_audit_histories
  where transaction_id = pg_current_xact_id()
    and entity_type = p_entity_type
    and entity_id = p_entity_id;

  -- A delete still queued when a new row takes the id belongs to the earlier row.
  if v_pending.history_id is not null and p_operation <> 'DELETE' then
    return v_pending.history_id;
  end if;

  select case when operation <> 'delete' then history_id end
  into v_history_id
  from public.crm_audit_events
  where entity_type = p_entity_type
    and entity_id = p_entity_id
    and history_id is distinct from v_pending.history_id
  order by id desc
  limit 1;

  return v_history_id;
end;
$$;

-- SECURITY DEFINER: API roles have no access to the pending histories.
create or replace function crm_private.reserve_audit_history()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_history_id uuid;
  v_is_taken boolean;
begin
  if tg_op = 'UPDATE' then
    -- A row and its reservation are always written together, so their xmin match. When they differ, the
    -- insert that reserved this id was skipped and the id belongs to a concurrent transaction's row.
    delete from crm_private.pending_audit_histories
    where transaction_id = pg_current_xact_id()
      and entity_type = tg_table_name
      and entity_id = old.id
      and xmin <> old.xmin;

    -- Keeps the xmin equal when this update runs in another subtransaction.
    update crm_private.pending_audit_histories
    set history_id = history_id
    where transaction_id = pg_current_xact_id()
      and entity_type = tg_table_name
      and entity_id = old.id;

    if new.id = old.id then
      return new;
    end if;
    v_history_id := crm_private.current_audit_history(tg_table_name, old.id, tg_op);
  else
    -- ON CONFLICT can keep the row that holds this id. The lock waits for one that is giving it up.
    execute format('select true from %I.%I where id = $1 for key share', tg_table_schema, tg_table_name)
    into v_is_taken
    using new.id;
    if v_is_taken then
      return new;
    end if;
  end if;

  insert into crm_private.pending_audit_histories (entity_type, entity_id, history_id)
  values (tg_table_name, new.id, coalesce(v_history_id, gen_random_uuid()))
  on conflict (transaction_id, entity_id, entity_type) do update
  set history_id = excluded.history_id;

  return new;
end;
$$;

-- SECURITY DEFINER: API roles have no write grant on the log.
-- Rejected crm.audit_* settings raise fixed messages, because a CHECK violation
-- would echo the value in its "Failing row contains" detail.
create or replace function crm_private.record_crm_audit_event()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_operation text := lower(tg_op);
  v_row jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  v_reason text := coalesce(
    nullif(current_setting('crm.audit_reason', true), ''),
    'record_' || case tg_op
      when 'INSERT' then 'created'
      when 'UPDATE' then 'updated'
      else 'deleted'
    end
  );
  v_correlation text := nullif(current_setting('crm.audit_correlation_id', true), '');
  v_user_id uuid := case when current_setting('role') = 'authenticated' then auth.uid() end;
  v_sales_id bigint;
  v_actor_type text;
  v_actor_id text;
  v_changed_fields text[] := '{}';
  v_history_id uuid;
begin
  if not crm_private.is_valid_audit_reason(v_reason) then
    raise exception using errcode = '22023', message = 'invalid crm.audit_reason';
  end if;

  if v_correlation is null then
    v_correlation := gen_random_uuid()::text;
    perform set_config('crm.audit_correlation_id', v_correlation, true);
  elsif v_correlation !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
    raise exception using errcode = '22023', message = 'invalid crm.audit_correlation_id';
  end if;

  if v_user_id is not null then
    -- A signed-in caller must not be able to attribute a write to someone else.
    v_actor_type := case
      when auth.jwt() -> 'app_metadata' ->> 'actor_type' = 'agent' then 'agent'
      else 'human'
    end;
    v_actor_id := v_user_id::text;
    select id into v_sales_id from public.sales where user_id = v_user_id;
  else
    v_actor_type := coalesce(nullif(current_setting('crm.audit_actor_type', true), ''), 'system');
    v_actor_id := coalesce(nullif(current_setting('crm.audit_actor_id', true), ''), 'system');
    if v_actor_type not in ('agent', 'system') then
      raise exception using errcode = '22023', message = 'invalid crm.audit_actor_type';
    end if;
    if v_actor_id !~ '^[A-Za-z0-9][A-Za-z0-9._:@-]{0,63}$' then
      raise exception using errcode = '22023', message = 'invalid crm.audit_actor_id';
    end if;
  end if;

  if tg_op = 'UPDATE' then
    select coalesce(array_agg(field.key order by field.key collate "C"), '{}')
    into v_changed_fields
    from jsonb_each(v_row - 'fts') as field
    where field.value is distinct from to_jsonb(old) -> field.key;
  end if;

  if tg_op = 'INSERT' or 'id' = any(v_changed_fields) then
    delete from crm_private.pending_audit_histories
    where transaction_id = pg_current_xact_id()
      and entity_type = tg_table_name
      and entity_id = new.id
    returning history_id into v_history_id;
  else
    v_history_id := crm_private.current_audit_history(tg_table_name, old.id, tg_op);
  end if;

  if 'fixture_run_id' = any(v_changed_fields) then
    update public.crm_audit_events
    set fixture_run_id = v_row ->> 'fixture_run_id'
    where history_id = v_history_id;
  end if;

  insert into public.crm_audit_events (
    actor_type, actor_user_id, actor_sales_id, actor_id,
    operation, entity_type, entity_id, reason, correlation_id, changed_fields, fixture_run_id, history_id
  ) values (
    v_actor_type, v_user_id, v_sales_id, v_actor_id,
    v_operation, tg_table_name, (v_row ->> 'id')::bigint, v_reason,
    v_correlation::uuid, v_changed_fields, v_row ->> 'fixture_run_id',
    coalesce(v_history_id, gen_random_uuid())
  );

  return null;
end;
$$;

-- Usable emails and numbers listed on a contact or company row.
create or replace function crm_private.record_channels(record jsonb)
returns table (kind text, value text, channel_key text)
language sql
immutable
set search_path = ''
as $$
  select field.kind, field.value, crm_private.channel_key(field.kind, field.value)
  from (
    select 'email' as kind, email #>> '{}' as value
    from jsonb_path_query(record, '$.email_jsonb[*]."email"') as email
    union all
    select 'phone', number #>> '{}'
    from jsonb_path_query(record, '$.phone_jsonb[*]."number"') as number
    union all
    select 'phone', record ->> 'phone_number'
  ) as field
  where crm_private.channel_key(field.kind, field.value) is not null;
$$;

-- SECURITY DEFINER: members may set only retired_at on contact_channels.
create or replace function crm_private.retire_removed_channels()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  owner_contact_id bigint := case tg_table_name when 'contacts' then new.id end;
  owner_company_id bigint := case tg_table_name when 'companies' then new.id end;
  removed record;
begin
  for removed in
    select listed.kind, listed.channel_key, min(listed.value) as value
    from crm_private.record_channels(to_jsonb(old)) as listed
    where not exists (
      select 1
      from crm_private.record_channels(to_jsonb(new)) as kept
      where kept.kind = listed.kind and kept.channel_key = listed.channel_key
    )
    group by listed.kind, listed.channel_key
  loop
    update public.contact_channels saved
    set retired_at = coalesce(saved.retired_at, now()), removed_from_record = true
    where (saved.contact_id = owner_contact_id or saved.company_id = owner_company_id)
      and saved.kind = removed.kind
      and crm_private.channel_key(saved.kind, saved.value) = removed.channel_key
      and not saved.removed_from_record;

    if not found then
      insert into public.contact_channels (contact_id, company_id, kind, value, retired_at, removed_from_record)
      values (owner_contact_id, owner_company_id, removed.kind, removed.value, now(), true);
    end if;
  end loop;

  return null;
end;
$$;

-- Records the merge, and gives the winner the practice links, channels, activity, research edits, solo customer, campaign places, meeting guest rows and file links of the loser.
-- Both merge paths call it before they update the winner and delete the loser.
create or replace function crm_private.copy_contact_reach(p_loser_id bigint, p_winner_id bigint)
returns void
language plpgsql
set search_path = ''
as $$
begin
  insert into crm_private.contact_merges (loser_id, winner_id) values (p_loser_id, p_winner_id);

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

  -- Where the winner is already a participant, deleting the loser removes the loser's row.
  update public.crm_activity_participants as moved
  set contact_id = p_winner_id
  where moved.contact_id = p_loser_id
    and not exists (
      select 1
      from public.crm_activity_participants kept
      where kept.event_id = moved.event_id and kept.contact_id = p_winner_id
    );

  update crm_private.gmail_held_participants as moved
  set contact_id = p_winner_id
  where moved.contact_id = p_loser_id
    and not exists (
      select 1
      from crm_private.gmail_held_participants kept
      where kept.fixture_run_id is not distinct from moved.fixture_run_id
        and kept.source_event_id = moved.source_event_id
        and kept.contact_id = p_winner_id
    );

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

  perform crm_private.move_solo_customer(p_loser_id, p_winner_id);
  perform crm_private.move_campaign_people(p_loser_id, p_winner_id);
  perform crm_private.move_meeting_guests(p_loser_id, p_winner_id);
  perform crm_private.move_crm_files(p_loser_id, p_winner_id);
end;
$$;

-- SECURITY DEFINER: a restriction outside the caller's fixture scope still denies the channel.
create or replace function crm_private.is_restricted_channel(kind text, channel_key text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_kind text := kind;
  v_key text := crm_private.channel_key(kind, channel_key);
begin
  if (current_setting('role', true) = 'authenticated' or session_user = 'authenticated')
    and not crm_private.is_crm_member() then
    raise exception 'CRM membership required' using errcode = '42501';
  end if;

  return exists (
    select 1
    from public.contact_channel_entries entry
    where entry.kind = v_kind
      and entry.channel_key = v_key
      and (
        entry.contact_id = any (array(select contact_id from public.contact_restrictions))
        or entry.company_id = any (array(
          select link.company_id
          from public.contact_restrictions restriction
          join (
            select id as contact_id, company_id from public.contacts
            union all
            select contact_id, company_id from public.contact_company_memberships
          ) as link on link.contact_id = restriction.contact_id
          union all
          select denied_company_id from public.crm_import_batch_rows where denied_channels is not null
        ))
      )
  ) or exists (
    select 1
    from public.crm_import_batch_rows
    where denied_channels is not null
      and v_kind || ':' || v_key = any (denied_channels)
  );
end;
$$;

CREATE OR REPLACE FUNCTION "crm_private"."assert_fixture_scope"("parent_table" "regclass", "parent_ids" bigint[], "run_id" "text") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
declare
  expected_ids bigint[] := array(select distinct id from unnest(parent_ids) as id where id is not null);
  found_count bigint;
  in_scope_count bigint;
begin
  if cardinality(expected_ids) = 0 then
    return;
  end if;

  -- Foreign keys are checked after this trigger. The key share lock keeps each parent
  -- from being deleted and recreated in another scope before then.
  execute format(
    'select count(*), count(*) filter (where fixture_run_id is not distinct from $2)
     from (select fixture_run_id from %s where id = any($1) for key share) as parents',
    parent_table
  ) into found_count, in_scope_count using expected_ids, run_id;

  if in_scope_count < found_count then
    raise exception 'Cross-scope reference to %', parent_table using errcode = '42501';
  end if;

  if found_count < cardinality(expected_ids) then
    raise exception 'Missing parent reference to %', parent_table using errcode = '23503';
  end if;
end;
$_$;

CREATE OR REPLACE FUNCTION "crm_private"."current_fixture_run_id"() RETURNS "text"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  select fixture_run_id
  from public.sales
  where user_id = (select auth.uid()) and not disabled;
$$;

CREATE OR REPLACE FUNCTION "crm_private"."enforce_assigned_fixture_parents"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  if tg_table_name = 'contacts' then
    perform crm_private.assert_fixture_scope('public.tags', new.tags, new.fixture_run_id);
  elsif tg_table_name = 'deals' then
    perform crm_private.assert_fixture_scope('public.contacts', new.contact_ids, new.fixture_run_id);
  elsif tg_table_name = 'tasks' then
    perform crm_private.assert_fixture_scope('public.sales', array[new.sales_id], new.fixture_run_id);
  end if;

  return new;
end;
$$;

CREATE OR REPLACE FUNCTION "crm_private"."enforce_fixture_scope"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  if tg_op = 'UPDATE' and old.fixture_run_id is distinct from new.fixture_run_id then
    raise exception 'Cannot change fixture_run_id' using errcode = '42501';
  end if;

  -- OLD is null on insert, so every id counts as added.
  if tg_table_name <> 'tags' then
    perform crm_private.assert_fixture_scope(
      'public.sales', array(select new.sales_id except select old.sales_id), new.fixture_run_id);
  end if;

  if tg_table_name in ('contacts', 'deals') then
    perform crm_private.assert_fixture_scope(
      'public.companies', array(select new.company_id except select old.company_id), new.fixture_run_id);
  end if;

  if tg_table_name = 'contacts' then
    perform crm_private.assert_fixture_scope(
      'public.tags', array(select unnest(new.tags) except select unnest(old.tags)), new.fixture_run_id);
  elsif tg_table_name = 'deals' then
    perform crm_private.assert_fixture_scope(
      'public.contacts', array(select unnest(new.contact_ids) except select unnest(old.contact_ids)), new.fixture_run_id);
  elsif tg_table_name in ('contact_notes', 'tasks') then
    perform crm_private.assert_fixture_scope(
      'public.contacts', array(select new.contact_id except select old.contact_id), new.fixture_run_id);
  end if;

  if tg_table_name in ('deal_notes', 'tasks') then
    perform crm_private.assert_fixture_scope(
      'public.deals', array(select new.deal_id except select old.deal_id), new.fixture_run_id);
  end if;

  return new;
end;
$$;

-- Research goes only with its contact: that cascade runs after the contact row is gone.
CREATE OR REPLACE FUNCTION "crm_private"."protect_researched_source"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  if exists (select 1 from public.contact_research_snapshots where contact_source_id = old.id)
    and exists (select 1 from public.contacts where id = old.contact_id) then
    raise exception 'Cannot delete a source that has research' using errcode = '42501';
  end if;
  return old;
end;
$$;

CREATE OR REPLACE FUNCTION "crm_private"."set_contact_source_scope"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  new.fixture_run_id := (select fixture_run_id from public.contacts where id = new.contact_id);
  if tg_op = 'UPDATE' and old.fixture_run_id is distinct from new.fixture_run_id then
    raise exception 'Cannot change fixture_run_id' using errcode = '42501';
  end if;
  return new;
end;
$$;

CREATE OR REPLACE FUNCTION "public"."cleanup_note_attachments"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
    DECLARE
      payload jsonb;
      function_url text;
      function_secret text;
    BEGIN
      IF TG_OP = 'DELETE' AND coalesce(cardinality(OLD.attachments), 0) = 0 THEN
        RETURN OLD;
      END IF;

      function_url := public.get_note_attachments_function_url();

      IF function_url IS NULL THEN
        RAISE WARNING 'Cannot resolve delete_note_attachments function URL, note attachments were not deleted';

        IF TG_OP = 'DELETE' THEN
          RETURN OLD;
        END IF;

        RETURN NEW;
      END IF;

      BEGIN
        SELECT decrypted_secret INTO function_secret
        FROM vault.decrypted_secrets
        WHERE name = 'delete_note_attachments_secret';
      EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'Cannot read Vault secret delete_note_attachments_secret: %', SQLERRM;

        IF TG_OP = 'DELETE' THEN
          RETURN OLD;
        END IF;

        RETURN NEW;
      END;

      IF function_secret IS NULL THEN
        RAISE WARNING 'Vault secret delete_note_attachments_secret is missing, note attachments were not deleted';

        IF TG_OP = 'DELETE' THEN
          RETURN OLD;
        END IF;

        RETURN NEW;
      END IF;

      payload := jsonb_build_object(
        'old_record', OLD,
        'record', NEW,
        'type', TG_OP
      );

      PERFORM net.http_post(
        url := function_url,
        body := payload,
        params := '{}'::jsonb,
        headers := jsonb_build_object(
          'Content-Type',
          'application/json',
          'x-note-attachments-secret',
          function_secret
        ),
        timeout_milliseconds := 10000
      );

      IF TG_OP = 'DELETE' THEN
        RETURN OLD;
      END IF;

      RETURN NEW;
    END;
    $$;

CREATE OR REPLACE FUNCTION "public"."find_or_create_lead"("lead_source" "text", "lead_source_id" "text", "lead_first_name" "text", "lead_last_name" "text") RETURNS bigint
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
declare
  lead_id bigint;
begin
  perform pg_advisory_xact_lock(hashtextextended(jsonb_build_array(lead_source, lead_source_id)::text, 0));

  select contact_id into lead_id
  from public.contact_sources
  where source = lead_source and source_id = lead_source_id
    and fixture_run_id is not distinct from crm_private.current_fixture_run_id();

  if lead_id is null then
    insert into public.contacts (first_name, last_name, first_seen, last_seen, tags)
    values (lead_first_name, lead_last_name, now(), now(), '{}')
    returning id into lead_id;

    insert into public.contact_sources (source, source_id, contact_id)
    values (lead_source, lead_source_id, lead_id);
  end if;

  return lead_id;
end;
$$;

CREATE OR REPLACE FUNCTION "public"."get_avatar_for_email"("email" "text") RETURNS "text"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
declare email_hash text;
declare gravatar_url text;
declare gravatar_status int8;
declare email_domain text;
declare favicon_url text;
declare domain_status int8;

begin
    -- Try to fetch a gravatar image
    email_hash = encode(extensions.digest(email, 'sha256'), 'hex');
    gravatar_url = concat('https://www.gravatar.com/avatar/', email_hash, '?d=404');

    select status from extensions.http_get(gravatar_url) into gravatar_status;

    if gravatar_status = 200 then
        return gravatar_url;
    end if;

    -- Fallback to email's domain favicon if not excluded
    email_domain = split_part(email, '@', 2);
    return get_domain_favicon(email_domain);
exception
    when others then
        return 'ERROR';
end;
$$;

CREATE OR REPLACE FUNCTION "public"."get_domain_favicon"("domain_name" "text") RETURNS "text"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
declare domain_status int8;
declare domain_host text;
declare favicon_url text;

begin
    if exists (select from favicons_excluded_domains as fav where fav.domain = domain_name) then
        return null;
    end if;

    domain_host = (regexp_matches(domain_name, '^(?:https?:\/\/)?(?:[^@\/\n]+@)?(?:www\.)?([^:\/?\n]+)', 'i'))[1];
    if domain_host is null then
        return null;
    end if;

    -- Try the favicon.ico of the domain first
    favicon_url = concat('https://', domain_host, '/favicon.ico');
    begin
        perform extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '5000');
        select status from extensions.http_get(favicon_url) into domain_status;

        if domain_status = 200 then
            return favicon_url;
        end if;
    exception
        when others then
            null;
    end;

    -- Fallback to favicon.show
    return concat('https://favicon.show/', domain_host);
end;
$$;

CREATE OR REPLACE FUNCTION "public"."get_note_attachments_function_url"() RETURNS "text"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
    DECLARE
      issuer text;
      function_url text;
    BEGIN
      issuer := coalesce(
        nullif(current_setting('request.jwt.claim.iss', true), ''),
        (
          coalesce(
            nullif(current_setting('request.jwt.claims', true), ''),
            '{}'
          )::jsonb ->> 'iss'
        )
      );
      issuer := nullif(issuer, '');
      IF issuer IS NOT NULL THEN
        issuer := rtrim(issuer, '/');
        IF right(issuer, 8) = '/auth/v1' THEN
          function_url :=
            left(issuer, length(issuer) - 8) || '/functions/v1/delete_note_attachments';

          IF function_url LIKE 'http://127.0.0.1:%' THEN
            RETURN replace(
              function_url,
              'http://127.0.0.1:',
              'http://host.docker.internal:'
            );
          END IF;

          IF function_url LIKE 'http://localhost:%' THEN
            RETURN replace(
              function_url,
              'http://localhost:',
              'http://host.docker.internal:'
            );
          END IF;

          RETURN function_url;
        END IF;
      END IF;

      RETURN NULL;
    END;
    $$;

CREATE OR REPLACE FUNCTION "public"."get_user_id_by_email"("email" "text") RETURNS TABLE("id" "uuid")
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $_$
BEGIN
  RETURN QUERY SELECT au.id FROM auth.users au WHERE au.email = $1;
END;
$_$;

CREATE OR REPLACE FUNCTION "public"."handle_company_saved"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
declare company_logo text;

begin
    if new.logo is not null then
        return new;
    end if;

    company_logo = get_domain_favicon(new.website);
    if company_logo is null then
        return new;
    end if;

    new.logo = concat('{"src":"', company_logo, '","title":"Company favicon"}');
    return new;
end;
$$;

CREATE OR REPLACE FUNCTION "public"."handle_contact_note_created_or_updated"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  update public.contacts set last_seen = new.date where contacts.id = new.contact_id and contacts.last_seen < new.date;
  return new;
end;
$$;

create or replace function crm_private.advance_contact_last_seen()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.contacts
  set last_seen = new.occurred_at
  where id = new.contact_id and (last_seen is null or last_seen < new.occurred_at);
  return null;
end;
$$;

CREATE OR REPLACE FUNCTION "public"."handle_contact_saved"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$declare contact_avatar text;
declare emails_length int8;
declare item jsonb;

begin
    if new.avatar is not null then
        return new;
    end if;

    -- Look the avatar up again when the emails changed or the avatar was just removed
    if tg_op = 'UPDATE' and new.email_jsonb is not distinct from old.email_jsonb and old.avatar is null then
        return new;
    end if;

    select coalesce(jsonb_array_length(new.email_jsonb), 0) into emails_length;

    if emails_length = 0 then
        return new;
    end if;

    for item in select jsonb_array_elements(new.email_jsonb)
    loop
        select public.get_avatar_for_email(item->>'email') into contact_avatar;
        if (contact_avatar is not null) then
            exit;
        end if;
    end loop;

    if contact_avatar is null then
        return new;
    end if;

    new.avatar = concat('{"src":"', contact_avatar, '"}');
    return new;
end;$$;

CREATE OR REPLACE FUNCTION "public"."handle_new_user"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  initialized boolean := public.is_initialized();
begin
  if new.raw_app_meta_data ->> 'provider' = 'google' then
    raise exception 'Google sign-in requires an invitation';
  end if;

  delete from public.user_invitations where user_id = new.id;
  if initialized and not found and not new.is_sso_user then
    raise exception 'Sign up is not allowed';
  end if;

  insert into public.sales (first_name, last_name, email, user_id, administrator)
  values (
    coalesce(new.raw_user_meta_data ->> 'first_name', new.raw_user_meta_data -> 'custom_claims' ->> 'first_name', 'Pending'),
    coalesce(new.raw_user_meta_data ->> 'last_name', new.raw_user_meta_data -> 'custom_claims' ->> 'last_name', 'Pending'),
    new.email,
    new.id,
    not initialized
  );
  return new;
end;
$$;

CREATE OR REPLACE FUNCTION "public"."handle_tag_deleted"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  update public.contacts set tags = array_remove(tags, old.id) where tags @> array[old.id];
  return old;
end;
$$;

CREATE OR REPLACE FUNCTION "public"."handle_update_user"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_first_name text := coalesce(new.raw_user_meta_data ->> 'first_name', new.raw_user_meta_data -> 'custom_claims' ->> 'first_name');
  v_last_name text := coalesce(new.raw_user_meta_data ->> 'last_name', new.raw_user_meta_data -> 'custom_claims' ->> 'last_name');
begin
  update public.sales
  set
    first_name = coalesce(v_first_name, first_name),
    last_name = coalesce(v_last_name, last_name),
    email = new.email
  where user_id = new.id
    and (first_name, last_name, email::text)
      is distinct from (coalesce(v_first_name, first_name), coalesce(v_last_name, last_name), new.email::text);

  return new;
end;
$$;

CREATE OR REPLACE FUNCTION "public"."has_fixture_sales"() RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  select exists (select 1 from public.sales where fixture_run_id is not null);
$$;

CREATE OR REPLACE FUNCTION "public"."is_active_sale"() RETURNS boolean
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  select crm_private.is_crm_member() and crm_private.current_fixture_run_id() is null;
$$;

CREATE OR REPLACE FUNCTION "public"."is_admin"() RETURNS boolean
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  return exists (
    select 1 from public.sales
    where user_id = auth.uid() and administrator and not disabled
      and fixture_run_id is null
  );
end;
$$;

CREATE OR REPLACE FUNCTION "public"."is_initialized"() RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  select exists (select 1 from public.sales where fixture_run_id is null);
$$;

CREATE OR REPLACE FUNCTION "public"."merge_contacts"("loser_id" bigint, "winner_id" bigint) RETURNS bigint
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
DECLARE
  winner_contact contacts%ROWTYPE;
  loser_contact contacts%ROWTYPE;
  deal_record RECORD;
  merged_emails jsonb;
  merged_phones jsonb;
  merged_tags bigint[];
  winner_emails jsonb;
  loser_emails jsonb;
  winner_phones jsonb;
  loser_phones jsonb;
  email_map jsonb;
  phone_map jsonb;
BEGIN
  -- Fetch both contacts
  SELECT * INTO winner_contact FROM contacts WHERE id = winner_id;
  SELECT * INTO loser_contact FROM contacts WHERE id = loser_id;

  IF winner_contact IS NULL OR loser_contact IS NULL THEN
    RAISE EXCEPTION 'Contact not found';
  END IF;

  -- 1. Reassign tasks from loser to winner
  UPDATE tasks SET contact_id = winner_id WHERE contact_id = loser_id;

  -- 2. Reassign contact notes from loser to winner
  UPDATE contact_notes SET contact_id = winner_id WHERE contact_id = loser_id;

  -- 3. Move source IDs, identifiers, practice links and channels so the winner keeps the loser's identity
  UPDATE contact_sources SET contact_id = winner_id WHERE contact_id = loser_id;
  INSERT INTO contact_identifiers (contact_id, type, value)
  SELECT winner_id, type, value FROM contact_identifiers WHERE contact_id = loser_id
  ON CONFLICT DO NOTHING;
  PERFORM crm_private.copy_contact_reach(loser_id, winner_id);

  -- 4. Update deals - replace loser with winner in contact_ids array, dropping deleted contacts
  FOR deal_record IN
    SELECT id, contact_ids
    FROM deals
    WHERE contact_ids @> ARRAY[loser_id]
  LOOP
    UPDATE deals
    SET contact_ids = ARRAY(
      SELECT id FROM contacts
      WHERE id = ANY(array_remove(deal_record.contact_ids, loser_id) || winner_id)
      ORDER BY id
    )
    WHERE id = deal_record.id;
  END LOOP;

  -- 5. Merge contact data

  -- Get email arrays
  winner_emails := COALESCE(winner_contact.email_jsonb, '[]'::jsonb);
  loser_emails := COALESCE(loser_contact.email_jsonb, '[]'::jsonb);

  -- Merge emails with deduplication by email address
  -- Build a map of email -> email object, then convert back to array
  email_map := '{}'::jsonb;

  -- Add winner emails to map
  IF jsonb_array_length(winner_emails) > 0 THEN
    FOR i IN 0..jsonb_array_length(winner_emails)-1 LOOP
      email_map := email_map || jsonb_build_object(
        winner_emails->i->>'email',
        winner_emails->i
      );
    END LOOP;
  END IF;

  -- Add loser emails to map (won't overwrite existing keys)
  IF jsonb_array_length(loser_emails) > 0 THEN
    FOR i IN 0..jsonb_array_length(loser_emails)-1 LOOP
      IF NOT email_map ? (loser_emails->i->>'email') THEN
        email_map := email_map || jsonb_build_object(
          loser_emails->i->>'email',
          loser_emails->i
        );
      END IF;
    END LOOP;
  END IF;

  -- Convert map back to array
  merged_emails := (SELECT jsonb_agg(value) FROM jsonb_each(email_map));
  merged_emails := COALESCE(merged_emails, '[]'::jsonb);

  -- Get phone arrays
  winner_phones := COALESCE(winner_contact.phone_jsonb, '[]'::jsonb);
  loser_phones := COALESCE(loser_contact.phone_jsonb, '[]'::jsonb);

  -- Merge phones with deduplication by number
  phone_map := '{}'::jsonb;

  -- Add winner phones to map
  IF jsonb_array_length(winner_phones) > 0 THEN
    FOR i IN 0..jsonb_array_length(winner_phones)-1 LOOP
      phone_map := phone_map || jsonb_build_object(
        winner_phones->i->>'number',
        winner_phones->i
      );
    END LOOP;
  END IF;

  -- Add loser phones to map (won't overwrite existing keys)
  IF jsonb_array_length(loser_phones) > 0 THEN
    FOR i IN 0..jsonb_array_length(loser_phones)-1 LOOP
      IF NOT phone_map ? (loser_phones->i->>'number') THEN
        phone_map := phone_map || jsonb_build_object(
          loser_phones->i->>'number',
          loser_phones->i
        );
      END IF;
    END LOOP;
  END IF;

  -- Convert map back to array
  merged_phones := (SELECT jsonb_agg(value) FROM jsonb_each(phone_map));
  merged_phones := COALESCE(merged_phones, '[]'::jsonb);

  -- Merge tags (remove duplicates and deleted tags)
  merged_tags := ARRAY(
    SELECT id FROM tags
    WHERE id = ANY(winner_contact.tags || loser_contact.tags)
    ORDER BY id
  );

  -- 6. Update winner with merged data
  UPDATE contacts SET
    avatar = COALESCE(winner_contact.avatar, loser_contact.avatar),
    gender = COALESCE(winner_contact.gender, loser_contact.gender),
    first_name = COALESCE(winner_contact.first_name, loser_contact.first_name),
    last_name = COALESCE(winner_contact.last_name, loser_contact.last_name),
    title = COALESCE(winner_contact.title, loser_contact.title),
    company_id = COALESCE(winner_contact.company_id, loser_contact.company_id),
    email_jsonb = merged_emails,
    phone_jsonb = merged_phones,
    linkedin_url = COALESCE(winner_contact.linkedin_url, loser_contact.linkedin_url),
    background = COALESCE(winner_contact.background, loser_contact.background),
    has_newsletter = COALESCE(winner_contact.has_newsletter, loser_contact.has_newsletter),
    first_seen = LEAST(COALESCE(winner_contact.first_seen, loser_contact.first_seen), COALESCE(loser_contact.first_seen, winner_contact.first_seen)),
    last_seen = GREATEST(COALESCE(winner_contact.last_seen, loser_contact.last_seen), COALESCE(loser_contact.last_seen, winner_contact.last_seen)),
    sales_id = COALESCE(winner_contact.sales_id, loser_contact.sales_id),
    tags = merged_tags
  WHERE id = winner_id;

  -- 7. Delete loser contact
  DELETE FROM contacts WHERE id = loser_id;

  RETURN winner_id;
END;
$$;

CREATE OR REPLACE FUNCTION "public"."lowercase_email_jsonb"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF NEW.email_jsonb IS NOT NULL THEN
    NEW.email_jsonb = COALESCE((
      SELECT jsonb_agg(
        jsonb_set(elem, '{email}', to_jsonb(LOWER(elem->>'email')))
      )
      FROM jsonb_array_elements(NEW.email_jsonb) AS elem
    ), '[]'::jsonb);
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION "public"."set_sales_id_default"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF NEW.sales_id IS NULL THEN
    SELECT id INTO NEW.sales_id FROM sales WHERE user_id = auth.uid();
  END IF;
  RETURN NEW;
END;
$$;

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

create or replace function crm_private.enforce_activity_participant_scope()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_run_id constant text := (select fixture_run_id from public.crm_activity_events where id = new.event_id);
begin
  perform crm_private.assert_fixture_scope('public.contacts', array[new.contact_id], v_run_id);
  perform crm_private.assert_fixture_scope('public.sales', array[new.sales_id], v_run_id);
  return new;
end;
$$;

create or replace function crm_private.add_held_participants()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- The lock of Gmail capture: a copy that is being captured commits its participants first.
  perform pg_advisory_xact_lock(hashtext('crm_gmail_capture'));
  insert into public.crm_activity_participants (event_id, contact_id, sales_id)
  select new.id, held.contact_id, held.sales_id
  from crm_private.gmail_held_participants held
  where held.source_event_id = new.source_event_id
    and held.fixture_run_id is not distinct from new.fixture_run_id
  on conflict do nothing;
  return null;
end;
$$;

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
  v_constraint text;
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
        when field.key in ('source_url', 'outcome') then jsonb_typeof(field.value) in ('string', 'null')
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

    -- A repeated event stores nothing, and the deal it names may have been merged into another.
    if exists (
      select 1
      from public.crm_activity_events as stored
      where stored.source = v_event.source
        and stored.source_event_id = v_event.source_event_id
        and stored.fixture_run_id is not distinct from v_event.fixture_run_id
    ) then
      v_event.deal_id := null;
    end if;

    insert into public.crm_activity_events (
      source, source_event_id, channel, direction, occurred_at, summary, source_url,
      contact_id, company_id, deal_id, actor_type, actor_id, actor_sales_id, fixture_run_id, outcome
    ) values (
      v_event.source, v_event.source_event_id, v_event.channel, v_event.direction, v_event.occurred_at,
      btrim(v_event.summary, E' \t\r\n'), v_event.source_url,
      v_event.contact_id, v_event.company_id, v_event.deal_id,
      v_event.actor_type, substr(v_principal, strpos(v_principal, ':') + 1), v_event.actor_sales_id, v_event.fixture_run_id,
      v_event.outcome
    )
    on conflict do nothing
    returning * into v_stored;
  exception when check_violation or not_null_violation or data_exception then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint = 'crm_activity_events_outcome_check' then
      raise exception using
        errcode = '22023', message = 'invalid activity outcome', hint = 'crm_activity_outcome_invalid';
    end if;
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

create or replace function crm_private.assert_contact_activity(p_activity jsonb, p_follow_up jsonb)
returns void
language plpgsql
stable
set search_path = ''
as $$
declare
  v_id constant text := '^[1-9][0-9]{0,17}$';
  v_instant constant text := '^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$';
begin
  if (p_activity ?& array['contact_id', 'channel', 'direction', 'occurred_at', 'summary']) is not true
    or not p_follow_up ?& array['text', 'due_date']
    or exists (
      select 1
      from jsonb_each(p_activity) as field
      where not case field.key
        when 'contact_id' then jsonb_typeof(field.value) = 'number' and field.value::text ~ v_id
        when 'deal_id' then field.value = 'null' or (jsonb_typeof(field.value) = 'number' and field.value::text ~ v_id)
        when 'channel' then field.value in ('"call"', '"text"', '"meeting"')
        when 'direction' then field.value in ('"inbound"', '"outbound"')
        when 'occurred_at' then jsonb_typeof(field.value) = 'string' and field.value #>> '{}' ~ v_instant
        when 'summary' then jsonb_typeof(field.value) = 'string'
        when 'outcome' then jsonb_typeof(field.value) in ('string', 'null')
        else false
      end
    )
    or exists (
      select 1
      from jsonb_each(p_follow_up) as field
      where not case field.key
        when 'text' then jsonb_typeof(field.value) = 'string'
        when 'due_date' then jsonb_typeof(field.value) = 'string' and field.value #>> '{}' ~ v_instant
        when 'type' then jsonb_typeof(field.value) in ('string', 'null')
        when 'sales_id' then field.value = 'null' or (jsonb_typeof(field.value) = 'number' and field.value::text ~ v_id)
        else false
      end
    )
  then
    raise data_exception;
  end if;

  perform (p_activity ->> 'occurred_at')::timestamptz, (p_follow_up ->> 'due_date')::timestamptz;
exception when data_exception then
  -- PostgreSQL's own message echoes the refused content.
  raise exception using errcode = '22023', message = 'invalid activity', hint = 'crm_activity_invalid';
end;
$$;

-- The UTC time zone gives one instant one request hash, whatever offset it was sent with.
create or replace function public.log_contact_activity(
  p_request_key text,
  p_activity jsonb,
  p_follow_up jsonb default null
)
returns table (event_id bigint, task_id bigint, replayed boolean)
language plpgsql
security invoker
set search_path = ''
set timezone = 'UTC'
as $$
declare
  v_operation constant text := 'log_contact_activity';
  v_facts jsonb;
  v_task jsonb;
  v_request_hash text;
  v_claim record;
  v_event record;
  v_is_task_replayed boolean;
  v_text text;
begin
  if crm_private.current_request_principal() not like 'user:%' then
    raise exception using errcode = '42501', message = 'unauthorized caller';
  end if;
  perform crm_private.assert_contact_activity(p_activity, p_follow_up);

  v_facts := jsonb_strip_nulls(
    p_activity - 'summary' || jsonb_build_object('occurred_at', (p_activity ->> 'occurred_at')::timestamptz)
  );
  v_task := jsonb_strip_nulls(p_follow_up || jsonb_build_object(
    'contact_id', p_activity -> 'contact_id',
    'deal_id', p_activity -> 'deal_id',
    'due_date', (p_follow_up ->> 'due_date')::timestamptz
  ));
  -- The summary is left out, because a retry can be reworded.
  v_request_hash := crm_private.request_payload_hash(v_facts || jsonb_build_object('follow_up', v_task));
  select * into v_claim
  from crm_private.claim_request_key(v_operation, p_request_key, v_request_hash);

  if v_claim.replayed then
    select stored.id, true as replayed into v_event
    from public.crm_activity_events as stored
    where stored.id = v_claim.result_entity_id;
  else
    if not exists (select 1 from public.contacts where id = (v_facts ->> 'contact_id')::bigint)
      or (v_facts ? 'deal_id' and not exists (select 1 from public.deals where id = (v_facts ->> 'deal_id')::bigint))
    then
      raise exception using errcode = 'P0002', message = 'contact or opportunity not found', hint = 'crm_activity_invalid';
    end if;

    if (v_facts ->> 'occurred_at')::timestamptz > now() + interval '5 minutes' then
      raise exception using errcode = '22023', message = 'activity time is in the future', hint = 'crm_activity_future';
    end if;

    foreach v_text in array array_remove(array[p_activity ->> 'summary', v_task ->> 'text'], null) loop
      if v_text !~ '\S' or length(v_text) > 500 then
        raise exception using errcode = '22023', message = 'invalid activity', hint = 'crm_activity_invalid';
      end if;
      if not crm_private.is_sales_summary(v_text) then
        raise exception using
          errcode = '22023',
          message = 'leave out patient, claim or account details',
          hint = 'crm_activity_sensitive';
      end if;
    end loop;

    select logged.event_id as id, logged.replayed into v_event
    from public.log_crm_activity(v_facts || jsonb_build_object(
      'source', 'manual',
      'source_event_id', auth.uid() || ':' || p_request_key,
      'summary', p_activity -> 'summary'
    )) as logged;
    perform crm_private.complete_request_key(
      v_operation, p_request_key, v_request_hash, 'crm_activity_events', v_event.id, gen_random_uuid()
    );
  end if;

  if v_task is not null then
    select saved.result_entity_id, saved.replayed into task_id, v_is_task_replayed
    from public.execute_crm_command(p_request_key, 'create_task', v_task) as saved;
  end if;

  if v_event.replayed is distinct from v_claim.replayed
    or v_is_task_replayed <> v_claim.replayed
  then
    raise exception using
      errcode = '23505',
      message = 'activity conflict: the request key was used for other records',
      hint = 'crm_activity_conflict';
  end if;

  event_id := v_event.id;
  replayed := v_claim.replayed;
  return next;
end;
$$;

-- Offsets are refused because PostgreSQL reads '-05:00' as a POSIX zone, five hours ahead of UTC.
create or replace function public.overdue_tasks(p_time_zone text, p_now timestamptz default now())
returns setof public.tasks
language plpgsql
stable
set search_path = ''
as $$
declare
  v_today date;
begin
  if (p_time_zone ~ '^(UTC|[A-Za-z_]+(/[A-Za-z0-9_+-]+)+)$') is not true then
    raise exception using errcode = '22023', message = 'invalid time zone';
  end if;
  v_today := (p_now at time zone p_time_zone)::date;

  return query
    select *
    from public.tasks as task
    where task.done_date is null
      and (task.due_date at time zone p_time_zone)::date < v_today
    order by task.due_date, task.id;
end;
$$;

-- Logs the event through log_crm_activity, then marks its interest once. An event that is already
-- logged can be marked later, such as an invitation that is accepted.
-- An event that names no deal gets a null deal_id when its person is unknown or has several open
-- deals. When the event names a practice, only that practice's deals count. A replay returns the
-- event as stored: it never adds a person or reopens a deleted deal.
-- SECURITY DEFINER: API roles cannot write interest or deal_id on an event.
create or replace function public.log_crm_interest(p_event jsonb)
returns table (event_id bigint, deal_id bigint, replayed boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_interest constant text := p_event ->> 'interest';
  v_event_id bigint;
  v_event public.crm_activity_events;
  v_contact public.contacts;
  v_company_id bigint;
  v_open_deal_ids bigint[];
begin
  if (v_interest in ('expressed', 'meeting_accepted')) is not true then
    raise exception using errcode = '22023', message = 'invalid activity event', hint = 'crm_activity_invalid';
  end if;

  select logged.event_id into strict v_event_id from public.log_crm_activity(p_event - 'interest') as logged;
  select * into strict v_event from public.crm_activity_events where id = v_event_id for update;

  if v_event.interest is not null then
    return query select v_event.id, v_event.deal_id, true;
    return;
  end if;

  v_event.company_id := coalesce(v_event.company_id, (p_event ->> 'company_id')::bigint);
  v_event.deal_id := coalesce(v_event.deal_id, (p_event ->> 'deal_id')::bigint);
  if v_event.deal_id is null and v_event.contact_id is not null then
    -- The lock makes a concurrent interest event from the same contact wait for this deal.
    select * into strict v_contact from public.contacts where id = v_event.contact_id for no key update;

    v_open_deal_ids := array(
      select deal.id
      from public.deals as deal
      where deal.contact_ids @> array[v_contact.id]
        and (v_event.company_id is null or deal.company_id = v_event.company_id)
        and deal.archived_at is null
        and deal.stage not in ('won', 'lost')
    );

    if cardinality(v_open_deal_ids) = 0 then
      v_company_id := coalesce(v_event.company_id, v_contact.company_id);
      insert into public.deals (name, stage, company_id, contact_ids, sales_id, index, fixture_run_id)
      values (
        coalesce(
          (select name from public.companies where id = v_company_id),
          nullif(btrim(concat_ws(' ', v_contact.first_name, v_contact.last_name)), ''),
          'New opportunity'
        ),
        'initial', v_company_id, array[v_contact.id],
        coalesce(v_contact.sales_id, v_event.actor_sales_id), 0, v_event.fixture_run_id
      )
      returning id into v_event.deal_id;
    elsif cardinality(v_open_deal_ids) = 1 then
      v_event.deal_id := v_open_deal_ids[1];
    end if;
  end if;

  -- PostgreSQL's own detail would echo the event.
  begin
    update public.crm_activity_events as stored
    set interest = v_interest, company_id = v_event.company_id, deal_id = v_event.deal_id
    where stored.id = v_event.id;
  exception when check_violation then
    raise exception using errcode = '22023', message = 'invalid activity event', hint = 'crm_activity_invalid';
  end;

  return query select v_event.id, v_event.deal_id, false;
end;
$$;

create or replace function crm_private.refuse_unresolved_match()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- The lock of Gmail capture: a message that is being held commits its item first.
  perform pg_advisory_xact_lock(hashtext('crm_gmail_capture'));
  if exists (
    select 1
    from public.crm_match_queue as item
    where item.source = new.source
      and item.source_event_id = new.source_event_id
      and item.fixture_run_id is not distinct from new.fixture_run_id
      and item.resolved_at is null
  ) then
    raise exception using
      errcode = '42501',
      message = 'this message waits for review: resolve its match before logging it',
      hint = 'crm_match_unresolved';
  end if;
  return new;
end;
$$;

create or replace function crm_private.refuse_relogged_match()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1
    from public.crm_match_queue as item
    where item.source = new.source
      and item.source_event_id = new.source_event_id
      and item.fixture_run_id is not distinct from new.fixture_run_id
      and item.has_logged_event
  ) then
    raise exception using
      errcode = '42501',
      message = 'this message was already resolved and its activity was deleted',
      hint = 'crm_match_resolved';
  end if;
  return null;
end;
$$;

-- Logs a held meeting on the person a reviewer chose, with its teammates that still exist. Capture logs
-- every other known guest with their own response, so the activity does not name them. An acceptance
-- counts first, then the last response of the person's own address, then that of the held guest. It
-- reuses the person's own activity if that still shows the held meeting. Capture logs no unchanged
-- state, so that activity can be older than the held version, but not if a full guest list has since
-- removed one of its teammates. As in calendar capture, an acceptance counts as interest once for each
-- series.
create or replace function crm_private.log_held_meeting(
  p_event jsonb,
  p_contact_id bigint,
  p_interest text,
  p_participant_ids jsonb
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_logged public.crm_activity_events;
  v_own_label constant text := (
    select case held.response
      when 'accepted' then 'Meeting accepted'
      when 'tentative' then 'Meeting tentatively accepted'
      when 'declined' then 'Meeting declined'
      when 'needsAction' then 'Meeting invitation pending'
    end
    from jsonb_to_recordset(p_participant_ids) as held(kind text, id bigint, response text)
    where held.kind = 'contact' and held.id = p_contact_id
  );
  -- A partial guest list can leave out teammates, so they do not tell two states apart.
  v_teammates constant text := '; team member IDs .*$';
  v_summary constant text := case
    when v_own_label is null or p_event ->> 'summary' like 'Meeting accepted: %' then p_event ->> 'summary'
    else v_own_label || substring(p_event ->> 'summary' from ': .*$')
  end;
  v_held_state constant text := regexp_replace(v_summary, v_teammates, '');
  v_logged_state text;
  v_event jsonb := p_event || jsonb_build_object(
    'source', 'google_calendar', 'channel', 'meeting', 'contact_id', p_contact_id, 'summary', v_summary
  );
  v_event_id bigint;
begin
  select * into v_logged
  from public.crm_activity_events as stored
  where stored.source = 'google_calendar'
    and split_part(stored.source_event_id, '.', 1) = split_part(p_event ->> 'source_event_id', '.', 1)
    and stored.contact_id = p_contact_id
  order by stored.occurred_at desc, stored.id desc
  limit 1;
  v_logged_state := regexp_replace(v_logged.summary, v_teammates, '');
  if (
      v_logged_state = v_held_state
      and not exists (
        select 1
        from public.crm_activity_participants as participant
        where participant.event_id = v_logged.id
          and participant.sales_id is not null
          and not p_participant_ids @> jsonb_build_array(
            jsonb_build_object('kind', 'sale', 'id', participant.sales_id)
          )
      )
    )
    or (
      v_logged.occurred_at >= (p_event ->> 'occurred_at')::timestamptz
      and v_logged_state ~ (case
        when v_held_state like 'Meeting accepted: %' then '^Meeting accepted: '
        else '^Meeting (accepted|tentatively accepted|declined|invitation pending): '
      end)
    )
  then
    v_event := v_event || jsonb_build_object(
      'source_event_id', v_logged.source_event_id,
      'direction', v_logged.direction,
      'occurred_at', v_logged.occurred_at
    );
  end if;

  if p_interest is not null and not exists (
    select 1
    from public.crm_activity_events as stored
    where stored.source = 'google_calendar'
      and split_part(stored.source_event_id, '.', 2) = split_part(p_event ->> 'source_event_id', '.', 2)
      and stored.contact_id = p_contact_id
      and stored.interest is not null
  ) then
    select logged.event_id into strict v_event_id
    from public.log_crm_interest(v_event || jsonb_build_object('interest', p_interest)) as logged;
  else
    select logged.event_id into strict v_event_id from public.log_crm_activity(v_event) as logged;
  end if;

  insert into public.crm_activity_participants (event_id, contact_id, sales_id)
  select v_event_id, p_contact_id, null
  union all
  select v_event_id, null, sale.id
  from jsonb_to_recordset(p_participant_ids) as held(kind text, id bigint)
  join public.sales as sale on held.kind = 'sale' and sale.id = held.id
  on conflict do nothing;

  return v_event_id;
end;
$$;

-- Links a held email to one person or one practice, or a held meeting to one person, and logs it as
-- activity. The first resolution is final: a repeat returns its event, and another target is refused.
-- An email opens no deal. An accepted meeting records interest, which can open one.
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
  v_is_meeting constant boolean := exists (
    select 1
    from public.crm_match_queue as item
    where item.id = p_item_id
      and item.source = 'google_calendar'
      and item.fixture_run_id is not distinct from crm_private.current_fixture_run_id()
  );
  v_item public.crm_match_queue;
  v_event jsonb;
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
  if v_is_meeting and p_contact_id is null then
    raise exception using
      errcode = '22023', message = 'a meeting resolves to one person', hint = 'crm_match_invalid';
  end if;

  -- Capture takes its lock before any row lock, so the same order here cannot deadlock with it.
  if v_is_meeting then
    perform pg_advisory_xact_lock(hashtext('crm_calendar_capture'));
  end if;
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

  v_event := jsonb_build_object(
    'source', v_item.source,
    'source_event_id', v_item.source_event_id,
    'channel', v_item.channel,
    'direction', v_item.direction,
    'occurred_at', v_item.occurred_at,
    'summary', v_item.summary,
    'source_url', v_item.source_url,
    'contact_id', p_contact_id,
    'company_id', p_company_id
  );
  if v_is_meeting then
    select crm_private.log_held_meeting(v_event, p_contact_id, held.interest, held.participant_ids)
    into strict v_event_id
    from crm_private.calendar_held_meetings as held
    where held.item_id = v_item.id;
  else
    select logged.event_id into strict v_event_id from public.log_crm_activity(v_event) as logged;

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
  end if;

  update public.crm_match_queue as item set event_id = v_event_id, has_logged_event = true where item.id = v_item.id;
  return query select v_event_id, false;
end;
$$;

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

-- Mirrors toKey in scripts/import/resolve.ts, so the import finds the companies the preview matched.
create or replace function crm_private.import_account_key(p_name text, p_city text, p_state text, p_zip text)
returns text
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_array(part.keys[1], part.keys[2], part.keys[3], left(part.keys[4], 5))::text
  from (
    select array_agg(
      nullif(lower(btrim(regexp_replace(normalize(field.value, NFKC), '\s+', ' ', 'g'))), '') order by field.position
    ) as keys
    from unnest(array[p_name, p_city, p_state, p_zip]) with ordinality as field(value, position)
  ) as part;
$$;

-- SECURITY INVOKER: the service_role grants keep an import from changing research edits or lifting restrictions.
create or replace function public.apply_import_batch(p_batch jsonb)
returns table (batch_id bigint, replayed boolean)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_prior_correlation text := coalesce(current_setting('crm.audit_correlation_id', true), '');
  v_prior_reason text := coalesce(current_setting('crm.audit_reason', true), '');
  v_prior_claims text := coalesce(current_setting('request.jwt.claims', true), '');
  v_prior_sub text := coalesce(current_setting('request.jwt.claim.sub', true), '');
  v_source constant text := p_batch ->> 'source';
  v_digest constant text := p_batch ->> 'input_digest';
  v_fixture_run_id constant text := p_batch ->> 'fixture_run_id';
  v_batch public.crm_import_batches;
  v_replayed boolean;
  v_captured_at timestamptz;
  v_known_companies jsonb;
  v_companies jsonb := '{}';
  v_account record;
  v_company_id bigint;
  v_prospect record;
  v_position integer := 0;
  v_contact_id bigint;
  v_contact_source_id bigint;
  v_is_applied boolean;
  v_outcome text;
  v_npi_holders bigint[];
  v_quarantined jsonb := '[]';
begin
  if jsonb_typeof(p_batch) is distinct from 'object'
    or (v_source ~ '^[a-z][a-z0-9_]{0,62}$' and v_digest ~ '^[0-9a-f]{64}$') is not true
    or jsonb_typeof(p_batch -> 'prospects') is distinct from 'array'
    or p_batch -> 'prospects' = '[]'
  then
    raise exception using errcode = '22023', message = 'invalid import batch', hint = 'crm_import_invalid';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    jsonb_build_array('crm_import_batch', v_source, coalesce(v_fixture_run_id, ''))::text, 0
  ));

  select * into v_batch
  from public.crm_import_batches as batch
  where batch.source = v_source and batch.fixture_run_id is not distinct from v_fixture_run_id;
  v_replayed := found;

  if v_batch.input_digest <> v_digest then
    raise exception using
      errcode = '23505',
      message = 'import batch conflict: this source was applied with another input digest',
      hint = 'crm_import_digest_mismatch';
  end if;

  perform set_config('crm.audit_correlation_id', coalesce(nullif(v_prior_correlation, ''), gen_random_uuid()::text), true);
  perform set_config('crm.audit_reason', 'import_sync', true);
  -- The sales_id and restricted_by defaults read auth.uid() for every role, so a stale JWT would
  -- stamp its user on the import.
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);

  -- Cast and constraint failures are raised again with a fixed message, because PostgreSQL's own
  -- message or detail echoes the refused row.
  begin
    -- An ignored misspelling of do_not_contact would lose a suppression.
    if exists (
      select 1
      from (values
        ('$', array['source', 'fixture_run_id', 'input_digest', 'approved_by', 'captured_at', 'counts', 'accounts', 'rcm_links', 'prospects']),
        ('$.accounts[*]', array['key', 'company_id', 'name', 'city', 'state', 'zip', 'channels']),
        ('$.rcm_links[*]', array['rcm_key', 'practice_key']),
        ('$.prospects[*]', array[
          'source_id', 'contact_id', 'first_name', 'last_name', 'title', 'npi', 'practice_key', 'role',
          'in_working_sheet', 'do_not_contact', 'scores', 'sales_profile', 'relationship_flags', 'channels', 'touches'
        ]),
        ('$.*[*].channels[*]', array['kind', 'value']),
        ('$.prospects[*].touches[*]', array['source_event_id', 'channel', 'direction', 'occurred_at', 'summary'])
      ) as shape(path, fields),
      jsonb_path_query(p_batch, shape.path::jsonpath) as item
      where item - shape.fields <> '{}'
    )
      or jsonb_path_exists(p_batch, '$.prospects[*].touches[*].direction ? (@ != "outbound")')
      or (select count(*) <> count(distinct item ->> 'source_id') from jsonb_array_elements(p_batch -> 'prospects') as item)
      or (select count(*) <> count(distinct item ->> 'key') from jsonb_array_elements(p_batch -> 'accounts') as item)
    then
      raise exception using errcode = '22023', message = 'invalid import batch';
    end if;

    v_captured_at := coalesce((p_batch ->> 'captured_at')::timestamptz, now());

    -- A replay writes nothing, so what sales changed or removed since the import stays that way.
    if not v_replayed then
      insert into public.crm_import_batches (source, fixture_run_id, input_digest, approved_by, counts)
      values (v_source, v_fixture_run_id, v_digest, p_batch ->> 'approved_by', coalesce(p_batch -> 'counts', '{}'))
      returning * into v_batch;

      select coalesce(jsonb_object_agg(known.account_key, known.id), '{}') into v_known_companies
      from (
        select crm_private.import_account_key(company.name, company.city, company.state_abbr, company.zipcode) as account_key,
          min(company.id) as id
        from public.companies as company
        where company.fixture_run_id is not distinct from v_fixture_run_id
        group by 1
      ) as known;

      for v_account in
        select account.*, crm_private.import_account_key(account.name, account.city, account.state, account.zip) as match_key
        from jsonb_to_recordset(p_batch -> 'accounts') as account(
          key text, company_id bigint, name text, city text, state text, zip text, channels jsonb
        )
      loop
        if v_account.company_id is null then
          v_company_id := v_known_companies ->> v_account.match_key;
        else
          select company.id into v_company_id
          from public.companies as company
          where company.id = v_account.company_id and company.fixture_run_id is not distinct from v_fixture_run_id;
        end if;

        if v_company_id is null then
          if v_account.company_id is not null then
            raise exception using errcode = '23503', message = 'import company not found in this scope';
          end if;
          -- An empty logo or avatar keeps the save triggers from fetching one over HTTP.
          insert into public.companies (name, city, state_abbr, zipcode, logo, fixture_run_id)
          values (v_account.name, v_account.city, v_account.state, v_account.zip, '{}', v_fixture_run_id)
          returning id into v_company_id;
          v_known_companies := v_known_companies || jsonb_build_object(v_account.match_key, v_company_id);
        end if;
        v_companies := v_companies || jsonb_build_object(v_account.key, v_company_id);

        insert into public.contact_channels (company_id, kind, value)
        select v_company_id, channel.kind, channel.value
        from jsonb_to_recordset(v_account.channels) as channel(kind text, value text)
        where not exists (
          select 1 from public.contact_channels as saved
          where saved.company_id = v_company_id
            and saved.kind = channel.kind
            and crm_private.channel_key(saved.kind, saved.value) = crm_private.channel_key(channel.kind, channel.value)
        )
        on conflict do nothing;
      end loop;

      if exists (
        select 1
        from jsonb_to_recordset(p_batch -> 'rcm_links') as link(rcm_key text, practice_key text)
        where (v_companies ? link.rcm_key and v_companies ? link.practice_key) is not true
      ) then
        raise exception using errcode = '22023', message = 'invalid import batch';
      end if;
      insert into public.rcm_practice_links (rcm_company_id, practice_company_id)
      select (v_companies ->> link.rcm_key)::bigint, (v_companies ->> link.practice_key)::bigint
      from jsonb_to_recordset(p_batch -> 'rcm_links') as link(rcm_key text, practice_key text)
      on conflict do nothing;
    end if;

    for v_prospect in
      select *
      from jsonb_to_recordset(p_batch -> 'prospects') as prospect(
        source_id text, contact_id bigint, first_name text, last_name text, title text, npi text,
        practice_key text, role text, in_working_sheet boolean, do_not_contact boolean,
        scores jsonb, relationship_flags jsonb, channels jsonb, touches jsonb
      )
    loop
      v_position := v_position + 1;

      select origin.contact_id, trace.batch_id is not null into v_contact_id, v_is_applied
      from (values (v_prospect.source_id)) as prospect(source_id)
      left join public.contact_sources as origin
        on origin.source = v_source
        and origin.source_id = prospect.source_id
        and origin.fixture_run_id is not distinct from v_fixture_run_id
      left join public.crm_import_batch_rows as trace
        on trace.batch_id = v_batch.id
        and trace.sheet = 'master'
        and trace.source_id = prospect.source_id;

      if v_replayed then
        -- Reporting a replay would hide that this prospect, or its do_not_contact, was never stored.
        if v_is_applied is not true then
          raise exception using
            errcode = '23505',
            message = format('import batch conflict: this batch was applied without prospect %s', v_position),
            hint = 'crm_import_prospect_not_applied';
        end if;
        continue;
      end if;

      if not v_companies ? v_prospect.practice_key then
        raise exception using errcode = '22023', message = 'invalid import batch';
      end if;
      v_company_id := v_companies ->> v_prospect.practice_key;
      v_outcome := 'matched';

      if v_contact_id <> v_prospect.contact_id then
        raise exception using errcode = '23505', message = 'import source is bound to another contact';
      end if;

      if v_contact_id is null and v_prospect.contact_id is not null then
        select contact.id into v_contact_id
        from public.contacts as contact
        where contact.id = v_prospect.contact_id and contact.fixture_run_id is not distinct from v_fixture_run_id;
        if not found then
          raise exception using errcode = '23503', message = 'import contact not found in this scope';
        end if;
      end if;

      v_npi_holders := array(
        select holder.id
        from public.contact_identifiers as identifier
        join public.contacts as holder on holder.id = identifier.contact_id
        where identifier.type = 'npi'
          and identifier.value = v_prospect.npi
          and holder.fixture_run_id is not distinct from v_fixture_run_id
          and holder.id is distinct from v_contact_id
      );

      -- The batch was resolved before this call, so the CRM may have gained a conflicting identity since.
      if v_npi_holders <> '{}'
        or exists (
          select 1 from public.contact_identifiers as identifier
          where identifier.contact_id = v_contact_id and identifier.type = 'npi' and identifier.value <> v_prospect.npi
        )
        or exists (
          select 1 from public.contact_sources as origin
          where origin.contact_id = v_contact_id and origin.source = v_source
          having not bool_or(origin.source_id = v_prospect.source_id)
        )
      then
        v_quarantined := v_quarantined || jsonb_build_array(to_jsonb(v_prospect) || jsonb_build_object(
          'position', v_position,
          'company_id', v_company_id,
          'person_ids', array_remove(v_npi_holders || v_contact_id, null)
        ));
        continue;
      end if;

      if v_contact_id is null then
        insert into public.contacts (
          first_name, last_name, title, company_id, avatar, email_jsonb, phone_jsonb, first_seen, last_seen, tags, fixture_run_id
        )
        select
          v_prospect.first_name, v_prospect.last_name, v_prospect.title, v_company_id, '{}',
          coalesce(jsonb_agg(jsonb_build_object('email', channel.value, 'type', 'Work')) filter (where channel.kind = 'email'), '[]'),
          coalesce(jsonb_agg(jsonb_build_object('number', channel.value, 'type', 'Work')) filter (where channel.kind = 'phone'), '[]'),
          now(), now(), '{}', v_fixture_run_id
        from jsonb_to_recordset(v_prospect.channels) as channel(kind text, value text)
        returning id into v_contact_id;
        v_outcome := 'created';
      end if;

      insert into public.contact_sources (source, source_id, contact_id)
      values (v_source, v_prospect.source_id, v_contact_id)
      on conflict on constraint contact_sources_source_key do nothing;

      select origin.id into strict v_contact_source_id
      from public.contact_sources as origin
      where origin.source = v_source
        and origin.source_id = v_prospect.source_id
        and origin.fixture_run_id is not distinct from v_fixture_run_id;

      insert into public.crm_import_batch_rows (batch_id, sheet, source_id, contact_source_id, outcome)
      select v_batch.id, sheet, v_prospect.source_id, v_contact_source_id, v_outcome
      from unnest(array['master', case when v_prospect.in_working_sheet then 'working' end]) as sheet
      where sheet is not null;

      insert into public.contact_identifiers (contact_id, type, value)
      select v_contact_id, 'npi', v_prospect.npi where v_prospect.npi is not null
      on conflict do nothing;

      insert into public.contact_company_memberships (contact_id, company_id, role)
      select v_contact_id, v_company_id, coalesce(v_prospect.role, 'provider') where v_company_id is not null
      on conflict do nothing;

      insert into public.contact_channels (contact_id, kind, value)
      select v_contact_id, channel.kind, channel.value
      from jsonb_to_recordset(v_prospect.channels) as channel(kind text, value text)
      where not exists (
        select 1 from public.contact_channels as saved
        where saved.contact_id = v_contact_id
          and saved.kind = channel.kind
          and crm_private.channel_key(saved.kind, saved.value) = crm_private.channel_key(channel.kind, channel.value)
      )
      on conflict do nothing;

      -- sales_profile is accepted but never stored, because no approval record exists to supply one.
      insert into public.contact_research_snapshots (
        contact_source_id, snapshot_key, captured_at, scores, in_working_cohort, relationship_flags
      ) values (
        v_contact_source_id, 'import:' || left(v_digest, 16), v_captured_at, coalesce(v_prospect.scores, '{}'),
        v_prospect.in_working_sheet, coalesce(v_prospect.relationship_flags, '{}')
      )
      on conflict do nothing;

      perform logged.event_id
      from jsonb_to_recordset(v_prospect.touches) as touch(source_event_id text, channel text, occurred_at text, summary text),
        lateral public.log_crm_activity(jsonb_build_object(
          'source', 'workbook_import',
          'source_event_id', v_source || ':' || coalesce(touch.source_event_id, v_prospect.source_id || ':last_outreach'),
          'channel', touch.channel,
          'direction', 'outbound',
          'occurred_at', touch.occurred_at,
          'summary', touch.summary,
          'contact_id', v_contact_id
        )) as logged;

      insert into public.contact_restrictions (contact_id, source, reason_code)
      select v_contact_id, 'import', 'source_flag' where v_prospect.do_not_contact
      on conflict do nothing;
    end loop;

    -- Any row can restrict a quarantined row's people, so the denials wait until every restriction is stored.
    insert into public.contact_restrictions (contact_id, source, reason_code)
    select person.id, 'import', 'source_flag'
    from jsonb_to_recordset(v_quarantined) as prospect(do_not_contact boolean, person_ids bigint[]),
      unnest(prospect.person_ids) as person(id)
    where prospect.do_not_contact
    on conflict do nothing;

    for v_prospect in
      select *
      from jsonb_to_recordset(v_quarantined) as prospect(
        position integer, source_id text, company_id bigint, person_ids bigint[], in_working_sheet boolean, channels jsonb
      )
    loop
      v_position := v_prospect.position;

      -- No contact is bound to carry the row's channels and practice, so a restricted row's trace denies them.
      insert into public.crm_import_batch_rows (batch_id, sheet, source_id, outcome, denied_company_id, denied_channels)
      select v_batch.id, sheet, v_prospect.source_id, 'quarantined', denial.company_id, denial.channels
      from unnest(array['master', case when v_prospect.in_working_sheet then 'working' end]) as sheet
      left join (
        select v_prospect.company_id, array(
          select channel.kind || ':' || crm_private.channel_key(channel.kind, channel.value)
          from jsonb_to_recordset(v_prospect.channels) as channel(kind text, value text)
        )
        where exists (
          select 1 from public.contact_restrictions as restriction
          where restriction.contact_id = any (v_prospect.person_ids)
        )
      ) as denial(company_id, channels) on true
      where sheet is not null;
    end loop;
  exception when data_exception or check_violation or not_null_violation then
    raise exception using
      errcode = case when sqlstate like '22%' then '22023' else '23514' end,
      message = 'invalid import batch',
      detail = case when v_position > 0 then format('prospect %s', v_position) else '' end,
      hint = 'crm_import_invalid';
  end;

  perform set_config('crm.audit_correlation_id', v_prior_correlation, true);
  perform set_config('crm.audit_reason', v_prior_reason, true);
  perform set_config('request.jwt.claims', v_prior_claims, true);
  perform set_config('request.jwt.claim.sub', v_prior_sub, true);

  return query select v_batch.id, v_replayed;
end;
$$;

-- The approver role comes from auth.users, because a JWT outlives a revoked role.
create or replace function crm_private.is_active_outreach_approver(p_sales_id bigint)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1
    from public.sales as member
    join auth.users as account on account.id = member.user_id
    where member.id = p_sales_id
      and not member.disabled
      and account.raw_app_meta_data ->> 'crm_role' = 'approver'
      and account.raw_app_meta_data ->> 'actor_type' is distinct from 'agent'
      and account.deleted_at is null
      and (account.banned_until is null or account.banned_until <= now())
  );
$$;

create or replace function crm_private.evaluate_outreach_decider(
  p_draft_id bigint,
  out can_decide boolean,
  out is_preparer boolean,
  out is_self_approval boolean,
  out denial_reason text,
  out revision_id bigint,
  out user_id uuid,
  out sales_id bigint
)
language plpgsql
stable
set search_path = ''
as $$
declare
  v_actor constant record := crm_private.current_outreach_actor();
begin
  user_id := auth.uid();
  sales_id := v_actor.actor_sales_id;
  revision_id := (select draft.current_revision_id from public.crm_outreach_drafts as draft where draft.id = p_draft_id);
  is_preparer := exists (
    select 1
    from public.crm_outreach_draft_revisions as revision
    where revision.draft_id = p_draft_id
      and (revision.actor_id = v_actor.actor_id or revision.actor_sales_id = v_actor.actor_sales_id)
  );

  denial_reason := case
    when v_actor.actor_type <> 'human'
      or auth.jwt() -> 'app_metadata' ->> 'crm_role' = 'agent'
      or not crm_private.is_active_outreach_approver(v_actor.actor_sales_id)
    then 'not_approver'
    when not is_preparer then null
    when not exists (
      select 1
      from public.crm_outreach_drafts as draft
      join public.crm_outreach_draft_revisions as revision on revision.id = draft.current_revision_id
      join public.crm_google_accounts as account on account.account_id = revision.sender_account_id
      where draft.id = p_draft_id
        and draft.channel = 'email'
        and account.owner_sales_id = v_actor.actor_sales_id
        and account.status = 'connected'
        and 'https://www.googleapis.com/auth/gmail.send' = any(account.capabilities)
        and account.fixture_run_id is not distinct from draft.fixture_run_id
    ) then 'other_approver_inbox'
    when exists (
      select 1
      from public.crm_outreach_draft_revisions as revision
      where revision.draft_id = p_draft_id
        and revision.actor_type <> 'agent'
        and not crm_private.is_active_outreach_approver(revision.actor_sales_id)
    ) then 'other_approver_collaborator'
  end;
  can_decide := denial_reason is null;
  is_self_approval := can_decide and is_preparer;
end;
$$;

create or replace function crm_private.assert_outreach_decider(
  p_draft_id bigint,
  out user_id uuid,
  out sales_id bigint,
  out is_self_approval boolean
)
language plpgsql
stable
set search_path = ''
as $$
declare
  v_access constant record := crm_private.evaluate_outreach_decider(p_draft_id);
begin
  if not v_access.can_decide then
    raise exception using
      errcode = '42501',
      message = 'only a designated human who did not prepare the draft can decide it',
      hint = 'crm_approval_forbidden';
  end if;

  user_id := v_access.user_id;
  sales_id := v_access.sales_id;
  is_self_approval := v_access.is_self_approval;
end;
$$;

-- SECURITY DEFINER: a member can follow a merge but not read the table of merges.
create or replace function crm_private.contact_merge_chain(p_contact_id bigint)
returns setof bigint
language sql
stable
security definer
set search_path = ''
as $$
  with recursive chain as (
    select p_contact_id as contact_id
    union
    select merge.winner_id
    from chain
    join crm_private.contact_merges as merge on merge.loser_id = chain.contact_id
  )
  select contact_id from chain;
$$;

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
    cross join lateral crm_private.contact_merge_chain(recipient.contact_id) as merged(contact_id)
    join public.contact_restrictions as restriction on restriction.contact_id = merged.contact_id
    where recipient.revision_id = new.revision_id
  ) then
    raise exception using
      errcode = '42501',
      message = 'cannot approve an outreach draft for a do-not-contact recipient',
      hint = 'crm_approval_recipient_restricted';
  end if;

  new.decider_sales_id := v_decider.sales_id;
  new.is_self_approval := v_decider.is_self_approval and new.decision = 'approved';
  new.decided_at := clock_timestamp();
  return new;
end;
$$;

create or replace function crm_private.reject_outreach_decision_mutation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  raise exception using errcode = '42501', message = 'outreach decisions are immutable';
end;
$$;

create or replace function public.get_outreach_decision_access(p_draft_id bigint)
returns table (can_decide boolean, is_preparer boolean, is_self_approval boolean, denial_reason text, revision_id bigint)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_access constant record := crm_private.evaluate_outreach_decider(p_draft_id);
begin
  if not exists (
    select 1
    from public.crm_outreach_drafts as draft
    where draft.id = p_draft_id
      and draft.fixture_run_id is not distinct from crm_private.current_fixture_run_id()
  ) then
    raise exception using errcode = 'P0002', message = 'outreach draft not found', hint = 'crm_draft_not_found';
  end if;

  return query
  select
    v_access.can_decide, v_access.is_preparer, v_access.is_self_approval, v_access.denial_reason, v_access.revision_id;
end;
$$;

create or replace function public.decide_outreach_draft(
  p_draft_id bigint,
  p_revision_id bigint,
  p_content_hash text,
  p_decision text,
  p_reason text default null
)
returns public.crm_outreach_approval_decisions
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_decider record;
  v_draft public.crm_outreach_drafts;
  v_revision public.crm_outreach_draft_revisions;
  v_decision public.crm_outreach_approval_decisions;
begin
  if p_draft_id is null
    or p_revision_id is null
    or p_content_hash is null
    or p_decision is null
    or p_decision not in ('approved', 'rejected')
    or (p_reason is not null and (length(p_reason) > 500 or not crm_private.is_safe_outreach_text(p_reason)))
  then
    raise exception using errcode = '22023', message = 'invalid outreach decision', hint = 'crm_decision_invalid';
  end if;

  v_decider := crm_private.assert_outreach_decider(p_draft_id);

  select * into v_draft
  from public.crm_outreach_drafts as draft
  where draft.id = p_draft_id
    and draft.fixture_run_id is not distinct from crm_private.current_fixture_run_id()
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'outreach draft not found', hint = 'crm_draft_not_found';
  end if;

  if v_draft.current_revision_id is distinct from p_revision_id then
    raise exception using errcode = '40001', message = 'stale draft revision', hint = 'crm_draft_stale_revision';
  end if;

  select * into v_revision from public.crm_outreach_draft_revisions where id = p_revision_id;
  if v_revision.content_hash <> p_content_hash then
    raise exception using errcode = '40001', message = 'decision content mismatch', hint = 'crm_decision_content_mismatch';
  end if;

  select * into v_decision from public.crm_outreach_approval_decisions where revision_id = p_revision_id;
  if found then
    if (v_decision.decider_user_id, v_decision.decision, v_decision.reason)
      is distinct from (v_decider.user_id, p_decision, p_reason)
    then
      raise exception using
        errcode = '23505', message = 'this draft revision already has a decision', hint = 'crm_decision_conflict';
    end if;
    return v_decision;
  end if;

  insert into public.crm_outreach_approval_decisions (
    draft_id, revision_id, content_hash, recipient_count, decision, reason,
    decider_user_id, decider_sales_id, fixture_run_id
  ) values (
    p_draft_id, p_revision_id, v_revision.content_hash, v_revision.recipient_count, p_decision, p_reason,
    v_decider.user_id, v_decider.sales_id, v_draft.fixture_run_id
  )
  returning * into v_decision;
  return v_decision;
end;
$$;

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

create or replace function public.settle_delivery_attempt(
  p_attempt_id bigint,
  p_state text,
  p_failure_code text default null
)
returns public.crm_delivery_attempts
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_attempt public.crm_delivery_attempts;
begin
  update public.crm_delivery_attempts
  set state = p_state, failure_code = p_failure_code, settled_at = now()
  where id = p_attempt_id
  returning * into v_attempt;
  if not found then
    raise exception using
      errcode = 'P0002', message = 'delivery attempt not found', hint = 'crm_delivery_attempt_not_found';
  end if;
  return v_attempt;
end;
$$;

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
-- twice. The request key makes a retry a replay, so it never undoes a later move.
-- SECURITY DEFINER: API roles cannot write deal_id on an event.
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
  v_deal_has_estimate boolean;
  v_from_has_estimate boolean;
  v_fee_percent numeric;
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
  if (v_from.id is null or v_from.company_id <> v_deal.company_id) and exists (
    select 1 from public.deals as other
    where other.contact_ids @> array[p_contact_id]
      and other.id <> v_deal.id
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
    v_deal_has_estimate := nullif(v_deal.amount, 0) is not null
      or num_nulls(v_deal.cases_per_month, v_deal.win_rate_percent, v_deal.average_award, v_deal.fee_percent) = 0;
    v_from_has_estimate := nullif(v_from.amount, 0) is not null
      or num_nulls(v_from.cases_per_month, v_from.win_rate_percent, v_from.average_award, v_from.fee_percent) = 0;
    v_estimate := case
      when v_deal_has_estimate then v_deal
      when v_from_has_estimate then v_from
      when num_nonnulls(v_deal.cases_per_month, v_deal.win_rate_percent, v_deal.average_award) > 0 then v_deal
      else v_from
    end;
    v_fee_percent := coalesce(v_deal.fee_percent, v_from.fee_percent);
    -- set_deal_estimate replaces the amount once all four inputs are set, so a typed amount that gains
    -- a fee gives up its other inputs.
    if nullif(v_estimate.amount, 0) is not null
      and v_estimate.fee_percent is null
      and num_nulls(
        v_fee_percent, v_estimate.cases_per_month, v_estimate.win_rate_percent, v_estimate.average_award
      ) = 0
    then
      v_estimate.cases_per_month := null;
      v_estimate.win_rate_percent := null;
      v_estimate.average_award := null;
    end if;
    update public.deals as deal
    set amount = v_estimate.amount,
      cases_per_month = v_estimate.cases_per_month,
      win_rate_percent = v_estimate.win_rate_percent,
      average_award = v_estimate.average_award,
      fee_percent = v_fee_percent,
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
  v_prior_claims text := coalesce(current_setting('request.jwt.claims', true), '');
  v_prior_sub text := coalesce(current_setting('request.jwt.claim.sub', true), '');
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

  if not v_is_member then
    -- The sales_id default reads auth.uid() for every role, so a stale JWT would own the new deal.
    perform set_config('request.jwt.claims', '', true);
    perform set_config('request.jwt.claim.sub', '', true);
  end if;
  insert into public.deals (name, stage, company_id, contact_ids, sales_id, index, fixture_run_id)
  values (
    concat_ws(' - ', v_from.name, nullif(btrim(concat_ws(' ', v_contact.first_name, v_contact.last_name)), '')),
    'initial', v_from.company_id, array[v_contact.id],
    coalesce(v_contact.sales_id, v_from.sales_id), 0, v_from.fixture_run_id
  )
  returning id into v_new_deal_id;
  if not v_is_member then
    perform set_config('request.jwt.claims', v_prior_claims, true);
    perform set_config('request.jwt.claim.sub', v_prior_sub, true);
  end if;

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

-- A trigger, because a failed CHECK constraint echoes the refused row, which could hold sensitive text.
create or replace function crm_private.enforce_company_vendor()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (new.company_type in ('provider', 'rcm')) is not true then
    raise exception using errcode = '22023', message = 'invalid company type', hint = 'crm_company_type_invalid';
  end if;

  new.vendor_name := nullif(btrim(new.vendor_name, E' \t\r\n'), '');
  new.vendor_handles := nullif(btrim(new.vendor_handles, E' \t\r\n'), '');
  new.vendor_known := nullif(btrim(new.vendor_known, E' \t\r\n'), '');
  new.vendor_source := nullif(btrim(new.vendor_source, E' \t\r\n'), '');

  if new.company_type = 'rcm' and num_nonnulls(
    new.vendor_arrangement, new.vendor_name, new.vendor_type, new.vendor_company_id,
    new.vendor_handles, new.vendor_known, new.vendor_source
  ) > 0 then
    raise exception using
      errcode = '22023', message = 'an RCM company cannot have vendor facts', hint = 'crm_company_vendor_on_rcm';
  end if;

  if new.vendor_arrangement not in ('not_known', 'in_house', 'outside_vendor')
    or new.vendor_type not in ('law_firm', 'rcm_company', 'billing_company', 'other')
    or (new.vendor_arrangement is null
      and num_nonnulls(new.vendor_handles, new.vendor_known, new.vendor_source) > 0)
    or (new.vendor_arrangement is distinct from 'outside_vendor'
      and num_nonnulls(new.vendor_name, new.vendor_type, new.vendor_company_id) > 0)
  then
    raise exception using errcode = '22023', message = 'invalid vendor facts', hint = 'crm_company_vendor_invalid';
  end if;

  if exists (
    select
    from unnest(array[new.vendor_name, new.vendor_handles, new.vendor_known, new.vendor_source]) as fact(value)
    where not crm_private.is_sales_summary(fact.value)
  ) then
    raise exception using errcode = '22023', message = 'invalid vendor text', hint = 'crm_company_vendor_text';
  end if;

  if new.vendor_company_id is not null and new.vendor_company_id is distinct from old.vendor_company_id then
    -- The lock keeps the target an RCM company until this note is saved.
    perform
    from public.companies as vendor
    where vendor.id = new.vendor_company_id
      and vendor.id <> new.id
      and vendor.company_type = 'rcm'
      and vendor.fixture_run_id is not distinct from new.fixture_run_id
    for share;
    if not found then
      raise exception using errcode = '22023', message = 'invalid vendor company', hint = 'crm_company_vendor_target';
    end if;
  end if;

  if old.company_type = 'rcm' and new.company_type = 'provider'
    and exists (select from public.companies where vendor_company_id = new.id)
  then
    raise exception using
      errcode = '22023', message = 'company is recorded as a vendor', hint = 'crm_company_vendor_target';
  end if;

  if new.vendor_arrangement is null then
    new.vendor_learned_on := null;
    new.vendor_recorded_by := null;
  elsif (new.vendor_arrangement, new.vendor_name, new.vendor_type,
      new.vendor_handles, new.vendor_known, new.vendor_source)
    is distinct from (old.vendor_arrangement, old.vendor_name, old.vendor_type,
      old.vendor_handles, old.vendor_known, old.vendor_source)
  then
    new.vendor_learned_on := current_date;
    new.vendor_recorded_by := (select id from public.sales where user_id = auth.uid());
  else
    new.vendor_learned_on := old.vendor_learned_on;
    -- Null once that person is deleted, so the foreign key can clear it.
    new.vendor_recorded_by := (select id from public.sales where id = old.vendor_recorded_by);
  end if;

  return new;
end;
$$;

create or replace function crm_private.promote_rcm_company()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.companies
  set company_type = 'rcm'
  where id = new.rcm_company_id and company_type <> 'rcm';
  return null;
end;
$$;

create or replace function crm_private.lock_deal_participants(p_contact_ids bigint[], p_fixture_run_id text)
returns bigint[]
language sql
security definer
set search_path = ''
as $$
  select array_agg(contact.id order by array_position(p_contact_ids, contact.id))
  from (
    select id
    from public.contacts
    where id = any(p_contact_ids) and fixture_run_id is not distinct from p_fixture_run_id
    order by id
    for key share
  ) as contact;
$$;

-- Locks the customer, so a confirmation cannot miss the setup that is about to reference it.
create or replace function crm_private.propose_customer(
  p_company_id bigint,
  p_contact_ids bigint[],
  p_fixture_run_id text
)
returns public.crm_customers
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_customer public.crm_customers;
begin
  if p_contact_ids is null then
    return null;
  elsif p_company_id is not null then
    insert into public.crm_customers (company_id, name, fixture_run_id)
    select company.id, case when company.name ~ '\S' then company.name end, p_fixture_run_id
    from public.companies as company
    where company.id = p_company_id
      and company.fixture_run_id is not distinct from p_fixture_run_id
      and not exists (select from public.rcm_practice_links where rcm_company_id = company.id)
    on conflict (company_id) do nothing;
    select customer.* into v_customer
    from public.crm_customers as customer
    where customer.company_id = p_company_id
      and not exists (select from public.rcm_practice_links where rcm_company_id = p_company_id)
    for share;
  elsif cardinality(p_contact_ids) = 1 then
    insert into public.crm_customers (contact_id, name, fixture_run_id)
    select contact.id, case when full_name ~ '\S' then btrim(full_name) end, p_fixture_run_id
    from public.contacts as contact, concat_ws(' ', contact.first_name, contact.last_name) as full_name
    where contact.id = p_contact_ids[1]
    on conflict (contact_id) do nothing;
    select customer.* into v_customer
    from public.crm_customers as customer
    where customer.contact_id = p_contact_ids[1]
    for share;
  end if;
  return v_customer;
end;
$$;

create or replace function crm_private.customer_setup_status(p_customer public.crm_customers)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_customer.id is null then 'pending_review'
    when p_customer.name_confirmed_at is not null
      or (p_customer.company_id is not null and p_customer.name is not null) then 'open'
    else 'needs_confirmation'
  end;
$$;

-- SECURITY DEFINER: members cannot write setups.
CREATE OR REPLACE FUNCTION "crm_private"."open_customer_setup"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_prior_reason constant text := coalesce(current_setting('crm.audit_reason', true), '');
  v_owner_id bigint;
  v_participants bigint[];
  v_customer public.crm_customers;
  v_setup_id bigint;
  v_task_id bigint;
begin
  if tg_op = 'UPDATE' and (
    old.stage = 'won' or exists (select from public.crm_customer_setups where deal_id = new.id)
  ) then
    return null;
  end if;

  select member.id into v_owner_id
  from public.sales as member
  where (member.id = new.sales_id or member.user_id = auth.uid())
    and not member.disabled
    and member.fixture_run_id is not distinct from new.fixture_run_id
  order by member.id is not distinct from new.sales_id desc
  limit 1;

  v_participants := crm_private.lock_deal_participants(new.contact_ids, new.fixture_run_id);
  if v_owner_id is not null then
    v_customer := crm_private.propose_customer(new.company_id, v_participants, new.fixture_run_id);
  end if;

  insert into public.crm_customer_setups (deal_id, company_id, customer_id, status, fixture_run_id)
  values (
    new.id, new.company_id, v_customer.id, crm_private.customer_setup_status(v_customer), new.fixture_run_id
  )
  on conflict (deal_id) do nothing
  returning id into v_setup_id;
  if v_setup_id is null or v_owner_id is null or v_participants is null then
    return null;
  end if;

  perform set_config('crm.audit_reason', 'followup_scheduled', true);
  insert into public.tasks (contact_id, deal_id, sales_id, type, text, due_date, fixture_run_id)
  values (
    v_participants[1], new.id, v_owner_id, 'follow-up', 'Start customer setup: ' || new.name,
    now() + interval '1 day', new.fixture_run_id
  )
  returning id into v_task_id;
  perform set_config('crm.audit_reason', v_prior_reason, true);

  update public.crm_customer_setups set followup_task_id = v_task_id where id = v_setup_id;
  return null;
end;
$$;

-- Runs before the contact's tasks are deleted with it. SECURITY DEFINER: the move must not depend on the caller's access.
CREATE OR REPLACE FUNCTION "crm_private"."keep_customer_setup_followup"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_setup record;
  v_contact_id bigint;
begin
  for v_setup in
    select task.id as task_id, deal.contact_ids, deal.fixture_run_id
    from public.crm_customer_setups as setup
    join public.tasks as task on task.id = setup.followup_task_id
    join public.deals as deal on deal.id = setup.deal_id
    where task.contact_id = old.id
      and task.done_date is null
      -- Deleting a practice deletes its contacts before its deals, so the deal is still here but not surviving.
      and (deal.company_id is null or exists (select from public.companies where id = deal.company_id))
  loop
    select contact.id into v_contact_id
    from unnest(v_setup.contact_ids) with ordinality as participant(id, position)
    join public.contacts as contact on contact.id = participant.id
    where contact.id <> old.id and contact.fixture_run_id is not distinct from v_setup.fixture_run_id
    order by participant.position
    limit 1
    for key share of contact;

    if found then
      update public.tasks set contact_id = v_contact_id where id = v_setup.task_id;
    end if;
  end loop;
  return old;
end;
$$;

-- Proposes the customer again from the deal as it is now. A change of version refuses saves read before it.
create or replace function crm_private.reconcile_customer_setups(p_deal_ids bigint[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_deal record;
  v_setup public.crm_customer_setups;
  v_customer public.crm_customers;
begin
  for v_deal in
    select deal.id, deal.company_id, deal.contact_ids, deal.fixture_run_id
    from public.deals as deal
    where deal.id = any(p_deal_ids)
      -- Deleting a practice deletes its contacts before its deals, so the deal is still here but not surviving.
      and (deal.company_id is null or exists (select from public.companies where id = deal.company_id))
    order by deal.id
    for no key update
  loop
    select * into v_setup from public.crm_customer_setups where deal_id = v_deal.id;
    continue when not found;

    v_customer := null;
    -- Without a follow-up the deal closed with no owner or participant, so it stays in review.
    if v_setup.status <> 'pending_review' or v_setup.followup_task_id is not null then
      v_customer := crm_private.propose_customer(
        v_deal.company_id,
        crm_private.lock_deal_participants(v_deal.contact_ids, v_deal.fixture_run_id),
        v_deal.fixture_run_id
      );
    end if;

    update public.crm_customer_setups as setup
    set company_id = v_deal.company_id,
      customer_id = v_customer.id,
      status = crm_private.customer_setup_status(v_customer),
      -- A follow-up deleted with its contact is still referenced here, and the write would be refused.
      followup_task_id = (select id from public.tasks where id = setup.followup_task_id),
      -- The draft names the contacts and customer of the account it was saved for.
      draft = case
        when setup.company_id is distinct from v_deal.company_id
          or (v_deal.company_id is null and setup.customer_id is distinct from v_customer.id) then '{}'
        else setup.draft
      end,
      version = setup.version + 1,
      updated_at = now()
    where setup.id = v_setup.id
      and (setup.company_id, setup.customer_id, setup.status)
        is distinct from (v_deal.company_id, v_customer.id, crm_private.customer_setup_status(v_customer));
  end loop;
end;
$$;

create or replace function crm_private.reconcile_changed_account()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_table_name = 'deals' then
    perform crm_private.reconcile_customer_setups(array[new.id]);
  elsif tg_table_name = 'contacts' then
    perform crm_private.reconcile_customer_setups(array(
      select deal.id
      from public.crm_customer_setups as setup
      join public.deals as deal on deal.id = setup.deal_id
      where deal.contact_ids @> array[old.id]
    ));
  else
    perform crm_private.reconcile_customer_setups(array(
      select setup.deal_id
      from public.crm_customer_setups as setup
      where setup.company_id in (old.rcm_company_id, new.rcm_company_id)
    ));
  end if;
  return null;
end;
$$;

-- SECURITY DEFINER: members cannot write customers. They reach it through a merge, so it repeats the member's scope.
create or replace function crm_private.move_solo_customer(p_loser_id bigint, p_winner_id bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_moved public.crm_customers;
  v_kept public.crm_customers;
begin
  select customer.* into v_moved
  from public.crm_customers as customer
  join public.contacts as winner
    on winner.id = p_winner_id and winner.fixture_run_id is not distinct from customer.fixture_run_id
  where customer.contact_id = p_loser_id
    and (
      auth.uid() is null
      or (crm_private.is_crm_member() and customer.fixture_run_id is not distinct from crm_private.current_fixture_run_id())
    )
  for update of customer;
  if not found then
    return;
  end if;

  select * into v_kept from public.crm_customers where contact_id = p_winner_id for update;
  if not found then
    update public.crm_customers set contact_id = p_winner_id, updated_at = now() where id = v_moved.id;
    return;
  end if;

  if v_kept.name_confirmed_at is null and v_moved.name_confirmed_at is not null then
    update public.crm_customers
    set name = v_moved.name, name_confirmed_at = v_moved.name_confirmed_at, updated_at = now()
    where id = v_kept.id
    returning * into v_kept;
  end if;
  update public.crm_customer_setups as setup
  set customer_id = v_kept.id, status = crm_private.customer_setup_status(v_kept),
    draft = case when setup.customer_id = v_kept.id then setup.draft else '{}' end,
    version = setup.version + 1, updated_at = now()
  where setup.customer_id = v_moved.id
    or (setup.customer_id = v_kept.id and setup.status <> crm_private.customer_setup_status(v_kept));
end;
$$;

create or replace function public.save_customer_setup(
  p_request_key text,
  p_setup_id bigint,
  p_expected_version integer,
  p_draft jsonb
)
returns table (
  setup_id bigint, customer_id bigint, status text, version integer, draft jsonb, replayed boolean
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_is_service constant boolean := crm_private.current_request_principal() like 'service:%';
  v_request_hash text;
  v_claim record;
  v_setup public.crm_customer_setups;
  v_customer public.crm_customers;
  v_name text;
begin
  if (p_setup_id is not null and p_expected_version >= 1) is not true then
    raise exception using errcode = '22023', message = 'invalid customer setup version';
  end if;
  if (
    jsonb_typeof(p_draft) = 'object'
    and octet_length(p_draft::text) <= 16384
    and jsonb_typeof(coalesce(p_draft -> 'customer_name', 'null')) in ('string', 'null')
    and length(coalesce(p_draft ->> 'customer_name', '')) <= 200
    and jsonb_typeof(coalesce(p_draft -> 'confirm_customer_name', 'false')) = 'boolean'
    and jsonb_typeof(coalesce(p_draft -> 'selected_contact_ids', 'null')) in ('array', 'null')
    and not exists (
      select
      from jsonb_array_elements(
        case jsonb_typeof(p_draft -> 'selected_contact_ids')
          when 'array' then p_draft -> 'selected_contact_ids' else '[]'
        end
      ) as selected(contact_id)
      where selected.contact_id::text !~ '^-?[0-9]{1,18}$'
    )
  ) is not true then
    raise exception using
      errcode = '22023', message = 'invalid customer setup draft', hint = 'crm_customer_setup_draft';
  end if;

  v_request_hash := crm_private.request_payload_hash(jsonb_build_object(
    'setup_id', p_setup_id, 'expected_version', p_expected_version, 'draft', p_draft
  ));
  select * into v_claim
  from crm_private.claim_request_key('save_customer_setup', p_request_key, v_request_hash);

  if (p_draft ->> 'confirm_customer_name')::boolean then
    -- Locked before the setup, so overlapping confirmations of one customer queue instead of deadlocking.
    perform
    from public.crm_customers as customer
    where customer.id = (select setup.customer_id from public.crm_customer_setups as setup where setup.id = p_setup_id)
    for update;
  end if;

  select setup.* into v_setup
  from public.crm_customer_setups as setup
  where setup.id = p_setup_id
    and (v_is_service or setup.fixture_run_id is not distinct from crm_private.current_fixture_run_id())
  for update;
  if not found then
    raise exception using
      errcode = '22023', message = 'customer setup not found', hint = 'crm_customer_setup_not_found';
  end if;

  if v_claim.replayed then
    return query select
      v_setup.id, v_setup.customer_id, v_setup.status, v_setup.version, v_setup.draft, true;
    return;
  end if;

  if v_setup.version <> p_expected_version then
    raise exception using
      errcode = '22023', message = 'customer setup changed since it was read', hint = 'crm_customer_setup_conflict';
  end if;

  if (p_draft ->> 'confirm_customer_name')::boolean then
    if v_setup.status = 'pending_review' or v_setup.customer_id is null then
      raise exception using
        errcode = '22023', message = 'customer setup is pending review', hint = 'crm_customer_setup_pending_review';
    end if;

    select customer.* into v_customer
    from public.crm_customers as customer
    where customer.id = v_setup.customer_id
    for update;
    v_name := btrim(case when p_draft ? 'customer_name' then p_draft ->> 'customer_name' else v_customer.name end, E' \t\r\n');
    if (v_name ~ '\S') is not true then
      raise exception using
        errcode = '22023', message = 'customer name is required', hint = 'crm_customer_setup_name_required';
    end if;

    update public.crm_customers as customer
    set name = v_name, name_confirmed_at = now(), updated_at = now()
    where customer.id = v_setup.customer_id;
    v_setup.status := 'open';

    if v_customer.name_confirmed_at is null or v_customer.name <> v_name then
      update public.crm_customer_setups as sibling
      set status = 'open', version = sibling.version + 1, updated_at = now()
      where sibling.customer_id = v_setup.customer_id and sibling.id <> v_setup.id;
    end if;
  end if;

  update public.crm_customer_setups as setup
  set draft = p_draft, status = v_setup.status, version = setup.version + 1, updated_at = now()
  where setup.id = v_setup.id
  returning setup.* into v_setup;

  perform crm_private.complete_request_key(
    'save_customer_setup', p_request_key, v_request_hash, 'crm_customer_setups', v_setup.id, gen_random_uuid()
  );
  return query select
    v_setup.id, v_setup.customer_id, v_setup.status, v_setup.version, v_setup.draft, false;
end;
$$;

create or replace function crm_private.call_aut0_app(
  p_operation text, p_request_id uuid, p_fixture_run_id text
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_script crm_private.aut0_app_simulator;
begin
  if p_fixture_run_id is null then
    raise exception using
      errcode = '22023', message = 'aut0-app has no transport for this record',
      hint = 'crm_customer_setup_transport_unavailable';
  end if;
  if p_request_id is null or (p_operation in ('link_customer', 'invite', 'progress')) is not true then
    raise exception using
      errcode = '22023', message = 'unsupported aut0-app request', hint = 'crm_aut0_app_contract';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('call_aut0_app:' || p_request_id, 0));

  select script.* into v_script
  from crm_private.aut0_app_simulator as script
  where script.request_id = p_request_id
  for update;
  if found then
    if (v_script.fixture_run_id, v_script.operation) is distinct from (p_fixture_run_id, p_operation) then
      raise exception using
        errcode = '22023', message = 'aut0-app request id belongs to another request',
        hint = 'crm_aut0_app_request_conflict';
    end if;
    update crm_private.aut0_app_simulator as script
    set calls = script.calls + 1
    where script.id = v_script.id;
  else
    update crm_private.aut0_app_simulator as script
    set request_id = p_request_id,
      calls = 1,
      response = jsonb_set(script.response, '{request_id}', to_jsonb(p_request_id::text))
    where script.id = (
      select unused.id
      from crm_private.aut0_app_simulator as unused
      where unused.fixture_run_id = p_fixture_run_id
        and unused.operation = p_operation
        and unused.request_id is null
      order by unused.id
      limit 1
      for update skip locked
    )
    returning script.* into v_script;
    if not found then
      raise exception using
        errcode = '22023', message = 'aut0-app has no scripted response for this run',
        hint = 'crm_customer_setup_transport_unavailable';
    end if;
  end if;

  return case when v_script.mode = 'immediate' then v_script.response end;
end;
$$;

CREATE OR REPLACE FUNCTION "public"."record_aut0_app_response"("p_response" "jsonb") RETURNS "public"."crm_customer_setup_requests"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_customer_id bigint;
  v_customer public.crm_customers;
  v_request public.crm_customer_setup_requests;
  v_org_id constant text := p_response ->> 'org_id';
begin
  if not crm_private.is_aut0_app_response(p_response) then
    raise exception using
      errcode = '22023', message = 'invalid aut0-app response', hint = 'crm_aut0_app_contract';
  end if;

  select request.customer_id into v_customer_id
  from public.crm_customer_setup_requests as request
  where request.request_id = (p_response ->> 'request_id')::uuid
    and request.kind = p_response ->> 'operation';
  if not found then
    raise exception using
      errcode = '22023', message = 'aut0-app response has no matching request', hint = 'crm_aut0_app_request_unknown';
  end if;

  select * into v_customer from public.crm_customers where id = v_customer_id for update;
  select * into v_request
  from public.crm_customer_setup_requests
  where request_id = (p_response ->> 'request_id')::uuid
  for update;
  if v_request.kind = 'link_customer' and coalesce(v_request.app_org_id, v_customer.app_org_id) <> v_org_id then
    raise exception using
      errcode = '22023', message = 'customer is linked to another aut0-app org', hint = 'crm_aut0_app_org_conflict';
  end if;
  if v_request.state <> 'pending' then
    return v_request;
  end if;

  if v_request.kind = 'link_customer' and p_response ->> 'result' = 'succeeded' then
    begin
      update public.crm_customers
      set app_org_id = v_org_id, app_linked_at = now(), updated_at = now()
      where id = v_customer.id and app_org_id is null;
    exception when unique_violation then
      raise exception using
        errcode = '22023', message = 'aut0-app org is linked to another customer', hint = 'crm_aut0_app_org_conflict';
    end;
  end if;

  update public.crm_customer_setup_requests
  set state = p_response ->> 'result',
    failure_code = p_response ->> 'failure_code',
    app_org_id = v_org_id,
    org_status = p_response ->> 'org_status',
    settled_at = now()
  where id = v_request.id
  returning * into v_request;
  return v_request;
end;
$$;

CREATE OR REPLACE FUNCTION "crm_private"."apply_aut0_app_progress"("p_response" "jsonb", "p_expected_customer_id" bigint DEFAULT NULL::bigint) RETURNS TABLE("customer_id" bigint, "app_org_id" "text", "app_progress_seq" bigint, "applied" boolean)
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
declare
  v_org_id constant text := p_response ->> 'org_id';
  v_sequence bigint;
  v_customer public.crm_customers;
begin
  if (
    crm_private.is_aut0_app_response(p_response)
    and p_response ->> 'operation' = 'progress' and p_response ->> 'result' = 'succeeded'
  ) is not true then
    raise exception using
      errcode = '22023', message = 'invalid aut0-app progress', hint = 'crm_aut0_app_contract';
  end if;
  v_sequence := (p_response ->> 'sequence')::bigint;

  if p_expected_customer_id is null then
    select customer.* into v_customer
    from public.crm_customers as customer
    where customer.app_org_id = v_org_id
    for update;
    if not found then
      raise exception using
        errcode = '22023', message = 'aut0-app org is not linked to a customer', hint = 'crm_aut0_app_org_unknown';
    end if;
  else
    select customer.* into v_customer
    from public.crm_customers as customer
    where customer.id = p_expected_customer_id
    for update;
    if v_customer.app_org_id is distinct from v_org_id then
      raise exception using
        errcode = '22023', message = 'aut0-app progress is for another org', hint = 'crm_aut0_app_org_conflict';
    end if;
  end if;

  if v_sequence <= v_customer.app_progress_seq then
    return query select v_customer.id, v_customer.app_org_id, v_customer.app_progress_seq, false;
    return;
  end if;

  perform
  from public.crm_customer_setups as setup
  where setup.customer_id = v_customer.id
  order by setup.id
  for update;
  perform
  from public.crm_customer_setup_requests as request
  where request.customer_id = v_customer.id and request.kind = 'invite' and request.state = 'succeeded'
  order by request.id
  for update;

  update public.crm_customers as customer
  set app_progress_seq = v_sequence, updated_at = now()
  where customer.id = v_customer.id;

  update public.crm_customer_setup_requests as request
  set accepted_at = merged.accepted_at, onboarded_at = merged.onboarded_at, first_used_at = merged.first_used_at
  from (
    select
      invite.id,
      least(invite.accepted_at, case when person.accepted_at >= invite.requested_at then person.accepted_at end)
        as accepted_at,
      least(invite.onboarded_at, case when person.onboarded_at >= invite.requested_at then person.onboarded_at end)
        as onboarded_at,
      least(invite.first_used_at, case when person.first_used_at >= invite.requested_at then person.first_used_at end)
        as first_used_at
    from jsonb_to_recordset(p_response -> 'progress') as person(
      contact_id bigint, accepted_at timestamptz, onboarded_at timestamptz, first_used_at timestamptz
    )
    join public.crm_customer_setup_requests as invite on invite.contact_id = person.contact_id
    where invite.customer_id = v_customer.id and invite.kind = 'invite' and invite.state = 'succeeded'
  ) as merged
  where request.id = merged.id
    and (request.accepted_at, request.onboarded_at, request.first_used_at)
      is distinct from (merged.accepted_at, merged.onboarded_at, merged.first_used_at);

  update public.crm_customer_setups as setup
  set invited_at = reached.invited_at, accepted_at = reached.accepted_at, onboarded_on = reached.onboarded_on,
    first_used_on = reached.first_used_on, updated_at = now()
  from (
    select
      invited.id,
      least(invited.invited_at, min(invite.settled_at)) as invited_at,
      least(invited.accepted_at, min(invite.accepted_at)) as accepted_at,
      least(invited.onboarded_on, min((invite.onboarded_at at time zone 'UTC')::date)) as onboarded_on,
      least(invited.first_used_on, min((invite.first_used_at at time zone 'UTC')::date)) as first_used_on
    from public.crm_customer_setups as invited
    join public.crm_customer_setup_requests as invite
      on invite.setup_id = invited.id and invite.customer_id = invited.customer_id
    where invited.customer_id = v_customer.id and invite.kind = 'invite' and invite.state = 'succeeded'
    group by invited.id
  ) as reached
  where setup.id = reached.id
    and (setup.invited_at, setup.accepted_at, setup.onboarded_on, setup.first_used_on)
      is distinct from (reached.invited_at, reached.accepted_at, reached.onboarded_on, reached.first_used_on);

  return query select v_customer.id, v_customer.app_org_id, v_sequence, true;
end;
$$;

CREATE OR REPLACE FUNCTION "public"."record_aut0_app_progress"("p_response" "jsonb") RETURNS TABLE("customer_id" bigint, "app_org_id" "text", "app_progress_seq" bigint, "applied" boolean)
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  select progress.customer_id, progress.app_org_id, progress.app_progress_seq, progress.applied
  from crm_private.apply_aut0_app_progress(p_response) as progress;
$$;

CREATE OR REPLACE FUNCTION "crm_private"."derive_customer_setup_milestones"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  select
    min(invite.settled_at),
    min(invite.accepted_at),
    min((invite.onboarded_at at time zone 'UTC')::date),
    min((invite.first_used_at at time zone 'UTC')::date)
  into new.invited_at, new.accepted_at, new.onboarded_on, new.first_used_on
  from public.crm_customer_setup_requests as invite
  join public.crm_customers as customer on customer.id = invite.customer_id
  where invite.setup_id = new.id and invite.customer_id = new.customer_id and invite.kind = 'invite'
    and invite.state = 'succeeded' and customer.app_progress_seq > 0;
  return new;
end;
$$;

-- SECURITY DEFINER: members cannot write customers or requests. Each call returns the customer's current link,
-- and a pending request is resent under its own id. A key names the customer it linked, and replays only for it.
CREATE OR REPLACE FUNCTION "public"."execute_customer_setup"("p_request_key" "text", "p_setup_id" bigint, "p_expected_version" integer) RETURNS TABLE("setup_id" bigint, "customer_id" bigint, "link_state" "text", "app_org_id" "text", "request_id" "uuid", "replayed" boolean)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_request_hash text;
  v_claim record;
  v_setup public.crm_customer_setups;
  v_customer public.crm_customers;
  v_request public.crm_customer_setup_requests;
  v_response jsonb;
  v_org_id text;
begin
  if not crm_private.is_crm_member()
    or 'agent' in (auth.jwt() -> 'app_metadata' ->> 'actor_type', auth.jwt() -> 'app_metadata' ->> 'crm_role')
    or not exists (
      select 1
      from auth.users as account
      where account.id = auth.uid()
        and account.raw_app_meta_data ->> 'actor_type' is distinct from 'agent'
        and account.raw_app_meta_data ->> 'crm_role' is distinct from 'agent'
        and account.deleted_at is null
        and (account.banned_until is null or account.banned_until <= now())
    )
  then
    raise exception using
      errcode = '42501', message = 'only a CRM teammate can link a customer', hint = 'crm_customer_setup_forbidden';
  end if;
  if (p_setup_id is not null and p_expected_version >= 1) is not true then
    raise exception using errcode = '22023', message = 'invalid customer setup version';
  end if;

  v_request_hash := crm_private.request_payload_hash(jsonb_build_object(
    'setup_id', p_setup_id, 'expected_version', p_expected_version
  ));
  select * into v_claim
  from crm_private.claim_request_key('execute_customer_setup', p_request_key, v_request_hash);

  -- Locked before the setup, in the order that saving a setup and merging contacts use.
  perform
  from public.crm_customers as customer
  where customer.id = (select setup.customer_id from public.crm_customer_setups as setup where setup.id = p_setup_id)
  for update;
  select setup.* into v_setup
  from public.crm_customer_setups as setup
  where setup.id = p_setup_id
    and setup.fixture_run_id is not distinct from crm_private.current_fixture_run_id()
  for update;
  if not found then
    raise exception using
      errcode = '22023', message = 'customer setup not found', hint = 'crm_customer_setup_not_found';
  end if;
  if v_claim.replayed and v_claim.result_entity_id is distinct from v_setup.customer_id then
    raise exception using
      errcode = '22023', message = 'customer setup changed since it was read', hint = 'crm_customer_setup_conflict';
  end if;
  select customer.* into v_customer
  from public.crm_customers as customer
  where customer.id = v_setup.customer_id
  for update;

  select request.* into v_request
  from public.crm_customer_setup_requests as request
  where request.customer_id = v_setup.customer_id and request.kind = 'link_customer'
  order by request.attempt desc
  limit 1
  for update;
  v_org_id := coalesce(v_customer.app_org_id, v_request.app_org_id);

  if v_org_id is null and not v_claim.replayed then
    if v_request.state is distinct from 'pending' then
      if v_setup.version <> p_expected_version then
        raise exception using
          errcode = '22023', message = 'customer setup changed since it was read', hint = 'crm_customer_setup_conflict';
      end if;
      if v_setup.status <> 'open' or v_setup.customer_id is null then
        raise exception using
          errcode = '22023', message = 'customer setup is not confirmed', hint = 'crm_customer_setup_not_ready';
      end if;

      insert into public.crm_customer_setup_requests as request (
        setup_id, customer_id, kind, attempt, requested_by_sales_id, fixture_run_id
      ) values (
        v_setup.id, v_setup.customer_id, 'link_customer', coalesce(v_request.attempt, 0) + 1,
        (select member.id from public.sales as member where member.user_id = auth.uid()), v_setup.fixture_run_id
      )
      returning request.* into v_request;
    end if;

    v_response := crm_private.call_aut0_app('link_customer', v_request.request_id, v_request.fixture_run_id);
    if v_response is not null then
      select * into v_request from public.record_aut0_app_response(v_response);
      v_org_id := v_request.app_org_id;
    end if;
  end if;

  if not v_claim.replayed then
    perform crm_private.complete_request_key(
      'execute_customer_setup', p_request_key, v_request_hash, 'crm_customers', v_setup.customer_id,
      coalesce(v_request.request_id, gen_random_uuid())
    );
  end if;
  return query select
    v_setup.id, v_setup.customer_id,
    case when v_org_id is null then v_request.state else 'linked' end,
    v_org_id,
    case when v_org_id is null or v_request.state <> 'failed' then v_request.request_id end,
    v_claim.replayed;
end;
$$;

-- The approver role comes from auth.users, because a JWT outlives a revoked role.
CREATE OR REPLACE FUNCTION "crm_private"."is_customer_setup_approver"() RETURNS boolean
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  select crm_private.is_crm_member()
    and auth.jwt() -> 'app_metadata' ->> 'actor_type' is distinct from 'agent'
    and auth.jwt() -> 'app_metadata' ->> 'crm_role' is distinct from 'agent'
    and exists (
      select 1
      from auth.users as account
      where account.id = auth.uid()
        and account.raw_app_meta_data ->> 'crm_role' = 'approver'
        and account.raw_app_meta_data ->> 'actor_type' is distinct from 'agent'
        and account.deleted_at is null
        and (account.banned_until is null or account.banned_until <= now())
    );
$$;

-- Every send and resend goes through here, so a restriction added since the request was opened blocks it.
CREATE OR REPLACE FUNCTION "crm_private"."deliver_customer_setup_invitation"("p_request" "public"."crm_customer_setup_requests") RETURNS "public"."crm_customer_setup_requests"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
declare
  v_request public.crm_customer_setup_requests := p_request;
  v_response jsonb;
begin
  if exists (
    select 1
    from crm_private.contact_merge_chain(p_request.contact_id) as merged(contact_id)
    join public.contact_restrictions as restriction on restriction.contact_id = merged.contact_id
  ) then
    update public.crm_customer_setup_requests as request
    set state = 'blocked', failure_code = 'contact_restricted', settled_at = now()
    where request.id = p_request.id
    returning request.* into v_request;
    return v_request;
  end if;

  v_response := crm_private.call_aut0_app('invite', p_request.request_id, p_request.fixture_run_id);
  if v_response is not null then
    select * into v_request from public.record_aut0_app_response(v_response);
  end if;
  return v_request;
end;
$$;

CREATE OR REPLACE FUNCTION "crm_private"."invite_customer_setup_contact"("p_setup" "public"."crm_customer_setups", "p_contact_id" bigint, "p_attempt" integer, "p_sales_id" bigint) RETURNS "public"."crm_customer_setup_requests"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
declare
  v_request public.crm_customer_setup_requests;
begin
  insert into public.crm_customer_setup_requests as request (
    setup_id, customer_id, kind, contact_id, attempt, requested_by_sales_id, fixture_run_id
  ) values (
    p_setup.id, p_setup.customer_id, 'invite', p_contact_id, p_attempt, p_sales_id, p_setup.fixture_run_id
  )
  returning request.* into v_request;
  return crm_private.deliver_customer_setup_invitation(v_request);
end;
$$;

-- Returns the latest outcome of everyone invited from the setup for its current customer. A new key resends a selected
-- person's pending invitation under its own id. A replayed key sends nothing, and replays only for the customer it
-- invited people to.
CREATE OR REPLACE FUNCTION "public"."send_customer_setup_invitations"("p_request_key" "text", "p_setup_id" bigint, "p_expected_version" integer) RETURNS TABLE("setup_id" bigint, "contact_id" bigint, "state" "text", "attempt" integer, "request_id" "uuid", "failure_code" "text", "settled_at" timestamp with time zone, "replayed" boolean)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_request_hash text;
  v_claim record;
  v_setup public.crm_customer_setups;
  v_app_org_id text;
  v_selection jsonb;
  v_selected_ids bigint[];
  v_new_ids bigint[];
  v_sales_id bigint;
  v_contact_id bigint;
  v_request public.crm_customer_setup_requests;
begin
  if not crm_private.is_customer_setup_approver() then
    raise exception using
      errcode = '42501', message = 'only a designated approver can send setup invitations',
      hint = 'crm_setup_invitation_forbidden';
  end if;
  if (p_setup_id is not null and p_expected_version >= 1) is not true then
    raise exception using errcode = '22023', message = 'invalid customer setup version';
  end if;

  v_request_hash := crm_private.request_payload_hash(jsonb_build_object(
    'setup_id', p_setup_id, 'expected_version', p_expected_version
  ));
  select * into v_claim
  from crm_private.claim_request_key('send_customer_setup_invitations', p_request_key, v_request_hash);

  perform
  from public.crm_customers as customer
  where customer.id = (select setup.customer_id from public.crm_customer_setups as setup where setup.id = p_setup_id)
  for update;
  select setup.* into v_setup
  from public.crm_customer_setups as setup
  where setup.id = p_setup_id
    and setup.fixture_run_id is not distinct from crm_private.current_fixture_run_id()
  for update;
  if not found then
    raise exception using
      errcode = '22023', message = 'customer setup not found', hint = 'crm_customer_setup_not_found';
  end if;
  if v_claim.replayed and v_claim.result_entity_id is distinct from v_setup.customer_id then
    raise exception using
      errcode = '22023', message = 'customer setup changed since it was read', hint = 'crm_customer_setup_conflict';
  end if;

  if not v_claim.replayed then
    if v_setup.status <> 'open' or v_setup.customer_id is null then
      raise exception using
        errcode = '22023', message = 'customer setup is not confirmed', hint = 'crm_customer_setup_not_ready';
    end if;
    select customer.app_org_id into v_app_org_id
    from public.crm_customers as customer
    where customer.id = v_setup.customer_id
    for update;
    if v_app_org_id is null then
      raise exception using
        errcode = '22023', message = 'customer is not linked to aut0-app', hint = 'crm_setup_invitation_not_linked';
    end if;

    v_selection := case jsonb_typeof(v_setup.draft -> 'selected_contact_ids')
      when 'array' then v_setup.draft -> 'selected_contact_ids' else '[]'
    end;
    if exists (
      select from jsonb_array_elements(v_selection) as selected(contact_id)
      where selected.contact_id::text !~ '^-?[0-9]{1,18}$'
    ) then
      raise exception using
        errcode = '22023', message = 'invalid customer setup draft', hint = 'crm_customer_setup_draft';
    end if;
    select array_agg(distinct selected.contact_id::bigint order by selected.contact_id::bigint) into v_selected_ids
    from jsonb_array_elements(v_selection) as selected(contact_id);
    if v_selected_ids is null then
      raise exception using
        errcode = '22023', message = 'nobody is selected for an invitation', hint = 'crm_setup_invitation_none_selected';
    end if;
    if not v_selected_ids <@ (
      select summary.candidate_contact_ids
      from public.crm_customer_setups_summary as summary
      where summary.id = v_setup.id
    ) then
      raise exception using
        errcode = '22023', message = 'a selected person does not belong to this customer',
        hint = 'crm_setup_invitation_not_candidate';
    end if;
    v_new_ids := array(
      select unnest(v_selected_ids)
      except
      select request.contact_id
      from public.crm_customer_setup_requests as request
      where request.setup_id = v_setup.id and request.kind = 'invite' and request.customer_id = v_setup.customer_id
    );
    if v_setup.version <> p_expected_version and v_new_ids <> '{}' then
      raise exception using
        errcode = '22023', message = 'customer setup changed since it was read', hint = 'crm_customer_setup_conflict';
    end if;
    if exists (
      select from public.crm_customer_setup_requests as request
      where request.setup_id = v_setup.id and request.kind = 'invite' and request.contact_id = any(v_new_ids)
        and request.state in ('pending', 'succeeded')
    ) then
      raise exception using
        errcode = '22023', message = 'a selected person was already invited for the previous customer of this setup',
        hint = 'crm_setup_invitation_customer_changed';
    end if;

    select member.id into v_sales_id from public.sales as member where member.user_id = auth.uid();
    foreach v_contact_id in array v_selected_ids loop
      select request.* into v_request
      from public.crm_customer_setup_requests as request
      where request.setup_id = v_setup.id and request.kind = 'invite' and request.contact_id = v_contact_id
        and request.customer_id = v_setup.customer_id
      order by request.attempt desc
      limit 1
      for update;
      if not found then
        -- Attempts are numbered per setup and person, whichever customer they were for.
        perform crm_private.invite_customer_setup_contact(v_setup, v_contact_id, (
          select coalesce(max(request.attempt), 0) + 1
          from public.crm_customer_setup_requests as request
          where request.setup_id = v_setup.id and request.kind = 'invite' and request.contact_id = v_contact_id
        ), v_sales_id);
      elsif v_request.state = 'pending' then
        perform crm_private.deliver_customer_setup_invitation(v_request);
      end if;
    end loop;

    perform crm_private.complete_request_key(
      'send_customer_setup_invitations', p_request_key, v_request_hash, 'crm_customers', v_setup.customer_id,
      gen_random_uuid()
    );
  end if;

  return query
  select distinct on (request.contact_id)
    request.setup_id, request.contact_id, request.state, request.attempt, request.request_id, request.failure_code,
    request.settled_at, v_claim.replayed
  from public.crm_customer_setup_requests as request
  where request.setup_id = v_setup.id and request.kind = 'invite' and request.customer_id = v_setup.customer_id
  order by request.contact_id, request.attempt desc;
end;
$$;

-- Invites a person again after a failed invitation, as a new attempt. A replayed key returns that attempt and sends
-- nothing.
CREATE OR REPLACE FUNCTION "public"."retry_customer_setup_invitation"("p_request_key" "text", "p_setup_id" bigint, "p_contact_id" bigint) RETURNS TABLE("setup_id" bigint, "contact_id" bigint, "state" "text", "attempt" integer, "request_id" "uuid", "failure_code" "text", "settled_at" timestamp with time zone, "replayed" boolean)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_request_hash text;
  v_claim record;
  v_customer_id bigint;
  v_setup public.crm_customer_setups;
  v_app_org_id text;
  v_latest public.crm_customer_setup_requests;
  v_last_attempt integer;
  v_has_live_request boolean;
  v_request_id uuid;
begin
  if not crm_private.is_customer_setup_approver() then
    raise exception using
      errcode = '42501', message = 'only a designated approver can retry setup invitations',
      hint = 'crm_setup_invitation_forbidden';
  end if;
  if p_setup_id is null or p_contact_id is null then
    raise exception using errcode = '22023', message = 'a setup and a person are required';
  end if;

  -- Read before any lock, so a move to another customer during a wait is refused below.
  select setup.customer_id into v_customer_id from public.crm_customer_setups as setup where setup.id = p_setup_id;

  v_request_hash := crm_private.request_payload_hash(jsonb_build_object(
    'setup_id', p_setup_id, 'contact_id', p_contact_id
  ));
  select * into v_claim
  from crm_private.claim_request_key('retry_customer_setup_invitation', p_request_key, v_request_hash);

  perform
  from public.crm_customers as customer
  where customer.id = v_customer_id
  for update;
  select setup.* into v_setup
  from public.crm_customer_setups as setup
  where setup.id = p_setup_id
    and setup.fixture_run_id is not distinct from crm_private.current_fixture_run_id()
  for update;
  if not found then
    raise exception using
      errcode = '22023', message = 'customer setup not found', hint = 'crm_customer_setup_not_found';
  end if;

  if v_claim.replayed then
    if v_claim.result_entity_id is distinct from v_setup.customer_id then
      raise exception using
        errcode = '22023', message = 'customer setup changed since it was read', hint = 'crm_customer_setup_conflict';
    end if;
    v_request_id := v_claim.correlation_id;
  else
    if v_setup.customer_id is distinct from v_customer_id then
      raise exception using
        errcode = '22023', message = 'customer setup changed since it was read', hint = 'crm_customer_setup_conflict';
    end if;
    if v_setup.status <> 'open' or v_setup.customer_id is null then
      raise exception using
        errcode = '22023', message = 'customer setup is not confirmed', hint = 'crm_customer_setup_not_ready';
    end if;
    select customer.app_org_id into v_app_org_id
    from public.crm_customers as customer
    where customer.id = v_setup.customer_id
    for update;
    if v_app_org_id is null then
      raise exception using
        errcode = '22023', message = 'customer is not linked to aut0-app', hint = 'crm_setup_invitation_not_linked';
    end if;

    select request.* into v_latest
    from public.crm_customer_setup_requests as request
    where request.setup_id = v_setup.id and request.kind = 'invite' and request.contact_id = p_contact_id
      and request.customer_id = v_setup.customer_id
    order by request.attempt desc
    limit 1
    for update;
    if not found then
      raise exception using
        errcode = '22023', message = 'this person has no invitation to retry', hint = 'crm_setup_invitation_not_found';
    elsif v_latest.state = 'pending' then
      raise exception using
        errcode = '22023', message = 'the invitation is still pending', hint = 'crm_setup_invitation_pending';
    elsif v_latest.state = 'succeeded' then
      raise exception using
        errcode = '22023', message = 'the invitation was already sent', hint = 'crm_setup_invitation_sent';
    elsif v_latest.state = 'blocked' then
      raise exception using
        errcode = '22023', message = 'the invitation is blocked', hint = 'crm_setup_invitation_blocked';
    end if;

    -- Attempts are numbered per setup and person, whichever customer they were for.
    select max(request.attempt), bool_or(request.state in ('pending', 'succeeded'))
    into v_last_attempt, v_has_live_request
    from public.crm_customer_setup_requests as request
    where request.setup_id = v_setup.id and request.kind = 'invite' and request.contact_id = p_contact_id;
    if v_has_live_request then
      raise exception using
        errcode = '22023', message = 'this person was already invited for another customer of this setup',
        hint = 'crm_setup_invitation_customer_changed';
    end if;
    if not exists (
      select from public.crm_customer_setups_summary as summary
      where summary.id = v_setup.id and p_contact_id = any(summary.candidate_contact_ids)
    ) then
      raise exception using
        errcode = '22023', message = 'this person does not belong to this customer',
        hint = 'crm_setup_invitation_not_candidate';
    end if;

    select invited.request_id into v_request_id
    from crm_private.invite_customer_setup_contact(
      v_setup, p_contact_id, v_last_attempt + 1,
      (select member.id from public.sales as member where member.user_id = auth.uid())
    ) as invited;
    perform crm_private.complete_request_key(
      'retry_customer_setup_invitation', p_request_key, v_request_hash, 'crm_customers', v_setup.customer_id,
      v_request_id
    );
  end if;

  return query
  select
    request.setup_id, request.contact_id, request.state, request.attempt, request.request_id, request.failure_code,
    request.settled_at, v_claim.replayed
  from public.crm_customer_setup_requests as request
  where request.request_id = v_request_id;
end;
$$;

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

create or replace function crm_private.report_totals(p_run_id text)
returns table (
  report_mode text,
  fixture_run_id text,
  company_count bigint,
  contact_count bigint,
  deal_count bigint,
  deal_amount bigint,
  won_deal_count bigint,
  won_deal_amount bigint,
  contact_note_count bigint,
  deal_note_count bigint,
  task_count bigint,
  open_task_count bigint,
  activity_count bigint
)
language sql
stable
set search_path = ''
as $$
  with deal as (
    select
      count(*) as total,
      coalesce(sum(d.amount), 0)::bigint as amount,
      count(*) filter (where d.stage = 'won') as won_total,
      coalesce(sum(d.amount) filter (where d.stage = 'won'), 0)::bigint as won_amount
    from public.deals d
    where d.fixture_run_id is not distinct from p_run_id
  ),
  task as (
    select count(*) as total, count(*) filter (where t.done_date is null) as open_total
    from public.tasks t
    where t.fixture_run_id is not distinct from p_run_id
  ),
  company as (
    select count(*) as total from public.companies c where c.fixture_run_id is not distinct from p_run_id
  ),
  contact as (
    select count(*) as total from public.contacts c where c.fixture_run_id is not distinct from p_run_id
  ),
  contact_note as (
    select count(*) as total from public.contact_notes n where n.fixture_run_id is not distinct from p_run_id
  ),
  deal_note as (
    select count(*) as total from public.deal_notes n where n.fixture_run_id is not distinct from p_run_id
  )
  select
    case when p_run_id is null then 'default' else 'test' end,
    p_run_id,
    company.total,
    contact.total,
    deal.total,
    deal.amount,
    deal.won_total,
    deal.won_amount,
    contact_note.total,
    deal_note.total,
    task.total,
    task.open_total,
    company.total + contact.total + deal.total + contact_note.total + deal_note.total
  from company, contact, deal, contact_note, deal_note, task;
$$;

create or replace function crm_private.current_request_principal()
returns text
language plpgsql
stable
set search_path = ''
as $$
declare
  v_role text := coalesce(nullif(current_setting('role', true), ''), 'none');
  v_actor_id text;
begin
  if v_role = 'authenticated' and auth.uid() is not null and crm_private.is_crm_member() then
    return 'user:' || auth.uid()::text;
  end if;

  if v_role = 'service_role' or (v_role = 'none' and session_user = 'postgres') then
    v_actor_id := coalesce(nullif(current_setting('crm.audit_actor_id', true), ''), 'system');
    if v_actor_id !~ '^[A-Za-z0-9][A-Za-z0-9._:@-]{0,63}$' then
      raise exception using errcode = '22023', message = 'invalid crm.audit_actor_id';
    end if;
    return 'service:' || v_actor_id;
  end if;

  raise exception using errcode = '42501', message = 'unauthorized caller';
end;
$$;

create or replace function crm_private.request_payload_hash(p_payload jsonb)
returns text
language plpgsql
immutable
set search_path = ''
as $$
begin
  if jsonb_typeof(p_payload) is distinct from 'object' then
    raise exception using errcode = '22023', message = 'invalid command payload';
  end if;

  return encode(extensions.digest(convert_to(p_payload::text, 'UTF8'), 'sha256'), 'hex');
end;
$$;

create or replace function crm_private.claim_request_key(
  p_operation text,
  p_request_key text,
  p_request_hash text
)
returns table (
  replayed boolean,
  result_entity_type text,
  result_entity_id bigint,
  correlation_id uuid
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_principal_id text := crm_private.current_request_principal();
  v_claimed public.crm_request_keys;
begin
  if (
    p_operation ~ '^[a-z][a-z0-9_]{1,63}$'
    and p_request_key ~ '^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$'
    and p_request_hash ~ '^[0-9a-f]{64}$'
  ) is not true then
    raise exception using errcode = '22023', message = 'invalid request key';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    jsonb_build_array('crm_request_key', v_principal_id, p_operation, p_request_key)::text, 0
  ));

  select keys.* into v_claimed
  from public.crm_request_keys as keys
  where keys.principal_id = v_principal_id
    and keys.operation = p_operation
    and keys.request_key = p_request_key;

  if not found then
    return query select false, null::text, null::bigint, null::uuid;
    return;
  end if;

  if v_claimed.request_hash <> p_request_hash then
    raise exception using
      errcode = '23505',
      message = 'request key conflict: input differs from original request',
      hint = 'crm_request_key_conflict';
  end if;

  return query select
    true, v_claimed.result_entity_type, v_claimed.result_entity_id, v_claimed.correlation_id;
end;
$$;

create or replace function crm_private.complete_request_key(
  p_operation text,
  p_request_key text,
  p_request_hash text,
  p_result_entity_type text,
  p_result_entity_id bigint,
  p_correlation_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.crm_request_keys (
    principal_id, operation, request_key, request_hash,
    result_entity_type, result_entity_id, correlation_id
  ) values (
    crm_private.current_request_principal(), p_operation, p_request_key, p_request_hash,
    p_result_entity_type, p_result_entity_id, p_correlation_id
  );
exception
  when unique_violation then
    raise exception using
      errcode = '23505',
      message = 'request key conflict: key already completed',
      hint = 'crm_request_key_conflict';
  when check_violation or not_null_violation then
    raise exception using errcode = '22023', message = 'invalid request key result';
end;
$$;

create or replace function crm_private.assert_command_payload(p_operation text, p_payload jsonb)
returns void
language plpgsql
stable
set search_path = ''
as $$
declare
  v_required text[];
  v_optional text[];
begin
  case p_operation
    when 'create_contact' then
      v_required := array['first_name'];
      v_optional := array['last_name', 'title', 'company_id', 'status', 'background'];
    when 'create_task' then
      v_required := array['contact_id', 'text', 'due_date'];
      v_optional := array['type', 'deal_id', 'sales_id'];
    when 'reschedule_task' then
      v_required := array['task_id', 'due_date'];
      v_optional := '{}';
    when 'complete_task' then
      v_required := array['task_id'];
      v_optional := '{}';
    when 'update_contact' then
      v_required := array['contact_id'];
      v_optional := array['first_name', 'last_name', 'title', 'company_id', 'status', 'background'];
    else
      raise exception using errcode = '22023', message = 'invalid command operation';
  end case;

  if not p_payload ?& v_required
    or (p_operation = 'update_contact' and not p_payload ?| v_optional)
    or exists (
      select 1
      from jsonb_each(p_payload) as field
      where field.key <> all (v_required || v_optional)
        or not case
          when jsonb_typeof(field.value) = 'null' then
            field.key <> all (v_required || array['first_name'])
          when field.key in ('contact_id', 'company_id', 'deal_id', 'sales_id', 'task_id') then
            jsonb_typeof(field.value) = 'number' and field.value::text ~ '^[1-9][0-9]{0,17}$'
          when field.key in ('first_name', 'text') then
            jsonb_typeof(field.value) = 'string' and field.value #>> '{}' ~ '\S'
          when field.key = 'due_date' then
            jsonb_typeof(field.value) = 'string' and field.value #>> '{}'
              ~ '^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$'
          else jsonb_typeof(field.value) = 'string'
        end
    )
  then
    raise exception using errcode = '22023', message = 'invalid command payload';
  end if;

  if p_payload ? 'due_date' then
    begin
      perform (p_payload ->> 'due_date')::timestamptz;
    exception when data_exception then
      raise exception using errcode = '22023', message = 'invalid command payload';
    end;
  end if;
end;
$$;

create or replace function public.execute_crm_command(
  p_request_key text,
  p_operation text,
  p_payload jsonb
)
returns table (
  result_entity_type text,
  result_entity_id bigint,
  correlation_id uuid,
  replayed boolean
)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_prior_correlation text := coalesce(current_setting('crm.audit_correlation_id', true), '');
  v_prior_reason text := coalesce(current_setting('crm.audit_reason', true), '');
  v_prior_claims text := coalesce(current_setting('request.jwt.claims', true), '');
  v_prior_sub text := coalesce(current_setting('request.jwt.claim.sub', true), '');
  v_is_service boolean;
  v_request_hash text;
  v_claim record;
  v_entity_type text;
  v_entity_id bigint;
  v_owner_id bigint;
  v_correlation_id uuid := gen_random_uuid();
begin
  v_is_service := crm_private.current_request_principal() like 'service:%';
  v_request_hash := crm_private.request_payload_hash(p_payload);

  select * into v_claim
  from crm_private.claim_request_key(p_operation, p_request_key, v_request_hash);
  if v_claim.replayed then
    return query select
      v_claim.result_entity_type, v_claim.result_entity_id, v_claim.correlation_id, true;
    return;
  end if;
  -- After the replay, so a request saved under an earlier payload rule can still be repeated.
  perform crm_private.assert_command_payload(p_operation, p_payload);

  perform set_config('crm.audit_correlation_id', v_correlation_id::text, true);
  perform set_config('crm.audit_reason', case p_operation
    when 'create_contact' then 'record_created'
    when 'create_task' then 'followup_scheduled'
    when 'reschedule_task' then 'followup_rescheduled'
    when 'complete_task' then 'followup_completed'
    when 'update_contact' then 'record_updated'
  end, true);
  -- The sales_id and fixture_run_id defaults read auth.uid() for every role, so
  -- a stale JWT would stamp its user on a service write.
  if v_is_service then
    perform set_config('request.jwt.claims', '', true);
    perform set_config('request.jwt.claim.sub', '', true);
  end if;

  case p_operation
    when 'create_contact' then
      v_entity_type := 'contacts';
      insert into public.contacts (
        first_name, last_name, title, company_id, status, background,
        first_seen, last_seen, tags
      ) values (
        p_payload ->> 'first_name', p_payload ->> 'last_name', p_payload ->> 'title',
        (p_payload ->> 'company_id')::bigint, p_payload ->> 'status', p_payload ->> 'background',
        now(), now(), '{}'
      ) returning id into v_entity_id;
    when 'create_task' then
      v_entity_type := 'tasks';
      insert into public.tasks (contact_id, deal_id, sales_id, text, due_date, type) values (
        (p_payload ->> 'contact_id')::bigint, (p_payload ->> 'deal_id')::bigint,
        (p_payload ->> 'sales_id')::bigint, p_payload ->> 'text',
        (p_payload ->> 'due_date')::timestamptz, coalesce(p_payload ->> 'type', 'none')
      ) returning id, sales_id into v_entity_id, v_owner_id;
      if not exists (select 1 from public.sales where id = v_owner_id and not disabled) then
        raise exception using
          errcode = '22023',
          message = 'follow-up needs an active owner',
          hint = 'crm_followup_owner_invalid';
      end if;
    when 'reschedule_task', 'complete_task' then
      v_entity_type := 'tasks';
      update public.tasks as task set
        due_date = case when p_operation = 'reschedule_task' then (p_payload ->> 'due_date')::timestamptz else task.due_date end,
        done_date = case when p_operation = 'complete_task' then now() end
      where task.id = (p_payload ->> 'task_id')::bigint and task.done_date is null
      returning task.id into v_entity_id;
      if not found then
        raise exception using
          errcode = '22023',
          message = 'open follow-up not found',
          hint = 'crm_followup_not_open';
      end if;
    when 'update_contact' then
      v_entity_type := 'contacts';
      update public.contacts as contact set
        first_name = case when p_payload ? 'first_name' then p_payload ->> 'first_name' else contact.first_name end,
        last_name = case when p_payload ? 'last_name' then p_payload ->> 'last_name' else contact.last_name end,
        title = case when p_payload ? 'title' then p_payload ->> 'title' else contact.title end,
        company_id = case when p_payload ? 'company_id' then (p_payload ->> 'company_id')::bigint else contact.company_id end,
        status = case when p_payload ? 'status' then p_payload ->> 'status' else contact.status end,
        background = case when p_payload ? 'background' then p_payload ->> 'background' else contact.background end
      where contact.id = (p_payload ->> 'contact_id')::bigint
      returning contact.id into v_entity_id;
      if not found then
        raise exception using errcode = 'P0002', message = 'target contact not found';
      end if;
  end case;

  perform set_config('crm.audit_correlation_id', v_prior_correlation, true);
  perform set_config('crm.audit_reason', v_prior_reason, true);
  if v_is_service then
    perform set_config('request.jwt.claims', v_prior_claims, true);
    perform set_config('request.jwt.claim.sub', v_prior_sub, true);
  end if;

  perform crm_private.complete_request_key(
    p_operation, p_request_key, v_request_hash, v_entity_type, v_entity_id, v_correlation_id
  );

  return query select v_entity_type, v_entity_id, v_correlation_id, false;
end;
$$;

create or replace function crm_private.claim_google_sync_stream(
  p_account_id text,
  p_source text,
  p_lease_seconds integer
)
returns table (lease_id uuid, checkpoint text, page_token text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz;
begin
  if (p_account_id ~ '^[0-9a-f]{64}$' and p_source in ('gmail', 'calendar')) is not true then
    raise exception using errcode = '22023', message = 'invalid sync stream';
  end if;

  insert into public.crm_google_sync_cursors (account_id, source)
  values (p_account_id, p_source)
  on conflict do nothing;

  perform 1 from public.crm_google_sync_cursors as cursors
  where cursors.account_id = p_account_id and cursors.source = p_source
  for update;
  v_now := clock_timestamp();

  return query
  update public.crm_google_sync_cursors as cursors set
    status = 'running',
    lease_id = gen_random_uuid(),
    lease_expires_at = v_now + make_interval(secs => least(greatest(p_lease_seconds, 30), 900)),
    updated_at = v_now
  where cursors.account_id = p_account_id
    and cursors.source = p_source
    and (cursors.lease_id is null or cursors.lease_expires_at <= v_now)
    and (cursors.next_attempt_at is null or cursors.next_attempt_at <= v_now)
  returning cursors.lease_id, cursors.checkpoint, cursors.page_token;
end;
$$;

create or replace function crm_private.advance_google_sync_cursor(
  p_account_id text,
  p_source text,
  p_lease_id uuid,
  p_page_token text,
  p_checkpoint text,
  p_is_run_complete boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz;
begin
  if p_is_run_complete is null
    or (p_is_run_complete and p_checkpoint is null)
    or (not p_is_run_complete and p_page_token is null)
  then
    raise exception using errcode = '22023', message = 'invalid sync cursor';
  end if;

  perform 1 from public.crm_google_sync_cursors as cursors
  where cursors.account_id = p_account_id and cursors.source = p_source
  for update;
  v_now := clock_timestamp();

  -- A leased row's updated_at is when the lease was last granted.
  update public.crm_google_sync_cursors as cursors set
    checkpoint = case when p_is_run_complete then p_checkpoint else cursors.checkpoint end,
    page_token = case when p_is_run_complete then null else p_page_token end,
    status = case when p_is_run_complete then 'idle' else 'running' end,
    failure_count = 0,
    next_attempt_at = null,
    last_error_code = null,
    lease_id = case when p_is_run_complete then null else cursors.lease_id end,
    lease_expires_at = case
      when p_is_run_complete then null
      else v_now + (cursors.lease_expires_at - cursors.updated_at)
    end,
    last_synced_at = case when p_is_run_complete then v_now else cursors.last_synced_at end,
    updated_at = v_now
  where cursors.account_id = p_account_id
    and cursors.source = p_source
    and cursors.lease_id = p_lease_id
    and cursors.lease_expires_at > v_now;

  if not found then
    raise exception using
      errcode = '42501',
      message = 'sync lease lost',
      hint = 'crm_sync_lease_lost';
  end if;
exception
  when check_violation then
    raise exception using errcode = '22023', message = 'invalid sync cursor';
end;
$$;

create or replace function crm_private.fail_google_sync_stream(
  p_account_id text,
  p_source text,
  p_lease_id uuid,
  p_error_code text,
  p_retry_after_seconds integer,
  p_should_reset_cursor boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status text := case
    when p_error_code in ('rate_limited', 'provider_unavailable', 'processing_failed') then 'backoff'
    when p_error_code = 'cursor_expired' then 'resync_required'
    when p_error_code in ('access_revoked', 'disconnected') then 'reconnect_required'
  end;
  v_now timestamptz;
begin
  if v_status is null then
    raise exception using errcode = '22023', message = 'invalid sync error code';
  end if;

  perform 1 from public.crm_google_sync_cursors as cursors
  where cursors.account_id = p_account_id and cursors.source = p_source
  for update;
  v_now := clock_timestamp();

  update public.crm_google_sync_cursors as cursors set
    checkpoint = case when p_should_reset_cursor then null else cursors.checkpoint end,
    page_token = case when p_should_reset_cursor then null else cursors.page_token end,
    status = v_status,
    failure_count = cursors.failure_count + 1,
    next_attempt_at = v_now + make_interval(
      secs => least(greatest(coalesce(p_retry_after_seconds, 60), 1), 3600)
    ),
    last_error_code = p_error_code,
    lease_id = null,
    lease_expires_at = null,
    updated_at = v_now
  where cursors.account_id = p_account_id
    and cursors.source = p_source
    and cursors.lease_id = p_lease_id
    and cursors.lease_expires_at > v_now;

  if not found then
    raise exception using
      errcode = '42501',
      message = 'sync lease lost',
      hint = 'crm_sync_lease_lost';
  end if;
end;
$$;

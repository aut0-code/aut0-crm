create or replace function crm_private.assert_fixture_scope(parent_table regclass, parent_ids bigint[], run_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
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
$$;

revoke all on function crm_private.assert_fixture_scope(regclass, bigint[], text) from public, anon, authenticated, service_role;

create or replace function crm_private.enforce_fixture_scope()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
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
  elsif tg_table_name = 'deal_notes' then
    perform crm_private.assert_fixture_scope(
      'public.deals', array(select new.deal_id except select old.deal_id), new.fixture_run_id);
  end if;

  return new;
end;
$$;

revoke all on function crm_private.enforce_fixture_scope() from public, anon, authenticated, service_role;

-- The checks above see only ids an update adds. PostgreSQL fires UPDATE OF triggers only when the
-- statement assigns the column, so a fixture update that sends back a missing id is rejected while
-- one that omits the column is not. These columns have no foreign key.
create or replace function crm_private.enforce_assigned_fixture_parents()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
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

revoke all on function crm_private.enforce_assigned_fixture_parents() from public, anon, authenticated, service_role;

-- Nested updates are exempt: handle_tag_deleted removes deleted tags from contacts one at a time.
create or replace trigger zz_enforce_fixture_scope_assigned before update of tags on public.contacts
  for each row when (new.fixture_run_id is not null and pg_trigger_depth() = 0)
  execute function crm_private.enforce_assigned_fixture_parents();

create or replace trigger zz_enforce_fixture_scope_assigned before update of contact_ids on public.deals
  for each row when (new.fixture_run_id is not null)
  execute function crm_private.enforce_assigned_fixture_parents();

create or replace trigger zz_enforce_fixture_scope_assigned before update of sales_id on public.tasks
  for each row when (new.fixture_run_id is not null)
  execute function crm_private.enforce_assigned_fixture_parents();

-- merge_contacts rewrites both id lists, so it must leave out the ids that no longer exist.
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

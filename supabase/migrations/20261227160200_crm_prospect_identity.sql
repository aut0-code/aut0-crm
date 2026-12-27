create table if not exists public.contact_sources (
  source text check (source ~ '^\S(.*\S)?$'),
  source_id text check (source_id ~ '^\S(.*\S)?$'),
  contact_id bigint not null references public.contacts(id) on update cascade on delete cascade,
  primary key (source, source_id)
);

create index if not exists contact_sources_contact_id_idx
  on public.contact_sources (contact_id);

create table if not exists public.contact_identifiers (
  contact_id bigint references public.contacts(id) on update cascade on delete cascade,
  type text check (type ~ '^[a-z][a-z0-9_]*$'),
  value text check (value ~ '^\S(.*\S)?$'),
  primary key (contact_id, type, value),
  constraint contact_identifiers_npi_check check (type <> 'npi' or value ~ '^[0-9]{10}$')
);

create index if not exists contact_identifiers_type_value_idx
  on public.contact_identifiers (type, value);

create or replace view public.contact_identifier_conflicts with (security_invoker = on) as
select
  'shared_value' as reason,
  type,
  array[value] as identifier_values,
  array_agg(contact_id order by contact_id) as contact_ids
from public.contact_identifiers
group by type, value
having count(*) > 1
union all
select
  'multiple_npis' as reason,
  type,
  array_agg(value order by value) as identifier_values,
  array[contact_id] as contact_ids
from public.contact_identifiers
where type = 'npi'
group by type, contact_id
having count(*) > 1;

create or replace function public.find_or_create_lead(
  lead_source text,
  lead_source_id text,
  lead_first_name text,
  lead_last_name text
)
returns bigint
language plpgsql
set search_path = ''
as $$
declare
  lead_id bigint;
begin
  perform pg_advisory_xact_lock(hashtextextended(jsonb_build_array(lead_source, lead_source_id)::text, 0));

  select contact_id into lead_id
  from public.contact_sources
  where source = lead_source and source_id = lead_source_id;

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

  -- 3. Move source IDs and identifiers so the winner keeps the loser's identity
  UPDATE contact_sources SET contact_id = winner_id WHERE contact_id = loser_id;
  INSERT INTO contact_identifiers (contact_id, type, value)
  SELECT winner_id, type, value FROM contact_identifiers WHERE contact_id = loser_id
  ON CONFLICT DO NOTHING;

  -- 4. Update deals - replace loser with winner in contact_ids array
  FOR deal_record IN
    SELECT id, contact_ids
    FROM deals
    WHERE contact_ids @> ARRAY[loser_id]
  LOOP
    UPDATE deals
    SET contact_ids = (
      SELECT ARRAY(
        SELECT DISTINCT unnest(
          array_remove(deal_record.contact_ids, loser_id) || ARRAY[winner_id]
        )
      )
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

  -- Merge tags (remove duplicates)
  merged_tags := ARRAY(
    SELECT DISTINCT unnest(
      COALESCE(winner_contact.tags, ARRAY[]::bigint[]) ||
      COALESCE(loser_contact.tags, ARRAY[]::bigint[])
    )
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

alter table public.contact_sources enable row level security;
alter table public.contact_identifiers enable row level security;

revoke all on public.contact_sources, public.contact_identifiers, public.contact_identifier_conflicts
  from public, anon, authenticated, service_role;
grant select, insert, delete on public.contact_sources, public.contact_identifiers
  to authenticated, service_role;
grant update (contact_id) on public.contact_sources to authenticated, service_role;
grant select on public.contact_identifier_conflicts to authenticated, service_role;

revoke all on function public.find_or_create_lead(text, text, text, text) from public, anon;
grant execute on function public.find_or_create_lead(text, text, text, text) to authenticated, service_role;

drop policy if exists "CRM members manage contact sources" on public.contact_sources;
create policy "CRM members manage contact sources" on public.contact_sources
  for all to authenticated
  using ((select crm_private.is_crm_member()))
  with check ((select crm_private.is_crm_member()));

drop policy if exists "CRM members manage contact identifiers" on public.contact_identifiers;
create policy "CRM members manage contact identifiers" on public.contact_identifiers
  for all to authenticated
  using ((select crm_private.is_crm_member()))
  with check ((select crm_private.is_crm_member()));

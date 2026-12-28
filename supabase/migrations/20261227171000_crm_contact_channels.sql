-- Comparable form of an email or phone number, or null when it cannot be used.
create or replace function crm_private.channel_key(kind text, value text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case kind
    when 'email' then substring(lower(btrim(value)) from '^[^[:space:]@]+@[^[:space:]@]+$')
    when 'phone' then substring(
      regexp_replace(regexp_replace(value, '\D', '', 'g'), '^1(\d{10})$', '\1') from '^\d{7,20}$'
    )
  end;
$$;

revoke all on function crm_private.channel_key(text, text) from public, anon;
grant execute on function crm_private.channel_key(text, text) to authenticated, service_role;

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

revoke all on function crm_private.record_channels(jsonb) from public, anon;
grant execute on function crm_private.record_channels(jsonb) to authenticated, service_role;

create table if not exists public.contact_channels (
  id bigint generated always as identity primary key,
  contact_id bigint references public.contacts(id) on update cascade on delete cascade,
  company_id bigint references public.companies(id) on update cascade on delete cascade,
  kind text not null check (kind in ('email', 'phone')),
  value text not null,
  created_at timestamptz not null default now(),
  retired_at timestamptz,
  -- The value left the contact or company record. It counts again if the record lists it again.
  removed_from_record boolean not null default false,
  constraint contact_channels_one_owner_check check (num_nonnulls(contact_id, company_id) = 1),
  constraint contact_channels_removed_check check (retired_at is not null or not removed_from_record),
  constraint contact_channels_value_check check (crm_private.channel_key(kind, value) is not null)
);

create index if not exists contact_channels_contact_id_idx on public.contact_channels (contact_id);
create index if not exists contact_channels_company_id_idx on public.contact_channels (company_id);
create unique index if not exists contact_channels_current_contact_idx
  on public.contact_channels (contact_id, kind, crm_private.channel_key(kind, value))
  where retired_at is null;
create unique index if not exists contact_channels_current_company_idx
  on public.contact_channels (company_id, kind, crm_private.channel_key(kind, value))
  where retired_at is null;

-- Emails and numbers on contact and company records count as channels, unless
-- contact_channels has an entry for that owner and value that overrides the record.
create or replace view public.contact_channel_entries with (security_invoker = on) as
select
  contact_id,
  company_id,
  kind,
  value,
  crm_private.channel_key(kind, value) as channel_key,
  retired_at
from public.contact_channels
union all
select
  field.contact_id,
  field.company_id,
  field.kind,
  field.value,
  field.channel_key,
  null::timestamptz as retired_at
from (
  select co.id as contact_id, null::bigint as company_id, listed.*
  from public.contacts co, crm_private.record_channels(to_jsonb(co)) as listed
  union all
  select null, c.id, listed.*
  from public.companies c, crm_private.record_channels(to_jsonb(c)) as listed
) as field
where not exists (
  select 1
  from public.contact_channels saved
  where (saved.contact_id = field.contact_id or saved.company_id = field.company_id)
    and saved.kind = field.kind
    and crm_private.channel_key(saved.kind, saved.value) = field.channel_key
    and not saved.removed_from_record
);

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

revoke all on function crm_private.retire_removed_channels() from public, anon, authenticated, service_role;

create or replace trigger retire_removed_channels
  after update on public.contacts
  for each row
  when (old.email_jsonb is distinct from new.email_jsonb or old.phone_jsonb is distinct from new.phone_jsonb)
  execute function crm_private.retire_removed_channels();

create or replace trigger retire_removed_channels
  after update on public.companies
  for each row
  when (old.phone_number is distinct from new.phone_number)
  execute function crm_private.retire_removed_channels();

create or replace view public.contact_reachable_channels with (security_invoker = on) as
select contact_id, 'direct' as scope, null::bigint as company_id, kind, value
from public.contact_channel_entries
where contact_id is not null and retired_at is null
union
select link.contact_id, 'shared' as scope, entry.company_id, entry.kind, entry.value
from public.contact_channel_entries entry
join (
  select id as contact_id, company_id from public.contacts
  union
  select contact_id, company_id from public.contact_company_memberships
) as link on link.company_id = entry.company_id
where entry.retired_at is null;

-- Reachability only. It does not grant permission to contact someone.
create or replace view public.contact_reachability with (security_invoker = on) as
select
  co.id as contact_id,
  exists (
    select 1 from public.contact_reachable_channels channel where channel.contact_id = co.id
  ) as is_contactable
from public.contacts co;

-- contact_id is null when the address cannot identify one person. Retired entries still
-- count as owners, so retiring a shared address never hands its replies to one contact.
create or replace view public.email_reply_matches with (security_invoker = on) as
select
  channel_key as email,
  case
    when count(company_id) = 0
      and count(distinct contact_id) = 1
      and bool_or(retired_at is null)
    then min(contact_id)
  end as contact_id
from public.contact_channel_entries
where kind = 'email'
group by channel_key;

-- Gives the winner of a merge the practice links and channels of the loser. Both merge
-- paths call it before they update the winner and delete the loser.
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
end;
$$;

revoke all on function crm_private.copy_contact_reach(bigint, bigint) from public, anon;
grant execute on function crm_private.copy_contact_reach(bigint, bigint) to authenticated, service_role;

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

alter table public.contact_channels enable row level security;

revoke all on
  public.contact_channels,
  public.contact_channel_entries,
  public.contact_reachable_channels,
  public.contact_reachability,
  public.email_reply_matches
from public, anon, authenticated, service_role;
revoke all on sequence public.contact_channels_id_seq from public, anon, authenticated, service_role;
grant select, insert, update (retired_at) on public.contact_channels to authenticated, service_role;
grant select on
  public.contact_channel_entries,
  public.contact_reachable_channels,
  public.contact_reachability,
  public.email_reply_matches
to authenticated, service_role;

drop policy if exists "CRM members read contact channels" on public.contact_channels;
create policy "CRM members read contact channels" on public.contact_channels
  for select to authenticated
  using (
    exists (select 1 from public.contacts c where c.id = contact_channels.contact_id)
    or exists (select 1 from public.companies c where c.id = contact_channels.company_id)
  );

drop policy if exists "CRM members add contact channels" on public.contact_channels;
create policy "CRM members add contact channels" on public.contact_channels
  for insert to authenticated
  with check (
    exists (select 1 from public.contacts c where c.id = contact_channels.contact_id)
    or exists (select 1 from public.companies c where c.id = contact_channels.company_id)
  );

drop policy if exists "CRM members retire contact channels" on public.contact_channels;
create policy "CRM members retire contact channels" on public.contact_channels
  for update to authenticated
  using (
    retired_at is null
    and (
      exists (select 1 from public.contacts c where c.id = contact_channels.contact_id)
      or exists (select 1 from public.companies c where c.id = contact_channels.company_id)
    )
  )
  with check (true);

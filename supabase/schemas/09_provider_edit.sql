-- Accepts the same emails and phone numbers as save_prospect in supabase/functions/mcp.
create or replace function crm_private.is_provider_channel(p_channel jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case when jsonb_typeof(p_channel) = 'object' then coalesce(
    p_channel - array['scope', 'company_id', 'kind', 'value'] = '{}'
    and jsonb_typeof(p_channel -> 'value') = 'string'
    and case p_channel ->> 'scope'
      when 'direct' then p_channel ->> 'company_id' is null
      when 'shared' then coalesce(p_channel ->> 'company_id', '0') ~ '^-?[0-9]{1,18}$'
    end
    and case p_channel ->> 'kind'
      when 'email' then length(channel.value) <= 254 and channel.value ~ '^[^[:space:]@]+@[^[:space:]@]+$'
      when 'phone' then length(p_channel ->> 'value') <= 40 and channel.value ~ '^[0-9[:space:]()+.-]+$'
    end
    and crm_private.channel_key(p_channel ->> 'kind', channel.value) is not null,
    false
  ) else false end
  from (select btrim(p_channel ->> 'value', E' \t\r\n') as value) as channel;
$$;

-- Covers what the provider form and save_prospect can edit, so a note, a task or a
-- status does not make an edit stale. Null when the caller cannot see the contact.
create or replace function public.get_provider_revision(p_contact_id bigint)
returns text
language sql
stable
security invoker
set search_path = ''
as $$
  select md5(jsonb_build_array(
    contact.first_name, contact.last_name, contact.gender, contact.title, contact.company_id, contact.avatar,
    contact.linkedin_url, contact.background, contact.has_newsletter, contact.sales_id, contact.tags,
    (
      select jsonb_agg(jsonb_build_array(link.company_id, link.role) order by link.company_id)
      from public.contact_company_memberships as link
      where link.contact_id = contact.id
    ),
    (
      select jsonb_agg(distinct jsonb_build_array(channel.scope, channel.company_id, channel.kind, channel.value))
      from public.contact_reachable_channels as channel
      where channel.contact_id = contact.id
    ),
    (
      select jsonb_agg(
        jsonb_build_array(
          research.source, research.source_id, research.sales_profile,
          research.in_working_cohort, research.relationship_flags
        )
        order by research.source, research.source_id
      )
      from public.contact_research as research
      where research.contact_id = contact.id
    )
  )::text)
  from public.contacts as contact
  where contact.id = p_contact_id;
$$;

create or replace function public.save_provider_edit(p_payload jsonb)
returns table (id bigint, revision text)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_editable constant text[] := array[
    'first_name', 'last_name', 'gender', 'title', 'company_id', 'avatar',
    'linkedin_url', 'background', 'has_newsletter', 'sales_id', 'tags'
  ];
  v_is_update constant boolean := p_payload ? 'id';
  v_channels constant jsonb := coalesce(p_payload -> 'channels_to_add', '[]');
  v_fields jsonb;
  v_id bigint;
  v_contact public.contacts;
begin
  begin
    v_fields := p_payload - array['id', 'expected_revision', 'channels_to_add'];
    v_id := (p_payload ->> 'id')::bigint;
    v_contact := jsonb_populate_record(null::public.contacts, v_fields);
  exception when data_exception then
    v_fields := null;
  end;

  if jsonb_typeof(v_fields) is distinct from 'object'
    or v_is_update <> (v_id is not null)
    or v_is_update <> (jsonb_typeof(p_payload -> 'expected_revision') is not distinct from 'string')
    or v_fields - v_editable <> '{}'
    or (v_fields ? 'tags' and jsonb_typeof(v_fields -> 'tags') <> 'array')
    or ((not v_is_update or v_fields ? 'first_name') and coalesce(v_contact.first_name, '') !~ '\S')
  then
    raise exception using
      errcode = '22023', message = 'invalid provider edit', hint = 'crm_provider_invalid';
  end if;

  if (case when jsonb_typeof(v_channels) = 'array' then
    jsonb_array_length(v_channels) > 50 or exists (
      select 1 from jsonb_array_elements(v_channels) as channel where not crm_private.is_provider_channel(channel)
    )
  else true end) then
    raise exception using
      errcode = '22023', message = 'invalid provider channel', hint = 'crm_channel_invalid';
  end if;

  if v_is_update then
    select contact.* into v_contact from public.contacts as contact where contact.id = v_id for update;
    if not found then
      raise exception using
        errcode = '22023', message = 'provider not found', hint = 'crm_provider_not_found';
    end if;
    if public.get_provider_revision(v_id) is distinct from p_payload ->> 'expected_revision' then
      raise exception using
        errcode = '40001', message = 'provider changed since it was read', hint = 'crm_provider_conflict';
    end if;

    v_contact := jsonb_populate_record(v_contact, v_fields);
    -- Runs even when only channels are added: contact_channels has no audit trigger.
    update public.contacts as contact set
      first_name = v_contact.first_name,
      last_name = v_contact.last_name,
      gender = nullif(btrim(v_contact.gender), ''),
      title = v_contact.title,
      company_id = v_contact.company_id,
      avatar = v_contact.avatar,
      linkedin_url = v_contact.linkedin_url,
      background = v_contact.background,
      has_newsletter = v_contact.has_newsletter,
      sales_id = v_contact.sales_id,
      tags = v_contact.tags
    where contact.id = v_id;
  else
    insert into public.contacts as contact (
      first_name, last_name, gender, title, company_id, avatar,
      linkedin_url, background, has_newsletter, sales_id, first_seen, last_seen, tags
    ) values (
      v_contact.first_name, v_contact.last_name, nullif(btrim(v_contact.gender), ''), v_contact.title,
      v_contact.company_id, v_contact.avatar, v_contact.linkedin_url, v_contact.background, v_contact.has_newsletter,
      v_contact.sales_id, now(), now(), coalesce(v_contact.tags, '{}')
    ) returning contact.id into v_id;
  end if;

  if exists (
    select 1
    from jsonb_to_recordset(v_channels) as channel(scope text, company_id bigint)
    where channel.scope = 'shared' and not exists (
      select 1
      from public.companies as practice
      where practice.id = coalesce(channel.company_id, v_contact.company_id)
        and (practice.id = v_contact.company_id or exists (
          select 1
          from public.contact_company_memberships as link
          where link.contact_id = v_id and link.company_id = practice.id
        ))
    )
  ) then
    raise exception using
      errcode = '22023', message = 'shared channel needs a linked practice', hint = 'crm_channel_company_required';
  end if;

  insert into public.contact_channels (contact_id, company_id, kind, value)
  select
    case channel.scope when 'direct' then v_id end,
    case channel.scope when 'shared' then coalesce(channel.company_id, v_contact.company_id) end,
    channel.kind,
    btrim(channel.value, E' \t\r\n')
  from jsonb_to_recordset(v_channels) as channel(scope text, company_id bigint, kind text, value text)
  on conflict do nothing;

  return query select v_id, public.get_provider_revision(v_id);
end;
$$;

revoke all on function crm_private.is_provider_channel(jsonb) from public, anon;
grant execute on function crm_private.is_provider_channel(jsonb) to authenticated, service_role;

revoke all on function public.get_provider_revision(bigint) from public, anon;
grant execute on function public.get_provider_revision(bigint) to authenticated, service_role;

revoke all on function public.save_provider_edit(jsonb) from public, anon;
grant execute on function public.save_provider_edit(jsonb) to authenticated, service_role;

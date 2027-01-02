alter table public.crm_import_batch_rows
  drop constraint crm_import_batch_rows_outcome_check,
  add constraint crm_import_batch_rows_outcome_check
    check (outcome in ('created', 'matched', 'quarantined')),
  add column denied_company_id bigint references public.companies(id) on delete set null,
  add column denied_channels text[],
  add constraint crm_import_batch_rows_denial_check
    check (
      array_position(denied_channels, null) is null
      and (outcome = 'quarantined' or num_nonnulls(denied_company_id, denied_channels) = 0)
    );

create index crm_import_batch_rows_denied_idx
  on public.crm_import_batch_rows (denied_company_id) where denied_channels is not null;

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

revoke all on function public.apply_import_batch(jsonb) from public, anon, authenticated;
grant execute on function public.apply_import_batch(jsonb) to service_role;

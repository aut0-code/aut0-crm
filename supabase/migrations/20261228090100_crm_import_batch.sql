create or replace function crm_private.is_import_counts(p_counts jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select jsonb_typeof(p_counts) = 'object' and not exists (
    select 1
    from jsonb_each(case when jsonb_typeof(p_counts) = 'object' then p_counts else '{}' end) as entry
    where entry.key !~ '^[a-z][a-z0-9_]{0,62}$'
      or jsonb_typeof(entry.value) <> 'number'
      or entry.value::text !~ '^[0-9]+$'
  );
$$;

create table public.crm_import_batches (
  id bigint generated always as identity primary key,
  source text not null
    constraint crm_import_batches_source_check
    check (source ~ '^[a-z][a-z0-9_]{0,62}$'),
  fixture_run_id text references public.fixture_runs(run_id),
  input_digest text not null
    constraint crm_import_batches_input_digest_check
    check (input_digest ~ '^[0-9a-f]{64}$'),
  approved_by text not null
    constraint crm_import_batches_approved_by_check
    check (approved_by ~ '^[A-Za-z0-9][A-Za-z0-9._:@-]{0,63}$'),
  applied_at timestamptz not null default now(),
  counts jsonb not null default '{}'
    constraint crm_import_batches_counts_check
    check (crm_private.is_import_counts(counts)),
  constraint crm_import_batches_source_scope_key unique nulls not distinct (source, fixture_run_id)
);

create table public.crm_import_batch_rows (
  batch_id bigint not null references public.crm_import_batches(id) on delete cascade,
  sheet text not null
    constraint crm_import_batch_rows_sheet_check
    check (sheet in ('master', 'working')),
  source_id text not null
    constraint crm_import_batch_rows_source_id_check
    check (source_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  -- The binding follows a merge. It is null once the binding is deleted, and the row keeps its outcome.
  contact_source_id bigint references public.contact_sources(id) on delete set null,
  outcome text not null
    constraint crm_import_batch_rows_outcome_check
    check (outcome in ('created', 'matched')),
  primary key (batch_id, sheet, source_id)
);

create index crm_import_batch_rows_contact_source_id_idx on public.crm_import_batch_rows (contact_source_id);

alter table public.crm_import_batches enable row level security;
alter table public.crm_import_batch_rows enable row level security;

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
        scores jsonb, sales_profile text, relationship_flags jsonb, channels jsonb, touches jsonb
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

      insert into public.contact_research_snapshots (
        contact_source_id, snapshot_key, captured_at, scores, sales_profile, in_working_cohort, relationship_flags
      ) values (
        v_contact_source_id, 'import:' || left(v_digest, 16), v_captured_at, coalesce(v_prospect.scores, '{}'),
        v_prospect.sales_profile, v_prospect.in_working_sheet, coalesce(v_prospect.relationship_flags, '{}')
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

revoke all on table public.crm_import_batches, public.crm_import_batch_rows from public, anon, authenticated, service_role;
revoke all on sequence public.crm_import_batches_id_seq from public, anon, authenticated, service_role;
grant select, insert on table public.crm_import_batches, public.crm_import_batch_rows to service_role;

revoke all on function crm_private.is_import_counts(jsonb) from public, anon, authenticated;
grant execute on function crm_private.is_import_counts(jsonb) to service_role;

revoke all on function crm_private.import_account_key(text, text, text, text) from public, anon, authenticated;
grant execute on function crm_private.import_account_key(text, text, text, text) to service_role;

revoke all on function public.apply_import_batch(jsonb) from public, anon, authenticated;
grant execute on function public.apply_import_batch(jsonb) to service_role;

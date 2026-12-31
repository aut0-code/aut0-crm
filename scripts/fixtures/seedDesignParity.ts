// Seeds the records shown in the redesign reference images into a local Supabase
// stack, as the fixture run "design-parity". A second run writes nothing and
// checks the totals.
//
//   node scripts/fixtures/seedDesignParity.ts
//   sh scripts/check-local-crm.sh node scripts/fixtures/seedDesignParity.ts
//
// VITE_SUPABASE_URL picks the stack by its API URL (default: lane slot 0). Only a
// loopback URL is accepted.
//
// Sign in with an email from "sales" in the data file and DESIGN_PARITY_PASSWORD.
//
// Prints KEY=value evidence. seed_skipped lists the values that have no column
// yet. They load without a change here once a column of that name exists.
// Exit codes:
//   0  the totals match the data file
//   1  the database refused the seed or is unreachable
//   2  bad usage or API URL
//   3  the run exists, but its totals have changed

import {
  type Account,
  accountsOf,
  type Columns,
  configurationOf,
  type ParityData,
  readParityData,
  type Row,
  rowsOf,
  RUN_ID,
  splitByColumn,
  type Values,
} from "./designParityRows.ts";
import {
  type Connection,
  connectWithSupabaseCli,
  DEFAULT_API_URL,
  DriftError,
  localDatabaseUrl,
  print,
  UsageError,
} from "./seedCRM.ts";

const toJsonLiteral = (value: unknown) =>
  `'${JSON.stringify(value).replaceAll("'", "''")}'`;

// Auth cannot load an account whose token columns are null.
// Revisions are inserted directly because revise_outreach_draft refuses a version
// with unchanged text, and the file gives one text for every version of a draft.
const seedStatement = (data: ParityData, accounts: Account[], rows: Row[]) => `
do $seed$
declare
  v_rows jsonb := ${toJsonLiteral(rows)};
  v_ids jsonb := '{}';
  v_users jsonb := '{}';
  v_account jsonb;
  v_item jsonb;
  v_ref record;
  v_values jsonb;
  v_draft jsonb;
  v_version jsonb;
  v_recipients jsonb;
  v_parsed record;
  v_author jsonb;
  v_draft_id bigint;
  v_revision_id bigint;
  v_id bigint;
begin
  insert into public.fixture_runs (run_id) values ('${RUN_ID}') on conflict do nothing;
  if not found then
    return;
  end if;

  for v_account in select value from jsonb_array_elements(${toJsonLiteral(accounts)}) loop
    insert into public.user_invitations (user_id) values ((v_account ->> 'id')::uuid);
    insert into auth.users (
      instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at, is_sso_user,
      confirmation_token, recovery_token, email_change_token_new, email_change
    ) values (
      '00000000-0000-0000-0000-000000000000', (v_account ->> 'id')::uuid, 'authenticated', 'authenticated',
      v_account ->> 'email',
      coalesce(extensions.crypt(v_account ->> 'password', extensions.gen_salt('bf')), ''),
      case when v_account ->> 'password' is not null then now() end,
      '{"provider": "email", "providers": ["email"]}' || (v_account -> 'app_metadata'),
      jsonb_build_object('first_name', v_account -> 'first_name', 'last_name', v_account -> 'last_name'),
      now(), now(), false, '', '', '', ''
    );
    insert into auth.identities (provider_id, user_id, identity_data, provider, created_at, updated_at)
    values (
      v_account ->> 'id', (v_account ->> 'id')::uuid,
      jsonb_build_object('sub', v_account -> 'id', 'email', v_account -> 'email', 'email_verified', true),
      'email', now(), now()
    );
    update public.sales
    set fixture_run_id = '${RUN_ID}', administrator = (v_account -> 'administrator')::boolean
    where user_id = (v_account ->> 'id')::uuid
    returning id into strict v_id;
    v_ids := v_ids || jsonb_build_object('sales/' || (v_account ->> 'key'), v_id);
    v_users := v_users || jsonb_build_object(v_account ->> 'key', v_account);
  end loop;

  insert into public.configuration (id, config) values (1, ${toJsonLiteral(configurationOf(data))})
  on conflict (id) do update set config = configuration.config || excluded.config;

  for v_item in select value from jsonb_array_elements(v_rows) loop
    v_values := v_item -> 'values';
    for v_ref in select * from jsonb_each(v_item -> 'refs') loop
      v_values := v_values || jsonb_build_object(v_ref.key, case jsonb_typeof(v_ref.value)
        when 'array' then (
          select coalesce(jsonb_agg(v_ids -> name order by position), '[]')
          from jsonb_array_elements_text(v_ref.value) with ordinality as listed(name, position)
        )
        else v_ids -> (v_ref.value #>> '{}')
      end);
    end loop;
    -- The audit log credits an insert to a person only when that person is signed in.
    if v_item ->> 'table' = 'deals' then
      perform set_config('request.jwt.claims', jsonb_build_object(
          'sub', v_users -> replace(v_item #>> '{refs,sales_id}', 'sales/', '') -> 'id', 'role', 'authenticated'
        )::text, true),
        set_config('role', 'authenticated', true);
    end if;
    execute format(
      'insert into public.%1$I (%2$s) select %2$s from jsonb_populate_record(null::public.%1$I, $1) returning id',
      v_item ->> 'table', (select string_agg(quote_ident(name), ', ') from jsonb_object_keys(v_values) as name)
    ) into v_id using v_values;
    perform set_config('role', 'none', true), set_config('request.jwt.claims', '', true);
    v_ids := v_ids || jsonb_build_object(concat_ws('/', v_item ->> 'table', v_item ->> 'key'), v_id);
  end loop;

  -- The insert stamped today and no recorder on the vendor facts.
  alter table public.companies disable trigger zz_enforce_company_vendor;
  update public.companies as company
  set vendor_learned_on = (item #>> '{values,vendor_learned_on}')::date,
    vendor_recorded_by = (v_ids -> (item #>> '{refs,vendor_recorded_by}'))::bigint
  from jsonb_array_elements(v_rows) as item
  where item ->> 'table' = 'companies'
    and item -> 'values' ? 'vendor_arrangement'
    and company.id = (v_ids -> ('companies/' || (item ->> 'key')))::bigint;
  alter table public.companies enable trigger zz_enforce_company_vendor;

  alter table public.crm_outreach_approval_decisions disable trigger reject_outreach_decision_mutation;
  for v_draft in select value from jsonb_array_elements(${toJsonLiteral(data.drafts)}) loop
    select jsonb_agg(jsonb_build_object(
      'contact_id', contact.id, 'channel_scope', entry -> 'scope',
      'company_id', case when entry ->> 'scope' = 'shared' then contact.company_id end,
      'recipient_address', entry -> 'address', 'subject', v_draft -> 'subject', 'body', entry -> 'body'
    )) into v_recipients
    from jsonb_array_elements(v_draft -> 'recipients') as entry
    join public.contacts as contact on contact.id = (v_ids -> ('contacts/' || (entry ->> 'contact')))::bigint;
    v_parsed := crm_private.parse_outreach_recipients(v_draft ->> 'channel', v_recipients);
    v_draft_id := null;
    v_revision_id := null;

    for v_version in select value from jsonb_array_elements(v_draft -> 'versions') loop
      v_author := v_users -> (v_version ->> 'prepared_by');
      if v_draft_id is null then
        insert into public.crm_outreach_drafts (
          channel, created_at, created_by_actor_type, created_by_actor_id, created_by_sales_id, fixture_run_id
        ) values (
          v_draft ->> 'channel', (v_version ->> 'prepared_at')::timestamptz,
          coalesce(v_author -> 'app_metadata' ->> 'actor_type', 'human'), v_author ->> 'id',
          (v_ids -> ('sales/' || (v_version ->> 'prepared_by')))::bigint, '${RUN_ID}'
        ) returning id into v_draft_id;
      end if;
      insert into public.crm_outreach_draft_revisions (
        draft_id, revision_number, parent_revision_id, content_hash, recipient_count, prepared_at,
        actor_type, actor_id, actor_sales_id, fixture_run_id
      ) values (
        v_draft_id, (v_version -> 'version')::integer, v_revision_id, v_parsed.content_hash,
        jsonb_array_length(v_recipients), (v_version ->> 'prepared_at')::timestamptz,
        coalesce(v_author -> 'app_metadata' ->> 'actor_type', 'human'), v_author ->> 'id',
        (v_ids -> ('sales/' || (v_version ->> 'prepared_by')))::bigint, '${RUN_ID}'
      ) returning id into v_revision_id;
      insert into public.crm_outreach_draft_recipients (
        revision_id, contact_id, channel_scope, company_id, recipient_address, subject, body, fixture_run_id
      )
      select v_revision_id, contact_id, channel_scope, company_id, recipient_address, subject, body, '${RUN_ID}'
      from jsonb_populate_recordset(null::public.crm_outreach_draft_recipients, v_parsed.recipients)
      order by contact_id;
      update public.crm_outreach_drafts
      set current_revision_id = v_revision_id, current_revision_number = (v_version -> 'version')::integer
      where id = v_draft_id;

      continue when v_version -> 'decision' is null;
      perform set_config('request.jwt.claims', jsonb_build_object(
          'sub', v_users -> (v_version #>> '{decision,by}') -> 'id', 'role', 'authenticated'
        )::text, true),
        set_config('role', 'authenticated', true);
      perform public.decide_outreach_draft(
        v_draft_id, v_revision_id, v_parsed.content_hash,
        v_version #>> '{decision,decision}', v_version #>> '{decision,reason}'
      );
      perform set_config('role', 'none', true), set_config('request.jwt.claims', '', true);
      update public.crm_outreach_approval_decisions
      set decided_at = (v_version #>> '{decision,at}')::timestamptz
      where revision_id = v_revision_id;
    end loop;
  end loop;
  alter table public.crm_outreach_approval_decisions enable trigger reject_outreach_decision_mutation;
end;
$seed$`;

const STATE_STATEMENT = `
select
  exists (select from public.fixture_runs where run_id = '${RUN_ID}') as is_seeded,
  (
    select jsonb_object_agg(table_name, names) from (
      select table_name, jsonb_agg(column_name) as names
      from information_schema.columns where table_schema = 'public' group by table_name
    ) as listed
  ) as columns`;

// company_type is read through jsonb because the column may not exist yet.
const TOTALS_STATEMENT = `
with
  company as (
    select to_jsonb(record) ->> 'company_type' as company_type
    from public.companies as record where fixture_run_id = '${RUN_ID}'
  ),
  deal as (select stage, amount from public.deals where fixture_run_id = '${RUN_ID}')
select jsonb_build_object(
  'companies', (select count(*) from company),
  'providers', (select count(*) from company where company_type = 'provider'),
  'rcm_companies', (select count(*) from company where company_type = 'rcm'),
  'contacts', (select count(*) from public.contacts where fixture_run_id = '${RUN_ID}'),
  'deals', (select count(*) from deal),
  'open_deals', (select count(*) from deal where stage not in ('won', 'lost')),
  'pending_drafts', (
    select count(*) from public.crm_outreach_approval_state as state
    join public.crm_outreach_drafts as draft on draft.id = state.draft_id
    where draft.fixture_run_id = '${RUN_ID}' and state.decision_id is null
  ),
  'stage_estimates', (
    select jsonb_object_agg(stage, total) from (
      select stage, sum(amount) as total from deal group by stage having sum(amount) is not null
    ) as stages
  )
) as totals`;

const COMPANY_TYPE = "companies.company_type";
const COMPANY_TYPE_TOTALS = ["providers", "rcm_companies"];

const flattenTotals = ({ stage_estimates, ...totals }: Values): Values => ({
  ...totals,
  ...Object.fromEntries(
    Object.entries(stage_estimates ?? {}).map(([stage, total]) => [
      `stage_estimates.${stage}`,
      total,
    ]),
  ),
});

const readTotals = async (
  connection: Connection,
  { expected_totals }: ParityData,
  skipped: string[],
) => {
  const { rows } = await connection.query(TOTALS_STATEMENT);
  const counted = flattenTotals(rows[0].totals as Values);
  const totals = Object.entries(flattenTotals(expected_totals)).map(
    ([name, expected]) => ({
      name,
      expected,
      actual:
        COMPANY_TYPE_TOTALS.includes(name) && skipped.includes(COMPANY_TYPE)
          ? `skipped:${COMPANY_TYPE}`
          : counted[name],
    }),
  );
  const changes = totals
    .filter(
      ({ expected, actual }) =>
        actual !== expected && actual !== `skipped:${COMPANY_TYPE}`,
    )
    .map(
      ({ name, expected, actual }) =>
        `${name} is ${actual}, expected ${expected}`,
    );
  if (changes.length)
    throw new DriftError(
      `${RUN_ID}: ${changes.join("; ")}. Use a fresh stack.`,
    );
  return Object.fromEntries(totals.map(({ name, actual }) => [name, actual]));
};

export const seedDesignParity = async (
  connection: Connection,
  data: ParityData = readParityData(),
) => {
  const { rows } = await connection.query(STATE_STATEMENT);
  const { is_seeded, columns } = rows[0] as {
    is_seeded: boolean;
    columns: Columns;
  };
  const accounts = accountsOf(data);
  const { loaded, skipped } = splitByColumn(rowsOf(data, accounts), columns);
  if (!is_seeded) await connection.query(seedStatement(data, accounts, loaded));

  return {
    status: is_seeded ? "unchanged" : "created",
    totals: await readTotals(connection, data, skipped),
    skipped,
  };
};

const main = async (args: string[]): Promise<number> => {
  try {
    if (args.length)
      throw new UsageError(
        "Usage: node scripts/fixtures/seedDesignParity.ts, without arguments",
      );
    const connection = connectWithSupabaseCli(
      localDatabaseUrl(process.env.VITE_SUPABASE_URL || DEFAULT_API_URL),
    );
    const { status, totals, skipped } = await seedDesignParity(connection);
    print({
      result: "PASS",
      run_id: RUN_ID,
      status,
      ...Object.fromEntries(
        Object.entries(totals).map(([name, total]) => [`total_${name}`, total]),
      ),
      skipped: skipped.join(","),
    });
    return 0;
  } catch (error) {
    print({ result: "FAIL" });
    console.error(error instanceof Error ? error.message : error);
    if (error instanceof UsageError) return 2;
    return error instanceof DriftError ? 3 : 1;
  }
};

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));

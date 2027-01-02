// Seeds one synthetic sales workspace, labelled with a fixture run id, into a
// local Supabase stack. Repeating a run id writes nothing and checks its counts.
//
//   node scripts/fixtures/seedCRM.ts <run-id>
//   sh scripts/check-local-crm.sh node scripts/fixtures/seedCRM.ts <run-id>
//
// VITE_SUPABASE_URL picks the stack by its API URL (default: lane slot 0). Only a
// loopback URL is accepted.
//
// To sign in as a seeded account:
//   1. The accounts have no password: set one through the local auth admin API.
//   2. Open /#/login on a synthetic lane. scripts/factory-boot.sh and every other
//      boot that reads .env.e2e make one. Any other local stack needs
//      VITE_SYNTHETIC_LANE=true, else it opens /#/sign-up while it holds only
//      seeded accounts.
//
// Prints KEY=value evidence. Exit codes:
//   0  the run holds exactly the expected cases
//   1  the database refused the seed or is unreachable
//   2  bad usage: run id or API URL
//   3  the run exists, but its cases have changed

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";

export type Connection = {
  query: (sql: string) => Promise<{ rows: Record<string, unknown>[] }>;
};

const ROLES = ["member", "approver", "agent"] as const;
type Role = (typeof ROLES)[number];

type Identity = {
  role: Role;
  userId: string;
  email: string;
  appMetadata: Record<string, unknown>;
};

export const EXPECTED_COUNTS = {
  identities: 3,
  approvers: 1,
  agents: 1,
  companies: 3,
  contacts: 6,
  shared_inbox_doctors: 2,
  rcm_practice_links: 2,
  unreachable_leads: 1,
  suppressed_leads: 1,
  interested_replies: 1,
  overdue_tasks: 1,
  initial_deals: 1,
  in_discussion_deals: 1,
  won_deals: 1,
  lost_deals: 1,
  pending_drafts: 1,
};

export type Counts = typeof EXPECTED_COUNTS;

export class UsageError extends Error {}
export class DriftError extends Error {}

export const DEFAULT_API_URL = "http://127.0.0.1:54341";
const DATABASE_PORT_OFFSET = 1;
const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "[::1]"];
const REPOSITORY = path.resolve(import.meta.dirname, "../..");
const RUN_ID = /^(?=.{3,40}$)[a-z0-9]+(-[a-z0-9]+)*$/;

const APP_METADATA: Record<Role, Record<string, unknown>> = {
  member: {},
  approver: { crm_role: "approver" },
  agent: {
    crm_role: "agent",
    crm_agent_id: "synthetic-agent",
    crm_scopes: ["crm:read", "crm:edit"],
  },
};

const toUserId = (runId: string, role: Role) => {
  const hex = createHash("sha256").update(`${runId}/${role}`).digest("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `8${hex.slice(13, 16)}`,
    `8${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join("-");
};

const assertRunId = (runId: string) => {
  if (!RUN_ID.test(runId))
    throw new UsageError(
      "Run id must be 3 to 40 lowercase letters, digits and single hyphens.",
    );
};

export const identitiesOf = (runId: string): Identity[] =>
  ROLES.map((role) => ({
    role,
    userId: toUserId(runId, role),
    email: `${role}@${runId}.example.invalid`,
    appMetadata: {
      provider: "email",
      providers: ["email"],
      ...APP_METADATA[role],
    },
  }));

export const localDatabaseUrl = (apiUrl: string) => {
  const url = URL.canParse(apiUrl) ? new URL(apiUrl) : null;
  if (!url?.port || !LOOPBACK_HOSTS.includes(url.hostname))
    throw new UsageError("The API URL must be loopback and name its port.");
  return `postgresql://postgres:postgres@${url.hostname}:${Number(url.port) + DATABASE_PORT_OFFSET}/postgres?sslmode=disable`;
};

// Auth cannot load an account whose token columns are null.
const seedStatement = (runId: string) => {
  const users = JSON.stringify(
    identitiesOf(runId).map(({ role, userId, email, appMetadata }) => ({
      id: userId,
      email,
      app_metadata: appMetadata,
      user_metadata: {
        first_name: `Synthetic ${role}`,
        last_name: "[TEST]",
      },
    })),
  );
  const [member, , agent] = identitiesOf(runId);
  const claims = ({ userId }: Identity, appMetadata: object) =>
    JSON.stringify({
      sub: userId,
      role: "authenticated",
      app_metadata: appMetadata,
    });
  const address = (name: string) => `${name}@${runId}.example.invalid`;

  return `
do $seed$
declare
  v_run_id constant text := '${runId}';
  v_users constant jsonb := '${users}';
  v_skip_image_lookup constant jsonb := '{}';
  v_solo_id bigint;
  v_group_id bigint;
  v_rcm_id bigint;
  v_solo_doctor_id bigint;
  v_doctor_a_id bigint;
  v_doctor_b_id bigint;
  v_manager_id bigint;
  v_unreachable_id bigint;
  v_suppressed_id bigint;
  v_solo_deal_id bigint;
begin
  insert into public.fixture_runs (run_id) values (v_run_id) on conflict do nothing;
  if not found then
    return;
  end if;

  insert into public.user_invitations (user_id)
  select (account ->> 'id')::uuid from jsonb_array_elements(v_users) as account;

  insert into auth.users (
    instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at, is_sso_user,
    confirmation_token, recovery_token, email_change_token_new, email_change
  )
  select
    '00000000-0000-0000-0000-000000000000', (account ->> 'id')::uuid, 'authenticated', 'authenticated',
    account ->> 'email', '', now(), account -> 'app_metadata', account -> 'user_metadata', now(), now(), false,
    '', '', '', ''
  from jsonb_array_elements(v_users) as account;

  insert into auth.identities (provider_id, user_id, identity_data, provider, created_at, updated_at)
  select
    account ->> 'id', (account ->> 'id')::uuid,
    jsonb_build_object('sub', account ->> 'id', 'email', account ->> 'email', 'email_verified', true),
    'email', now(), now()
  from jsonb_array_elements(v_users) as account;

  update public.sales
  set fixture_run_id = v_run_id, administrator = false
  where user_id in (select (account ->> 'id')::uuid from jsonb_array_elements(v_users) as account);

  perform set_config('request.jwt.claims', '${claims(member, {})}', true);
  perform set_config('role', 'authenticated', true);

  insert into public.companies (name, sector, logo)
  values ('[TEST] Solo Practice', 'health-care', v_skip_image_lookup) returning id into v_solo_id;
  insert into public.companies (name, sector, logo)
  values ('[TEST] Group Practice', 'health-care', v_skip_image_lookup) returning id into v_group_id;
  insert into public.companies (name, sector, logo)
  values ('[TEST] RCM Firm', 'health-care', v_skip_image_lookup) returning id into v_rcm_id;
  insert into public.rcm_practice_links (rcm_company_id, practice_company_id)
  values (v_rcm_id, v_solo_id), (v_rcm_id, v_group_id);

  insert into public.contacts (first_name, last_name, title, company_id, email_jsonb, avatar, first_seen, last_seen, tags)
  values (
    'Solo', 'Doctor [TEST]', 'Doctor', v_solo_id,
    '[{"email": "${address("solo.doctor")}", "type": "Work"}]', v_skip_image_lookup, '2026-01-02', '2026-01-02', '{}'
  ) returning id into v_solo_doctor_id;
  insert into public.contacts (first_name, last_name, title, company_id, avatar, first_seen, last_seen, tags)
  values ('Group', 'Doctor A [TEST]', 'Doctor', v_group_id, v_skip_image_lookup, '2026-01-02', '2026-01-02', '{}')
  returning id into v_doctor_a_id;
  insert into public.contacts (first_name, last_name, title, company_id, avatar, first_seen, last_seen, tags)
  values ('Group', 'Doctor B [TEST]', 'Doctor', v_group_id, v_skip_image_lookup, '2026-01-02', '2026-01-02', '{}')
  returning id into v_doctor_b_id;
  insert into public.contacts (first_name, last_name, title, company_id, email_jsonb, avatar, first_seen, last_seen, tags)
  values (
    'RCM', 'Manager [TEST]', 'RCM manager', v_rcm_id,
    '[{"email": "${address("rcm.manager")}", "type": "Work"}]', v_skip_image_lookup, '2026-01-02', '2026-01-02', '{}'
  ) returning id into v_manager_id;
  insert into public.contacts (first_name, last_name, title, avatar, first_seen, last_seen, tags)
  values ('Unreachable', 'Lead [TEST]', 'Doctor', v_skip_image_lookup, '2026-01-02', '2026-01-02', '{}')
  returning id into v_unreachable_id;
  insert into public.contacts (first_name, last_name, title, email_jsonb, avatar, first_seen, last_seen, tags)
  values (
    'Suppressed', 'Lead [TEST]', 'Doctor',
    '[{"email": "${address("suppressed.lead")}", "type": "Work"}]', v_skip_image_lookup, '2026-01-02', '2026-01-02', '{}'
  ) returning id into v_suppressed_id;

  insert into public.contact_sources (source, source_id, contact_id) values
    ('synthetic', 'solo-doctor', v_solo_doctor_id),
    ('synthetic', 'group-doctor-a', v_doctor_a_id),
    ('synthetic', 'group-doctor-b', v_doctor_b_id),
    ('synthetic', 'rcm-manager', v_manager_id),
    ('synthetic', 'unreachable-lead', v_unreachable_id),
    ('synthetic', 'suppressed-lead', v_suppressed_id);
  insert into public.contact_company_memberships (contact_id, company_id, role) values
    (v_solo_doctor_id, v_solo_id, 'solo_practitioner'),
    (v_doctor_a_id, v_group_id, 'doctor'),
    (v_doctor_b_id, v_group_id, 'doctor'),
    (v_manager_id, v_solo_id, 'rcm_manager'),
    (v_manager_id, v_group_id, 'rcm_manager');
  insert into public.contact_channels (company_id, kind, value)
  values (v_group_id, 'email', '${address("group.inbox")}');
  insert into public.contact_restrictions (contact_id, source, reason_code)
  values (v_suppressed_id, 'manual', 'requested');

  insert into public.deals (name, company_id, contact_ids, stage, amount, index)
  values ('[TEST] Group Practice', v_group_id, array[v_doctor_a_id, v_doctor_b_id], 'in-discussion', 2000, 0);
  insert into public.deals (name, company_id, contact_ids, stage, amount, index, signed_on, signature_evidence)
  values (
    '[TEST] RCM Firm', v_rcm_id, array[v_manager_id], 'won', 3000, 0,
    '2026-01-05', '[TEST] Synthetic signed agreement'
  );
  insert into public.deals (name, contact_ids, stage, amount, index, lost_reason)
  values ('[TEST] Suppressed Lead', array[v_suppressed_id], 'lost', 500, 0, '[TEST] Asked not to be contacted');

  perform set_config('request.jwt.claims', '${claims(agent, { actor_type: "agent" })}', true);

  select logged.deal_id into strict v_solo_deal_id
  from public.log_crm_interest(jsonb_build_object(
    'source', 'synthetic', 'source_event_id', 'interested-reply', 'channel', 'email', 'direction', 'inbound',
    'occurred_at', '2026-01-02T15:00:00Z', 'summary', '[TEST] Replied with interest and asked for pricing',
    'contact_id', v_solo_doctor_id, 'interest', 'expressed'
  )) as logged;

  perform public.create_outreach_draft(jsonb_build_object(
    'channel', 'email',
    'recipients', jsonb_build_array(jsonb_build_object(
      'contact_id', v_solo_doctor_id, 'recipient_address', '${address("solo.doctor")}',
      'subject', '[TEST] Pricing follow-up', 'body', '[TEST] Synthetic draft. Do not send.',
      'deal_id', v_solo_deal_id
    ))
  ));

  perform set_config('request.jwt.claims', '${claims(member, {})}', true);

  insert into public.tasks (contact_id, deal_id, type, text, due_date)
  values (v_solo_doctor_id, v_solo_deal_id, 'call', '[TEST] Call back about pricing', '2026-01-05T15:00:00Z');
end
$seed$`;
};

const countStatement = (runId: string) => `
with
  person as (
    select account.raw_app_meta_data ->> 'crm_role' as crm_role
    from public.sales sale join auth.users account on account.id = sale.user_id
    where sale.fixture_run_id = '${runId}' and not sale.disabled
  ),
  company as (select id from public.companies where fixture_run_id = '${runId}'),
  contact as (select id, company_id from public.contacts where fixture_run_id = '${runId}'),
  deal as (select stage from public.deals where fixture_run_id = '${runId}')
select jsonb_build_object(
  'identities', (select count(*) from person),
  'approvers', (select count(*) from person where crm_role = 'approver'),
  'agents', (select count(*) from person where crm_role = 'agent'),
  'companies', (select count(*) from company),
  'contacts', (select count(*) from contact),
  'shared_inbox_doctors', (
    select count(*) from contact
    join public.contact_channels inbox on inbox.company_id = contact.company_id
    where inbox.kind = 'email' and inbox.retired_at is null
  ),
  'rcm_practice_links', (
    select count(*) from public.rcm_practice_links where rcm_company_id in (select id from company)
  ),
  'unreachable_leads', (
    select count(*) from public.contact_reachability
    where contact_id in (select id from contact) and not is_contactable
  ),
  'suppressed_leads', (
    select count(distinct contact_id) from public.contact_restrictions where contact_id in (select id from contact)
  ),
  'interested_replies', (
    select count(*) from public.crm_activity_events
    where fixture_run_id = '${runId}' and direction = 'inbound' and interest = 'expressed'
  ),
  'overdue_tasks', (select count(*) from public.overdue_tasks('UTC') where fixture_run_id = '${runId}'),
  'initial_deals', (select count(*) from deal where stage = 'initial'),
  'in_discussion_deals', (select count(*) from deal where stage = 'in-discussion'),
  'won_deals', (select count(*) from deal where stage = 'won'),
  'lost_deals', (select count(*) from deal where stage = 'lost'),
  'pending_drafts', (
    select count(*) from public.crm_outreach_approval_state state
    join public.crm_outreach_drafts draft on draft.id = state.draft_id
    where draft.fixture_run_id = '${runId}' and state.decision_id is null
  )
) as counts`;

export const readCounts = async (
  connection: Connection,
  runId: string,
): Promise<Counts> => {
  assertRunId(runId);
  const { rows } = await connection.query(countStatement(runId));
  return rows[0].counts as Counts;
};

export const seedCRM = async (connection: Connection, runId: string) => {
  assertRunId(runId);
  const { rows } = await connection.query(
    `select run_id from public.fixture_runs where run_id = '${runId}'`,
  );
  await connection.query(seedStatement(runId));

  const counts = await readCounts(connection, runId);
  const changes = Object.entries(EXPECTED_COUNTS)
    .filter(([name, expected]) => counts[name as keyof Counts] !== expected)
    .map(
      ([name, expected]) =>
        `${name} is ${counts[name as keyof Counts]}, expected ${expected}`,
    );
  if (changes.length)
    throw new DriftError(
      `${runId}: ${changes.join("; ")}. Use a new run id or a fresh stack.`,
    );
  return { status: rows.length ? "unchanged" : "created", counts } as const;
};

// The CLI reports a refused statement as JSON on stdout.
const describeCliFailure = (output: unknown) => {
  try {
    return String(JSON.parse(String(output)).error.message);
  } catch {
    return "the Supabase CLI failed";
  }
};

const runSupabaseQuery = (databaseUrl: string, sql: string) => {
  try {
    return execFileSync(
      "npx",
      [
        "--no-install",
        "supabase",
        "db",
        "query",
        "--db-url",
        databaseUrl,
        "--output-format",
        "json",
      ],
      {
        // Linux caps one argument at 128 KiB, and the cleanup statement is longer once npx quotes it.
        input: sql,
        cwd: REPOSITORY,
        encoding: "utf8",
        env: {
          ...process.env,
          SUPABASE_NO_UPDATE_NOTIFIER: "1",
          SUPABASE_TELEMETRY_DISABLED: "1",
        },
        stdio: "pipe",
      },
    );
  } catch (error) {
    // The original message quotes the whole statement.
    throw new Error(describeCliFailure((error as { stdout?: unknown }).stdout));
  }
};

export const connectWithSupabaseCli = (databaseUrl: string): Connection => ({
  query: async (sql) => {
    const output = runSupabaseQuery(databaseUrl, sql);
    // A statement without a result set prints its command tag instead of JSON.
    if (!/^\s*[[{]/.test(output)) return { rows: [] };
    const result = JSON.parse(output);
    return { rows: Array.isArray(result) ? result : result.rows };
  },
});

const readRevision = () =>
  execFileSync("git", ["describe", "--always", "--dirty", "--exclude=*"], {
    cwd: REPOSITORY,
    encoding: "utf8",
  }).trim();

export const print = (evidence: Record<string, unknown>) =>
  process.stdout.write(
    Object.entries(evidence)
      .map(([key, value]) => `seed_${key}=${value}\n`)
      .join(""),
  );

const main = async ([runId, ...rest]: string[]): Promise<number> => {
  try {
    if (!runId || rest.length)
      throw new UsageError("Usage: node scripts/fixtures/seedCRM.ts <run-id>");
    const connection = connectWithSupabaseCli(
      localDatabaseUrl(process.env.VITE_SUPABASE_URL || DEFAULT_API_URL),
    );
    const { status, counts } = await seedCRM(connection, runId);
    print({
      result: "PASS",
      mode: "test",
      run_id: runId,
      revision: readRevision(),
      status,
      ...Object.fromEntries(
        identitiesOf(runId).map(({ role, email }) => [role, email]),
      ),
      ...counts,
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

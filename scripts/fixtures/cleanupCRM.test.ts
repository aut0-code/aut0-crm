import { createHash } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createTestDatabase } from "../../supabase/functions/mcp/testDatabase.ts";
import { clearRun, main, previewCleanup, type RunTable } from "./cleanupCRM.ts";
import {
  type Connection,
  EXPECTED_COUNTS,
  identitiesOf,
  readCounts,
  seedCRM,
} from "./seedCRM.ts";

const RUN = "synthetic-alpha";
const OTHER_RUN = "synthetic-beta";
const ORDINARY_USER = "00000000-0000-4000-8000-000000000001";
const STRAY_USER = "00000000-0000-4000-8000-000000000002";
const CORRELATION_ID = "00000000-0000-4000-8000-00000000000c";

const EXPECTED_PREVIEW: Record<RunTable, number> = {
  "crm_private.calendar_write_requests": 0,
  "crm_private.calendar_meeting_links": 0,
  "public.crm_files": 0,
  "public.crm_company_drive_folders": 0,
  "public.crm_meeting_guests": 0,
  "public.crm_meetings": 0,
  "crm_private.campaign_unsubscribe_tokens": 0,
  "public.crm_campaign_messages": 0,
  "public.crm_campaign_people": 0,
  "public.crm_campaign_steps": 0,
  "public.crm_campaign_decisions": 0,
  "public.crm_campaign_preparers": 0,
  "public.crm_campaigns": 0,
  "public.crm_campaign_sending_settings": 0,
  "public.crm_campaign_inbox_limits": 0,
  "public.crm_delivery_attempts": 0,
  "public.crm_outreach_approval_decisions": 0,
  "public.crm_outreach_draft_recipients": 1,
  "public.crm_outreach_draft_revisions": 1,
  "public.crm_outreach_drafts": 1,
  "crm_private.gmail_message_copies": 0,
  "crm_private.gmail_held_participants": 0,
  "public.crm_activity_participants": 0,
  "crm_private.calendar_held_meetings": 0,
  "crm_private.calendar_guest_lists": 0,
  "public.crm_match_queue": 0,
  "public.crm_activity_events": 1,
  "public.crm_customer_setup_requests": 0,
  "public.crm_customer_setups": 1,
  "public.crm_customers": 0,
  "public.tasks": 2,
  "public.deal_notes": 0,
  "public.deals": 4,
  "public.contact_notes": 0,
  "public.contact_research_edits": 0,
  "public.contact_research_snapshots": 0,
  "public.contact_restrictions": 1,
  "public.contact_channels": 1,
  "public.contact_company_memberships": 5,
  "public.contact_identifiers": 0,
  "public.crm_import_batch_rows": 0,
  "public.contact_sources": 6,
  "public.contacts": 6,
  "public.rcm_practice_links": 2,
  "public.companies": 3,
  "public.tags": 0,
  "public.crm_import_batches": 0,
  "public.crm_google_accounts": 0,
  "public.crm_google_sync_schedule": 0,
  "crm_private.assistant_requests": 0,
  "public.sales": 3,
  "public.user_invitations": 0,
  "auth.identities": 3,
  "auth.users": 3,
  "crm_private.aut0_app_simulator": 0,
  "public.fixture_runs": 1,
};

const AUTH_AND_HTTP_STUBS = `
  alter table auth.users
    add column instance_id uuid,
    add column aud text,
    add column role text,
    add column encrypted_password text,
    add column email_confirmed_at timestamptz,
    add column updated_at timestamptz,
    add column confirmation_token text,
    add column recovery_token text,
    add column email_change_token_new text,
    add column email_change text;
  create table auth.sessions (
    id uuid primary key,
    user_id uuid not null references auth.users(id) on delete cascade
  );
  create table auth.scim_users (
    id uuid primary key,
    user_id uuid references auth.users(id) on delete set null
  );
  create function extensions.http_set_curlopt(text, text) returns boolean
    language sql as $$ select true $$;
  create function extensions.http_get(url text, out status integer)
    language sql as $$ select 404 $$;
  grant execute on function extensions.http_set_curlopt(text, text), extensions.http_get(text) to authenticated;
`;

const ORDINARY_RECORDS = `
  insert into auth.users (id, email, is_sso_user)
  values ('${ORDINARY_USER}', 'ordinary@example.invalid', false);
  insert into public.companies (name, logo) values ('Ordinary Practice', '{}');
  insert into public.tags (name, color) values ('Ordinary tag', 'red');
  insert into public.contacts (last_name, company_id, tags, avatar)
  select 'Ordinary', company.id, array[tag.id], '{}' from public.companies company, public.tags tag
  where company.name = 'Ordinary Practice';
  insert into public.deals (name, company_id, contact_ids, stage, amount)
  select 'Ordinary deal', company_id, array[id], 'initial', 100 from public.contacts where last_name = 'Ordinary';
  insert into public.tasks (contact_id, text)
  select id, 'Ordinary task' from public.contacts where last_name = 'Ordinary';
`;

const companyOf = (runId: string) =>
  `(select min(id) from public.companies where fixture_run_id = '${runId}')`;
const contactOf = (runId: string) =>
  `(select min(id) from public.contacts where fixture_run_id = '${runId}')`;
const dealOf = (runId: string) =>
  `(select min(id) from public.deals where fixture_run_id = '${runId}')`;
const ORDINARY_COMPANY =
  "(select id from public.companies where name = 'Ordinary Practice')";
const ORDINARY_TAG = "(select id from public.tags where name = 'Ordinary tag')";
const memberOf = (runId: string) =>
  `(select id from public.sales where user_id = '${identitiesOf(runId)[0].userId}')`;
const ORDINARY_MEMBER = `(select id from public.sales where user_id = '${ORDINARY_USER}')`;

const addDecision = (salesId: string, userId: string) => `
  insert into public.crm_outreach_approval_decisions (
    draft_id, revision_id, content_hash, recipient_count, decision, decided_at,
    decider_user_id, decider_sales_id, fixture_run_id
  )
  select draft_id, id, content_hash, recipient_count, 'approved', now(), '${userId}', ${salesId}, '${RUN}'
  from public.crm_outreach_draft_revisions where fixture_run_id = '${RUN}';
`;

const ADD_RUN_TASK = `insert into public.tasks (contact_id, text, fixture_run_id) values (${contactOf(RUN)}, 'Late', '${RUN}')`;

const accountOf = (runId: string) => identitiesOf(runId)[0].userId;
const ADD_RUN_SESSION = `insert into auth.sessions values ('${STRAY_USER}', '${accountOf(RUN)}')`;
const CHANGE_AUTH_EMAIL = `update auth.users set email = 'member@elsewhere.invalid' where id = '${accountOf(RUN)}'`;
const moveIdentity = (from: string, to: string) =>
  `update auth.identities set user_id = '${accountOf(to)}' where provider_id = '${accountOf(from)}'`;
const addCopy = (runId: string | null) =>
  `insert into crm_private.gmail_message_copies values (${runId ? `'${runId}'` : "null"}, 'message', 'copy', false);`;

const addMatch = (resolution: {
  contactId?: string;
  companyId?: string;
  salesId?: string;
  userId?: string;
}) => `
  insert into public.crm_match_queue (
    source, source_event_id, channel, direction, occurred_at, summary, fixture_run_id,
    resolved_contact_id, resolved_company_id, reason, resolved_by_user_id, resolved_by_sales_id, resolved_at
  ) values (
    'gmail', 'message', 'email', 'inbound', now(), 'Received a sales email', '${RUN}',
    ${resolution.contactId ?? (resolution.companyId ? "null" : contactOf(RUN))}, ${resolution.companyId ?? "null"},
    'Confirmed by phone', '${resolution.userId ?? accountOf(RUN)}', ${resolution.salesId ?? memberOf(RUN)}, now()
  );
`;

const ADD_DELIVERY_ATTEMPT = `
  insert into public.crm_delivery_attempts (draft_id, revision_id, contact_id, content_hash, state, fixture_run_id)
  select revision.draft_id, revision.id, recipient.contact_id, revision.content_hash, 'claimed', '${RUN}'
  from public.crm_outreach_draft_revisions as revision
  join public.crm_outreach_draft_recipients as recipient on recipient.revision_id = revision.id
  where revision.fixture_run_id = '${RUN}';
`;

const addInbox = (salesId: string, runId: string | null) => `
  insert into public.crm_google_accounts (account_id, account_email, owner_sales_id, capabilities, status, connected_at, fixture_run_id)
  select encode(sha256('member@example.invalid'), 'hex'), 'member@example.invalid', ${salesId}, '{}', 'reconnect_needed', now(), ${runId ? `'${runId}'` : "null"};
`;

const INBOX_ID = createHash("sha256")
  .update("member@example.invalid")
  .digest("hex");
const addInboxLimit = (dailyLimit: number, runId: string | null) => `
  insert into public.crm_campaign_inbox_limits (account_id, daily_limit, fixture_run_id)
  values ('${INBOX_ID}', ${dailyLimit}, ${runId ? `'${runId}'` : "null"});
`;
const moveInbox = (from: string, to: string) => {
  const record = (salesId: string, status: string, disconnectedAt: string) =>
    `select crm_private.record_google_account('${INBOX_ID}', 'member@example.invalid', ${salesId}, '{}', '${status}', now(), ${disconnectedAt});`;
  return (
    record(from, "disconnected", "now()") +
    record(to, "reconnect_needed", "null")
  );
};

const RUN_CAMPAIGN = `(select id from public.crm_campaigns where fixture_run_id = '${RUN}')`;
const ADD_CAMPAIGN = `
  insert into public.crm_campaigns (name, audience_filter, sending_account_ids, owner_sales_id, fixture_run_id)
  select 'Run campaign', '{}', array_agg(account_id), ${memberOf(RUN)}, '${RUN}' from public.crm_google_accounts;
  insert into public.crm_campaign_steps (campaign_id, step_order, day_offset, purpose, fixture_run_id)
  values (${RUN_CAMPAIGN}, 1, 0, 'Introduce the service', '${RUN}');
  insert into public.crm_campaign_people (campaign_id, contact_id, chosen_address, assigned_account_id, fixture_run_id)
  select id, ${contactOf(RUN)}, 'provider@example.invalid', sending_account_ids[1], '${RUN}'
  from public.crm_campaigns where fixture_run_id = '${RUN}';
  insert into public.crm_campaign_messages (campaign_id, person_id, step_id, subject, body, fixture_run_id)
  select person.campaign_id, person.id, step.id, 'Hello', 'Would a short call help?', '${RUN}'
  from public.crm_campaign_people person join public.crm_campaign_steps step using (campaign_id);
  insert into public.crm_campaign_decisions
    (campaign_id, approval_round, content_hash, decision, decided_at, decider_user_id, decider_sales_id, fixture_run_id)
  values (${RUN_CAMPAIGN}, 1, '${"a".repeat(64)}', 'approved', now(), '${accountOf(RUN)}', ${memberOf(RUN)}, '${RUN}');
  insert into public.crm_campaign_preparers (campaign_id, actor_type, actor_id, sales_id, fixture_run_id)
  values (${RUN_CAMPAIGN}, 'human', '${accountOf(RUN)}', ${memberOf(RUN)}, '${RUN}');
  select crm_private.issue_campaign_unsubscribe_token(id) from public.crm_campaign_people;
  insert into public.crm_campaign_sending_settings (postal_address, fixture_run_id) values ('1 Synthetic Way', '${RUN}');
  insert into public.crm_campaign_inbox_limits (account_id, fixture_run_id)
  select account_id, fixture_run_id from public.crm_google_accounts where fixture_run_id = '${RUN}';
`;
const CAMPAIGN_COUNTS = {
  "crm_private.campaign_unsubscribe_tokens": 1,
  "public.crm_campaign_messages": 1,
  "public.crm_campaign_people": 1,
  "public.crm_campaign_steps": 1,
  "public.crm_campaign_decisions": 1,
  "public.crm_campaign_preparers": 1,
  "public.crm_campaigns": 1,
  "public.crm_campaign_sending_settings": 1,
  "public.crm_campaign_inbox_limits": 1,
};

const ADD_MEETING = `
  insert into public.crm_meetings (meeting_key, kind, title, starts_at, ends_at, time_zone, status, owner_sales_id, organizer_side, fixture_run_id)
  values ('${"a".repeat(32)}', 'prospect', 'Intro call', now(), now(), 'UTC', 'confirmed', ${memberOf(RUN)}, 'ours', '${RUN}');
  insert into public.crm_meeting_guests (meeting_id, contact_id, response, fixture_run_id)
  select id, ${contactOf(RUN)}, 'accepted', '${RUN}' from public.crm_meetings where fixture_run_id = '${RUN}';
`;
const ADD_CALENDAR_WRITE = `
  insert into crm_private.calendar_meeting_links (meeting_key, account_id, google_event_id, fixture_run_id)
  select '${"a".repeat(32)}', account_id, 'synthetic0event', '${RUN}' from public.crm_google_accounts where fixture_run_id = '${RUN}';
  insert into crm_private.calendar_write_requests
    (owner_sales_id, account_id, action, request_id, request_hash, google_event_id, meeting_id, state, fixture_run_id)
  select meeting.owner_sales_id, account.account_id, 'create', 'request-1', '${"b".repeat(64)}', 'synthetic0event', meeting.id, 'pending', '${RUN}'
  from public.crm_meetings as meeting join public.crm_google_accounts as account using (fixture_run_id)
  where fixture_run_id = '${RUN}';
`;
const MEETING_COUNTS = {
  "crm_private.calendar_write_requests": 1,
  "crm_private.calendar_meeting_links": 1,
  "public.crm_meeting_guests": 1,
  "public.crm_meetings": 1,
};

const addFile = (runId: string | null) => `
  insert into public.crm_files (google_file_id, name, mime_type, web_view_link, owner_account_id, company_id, attached_by_sales_id, fixture_run_id)
  select 'synthetic-file', 'Agreement', 'application/pdf', 'https://drive.google.com/file/d/synthetic-file/view',
    account_id, ${companyOf(RUN)}, owner_sales_id, ${runId ? `'${runId}'` : "null"}
  from public.crm_google_accounts;
`;

const addFolder = (runId: string | null) => `
  insert into public.crm_company_drive_folders (company_id, google_file_id, owner_account_id, created_by_sales_id, fixture_run_id)
  select ${companyOf(RUN)}, 'synthetic-folder', account_id, owner_sales_id, ${runId ? `'${runId}'` : "null"}
  from public.crm_google_accounts;
`;

const addAccount = (email: string, runId: string | null) => `
  insert into auth.users (id, email) values ('${STRAY_USER}', '${email}');
  insert into public.sales (email, administrator, user_id, fixture_run_id)
  values ('${email}', false, '${STRAY_USER}', ${runId ? `'${runId}'` : "null"});
`;

let database: PGlite;
let connection: Connection;

const rowsOf = async (sql: string) =>
  (await connection.query(sql)).rows as Record<string, unknown>[];

const snapshot = async () => {
  const tables = await rowsOf(`
    select format('%I.%I', schemaname, tablename) as name from pg_tables
    where schemaname in ('public', 'crm_private', 'auth', 'storage') order by 1
  `);
  const contents = tables.map(
    ({ name }) =>
      `select '${name}' as name, md5(coalesce(string_agg(t::text, E'\\n' order by t::text), '')) as content from ${name} t`,
  );
  return rowsOf(`
    ${contents.join(" union all ")}
    union all select schemaname || '.' || sequencename, last_value::text from pg_sequences
    order by name
  `);
};

const previewUnchanged = async (runId: string) => {
  const before = await snapshot();
  const preview = await previewCleanup(connection, runId);
  expect(await snapshot()).toEqual(before);
  return preview;
};

const autocommitting = (): Connection => ({
  query: async (sql) => {
    await database.exec("savepoint statement");
    try {
      return await connection.query(sql);
    } catch (error) {
      await database.exec("rollback to savepoint statement");
      throw error;
    }
  },
});

const isDelete = (sql: string) => sql.includes("do $cleanup$");

const refusalOf = (clearing: Promise<unknown>) =>
  clearing.then(
    () => "cleared",
    (error) => error.refusals ?? error,
  );

// Replica mode skips the scope triggers and foreign keys, as drifted or legacy rows would have.
const withPlanted = async <T>(sql: string, run: () => Promise<T>) => {
  await database.exec("begin; set local session_replication_role = replica");
  try {
    await database.exec(sql);
    await database.exec("set local session_replication_role = origin");
    return await run();
  } finally {
    await database.exec("rollback");
  }
};

beforeAll(async () => {
  database = await createTestDatabase();
  await database.exec(AUTH_AND_HTTP_STUBS);
  connection = {
    query: async (sql) => ({
      rows: (await database.query<Record<string, unknown>>(sql)).rows,
    }),
  };
  await seedCRM(connection, RUN);
  await seedCRM(connection, OTHER_RUN);
  await database.exec(
    `insert into public.user_invitations values ('${ORDINARY_USER}')`,
  );
  await database.exec(ORDINARY_RECORDS);
}, 120_000);

afterAll(() => database?.close());

describe("previewCleanup", () => {
  it("previews only the named run", async () => {
    const preview = await previewUnchanged(RUN);
    const other = await previewUnchanged(OTHER_RUN);

    expect(preview).toMatchObject({ runId: RUN, status: "present" });
    expect(preview.refusals).toEqual([]);
    expect(preview.counts).toEqual(EXPECTED_PREVIEW);
    expect(preview.counts).toMatchObject({
      "auth.users": EXPECTED_COUNTS.identities,
      "public.companies": EXPECTED_COUNTS.companies,
      "public.contacts": EXPECTED_COUNTS.contacts,
      "public.rcm_practice_links": EXPECTED_COUNTS.rcm_practice_links,
    });
    for (const table of Object.keys(EXPECTED_PREVIEW) as RunTable[]) {
      const shared = preview.owned[table].filter((key) =>
        other.owned[table].includes(key),
      );
      expect({ table, shared }).toEqual({ table, shared: [] });
    }
    expect(preview.owned["public.fixture_runs"]).toEqual([RUN]);
    expect(preview.owned["auth.users"]).toEqual(
      identitiesOf(RUN)
        .map(({ userId }) => userId)
        .sort(),
    );
    const ordinary = await rowsOf(`
      select 'public.companies' as name, id::text from public.companies where fixture_run_id is null
      union all select 'public.contacts', id::text from public.contacts where fixture_run_id is null
      union all select 'public.deals', id::text from public.deals where fixture_run_id is null
      union all select 'public.tasks', id::text from public.tasks where fixture_run_id is null
      union all select 'public.tags', id::text from public.tags where fixture_run_id is null
      union all select 'public.sales', id::text from public.sales where fixture_run_id is null
    `);
    expect(ordinary).toHaveLength(6);
    for (const { name, id } of ordinary)
      expect(preview.owned[name as RunTable]).not.toContain(id);
  });

  it("reports a run that was never seeded as already clear", async () => {
    const preview = await previewUnchanged("synthetic-unknown");

    expect(preview).toMatchObject({ status: "already_clear", refusals: [] });
    expect(new Set(Object.values(preview.counts))).toEqual(new Set([0]));
  });

  it("includes the rows the seed does not create", async () => {
    const { counts, refusals } = await withPlanted(
      `
      insert into public.contact_identifiers values (${contactOf(RUN)}, 'npi', '1234567890');
      insert into public.contact_research_edits (contact_id) values (${contactOf(RUN)});
      insert into public.contact_research_snapshots (contact_source_id, snapshot_key, captured_at)
      select min(id), 'first', now() from public.contact_sources where fixture_run_id = '${RUN}';
      insert into public.crm_activity_participants (event_id, contact_id)
      select id, contact_id from public.crm_activity_events where fixture_run_id = '${RUN}';
      insert into crm_private.gmail_message_copies values ('${RUN}', 'message', 'copy', true);
      insert into crm_private.gmail_held_participants values ('${RUN}', 'message', ${contactOf(RUN)}, null);
      insert into crm_private.aut0_app_simulator (fixture_run_id, operation, mode, response)
      values ('${RUN}', 'link_customer', 'immediate', '{"contract": "aut0-app/v1", "request_id": "${CORRELATION_ID}", "operation": "link_customer", "result": "failed", "failure_code": "org_unavailable"}');
      insert into public.tags (name, color, fixture_run_id) values ('Run tag', 'red', '${RUN}');
      insert into public.deal_notes (deal_id, text, fixture_run_id) values (${dealOf(RUN)}, 'Run note', '${RUN}');
      insert into public.crm_customers (company_id, name, fixture_run_id) values (${companyOf(RUN)}, 'Run Practice', '${RUN}');
      ${addInbox(memberOf(RUN), RUN)}
      ${ADD_CAMPAIGN}
      ${ADD_MEETING}
      ${ADD_CALENDAR_WRITE}
      ${addFile(RUN)}
      ${addFolder(RUN)}
      ${addDecision(memberOf(RUN), identitiesOf(RUN)[0].userId)}
      ${ADD_DELIVERY_ATTEMPT}
      ${addMatch({})}
      insert into crm_private.calendar_held_meetings (item_id, fixture_run_id, meeting_key, account_key, guest_responses, participant_ids)
      select id, '${RUN}', 'meeting', 'account', '[]', '[]' from public.crm_match_queue where fixture_run_id = '${RUN}';
      insert into crm_private.calendar_guest_lists values ('${RUN}', 'meeting', '{}', '[]');
      select crm_private.claim_assistant_request(${memberOf(RUN)}, 'email_draft', 1);
      `,
      () => previewUnchanged(RUN),
    );

    expect(refusals).toEqual([]);
    expect(counts).toEqual({
      ...EXPECTED_PREVIEW,
      ...CAMPAIGN_COUNTS,
      ...MEETING_COUNTS,
      "public.crm_files": 1,
      "public.crm_company_drive_folders": 1,
      "public.crm_delivery_attempts": 1,
      "public.crm_outreach_approval_decisions": 1,
      "public.contact_identifiers": 1,
      "public.contact_research_edits": 1,
      "public.contact_research_snapshots": 1,
      "public.crm_activity_participants": 1,
      "crm_private.gmail_message_copies": 1,
      "crm_private.gmail_held_participants": 1,
      "crm_private.calendar_held_meetings": 1,
      "crm_private.calendar_guest_lists": 1,
      "public.crm_match_queue": 1,
      "public.crm_google_accounts": 1,
      "crm_private.assistant_requests": 1,
      "public.tags": 1,
      "public.deal_notes": 1,
      "public.crm_customers": 1,
      "crm_private.aut0_app_simulator": 1,
    });
  });

  it("keeps the digest stable on repeat and changes it when a run row is added", async () => {
    const { digest } = await previewUnchanged(RUN);
    const grown = await withPlanted(ADD_RUN_TASK, () => previewUnchanged(RUN));

    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect((await previewUnchanged(RUN)).digest).toBe(digest);
    expect((await previewUnchanged(OTHER_RUN)).digest).not.toBe(digest);
    expect(grown.counts["public.tasks"]).toBe(3);
    expect(grown.digest).not.toBe(digest);
  });

  it("refuses an unsafe run id before any query", async () => {
    const unused: Connection = {
      query: () => Promise.reject(new Error("queried")),
    };

    await expect(previewCleanup(unused, "run'; drop table x")).rejects.toThrow(
      /Run id/,
    );
  });
});

describe("refusals", () => {
  const missing = (table: string, count = 1) => ({
    code: "missing_marker",
    table,
    count,
  });
  const uncertain = (table: string) => ({
    code: "uncertain_ownership",
    table,
    count: 1,
  });
  const crossRun = (table: string, count = 1) => ({
    code: "cross_run_reference",
    table,
    count,
  });

  it.each([
    {
      name: "an unmarked contact on a run company",
      plant: `insert into public.contacts (last_name, company_id) values ('Unmarked', ${companyOf(RUN)})`,
      refusals: [missing("public.contacts")],
    },
    {
      name: "an unmarked file link on a run company",
      plant: `${addInbox(memberOf(RUN), RUN)} ${addFile(null)}`,
      refusals: [crossRun("public.crm_files"), missing("public.crm_files")],
    },
    {
      name: "an unmarked Drive folder on a run company",
      plant: `${addInbox(memberOf(RUN), RUN)} ${addFolder(null)}`,
      refusals: [
        crossRun("public.crm_company_drive_folders"),
        missing("public.crm_company_drive_folders"),
      ],
    },
    {
      name: "an ordinary task on a run contact",
      plant: `insert into public.tasks (contact_id, text) values (${contactOf(RUN)}, 'Unmarked')`,
      refusals: [missing("public.tasks")],
    },
    {
      name: "a run-domain auth user without a sales member",
      plant: `insert into auth.users (id, email) values ('${STRAY_USER}', 'Stray@${RUN}.example.invalid')`,
      refusals: [missing("auth.users")],
    },
    {
      name: "a run-domain sales member without the marker",
      plant: addAccount(`stray@${RUN}.example.invalid`, null),
      refusals: [missing("auth.users"), missing("public.sales")],
    },
    {
      name: "a run whose fixture_runs row is gone",
      plant: `delete from public.fixture_runs where run_id = '${RUN}'`,
      refusals: [
        missing("public.companies", 3),
        missing("public.contact_sources", 6),
        missing("public.contacts", 6),
        missing("public.crm_activity_events"),
        missing("public.crm_customer_setups"),
        missing("public.crm_outreach_draft_recipients"),
        missing("public.crm_outreach_draft_revisions"),
        missing("public.crm_outreach_drafts"),
        missing("public.deals", 4),
        missing("public.sales", 3),
        missing("public.tasks", 2),
      ],
    },
    {
      name: "a run member with a foreign email",
      plant: `update public.sales set email = 'member@elsewhere.invalid' where id = ${memberOf(RUN)}`,
      refusals: [uncertain("public.sales")],
    },
    {
      name: "a run member with an unknown account",
      plant: addAccount(`stray@${RUN}.example.invalid`, RUN),
      refusals: [uncertain("auth.users"), uncertain("public.sales")],
    },
    {
      name: "a run member with another run member's email",
      plant: `update public.sales set email = '${identitiesOf(RUN)[1].email}' where id = ${memberOf(RUN)}`,
      refusals: [uncertain("public.sales")],
    },
    {
      name: "a run account whose Auth email is foreign",
      plant: CHANGE_AUTH_EMAIL,
      refusals: [uncertain("auth.users")],
    },
    {
      name: "a run account without an Auth email",
      plant: `update auth.users set email = null where id = '${accountOf(RUN)}'`,
      refusals: [uncertain("auth.users")],
    },
    {
      name: "a run account that holds another run's email identity",
      plant: moveIdentity(OTHER_RUN, RUN),
      refusals: [uncertain("auth.identities")],
    },
    {
      name: "a run email identity held by another run's account",
      plant: moveIdentity(RUN, OTHER_RUN),
      refusals: [uncertain("auth.identities")],
    },
    {
      name: "a run email identity with a foreign email",
      plant: `update auth.identities set identity_data = identity_data || '{"email": "member@elsewhere.invalid"}'
        where provider_id = '${accountOf(RUN)}'`,
      refusals: [uncertain("auth.identities")],
    },
    {
      name: "a run email identity with another run's subject",
      plant: `update auth.identities set identity_data = identity_data || '{"sub": "${accountOf(OTHER_RUN)}"}'
        where provider_id = '${accountOf(RUN)}'`,
      refusals: [uncertain("auth.identities")],
    },
    {
      name: "a run account linked to another provider",
      plant: `insert into auth.identities (provider_id, user_id, identity_data, provider)
        select provider_id, user_id, identity_data, 'google' from auth.identities where provider_id = '${accountOf(RUN)}'`,
      refusals: [uncertain("auth.identities")],
    },
    {
      name: "a run account with a session that its deletion would cascade to",
      plant: ADD_RUN_SESSION,
      refusals: [uncertain("auth.sessions")],
    },
    {
      name: "a run member who is an administrator",
      plant: `update public.sales set administrator = true where id = ${memberOf(RUN)}`,
      refusals: [uncertain("public.sales")],
    },
    {
      name: "a run contact note with attachments",
      plant: `insert into public.contact_notes (contact_id, attachments, fixture_run_id)
        values (${contactOf(RUN)}, array['{"path": "shared"}'::jsonb], '${RUN}')`,
      refusals: [uncertain("public.contact_notes")],
    },
    {
      name: "a run deal note with attachments",
      plant: `insert into public.deal_notes (deal_id, attachments, fixture_run_id)
        values (${dealOf(RUN)}, array['{"path": "shared"}'::jsonb], '${RUN}')`,
      refusals: [uncertain("public.deal_notes")],
    },
    {
      name: "a directory user that outlives its run account",
      plant: `insert into auth.scim_users values ('${STRAY_USER}', '${identitiesOf(RUN)[0].userId}')`,
      refusals: [uncertain("auth.scim_users")],
    },
    {
      name: "a new table that references contacts",
      plant:
        "create table public.contact_scores (contact_id bigint references public.contacts(id))",
      refusals: [uncertain("public.contact_scores")],
    },
    {
      name: "a new table with a fixture_run_id column",
      plant: "create table public.run_reports (fixture_run_id text)",
      refusals: [uncertain("public.run_reports")],
    },
    {
      name: "a run deal that lists another run's contact",
      plant: `update public.deals set contact_ids = contact_ids || ${contactOf(OTHER_RUN)} where id = ${dealOf(RUN)}`,
      refusals: [crossRun("public.deals")],
    },
    {
      name: "an ordinary deal that lists a run contact",
      plant: `update public.deals set contact_ids = contact_ids || ${contactOf(RUN)} where name = 'Ordinary deal'`,
      refusals: [crossRun("public.deals")],
    },
    {
      name: "a run contact with an ordinary tag",
      plant: `update public.contacts set tags = array[${ORDINARY_TAG}] where id = ${contactOf(RUN)}`,
      refusals: [crossRun("public.contacts")],
    },
    {
      name: "a run contact that is a member of an ordinary company",
      plant: `insert into public.contact_company_memberships values (${contactOf(RUN)}, ${ORDINARY_COMPANY}, 'doctor')`,
      refusals: [crossRun("public.contact_company_memberships")],
    },
    {
      name: "a run task on another run's deal",
      plant: `update public.tasks set deal_id = ${dealOf(OTHER_RUN)} where fixture_run_id = '${RUN}'`,
      refusals: [crossRun("public.tasks", 2)],
    },
    {
      name: "an ordinary company assigned to a run member",
      plant: `update public.companies set sales_id = ${memberOf(RUN)} where id = ${ORDINARY_COMPANY}`,
      refusals: [crossRun("public.companies")],
    },
    {
      name: "an ordinary task assigned to a run member",
      plant: `update public.tasks set sales_id = ${memberOf(RUN)} where text = 'Ordinary task'`,
      refusals: [crossRun("public.tasks")],
    },
    {
      name: "a run task assigned to an ordinary member",
      plant: `update public.tasks set sales_id = ${ORDINARY_MEMBER} where fixture_run_id = '${RUN}'`,
      refusals: [crossRun("public.tasks", 2)],
    },
    {
      name: "another run's task assigned to a run member",
      plant: `update public.tasks set sales_id = ${memberOf(RUN)} where fixture_run_id = '${OTHER_RUN}'`,
      refusals: [crossRun("public.tasks", 2)],
    },
    {
      name: "a run task assigned to another run's member",
      plant: `update public.tasks set sales_id = ${memberOf(OTHER_RUN)} where fixture_run_id = '${RUN}'`,
      refusals: [crossRun("public.tasks", 2)],
    },
    {
      name: "another run's activity logged by a run member",
      plant: `update public.crm_activity_events set actor_sales_id = ${memberOf(RUN)} where fixture_run_id = '${OTHER_RUN}'`,
      refusals: [crossRun("public.crm_activity_events")],
    },
    {
      name: "another run's draft created by a run member",
      plant: `update public.crm_outreach_drafts set created_by_sales_id = ${memberOf(RUN)} where fixture_run_id = '${OTHER_RUN}'`,
      refusals: [crossRun("public.crm_outreach_drafts")],
    },
    {
      name: "another run's draft revision prepared by a run member",
      plant: `update public.crm_outreach_draft_revisions set actor_sales_id = ${memberOf(RUN)} where fixture_run_id = '${OTHER_RUN}'`,
      refusals: [crossRun("public.crm_outreach_draft_revisions")],
    },
    {
      name: "a run decision by an ordinary member",
      plant: addDecision(ORDINARY_MEMBER, identitiesOf(RUN)[0].userId),
      refusals: [crossRun("public.crm_outreach_approval_decisions")],
    },
    {
      name: "a run decision by an ordinary account",
      plant: addDecision(memberOf(RUN), ORDINARY_USER),
      refusals: [crossRun("public.crm_outreach_approval_decisions")],
    },
    {
      name: "another run's draft addressed to a run contact",
      plant: `update public.crm_outreach_draft_recipients set contact_id = ${contactOf(RUN)} where fixture_run_id = '${OTHER_RUN}'`,
      refusals: [crossRun("public.crm_outreach_draft_recipients")],
    },
    {
      name: "another run's draft addressed to a run company inbox",
      plant: `update public.crm_outreach_draft_recipients set channel_scope = 'shared', company_id = ${companyOf(RUN)}
        where fixture_run_id = '${OTHER_RUN}'`,
      refusals: [crossRun("public.crm_outreach_draft_recipients")],
    },
    {
      name: "another run's draft about a run deal",
      plant: `update public.crm_outreach_draft_recipients set deal_id = ${dealOf(RUN)} where fixture_run_id = '${OTHER_RUN}'`,
      refusals: [crossRun("public.crm_outreach_draft_recipients")],
    },
    {
      name: "a run match resolved to another run's contact",
      plant: addMatch({ contactId: contactOf(OTHER_RUN) }),
      refusals: [crossRun("public.crm_match_queue")],
    },
    {
      name: "a run match resolved to an ordinary company",
      plant: addMatch({ companyId: ORDINARY_COMPANY }),
      refusals: [crossRun("public.crm_match_queue")],
    },
    {
      name: "a run match resolved by an ordinary member",
      plant: addMatch({ salesId: ORDINARY_MEMBER }),
      refusals: [crossRun("public.crm_match_queue")],
    },
    {
      name: "a run match resolved by an ordinary account",
      plant: addMatch({ userId: ORDINARY_USER }),
      refusals: [crossRun("public.crm_match_queue")],
    },
    {
      name: "a run contact restricted by an ordinary account",
      plant: `update public.contact_restrictions set restricted_by = '${ORDINARY_USER}' where contact_id in
        (select id from public.contacts where fixture_run_id = '${RUN}')`,
      refusals: [crossRun("public.contact_restrictions")],
    },
    {
      name: "a run campaign that sends from an ordinary inbox",
      plant: `${addInbox(ORDINARY_MEMBER, null)} ${ADD_CAMPAIGN}
        update public.crm_campaign_people set assigned_account_id = null;`,
      refusals: [crossRun("public.crm_campaigns")],
    },
    {
      name: "a workspace capture schedule switched by a run member",
      plant: `update public.crm_google_sync_schedule set updated_by_sales_id = ${memberOf(RUN)} where fixture_run_id is null`,
      refusals: [crossRun("public.crm_google_sync_schedule")],
    },
  ])("refuses $name", async ({ plant, refusals }) => {
    await withPlanted(plant, async () => {
      const preview = await previewUnchanged(RUN);
      const before = await snapshot();
      const refused = await refusalOf(
        clearRun(autocommitting(), RUN, {
          digest: preview.digest,
          correlationId: CORRELATION_ID,
        }),
      );

      expect(preview.status).toBe("present");
      expect(preview.refusals).toEqual(refusals);
      expect(refused).toEqual(refusals);
      expect(await snapshot()).toEqual(before);
    });
  });
});

describe("clearRun", () => {
  const LOGS = [
    "public.crm_audit_events",
    "crm_private.pending_audit_histories",
  ];

  const records = async () =>
    (await snapshot()).filter(
      ({ name }) => !LOGS.includes(String(name)) && !/_seq$/.test(String(name)),
    );

  const auditOutside = (runId: string) =>
    rowsOf(`
      select * from public.crm_audit_events where fixture_run_id is distinct from '${runId}' order by id
    `);

  const clear = async (runId: string, through = connection) => {
    const { digest } = await previewCleanup(connection, runId);
    return clearRun(through, runId, { digest, correlationId: CORRELATION_ID });
  };

  it("clears only the named run", async () => {
    const run = "synthetic-gamma";
    const recordsBefore = await records();
    const auditBefore = await auditOutside(run);
    await seedCRM(connection, run);
    const { digest } = await previewCleanup(connection, run);
    expect(await records()).not.toEqual(recordsBefore);

    const receipt = await clearRun(connection, run, {
      digest,
      correlationId: CORRELATION_ID,
    });

    expect(receipt).toEqual({
      runId: run,
      status: "cleared",
      digest,
      correlationId: CORRELATION_ID,
      deleted: EXPECTED_PREVIEW,
      remaining: 0,
    });
    expect(await records()).toEqual(recordsBefore);
    expect(await auditOutside(run)).toEqual(auditBefore);
    expect(await previewUnchanged(run)).toMatchObject({
      status: "already_clear",
      refusals: [],
    });
    expect(await readCounts(connection, OTHER_RUN)).toEqual(EXPECTED_COUNTS);
  });

  it("audits every deleted record under the receipt's correlation id", async () => {
    await withPlanted("", async () => {
      const { deleted } = await clear(RUN, autocommitting());

      const audited = await rowsOf(`
        select entity_type, actor_type, actor_id, operation, fixture_run_id, count(*)::int as total
        from public.crm_audit_events where correlation_id = '${CORRELATION_ID}'
          and fixture_run_id = '${RUN}'
        group by 1, 2, 3, 4, 5 order by 1
      `);
      expect(audited).toEqual(
        ["companies", "contacts", "deals", "sales", "tasks"].map((name) => ({
          entity_type: name,
          actor_type: "system",
          actor_id: "fixture-cleanup",
          operation: "delete",
          fixture_run_id: RUN,
          total: deleted[`public.${name}` as RunTable],
        })),
      );
    });
  });

  it("clears a run after a decision, a delivery attempt, a second revision, a campaign, a meeting, a file link, a Drive folder and an assistant request", async () => {
    const triggers = () =>
      rowsOf(
        "select tgrelid::regclass::text as name, tgname, tgenabled from pg_trigger where not tgisinternal order by 1, 2",
      );
    const before = await triggers();
    await withPlanted(
      `
      ${addDecision(memberOf(RUN), identitiesOf(RUN)[0].userId)}
      ${ADD_DELIVERY_ATTEMPT}
      ${addInbox(memberOf(RUN), RUN)}
      ${ADD_CAMPAIGN}
      ${ADD_MEETING}
      ${ADD_CALENDAR_WRITE}
      ${addFile(RUN)}
      ${addFolder(RUN)}
      select crm_private.claim_assistant_request(${memberOf(RUN)}, 'email_draft', 1);
      insert into public.crm_outreach_draft_revisions (
        draft_id, revision_number, parent_revision_id, content_hash, recipient_count, actor_type, actor_id, fixture_run_id
      )
      select draft_id, 2, id, content_hash, recipient_count, actor_type, actor_id, fixture_run_id
      from public.crm_outreach_draft_revisions where fixture_run_id = '${RUN}';
      update public.crm_outreach_drafts draft
      set current_revision_id = revision.id, current_revision_number = 2
      from public.crm_outreach_draft_revisions revision
      where revision.draft_id = draft.id and revision.revision_number = 2 and draft.fixture_run_id = '${RUN}';
      `,
      async () => {
        const { status, deleted } = await clear(RUN, autocommitting());

        expect(status).toBe("cleared");
        expect(deleted).toMatchObject({
          ...CAMPAIGN_COUNTS,
          ...MEETING_COUNTS,
          "public.crm_files": 1,
          "public.crm_company_drive_folders": 1,
          "crm_private.assistant_requests": 1,
          "public.crm_delivery_attempts": 1,
          "public.crm_outreach_approval_decisions": 1,
          "public.crm_outreach_draft_revisions": 2,
          "public.crm_outreach_drafts": 1,
        });
        expect(await triggers()).toEqual(before);
      },
    );
  });

  it("keeps the same message copy of another run and of no run", async () => {
    const copies = () =>
      rowsOf(
        "select fixture_run_id from crm_private.gmail_message_copies order by 1",
      );
    await withPlanted(
      [RUN, OTHER_RUN, null].map(addCopy).join("\n"),
      async () => {
        const { status, deleted } = await clear(RUN, autocommitting());

        expect(status).toBe("cleared");
        expect(deleted["crm_private.gmail_message_copies"]).toBe(1);
        expect(await copies()).toEqual([
          { fixture_run_id: OTHER_RUN },
          { fixture_run_id: null },
        ]);
      },
    );
  });

  it("clears a run's capture schedule and keeps the one of another run and of the workspace", async () => {
    const addSchedule = (runId: string) => `
      insert into public.crm_google_sync_schedule (updated_by_sales_id, fixture_run_id)
      values (${memberOf(runId)}, '${runId}');
    `;
    await withPlanted(addSchedule(RUN) + addSchedule(OTHER_RUN), async () => {
      const { status, deleted } = await clear(RUN, autocommitting());

      expect(status).toBe("cleared");
      expect(deleted["public.crm_google_sync_schedule"]).toBe(1);
      expect(
        await rowsOf(
          "select fixture_run_id from public.crm_google_sync_schedule order by 1",
        ),
      ).toEqual([{ fixture_run_id: OTHER_RUN }, { fixture_run_id: null }]);
    });
  });

  const inboxLimits = () =>
    rowsOf(
      "select daily_limit, fixture_run_id from public.crm_campaign_inbox_limits order by daily_limit",
    );

  it.each([
    { name: "the workspace", from: ORDINARY_MEMBER, scope: null },
    { name: "another run", from: memberOf(OTHER_RUN), scope: OTHER_RUN },
  ])(
    "clears a run that saved a limit for an inbox it took over from $name",
    async ({ from, scope }) => {
      await withPlanted(
        addInbox(from, scope) + addInboxLimit(55, scope),
        async () => {
          await database.exec(moveInbox(from, memberOf(RUN)));
          const unsaved = await previewUnchanged(RUN);
          await database.exec(`
            update public.sales set administrator = true where id = ${memberOf(RUN)};
            select set_config('request.jwt.claims', '{"role": "authenticated", "sub": "${accountOf(RUN)}"}', true);
            select public.save_campaign_sending('{"account_id": "${INBOX_ID}", "daily_limit": 32}');
            select set_config('request.jwt.claims', '', true);
            update public.sales set administrator = false where id = ${memberOf(RUN)};`);

          const { status, deleted } = await clear(RUN, autocommitting());

          expect(unsaved.refusals).toEqual([]);
          expect(unsaved.counts["public.crm_campaign_inbox_limits"]).toBe(0);
          expect(status).toBe("cleared");
          expect(deleted).toMatchObject({
            "public.crm_campaign_inbox_limits": 1,
            "public.crm_google_accounts": 1,
          });
          expect(await inboxLimits()).toEqual([
            { daily_limit: 55, fixture_run_id: scope },
          ]);
        },
      );
    },
  );

  it.each([
    { name: "the workspace", to: ORDINARY_MEMBER },
    { name: "another run", to: memberOf(OTHER_RUN) },
  ])(
    "clears a run that saved a limit for an inbox $name took over",
    async ({ to }) => {
      await withPlanted(
        addInbox(memberOf(RUN), RUN) + addInboxLimit(55, RUN),
        async () => {
          await database.exec(moveInbox(memberOf(RUN), to));

          const { status, deleted } = await clear(RUN, autocommitting());

          expect(status).toBe("cleared");
          expect(deleted).toMatchObject({
            "public.crm_campaign_inbox_limits": 1,
            "public.crm_google_accounts": 0,
          });
          expect(await inboxLimits()).toEqual([]);
        },
      );
    },
  );

  // A session insert takes RowShareLock on auth.users, which only this mode and stronger ones block.
  it("holds a lock that blocks new sessions until it commits", async () => {
    await withPlanted("", async () => {
      await clear(RUN, autocommitting());

      expect(
        await rowsOf(
          "select mode from pg_locks where relation = 'auth.users'::regclass",
        ),
      ).toContainEqual({ mode: "ExclusiveLock" });
    });
  });

  it("clears a run while another run's account has a session", async () => {
    await withPlanted(
      `insert into auth.sessions values ('${STRAY_USER}', '${accountOf(OTHER_RUN)}')`,
      async () => {
        const { status } = await clear(RUN, autocommitting());

        expect(status).toBe("cleared");
        expect(await rowsOf("select user_id from auth.sessions")).toEqual([
          { user_id: accountOf(OTHER_RUN) },
        ]);
      },
    );
  });

  it.each([
    {
      name: "a run account signs in",
      change: ADD_RUN_SESSION,
      refusal: {
        code: "uncertain_ownership",
        table: "auth.sessions",
        count: 1,
      },
    },
    {
      name: "a run account changes its Auth email",
      change: CHANGE_AUTH_EMAIL,
      refusal: { code: "uncertain_ownership", table: "auth.users", count: 1 },
    },
    {
      name: "a run account takes over another run's identity",
      change: moveIdentity(OTHER_RUN, RUN),
      refusal: {
        code: "uncertain_ownership",
        table: "auth.identities",
        count: 1,
      },
    },
    {
      name: "an ordinary task is added to a run contact",
      change: `insert into public.tasks (contact_id, text) values (${contactOf(RUN)}, 'Late')`,
      refusal: { code: "missing_marker", table: "public.tasks", count: 1 },
    },
    {
      name: "a table that references contacts is created",
      change:
        "create table public.contact_scores (contact_id bigint references public.contacts(id) on delete cascade)",
      refusal: {
        code: "uncertain_ownership",
        table: "database schema",
        count: 1,
      },
    },
    {
      name: "a run task is added",
      change: ADD_RUN_TASK,
      refusal: { code: "unexpected_count", table: "whole run", count: 46 },
    },
  ])("refuses when $name just before the delete", async (race) => {
    await withPlanted("", async () => {
      let changed: unknown;
      const racing: Connection = {
        query: async (sql) => {
          if (isDelete(sql)) {
            await database.exec("set local session_replication_role = replica");
            await database.exec(race.change);
            await database.exec("set local session_replication_role = origin");
            changed = await snapshot();
          }
          return autocommitting().query(sql);
        },
      };

      expect(await refusalOf(clear(RUN, racing))).toEqual([race.refusal]);
      expect(await snapshot()).toEqual(changed);
    });
  });

  it("undoes every delete when one table keeps rows it should lose", async () => {
    await withPlanted(
      `
      create function public.keep_row() returns trigger language plpgsql as 'begin return null; end';
      create trigger keep_row before delete on public.companies for each row execute function public.keep_row();
      `,
      async () => {
        const before = [await records(), await auditOutside("")];

        expect(await refusalOf(clear(RUN, autocommitting()))).toEqual([
          { code: "unexpected_count", table: "public.companies", count: 3 },
        ]);
        expect([await records(), await auditOutside("")]).toEqual(before);
      },
    );
  });

  it("fails when the rows are still there on read back", async () => {
    const ineffective: Connection = {
      query: async (sql) =>
        isDelete(sql) ? { rows: [] } : connection.query(sql),
    };

    await expect(clear(RUN, ineffective)).rejects.toThrow(
      /not clear: 45 deleted rows remain/,
    );
  });

  it("changes nothing when a cleanup is repeated", async () => {
    await withPlanted("", async () => {
      const { digest } = await clear(RUN, autocommitting());
      const before = await snapshot();

      const repeated = await clearRun(autocommitting(), RUN, {
        digest,
        correlationId: CORRELATION_ID,
      });

      expect(repeated.status).toBe("already_clear");
      expect(new Set(Object.values(repeated.deleted))).toEqual(new Set([0]));
      expect(await snapshot()).toEqual(before);
    });
  });
});

describe("the command", () => {
  let stdout: string[];
  let stderr: string[];

  const runCommand = async (args: string[], connect = () => connection) => {
    const before = await snapshot();
    const exitCode = await main(args, connect);
    expect(await snapshot()).toEqual(before);
    return { exitCode, lines: stdout.join("").trimEnd().split("\n") };
  };

  beforeEach(() => {
    stdout = [];
    stderr = [];
    vi.stubEnv("VITE_SUPABASE_URL", "http://127.0.0.1:54341");
    vi.spyOn(process.stdout, "write").mockImplementation((text) => {
      stdout.push(String(text));
      return true;
    });
    vi.spyOn(console, "error").mockImplementation((text) => {
      stderr.push(String(text));
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("prints only safe evidence for a clean run", async () => {
    const { digest, owned } = await previewCleanup(connection, RUN);

    const { exitCode, lines } = await runCommand([RUN]);

    expect(exitCode).toBe(0);
    expect(stderr).toEqual([]);
    expect(lines).toEqual(
      expect.arrayContaining([
        "cleanup_result=PREVIEW",
        "cleanup_mode=preview",
        `cleanup_run_id=${RUN}`,
        "cleanup_status=present",
        `cleanup_digest=${digest}`,
        "cleanup_count_contacts=6",
        "cleanup_count_auth_users=3",
        "cleanup_refusal_missing_marker=0",
      ]),
    );
    for (const line of lines)
      expect(line).toMatch(/^cleanup_[a-z0-9_]+=[A-Za-z0-9._-]*$/);
    for (const userId of owned["auth.users"])
      expect(lines.join("\n")).not.toContain(userId);
  });

  it("exits 4 and names only tables when it refuses", async () => {
    const { exitCode, lines } = await withPlanted(
      `insert into auth.users (id, email) values ('${STRAY_USER}', 'stray@${RUN}.example.invalid')`,
      () => runCommand([RUN]),
    );

    expect(exitCode).toBe(4);
    expect(lines).toEqual(
      expect.arrayContaining([
        "cleanup_result=REFUSED",
        "cleanup_refusal_missing_marker=1",
        "cleanup_refusal_uncertain_ownership=0",
      ]),
    );
    expect(stderr).toEqual(["missing_marker: auth.users (1)"]);
  });

  it("clears a run and prints a safe receipt", async () => {
    const { digest, owned } = await previewCleanup(connection, RUN);

    const exitCode = await withPlanted("", () =>
      main([RUN, "--confirm", digest], autocommitting),
    );

    const lines = stdout.join("").trimEnd().split("\n");
    expect(exitCode).toBe(0);
    expect(stderr).toEqual([]);
    expect(lines).toEqual(
      expect.arrayContaining([
        "cleanup_result=PASS",
        "cleanup_mode=apply",
        `cleanup_run_id=${RUN}`,
        "cleanup_status=cleared",
        `cleanup_digest=${digest}`,
        "cleanup_deleted_contacts=6",
        "cleanup_deleted_auth_users=3",
        "cleanup_remaining_total=0",
      ]),
    );
    for (const line of lines)
      expect(line).toMatch(/^cleanup_[a-z0-9_]+=[A-Za-z0-9._-]*$/);
    for (const userId of owned["auth.users"])
      expect(lines.join("\n")).not.toContain(userId);
  });

  it("exits 3 when the run has grown since the confirmed preview", async () => {
    const { digest } = await previewCleanup(connection, RUN);

    const { exitCode, lines } = await withPlanted(ADD_RUN_TASK, () =>
      runCommand([RUN, "--confirm", digest]),
    );

    expect(exitCode).toBe(3);
    expect(lines).toEqual(
      expect.arrayContaining([
        "cleanup_result=REFUSED",
        "cleanup_mode=apply",
        "cleanup_refusal_unexpected_count=46",
      ]),
    );
    expect(stderr).toEqual(["unexpected_count: whole run (46)"]);
  });

  it("exits 4 when it refuses to clear an unsafe run", async () => {
    const { exitCode, lines } = await withPlanted(
      `insert into auth.users (id, email) values ('${STRAY_USER}', 'stray@${RUN}.example.invalid')`,
      () => runCommand([RUN, "--confirm", "0".repeat(64)]),
    );

    expect(exitCode).toBe(4);
    expect(lines).toContain("cleanup_result=REFUSED");
    expect(stderr).toEqual(["missing_marker: auth.users (1)"]);
  });

  it.each([
    { name: "a missing digest", args: [RUN, "--confirm"], url: undefined },
    {
      name: "a malformed digest",
      args: [RUN, "--confirm", "abc'"],
      url: undefined,
    },
    { name: "a bad run id", args: ["Not_A_Run"], url: undefined },
    { name: "a missing run id", args: [], url: undefined },
    { name: "an extra argument", args: [RUN, "--force"], url: undefined },
    {
      name: "a hosted API",
      args: [RUN],
      url: "https://project.supabase.co",
    },
  ])("exits 2 for $name", async ({ args, url }) => {
    if (url) vi.stubEnv("VITE_SUPABASE_URL", url);

    const { exitCode, lines } = await runCommand(args);

    expect(exitCode).toBe(2);
    expect(lines).toEqual(["cleanup_result=FAIL"]);
  });

  it("exits 1 when the database is unreachable", async () => {
    const { exitCode, lines } = await runCommand([RUN], () => ({
      query: () => Promise.reject(new Error("connection refused")),
    }));

    expect(exitCode).toBe(1);
    expect(lines).toEqual(["cleanup_result=FAIL"]);
    expect(stderr).toEqual(["connection refused"]);
  });
});

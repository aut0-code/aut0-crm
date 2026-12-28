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
import { main, previewCleanup, type RunTable } from "./cleanupCRM.ts";
import {
  type Connection,
  EXPECTED_COUNTS,
  identitiesOf,
  seedCRM,
} from "./seedCRM.ts";

const RUN = "synthetic-alpha";
const OTHER_RUN = "synthetic-beta";
const ORDINARY_USER = "00000000-0000-4000-8000-000000000001";
const STRAY_USER = "00000000-0000-4000-8000-000000000002";

const EXPECTED_PREVIEW: Record<RunTable, number> = {
  "public.crm_delivery_attempts": 0,
  "public.crm_outreach_approval_decisions": 0,
  "public.crm_outreach_draft_recipients": 1,
  "public.crm_outreach_draft_revisions": 1,
  "public.crm_outreach_drafts": 1,
  "crm_private.gmail_message_copies": 0,
  "crm_private.gmail_held_participants": 0,
  "public.crm_activity_participants": 0,
  "public.crm_activity_events": 1,
  "public.tasks": 1,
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
  "public.sales": 3,
  "public.user_invitations": 0,
  "auth.identities": 3,
  "auth.users": 3,
  "public.fixture_runs": 1,
};

const AUTH_AND_HTTP_STUBS = `
  alter table auth.users
    add column instance_id uuid,
    add column aud text,
    add column role text,
    add column encrypted_password text,
    add column email_confirmed_at timestamptz,
    add column raw_app_meta_data jsonb,
    add column updated_at timestamptz,
    add column confirmation_token text,
    add column recovery_token text,
    add column email_change_token_new text,
    add column email_change text,
    add column banned_until timestamptz,
    add column deleted_at timestamptz;
  create table auth.identities (
    id uuid primary key default gen_random_uuid(),
    provider_id text not null,
    user_id uuid not null references auth.users(id) on delete cascade,
    identity_data jsonb not null,
    provider text not null,
    last_sign_in_at timestamptz,
    created_at timestamptz,
    updated_at timestamptz,
    unique (provider_id, provider)
  );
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

const ADD_DELIVERY_ATTEMPT = `
  insert into public.crm_delivery_attempts (draft_id, revision_id, content_hash, state, fixture_run_id)
  select draft_id, id, content_hash, 'claimed', '${RUN}'
  from public.crm_outreach_draft_revisions where fixture_run_id = '${RUN}';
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

// Replica mode skips the scope triggers and foreign keys, as drifted or legacy rows would have.
const withPlanted = async <T>(sql: string, run: () => Promise<T>) => {
  await database.exec("begin; set local session_replication_role = replica");
  try {
    await database.exec(sql);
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
      insert into public.tags (name, color, fixture_run_id) values ('Run tag', 'red', '${RUN}');
      insert into public.deal_notes (deal_id, text, fixture_run_id) values (${dealOf(RUN)}, 'Run note', '${RUN}');
      ${addDecision(memberOf(RUN), identitiesOf(RUN)[0].userId)}
      ${ADD_DELIVERY_ATTEMPT}
      `,
      () => previewUnchanged(RUN),
    );

    expect(refusals).toEqual([]);
    expect(counts).toEqual({
      ...EXPECTED_PREVIEW,
      "public.crm_delivery_attempts": 1,
      "public.crm_outreach_approval_decisions": 1,
      "public.contact_identifiers": 1,
      "public.contact_research_edits": 1,
      "public.contact_research_snapshots": 1,
      "public.crm_activity_participants": 1,
      "crm_private.gmail_message_copies": 1,
      "crm_private.gmail_held_participants": 1,
      "public.tags": 1,
      "public.deal_notes": 1,
    });
  });

  it("keeps the digest stable on repeat and changes it when a run row is added", async () => {
    const { digest } = await previewUnchanged(RUN);
    const grown = await withPlanted(
      `insert into public.tasks (contact_id, text, fixture_run_id) values (${contactOf(RUN)}, 'Added', '${RUN}')`,
      () => previewUnchanged(RUN),
    );

    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect((await previewUnchanged(RUN)).digest).toBe(digest);
    expect((await previewUnchanged(OTHER_RUN)).digest).not.toBe(digest);
    expect(grown.counts["public.tasks"]).toBe(2);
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
  const crossRun = (table: string) => ({
    code: "cross_run_reference",
    table,
    count: 1,
  });

  it.each([
    {
      name: "an unmarked contact on a run company",
      plant: `insert into public.contacts (last_name, company_id) values ('Unmarked', ${companyOf(RUN)})`,
      refusals: [missing("public.contacts")],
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
        missing("public.crm_outreach_draft_recipients"),
        missing("public.crm_outreach_draft_revisions"),
        missing("public.crm_outreach_drafts"),
        missing("public.deals", 4),
        missing("public.sales", 3),
        missing("public.tasks"),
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
      refusals: [uncertain("public.sales")],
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
      refusals: [crossRun("public.tasks")],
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
      refusals: [crossRun("public.tasks")],
    },
    {
      name: "another run's task assigned to a run member",
      plant: `update public.tasks set sales_id = ${memberOf(RUN)} where fixture_run_id = '${OTHER_RUN}'`,
      refusals: [crossRun("public.tasks")],
    },
    {
      name: "a run task assigned to another run's member",
      plant: `update public.tasks set sales_id = ${memberOf(OTHER_RUN)} where fixture_run_id = '${RUN}'`,
      refusals: [crossRun("public.tasks")],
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
      name: "a run contact restricted by an ordinary account",
      plant: `update public.contact_restrictions set restricted_by = '${ORDINARY_USER}' where contact_id in
        (select id from public.contacts where fixture_run_id = '${RUN}')`,
      refusals: [crossRun("public.contact_restrictions")],
    },
  ])("refuses $name", async ({ plant, refusals }) => {
    const preview = await withPlanted(plant, () => previewUnchanged(RUN));

    expect(preview.status).toBe("present");
    expect(preview.refusals).toEqual(refusals);
  });
});

describe("the preview command", () => {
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
      expect(line).toMatch(/^cleanup_[a-z_]+=[A-Za-z0-9._-]*$/);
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

  it.each([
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

import {
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PGliteInterface } from "@electric-sql/pglite";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { createTestDatabase } from "../../supabase/functions/mcp/testDatabase.ts";
import { applyImport, digestExports } from "./apply.ts";
import fixture from "./fixtures/synthetic.json" with { type: "json" };
import { type Connection, previewImport } from "./preview.ts";
import {
  captureRestorePoint,
  compareAppliedBatch,
  type CutoverTarget,
  loadRestorePoint,
  type RestorePoint,
  saveRestorePoint,
  verifyRestorePoint,
} from "./reconcile.ts";
import { rehearseCutover } from "./rollback.ts";

type Env = Record<string, string | undefined>;
type Overrides = {
  target?: CutoverTarget;
  env?: Env;
  connection?: Connection;
};

const PGLITE: CutoverTarget = { kind: "pglite" };
const SCOPE = { source: "workbook", fixtureRunId: null };
const EXPECTED = { prospects: 6, working: 4, suppressed: 2, missingNpi: 2 };
const REVISION = "a".repeat(40);
const CAPTURED_AT = new Date("2026-03-01T12:00:00Z");
const MINUTE = 60_000;
const SUPPRESSED_IDS = ["SYN-0002", "SYN-0003"];

const DO_NOT_CONTACT = fixture.master[0].indexOf("Do Not Contact");
const WORKBOOK = {
  master: fixture.master.map((row) =>
    SUPPRESSED_IDS.includes(row[0])
      ? row.with(DO_NOT_CONTACT, "Yes")
      : [...row],
  ),
  working: fixture.working,
};

let template: PGliteInterface;
let database: PGliteInterface;
let dir: string;
let paths: { master: string; working: string };

const writeSheet = (name: string, rows: string[][]) => {
  const file = path.join(dir, `${name}.csv`);
  writeFileSync(file, rows.map((cells) => cells.join(",")).join("\n"));
  return file;
};

beforeAll(async () => {
  template = await createTestDatabase();
}, 60_000);

afterAll(() => template.close());

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "cutover-test-"));
  paths = {
    master: writeSheet("master", WORKBOOK.master),
    working: writeSheet("working", WORKBOOK.working),
  };
  database = await template.clone();
}, 30_000);

afterEach(async () => {
  rmSync(dir, { recursive: true });
  await database.close();
});

const asService = async <T>(work: () => Promise<T>) => {
  await database.exec("set role service_role");
  try {
    return await work();
  } finally {
    await database.exec("reset role");
  }
};

const apply = async (connection: Connection = database) => {
  const preview = { paths, expected: EXPECTED, scope: SCOPE };
  const { decisionDigest } = await previewImport({
    ...preview,
    connection: database,
  });
  return asService(() =>
    applyImport({
      ...preview,
      connection,
      approval: {
        inputDigest: digestExports(paths),
        decisionDigest,
        approvedBy: "operator-1",
      },
    }),
  );
};

const capture = (
  overrides: Overrides & { revision?: string; now?: Date } = {},
) =>
  asService(() =>
    captureRestorePoint({
      target: PGLITE,
      env: {},
      connection: database,
      scope: SCOPE,
      revision: REVISION,
      now: CAPTURED_AT,
      ...overrides,
    }),
  );

const verify = (
  point: unknown,
  overrides: Overrides & {
    scope?: { source: string; fixtureRunId: string | null };
    revision?: string;
    now?: Date;
    maxAgeMs?: number;
  } = {},
) =>
  asService(() =>
    verifyRestorePoint({
      target: PGLITE,
      env: {},
      connection: database,
      point,
      scope: SCOPE,
      revision: REVISION,
      now: new Date(CAPTURED_AT.getTime() + MINUTE),
      ...overrides,
    }),
  );

const compare = (overrides: Overrides & { revision?: string } = {}) =>
  asService(() =>
    compareAppliedBatch({
      target: PGLITE,
      env: {},
      connection: database,
      paths,
      scope: SCOPE,
      revision: REVISION,
      ...overrides,
    }),
  );

const readTables = async () => {
  const { rows: tables } = await database.query<{ name: string }>(`
    select format('%I.%I', schemaname, tablename) as name
    from pg_tables
    where schemaname not in ('pg_catalog', 'information_schema')
    order by 1`);
  const contents = new Map<string, unknown>();
  for (const { name } of tables) {
    const { rows } = await database.query(
      `select item::text from ${name} item order by 1`,
    );
    contents.set(name, rows);
  }
  return contents;
};

const insertDraftBypassingTriggers = ({
  contactOf,
  decision,
}: {
  contactOf?: string;
  decision?: "approved" | "rejected";
}) =>
  database.exec(`
    set session_replication_role = replica;
    insert into public.crm_outreach_drafts
      (id, current_revision_id, current_revision_number, created_by_actor_type, created_by_actor_id)
    overriding system value values (901, 901, 1, 'human', 'operator-1');
    insert into public.crm_outreach_draft_revisions
      (id, draft_id, revision_number, content_hash, recipient_count, actor_type, actor_id)
    overriding system value values (901, 901, 1, repeat('0', 64), 1, 'human', 'operator-1');
    insert into public.crm_outreach_draft_recipients
      (revision_id, contact_id, channel_scope, recipient_address, channel_key, subject, body)
    select 901, contact_id, 'direct', 'draft@example.com', 'draft@example.com', 'Hello', 'Hello'
    from public.contact_sources where source_id = '${contactOf ?? ""}';
    ${
      decision
        ? `insert into public.crm_outreach_approval_decisions
             (draft_id, revision_id, content_hash, recipient_count, decision, decided_at, decider_user_id, decider_sales_id)
           values (901, 901, repeat('0', 64), 1, '${decision}', now(), gen_random_uuid(), 1);`
        : ""
    }
    set session_replication_role = origin;`);

const updateSnapshot = (sourceId: string, change: string) =>
  `update public.contact_research_snapshots set ${change}
   where contact_source_id = (select id from public.contact_sources where source_id = '${sourceId}')`;
const contactOf = (sourceId: string) =>
  `(select contact_id from public.contact_sources where source_id = '${sourceId}')`;

const copyResearchToForeignSource = (sourceId: string) => `
  insert into public.contact_sources (source, source_id, contact_id)
  values ('other_source', 'OTHER-1', ${contactOf(sourceId)});
  insert into public.contact_research_snapshots
    (contact_source_id, snapshot_key, captured_at, scores, in_working_cohort, relationship_flags)
  select (select id from public.contact_sources where source = 'other_source'),
    snapshot_key, captured_at, scores, in_working_cohort, relationship_flags
  from public.contact_research_snapshots
  where contact_source_id = (select id from public.contact_sources where source_id = '${sourceId}')`;
const useForeignSource = (sourceId: string, sheet: string) =>
  `update public.crm_import_batch_rows
   set contact_source_id = (select id from public.contact_sources where source = 'other_source')
   where sheet = '${sheet}' and source_id = '${sourceId}'`;
const dropFirmLinks = (sourceId: string) =>
  `delete from public.contact_company_memberships where contact_id = ${contactOf(sourceId)};
   update public.contacts set company_id = null where id = ${contactOf(sourceId)}`;

const KNOWN_CONTACT = `
  insert into public.contacts (id, first_name, last_name, avatar, email_jsonb, phone_jsonb, first_seen, last_seen, tags)
  overriding system value values (901, 'Known', 'Contact', '{}', '[]', '[]', now(), now(), '{}');`;
const KNOWN_ALDER = `${KNOWN_CONTACT}
  insert into public.contact_identifiers (contact_id, type, value) values (901, 'npi', '0000000101');`;

/** Quarantines SYN-0001, which alone names another RCM firm for the practice it shares with SYN-0002. */
const quarantineAlderWithOwnFirm = async () => {
  const rcmFirm = WORKBOOK.master[0].indexOf("RCM Firm");
  writeSheet(
    "master",
    WORKBOOK.master.map((row) =>
      row[0] === "SYN-0001" ? row.with(rcmFirm, "Quarantined RCM") : row,
    ),
  );
  await database.exec(`${KNOWN_ALDER}
    insert into public.contact_sources (contact_id, source, source_id) values (901, 'workbook', 'OTHER-SYN')`);
};

const watchQueries = () => {
  const statements: string[] = [];
  const connection: Connection = {
    query: (sql, params) => {
      statements.push(sql);
      return database.query(sql, params);
    },
  };
  return { statements, connection };
};

const serialize = (error: Error) =>
  JSON.stringify([error, error.message, error.cause]);

const expectRefusal = (work: Promise<unknown>, code: string) =>
  expect(work).rejects.toMatchObject({ code });

const catchError = async (work: Promise<unknown>): Promise<Error> => {
  const outcome = await work.then(
    () => null,
    (error: Error) => error,
  );
  if (outcome === null) throw new Error("Expected a refusal");
  return outcome;
};

describe("verifying a restore point", () => {
  it("accepts a fresh restore point captured on a clean local database", async () => {
    const file = path.join(dir, "restore-point.json");
    saveRestorePoint(file, await capture());

    const verified = await verify(loadRestorePoint(file));

    expect(verified).toEqual(JSON.parse(readFileSync(file, "utf8")));
    expect(verified).toMatchObject({ revision: REVISION, delivery: "off" });
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("accepts it from a session with another time zone and date style", async () => {
    await apply();
    await database.exec("delete from public.crm_import_batches");
    const point = await capture();
    await database.exec("set timezone = 'Asia/Tokyo'; set datestyle = 'SQL'");

    const verified = verify(point);

    await expect(verified).resolves.toEqual(point);
  });

  it("does not overwrite a saved restore point", async () => {
    const file = path.join(dir, "restore-point.json");
    const point = await capture();
    saveRestorePoint(file, point);

    expect(() => saveRestorePoint(file, point)).toThrow("EEXIST");
  });

  it("rejects a missing restore point", async () => {
    expect(() => loadRestorePoint(path.join(dir, "absent.json"))).toThrow(
      expect.objectContaining({ code: "restore_point_missing" }),
    );
    await expectRefusal(verify(undefined), "restore_point_missing");
  });

  it("rejects a restore point file that is not JSON", () => {
    const file = writeSheet("restore-point", [["{not json"]]);

    expect(() => loadRestorePoint(file)).toThrow(
      expect.objectContaining({ code: "restore_point_invalid" }),
    );
  });

  it.each<[string, (point: RestorePoint) => unknown]>([
    ["another version", (point) => ({ ...point, version: 2 })],
    ["an abbreviated revision", (point) => ({ ...point, revision: "abc123" })],
    ["an unreadable time", (point) => ({ ...point, capturedAt: "yesterday" })],
    ["an extra field", (point) => ({ ...point, note: "ok" })],
    ["no tables", (point) => ({ ...point, tables: {} })],
    [
      "an unknown table",
      (point) => ({
        ...point,
        tables: { ...point.tables, other: point.tables.contacts },
      }),
    ],
  ])("rejects an invalid restore point with %s", async (_, change) => {
    const point = await capture();

    const refused = verify(change(point));

    await expectRefusal(refused, "restore_point_invalid");
  });

  it.each<[string, Parameters<typeof verify>[1]]>([
    [
      "older than the limit",
      { now: new Date(CAPTURED_AT.getTime() + 31 * MINUTE) },
    ],
    ["from the future", { now: new Date(CAPTURED_AT.getTime() - 1) }],
    ["with an unusable age limit", { maxAgeMs: Number.NaN }],
    ["of another revision", { revision: "b".repeat(40) }],
    ["of another scope", { scope: { source: "other", fixtureRunId: null } }],
  ])("rejects a stale restore point %s", async (_, overrides) => {
    const point = await capture();

    const refused = verify(point, overrides);

    await expectRefusal(refused, "restore_point_stale");
  });

  it.each([
    [
      "added",
      "insert into public.companies (name, logo) values ('Later', '{}')",
    ],
    ["changed", "update public.companies set city = 'Later' where id = 901"],
  ])("rejects a stale restore point after a row was %s", async (_, crmEdit) => {
    await database.exec(
      "insert into public.companies (id, name, logo) values (901, 'Earlier', '{}')",
    );
    const point = await capture();
    await database.exec(crmEdit);

    const refused = verify(point);

    await expectRefusal(refused, "restore_point_stale");
  });

  it.each<[string, (point: RestorePoint) => RestorePoint]>([
    ["revision", (point) => ({ ...point, revision: "b".repeat(40) })],
    [
      "capture time",
      (point) => ({ ...point, capturedAt: "2026-03-01T12:00:30.000Z" }),
    ],
    ["fixture count", (point) => ({ ...point, markedFixtureRows: 1 })],
    [
      "table digest",
      (point) => ({
        ...point,
        tables: {
          ...point.tables,
          contacts: { ...point.tables.contacts, digest: "0".repeat(64) },
        },
      }),
    ],
  ])("rejects a restore point with a tampered %s", async (_, change) => {
    const point = await capture();

    const refused = verify(change(point));

    await expectRefusal(refused, "restore_point_tampered");
  });

  it("rejects a restore point captured with an outbound mail provider configured", async () => {
    const point = await capture({ env: { RESEND_API_KEY: "secret-key" } });

    const refused = verify(point);

    await expectRefusal(refused, "delivery_enabled");
  });

  it("rejects a restore point once an outbound mail provider is configured", async () => {
    const point = await capture();

    const error = await catchError(
      verify(point, { env: { RESEND_API_KEY: "secret-key" } }),
    );

    expect(error).toMatchObject({
      code: "delivery_enabled",
      names: ["RESEND_API_KEY"],
    });
    expect(serialize(error)).not.toContain("secret-key");
  });

  it("rejects a restore point with an approved outreach draft", async () => {
    await insertDraftBypassingTriggers({ decision: "approved" });
    const point = await capture();

    const refused = verify(point);

    expect(point.delivery).toBe("on");
    await expectRefusal(refused, "delivery_enabled");
  });

  it("accepts a restore point with a rejected outreach draft", async () => {
    await insertDraftBypassingTriggers({ decision: "rejected" });
    const point = await capture();

    await expect(verify(point)).resolves.toEqual(point);
  });

  it.each([
    [
      "tag",
      "insert into public.tags (id, name, color, fixture_run_id) values (901, 'Fixture', 'red', 'synthetic-run')",
      "delete from public.tags where fixture_run_id = 'synthetic-run'",
    ],
    [
      "held message",
      `insert into public.crm_match_queue
         (source, source_event_id, channel, direction, occurred_at, summary, fixture_run_id)
       values ('gmail', 'held', 'email', 'inbound', now(), 'Received a sales email', 'synthetic-run')`,
      "delete from public.crm_match_queue where fixture_run_id = 'synthetic-run'",
    ],
    [
      "Google account",
      `insert into auth.users (id, email, is_sso_user) values
         ('00000000-0000-4000-8000-000000000901', 'member@example.invalid', true);
       insert into public.crm_google_accounts
         (account_id, account_email, owner_sales_id, status, connected_at, fixture_run_id)
       select encode(sha256('member@example.invalid'), 'hex'), 'member@example.invalid',
         id, 'reconnect_needed', now(), 'synthetic-run'
       from public.sales where user_id = '00000000-0000-4000-8000-000000000901'`,
      "delete from public.crm_google_accounts where fixture_run_id = 'synthetic-run'",
    ],
  ])(
    "rejects a restore point with a marked %s and accepts one after its cleanup",
    async (_name, plant, cleanup) => {
      await database.exec(
        "insert into public.fixture_runs (run_id) values ('synthetic-run')",
      );
      await database.exec(plant);
      const dirty = await capture();
      await expectRefusal(verify(dirty), "dirty_fixtures");
      await database.exec(cleanup);

      const cleaned = await capture();

      expect(dirty.markedFixtureRows).toBe(1);
      await expect(verify(cleaned)).resolves.toEqual(cleaned);
    },
  );

  it("lets the service role read the run marker of every public table that has one", async () => {
    const { rows: unreadable } = await database.query(`
      select class.relname as name
      from pg_catalog.pg_attribute attribute
      join pg_catalog.pg_class class on class.oid = attribute.attrelid
      where class.relnamespace = 'public'::regnamespace
        and class.relkind in ('r', 'p')
        and attribute.attname = 'fixture_run_id'
        and not has_column_privilege('service_role', class.oid, attribute.attnum, 'select')`);

    expect(unreadable).toEqual([]);
  });

  it("rejects a restore point captured after the batch was applied", async () => {
    await apply();
    const point = await capture();

    const refused = verify(point);

    await expectRefusal(refused, "already_applied");
  });
});

const listMismatches = async (overrides?: Overrides) => {
  const { ok, mismatches } = await compare(overrides);
  expect(ok).toBe(mismatches.length === 0);
  return mismatches.map(({ check, position }) => [check, position]);
};

describe("comparing an applied batch", () => {
  it("reports ok for a freshly applied synthetic batch", async () => {
    const { batchId } = await apply();

    const report = await compare();

    expect(report).toEqual({
      ok: true,
      revision: REVISION,
      batchId,
      inputDigest: digestExports(paths),
      checked: {
        batch: 5,
        priority: 4,
        profile: 4,
        suppression: 4,
        links: 4,
        eligibility: 4,
        delivery: 5,
      },
      mismatches: [],
    });
  });

  it.each<[string, string, [string, number | null][]]>([
    [
      "a changed research score",
      updateSnapshot("SYN-0001", `scores = '{"research": 1}'`),
      [["priority", 1]],
    ],
    [
      "a lost working priority",
      updateSnapshot("SYN-0002", `scores = '{"research": 82}'`),
      [["priority", 2]],
    ],
    [
      "a prospect added to the working cohort",
      updateSnapshot("SYN-0003", "in_working_cohort = true"),
      [["priority", 3]],
    ],
    [
      "a changed sales profile",
      updateSnapshot("SYN-0003", "sales_profile = 'Other'"),
      [["profile", 3]],
    ],
    [
      "an unknown relationship stored as no",
      updateSnapshot("SYN-0005", `relationship_flags = '{"known": false}'`),
      [["profile", 4]],
    ],
    [
      "a lost restriction, which makes the contact eligible",
      `delete from public.contact_restrictions where contact_id = ${contactOf("SYN-0003")}`,
      [
        ["suppression", 3],
        ["eligibility", 3],
      ],
    ],
    [
      "a restriction the workbook does not have",
      `insert into public.contact_restrictions (contact_id, source, reason_code)
       values (${contactOf("SYN-0001")}, 'import', 'source_flag')`,
      [
        ["suppression", 1],
        ["eligibility", 1],
      ],
    ],
    [
      "a lost working row",
      "delete from public.crm_import_batch_rows where sheet = 'working' and source_id = 'SYN-0001'",
      [
        ["batch", null],
        ["batch", 1],
      ],
    ],
    [
      "a lost master row",
      "delete from public.crm_import_batch_rows where sheet = 'master' and source_id = 'SYN-0005'",
      [["batch", null]],
    ],
    [
      "a source ID the workbook does not have",
      "update public.crm_import_batch_rows set source_id = 'SYN-0009' where source_id = 'SYN-0005'",
      [["batch", 4]],
    ],
    [
      "a suppressed contact that lost its practice, which frees the shared channels",
      dropFirmLinks("SYN-0002"),
      [
        ["eligibility", 1],
        ["links", 2],
        ["eligibility", 2],
      ],
    ],
    [
      "channels that were all removed",
      `delete from public.contact_channels;
       update public.contacts set email_jsonb = '[]', phone_jsonb = '[]'`,
      [
        ["eligibility", 1],
        ["eligibility", 2],
        ["eligibility", 3],
      ],
    ],
    [
      "one direct channel retired after the import",
      `update public.contact_channels set retired_at = now() + interval '1 second'
       where contact_id = ${contactOf("SYN-0001")} and kind = 'phone'`,
      [["eligibility", 1]],
    ],
    [
      "a working row and snapshot moved to a prospect outside the working sheet",
      `update public.crm_import_batch_rows
         set source_id = 'SYN-0003', contact_source_id = (select id from public.contact_sources where source_id = 'SYN-0003')
         where sheet = 'working' and source_id = 'SYN-0002';
       ${updateSnapshot("SYN-0002", `in_working_cohort = false, scores = '{"research": 82}'`)};
       ${updateSnapshot("SYN-0003", "in_working_cohort = true")}`,
      [
        ["batch", 2],
        ["priority", 2],
        ["batch", 3],
        ["priority", 3],
      ],
    ],
    [
      "a prospect replaced by one the workbook's shared NPI rejects",
      `update public.contact_sources set source_id = 'SYN-0004' where source_id = 'SYN-0005';
       update public.crm_import_batch_rows set source_id = 'SYN-0004' where source_id = 'SYN-0005';
       ${updateSnapshot("SYN-0004", `scores = '{"research": 69}', sales_profile = 'Small practice'`)};
       insert into public.contact_restrictions (contact_id, source, reason_code)
       values (${contactOf("SYN-0004")}, 'import', 'source_flag')`,
      [["batch", 4]],
    ],
    [
      "a prospect traced to a source of another import",
      `${copyResearchToForeignSource("SYN-0005")}; ${useForeignSource("SYN-0005", "master")}`,
      [["batch", 4]],
    ],
    [
      "a working row traced to a source of another import",
      `${copyResearchToForeignSource("SYN-0001")}; ${useForeignSource("SYN-0001", "working")}`,
      [["batch", 1]],
    ],
    [
      "every lost link between an RCM firm and its practices",
      "delete from public.rcm_practice_links",
      [
        ["links", 1],
        ["links", 2],
      ],
    ],
    [
      "an RCM link moved to another firm",
      `insert into public.companies (id, name, logo) values (901, 'Other RCM', '{}');
       update public.rcm_practice_links set rcm_company_id = 901`,
      [
        ["links", 1],
        ["links", 2],
      ],
    ],
    [
      "a lost link to a practice without channels",
      dropFirmLinks("SYN-0003"),
      [["links", 3]],
    ],
    [
      "a firm link moved to another company",
      `insert into public.companies (id, name, logo) values (901, 'Other Practice', '{}');
       ${dropFirmLinks("SYN-0003")};
       insert into public.contact_company_memberships (contact_id, company_id, role)
       values (${contactOf("SYN-0003")}, 901, 'provider')`,
      [["links", 3]],
    ],
  ])("flags %s by check and position", async (_, crmEdit, mismatches) => {
    await apply();
    await database.exec(crmEdit);

    expect(await listMismatches()).toEqual(mismatches);
  });

  it("flags a working row the workbook rejects as conflicting", async () => {
    writeSheet("working", [
      ...WORKBOOK.working,
      ["SYN-0003", "5"],
      ["SYN-0003", "9"],
    ]);
    await apply();
    await expect(compare()).resolves.toMatchObject({ ok: true });
    await database.exec(`
      update public.crm_import_batch_rows
        set source_id = 'SYN-0003', contact_source_id = (select id from public.contact_sources where source_id = 'SYN-0003')
        where sheet = 'working' and source_id = 'SYN-0002';
      ${updateSnapshot("SYN-0002", `in_working_cohort = false, scores = '{"research": 82}'`)};
      ${updateSnapshot("SYN-0003", `in_working_cohort = true, scores = '{"research": 74, "working_priority": 9}'`)}`);

    const mismatches = await listMismatches();

    expect(mismatches).toEqual([
      ["batch", 2],
      ["priority", 2],
      ["batch", 3],
      ["priority", 3],
    ]);
  });

  it.each([
    [
      "a channel retired before the import",
      `${KNOWN_ALDER}
       insert into public.contact_channels (contact_id, kind, value, retired_at)
       values (901, 'phone', '5550101', now() - interval '1 day')`,
    ],
    [
      "a restriction sales placed on an imported contact",
      `${KNOWN_ALDER}
       insert into public.contact_restrictions (contact_id, source, reason_code) values (901, 'manual', 'requested')`,
    ],
    [
      "a channel shared with a restricted contact outside the batch",
      `${KNOWN_CONTACT}
       insert into public.contact_channels (contact_id, kind, value) values (901, 'email', 'alder@example.com');
       insert into public.contact_restrictions (contact_id, source, reason_code) values (901, 'manual', 'requested')`,
    ],
  ])("accepts %s", async (_, crmState) => {
    await database.exec(crmState);
    await apply();

    expect(await listMismatches()).toEqual([]);
  });

  it("accepts practices that only a known company tells apart", async () => {
    const column = (name: string) => WORKBOOK.master[0].indexOf(name);
    writeSheet(
      "master",
      WORKBOOK.master.map((row) => {
        if (row[0] === "SYN-0001") return row.with(column("Practice Zip"), "");
        return row[0] === "SYN-0002"
          ? row
              .with(column("Practice City"), "")
              .with(column("Practice State"), "")
          : row;
      }),
    );
    await database.exec(`
      insert into public.companies (name, city, state_abbr, zipcode, logo)
      values ('Fixture Surgical Group', 'Testville', 'MA', '00101', '{}')`);
    await apply();

    const report = await compare();

    expect(report).toMatchObject({ ok: true, checked: { eligibility: 4 } });
  });

  it("flags a lost link to the RCM firm of an applied row beside a quarantined one", async () => {
    await quarantineAlderWithOwnFirm();
    await apply();
    await database.exec("delete from public.rcm_practice_links");

    const mismatches = await listMismatches();

    expect(mismatches).toEqual([["links", 1]]);
  });

  it("flags a prospect whose contact was deleted", async () => {
    await apply();
    await database.exec(
      `delete from public.contacts where id = ${contactOf("SYN-0001")}`,
    );

    const mismatches = await listMismatches();

    expect(mismatches).toContainEqual(["batch", 1]);
  });

  it("flags an outreach draft to an imported contact", async () => {
    await apply();
    await insertDraftBypassingTriggers({ contactOf: "SYN-0001" });

    const mismatches = await listMismatches();

    expect(mismatches).toEqual([["delivery", 1]]);
  });

  it("flags an approved outreach draft to anyone", async () => {
    await apply();
    await insertDraftBypassingTriggers({ decision: "approved" });

    const mismatches = await listMismatches();

    expect(mismatches).toEqual([["delivery", null]]);
  });

  it("flags a configured outbound mail provider", async () => {
    await apply();

    const mismatches = await listMismatches({
      env: { SMTP_HOST: "localhost" },
    });

    expect(mismatches).toEqual([["delivery", null]]);
  });

  it("honours a manual research edit as an override", async () => {
    await apply();
    await database.exec(`
      insert into public.contact_research_edits (contact_id, sales_profile, in_working_cohort, relationship_flags)
      values (${contactOf("SYN-0001")}, 'Edited', false, '{"known": false}')`);

    await expect(compare()).resolves.toMatchObject({ ok: true });
  });

  it("refuses exports whose digest differs from the batch", async () => {
    await apply();
    writeSheet("working", WORKBOOK.working.slice(0, 2));

    await expectRefusal(compare(), "input_digest_mismatch");
  });

  it("refuses a scope without an applied batch", async () => {
    await expectRefusal(compare(), "batch_missing");
  });
});

const rehearse = (restorePoint: unknown, overrides: Overrides = {}) =>
  asService(() =>
    rehearseCutover({
      target: PGLITE,
      env: {},
      connection: database,
      paths,
      expected: EXPECTED,
      scope: SCOPE,
      revision: REVISION,
      restorePoint,
      approvedBy: "operator-1",
      now: new Date(CAPTURED_AT.getTime() + MINUTE),
      ...overrides,
    }),
  );

const asOwner = (sql: string) =>
  database.exec(`reset role; ${sql}; set role service_role`);

const connectionThat = ({
  before,
  after,
  sql: edit,
}: {
  before?: string;
  after?: string;
  sql: string;
}): Connection => ({
  query: async (sql, params) => {
    if (before && sql.includes(before)) await asOwner(edit);
    const result = await database.query<Record<string, unknown>>(sql, params);
    if (after && sql.includes(after)) await asOwner(edit);
    return result;
  },
});

const APPLY_CALL = "public.apply_import_batch(";
const APPLY_BEGIN = "begin isolation level repeatable read";
const ADD_COMPANY =
  "insert into public.companies (id, name, logo) values (902, 'Manual Company', '{}')";

const ADD_FIXTURE_RUN =
  "insert into public.fixture_runs (run_id) values ('synthetic-run')";
const ADD_FIXTURE =
  "insert into public.tags (id, name, color, fixture_run_id) values (901, 'Fixture', 'red', 'synthetic-run')";

const corruptApply = () =>
  connectionThat({
    after: APPLY_CALL,
    sql: updateSnapshot("SYN-0001", `scores = '{"research": 1}'`),
  });

describe("rehearsing the cutover", () => {
  it("applies a matching synthetic batch after the restore point, preview and comparison", async () => {
    const point = await capture();

    const evidence = await rehearse(point);

    expect(evidence).toMatchObject({
      revision: REVISION,
      outcome: "applied",
      batchId: expect.stringMatching(/^\d+$/),
      restorePointDigest: point.digest,
      inputDigest: digestExports(paths),
      checked: { batch: 5, priority: 4, suppression: 4 },
      mismatches: [],
      restoreVerified: null,
      restoreRefusal: null,
    });
    expect(evidence.differences).toContainEqual({
      cohort: "prospects",
      expected: 6,
      source: 6,
      accepted: 4,
      reasons: ["duplicate_row", "missing_source_id", "shared_npi"],
    });
    await expect(compare()).resolves.toMatchObject({
      ok: true,
      batchId: evidence.batchId,
    });
  });

  it("applies a batch whose practice has an RCM firm that only a quarantined row names", async () => {
    await quarantineAlderWithOwnFirm();

    const evidence = await rehearse(await capture());

    expect(evidence).toMatchObject({
      outcome: "applied",
      checked: { links: 3 },
      mismatches: [],
    });
    const { rows } = await database.query(
      "select count(*)::int as batches from public.crm_import_batches",
    );
    expect(rows).toEqual([{ batches: 1 }]);
  });

  it("rolls back a mismatching batch and leaves every table at its restore point", async () => {
    const point = await capture();
    const before = await readTables();

    const evidence = await rehearse(point, { connection: corruptApply() });

    expect(evidence).toMatchObject({
      outcome: "rolled_back",
      batchId: null,
      mismatches: [{ check: "priority", position: 1 }],
      restoreVerified: true,
      restoreRefusal: null,
    });
    expect(await readTables()).toEqual(before);
    await expect(verify(point)).resolves.toEqual(point);
  });

  it("commits the same corrupted batch when applied without the rehearsal", async () => {
    const point = await capture();

    await apply(corruptApply());

    expect(await listMismatches()).toEqual([["priority", 1]]);
    await expectRefusal(verify(point), "already_applied");
  });

  it("applies from the same restore point once the defect behind a rollback is gone", async () => {
    const point = await capture();
    await rehearse(point, { connection: corruptApply() });

    const evidence = await rehearse(point);

    expect(evidence).toMatchObject({ outcome: "applied", mismatches: [] });
  });

  it.each([
    ["the original restore point", false],
    ["a restore point captured after the import", true],
  ])(
    "replays a second run from %s without writing",
    async (_, isRecaptured) => {
      const original = await capture();
      const first = await rehearse(original);
      await database.exec(`${ADD_COMPANY};
      insert into public.contact_research_edits (contact_id, sales_profile)
      values (${contactOf("SYN-0001")}, 'Edited')`);
      const point = isRecaptured ? await capture() : original;
      const before = await readTables();

      const second = await rehearse(point);

      expect(second).toMatchObject({
        outcome: "replayed",
        batchId: first.batchId,
        mismatches: [],
      });
      expect(await readTables()).toEqual(before);
    },
  );

  it("reports a replay mismatch without touching the applied batch", async () => {
    const point = await capture();
    const { batchId } = await rehearse(point);
    await database.exec(
      `delete from public.contacts where id = ${contactOf("SYN-0001")}`,
    );
    const before = await readTables();

    const evidence = await rehearse(point);

    expect(evidence).toMatchObject({
      outcome: "replay_mismatch",
      batchId,
      restoreVerified: null,
    });
    expect(evidence.mismatches).toContainEqual({ check: "batch", position: 1 });
    expect(await readTables()).toEqual(before);
  });

  it("keeps earlier manual work through a rollback, even on a contact the import binds to", async () => {
    await database.exec(`${KNOWN_ALDER} ${ADD_COMPANY}`);
    const point = await capture();
    const before = await readTables();

    const evidence = await rehearse(point, { connection: corruptApply() });

    expect(evidence).toMatchObject({
      outcome: "rolled_back",
      restoreVerified: true,
    });
    expect(before.get("public.companies")).toHaveLength(1);
    expect(await readTables()).toEqual(before);
  });

  it("keeps a manual edit made during the run and reports that the restore point moved", async () => {
    const point = await capture();
    const corrupt = corruptApply();
    const connection: Connection = {
      query: async (sql, params) => {
        if (sql === APPLY_BEGIN) await asOwner(ADD_COMPANY);
        return corrupt.query(sql, params);
      },
    };

    const evidence = await rehearse(point, { connection });

    expect(evidence).toMatchObject({
      outcome: "rolled_back",
      restoreVerified: false,
      restoreRefusal: {
        code: "restore_point_stale",
        names: ["companies", "crm_audit_events"],
      },
    });
    const { rows } = await database.query("select name from public.companies");
    expect(rows).toEqual([{ name: "Manual Company" }]);
  });

  it("does not import again when the applied batch disappears during a second run", async () => {
    const point = await capture();
    await rehearse(point);
    const connection = connectionThat({
      before: APPLY_BEGIN,
      sql: "delete from public.crm_import_batches",
    });

    const refused = rehearse(point, { connection });

    await expectRefusal(refused, "restore_point_stale");
    const { rows } = await database.query(
      "select id from public.crm_import_batches",
    );
    expect(rows).toEqual([]);
  });

  it.each([
    ["the preview", "begin transaction read only"],
    ["the import transaction", APPLY_BEGIN],
  ])(
    "imports nothing when a marked fixture arrives before %s",
    async (_, before) => {
      await database.exec(ADD_FIXTURE_RUN);
      const point = await capture();
      const connection = connectionThat({ before, sql: ADD_FIXTURE });

      const refused = rehearse(point, { connection });

      await expectRefusal(refused, "dirty_fixtures");
      const tables = await readTables();
      expect(tables.get("public.crm_import_batches")).toEqual([]);
      expect(tables.get("public.contacts")).toEqual([]);
      expect(tables.get("public.tags")).toHaveLength(1);
    },
  );

  it("replays a second run after a marked fixture arrives", async () => {
    const point = await capture();
    const { batchId } = await rehearse(point);
    await database.exec(`${ADD_FIXTURE_RUN}; ${ADD_FIXTURE}`);

    const second = await rehearse(point);

    expect(second).toMatchObject({ outcome: "replayed", batchId });
  });

  it("needs a new restore point when the old one was captured with delivery on", async () => {
    const point = await capture({ env: { SMTP_HOST: "localhost" } });
    const refused = rehearse(point);
    await expect(refused).rejects.toMatchObject({
      code: "delivery_enabled",
      names: [],
    });

    const evidence = await rehearse(await capture());

    expect(evidence).toMatchObject({ outcome: "applied" });
  });

  it("rejects a write smuggled into the comparison and imports nothing", async () => {
    const point = await capture();
    const before = await readTables();
    const connection = connectionThat({
      before: "from public.crm_import_batch_rows trace",
      sql: "insert into public.tags (name, color) values ('Smuggled', 'red')",
    });

    const refused = rehearse(point, { connection });

    await expectRefusal(refused, "25006");
    expect(await readTables()).toEqual(before);
  });

  it.each<[string, string, Env, string]>([
    ["restore_point_stale", "a later edit", {}, ADD_COMPANY],
    ["delivery_enabled", "a mail provider", { SMTP_HOST: "localhost" }, ""],
  ])(
    "stops with %s after %s, before the import",
    async (code, _, env, edit) => {
      const point = await capture();
      await database.exec(edit);
      const { statements, connection } = watchQueries();

      const refused = rehearse(point, { env, connection });

      await expectRefusal(refused, code);
      expect(statements.join()).not.toContain(APPLY_CALL);
    },
  );
});

const CHECKS: [
  string,
  (overrides: Overrides, point: unknown) => Promise<unknown>,
][] = [
  ["capture", (overrides) => capture(overrides)],
  ["verification", (overrides, point) => verify(point, overrides)],
  ["comparison", (overrides) => compare(overrides)],
];
const GUARDED: typeof CHECKS = [
  ...CHECKS,
  ["rehearsal", (overrides, point) => rehearse(point, overrides)],
];

describe("reading without writing", () => {
  it("leaves every table unchanged", async () => {
    await apply();
    const before = await readTables();

    const point = await capture();
    await catchError(verify(point));
    await compare();

    expect(before.get("public.contacts")).toHaveLength(4);
    expect(await readTables()).toEqual(before);
  });

  it.each(CHECKS)(
    "rejects a write smuggled into the %s with 25006",
    async (_, check) => {
      const point = await capture();
      await apply();
      const smuggler: Connection = {
        query: async (sql, params) => {
          if (sql.includes("select")) {
            await database.query(
              "insert into public.tags (name, color) values ('Smuggled', 'red')",
            );
          }
          return database.query(sql, params);
        },
      };

      const refused = check({ connection: smuggler }, point);

      await expectRefusal(refused, "25006");
      const { rows } = await database.query("select name from public.tags");
      expect(rows).toEqual([]);
    },
  );

  it.each(CHECKS)(
    "refuses an open transaction before the %s and keeps its pending work",
    async (_, check) => {
      const point = await capture();
      await database.exec(
        "begin; insert into public.tags (name, color) values ('Pending', 'red')",
      );

      const refused = check({}, point);

      await expectRefusal(refused, "open_transaction");
      await database.exec("commit");
      const { rows } = await database.query("select name from public.tags");
      expect(rows).toEqual([{ name: "Pending" }]);
    },
  );

  it("refuses a role that row-level security would show fewer rows", async () => {
    await database.exec("set role authenticated");

    const refused = captureRestorePoint({
      target: PGLITE,
      env: {},
      connection: database,
      scope: SCOPE,
      revision: REVISION,
    });

    await expectRefusal(refused, "42501");
    await database.exec("reset role");
  });
});

const LOCAL_URL = "postgres://postgres:pw@127.0.0.1:54342/postgres";
const postgres = (databaseUrl: string, apiUrl?: string): Overrides => ({
  target: { kind: "postgres", databaseUrl, apiUrl },
});

const NONLOCAL_URLS = [
  "https://abc.supabase.co",
  "postgres://u:pw@db.abc.supabase.co/postgres",
  "postgres://u:pw@192.168.1.5/postgres",
  "postgres://u:pw@10.0.0.2:5432/postgres",
  "postgres://u:pw@0.0.0.0/postgres",
  "postgres://u:pw@[::]/postgres",
  "postgres://u:pw@127.0.0.999/postgres",
  "postgres://u:pw@localhost,db.example.com/postgres",
  "postgres://u:pw@localhost:5432,db.example.com:5432/postgres",
  "postgres://u:pw@localhost.example.com/postgres",
  "postgres://localhost@db.example.com/postgres",
  "postgres://localhost#:pw@db.example.com/postgres",
  "postgres://localhost?sslmode=pw@db.example.com/postgres",
  "postgres://localhost/postgres?host=db.example.com",
  "postgres://localhost/postgres?hostaddr=10.0.0.2",
  "postgres://localhost/postgres?sslmode=disable&%68ost=db.example.com",
  "postgres://localhost/postgres?HOST=db.example.com",
  "postgres://localhost/postgres?service=example",
  "postgres:///postgres",
  "host=db.example.com dbname=x password=pw",
  "not a url pw",
];
const NONLOCAL_VARIABLES = [
  ["SUPABASE_DB_URL", "postgres://u:pw@db.abc.supabase.co/postgres"],
  ["DATABASE_URL", "host=db.example.com password=pw"],
  ["SUPABASE_DB", "host=db.example.com password=pw"],
  ["REPLICA", "postgres://u:pw@db.example.com/postgres"],
  ["PGHOST", "db.example.com"],
  ["PGHOST", "/var/run/postgresql,db.example.com"],
  ["PGHOSTADDR", "10.0.0.2"],
  ["PGSERVICE", "example"],
  ["SUPABASE_PROJECT_ID", "abcdefgh"],
  ["VITE_SUPABASE_URL", "https://abc.supabase.co"],
  ["DB_HOSTNAME", "db.abc.supabase.co"],
  ["DATABASE_HOSTNAME", "10.0.0.2"],
  ["POSTGRES_HOSTNAME", "db.example.com"],
  ["CRM_BASE_URL", "https://crm.example.com"],
  ["API_URL", "https://abc.supabase.co"],
  ["DIRECT_URL", "host=db.abc.supabase.co dbname=postgres"],
  ["REPLICA", "dbname=postgres hostaddr = 10.0.0.2"],
  ["REPLICA", "service=example"],
];

describe("refusing a nonlocal target", () => {
  const expectNonlocal = async (overrides: Overrides, name: string) => {
    const { statements, connection } = watchQueries();
    for (const [, check] of GUARDED) {
      const error = await catchError(check({ ...overrides, connection }, null));
      expect(error).toMatchObject({ code: "nonlocal_target", names: [name] });
      expect(error.message).toContain(name);
      expect(serialize(error)).not.toMatch(
        /example|supabase\.co|abcdefgh|pw|10\.0|192\.168|0\.0\.0|\[::|:\/\//,
      );
    }
    expect(statements).toEqual([]);
  };

  it.each(NONLOCAL_URLS)(
    "refuses the database %s before any query without echoing it",
    (url) => expectNonlocal(postgres(url), "databaseUrl"),
  );

  it("refuses a hosted API next to a local database before any query", () =>
    expectNonlocal(postgres(LOCAL_URL, "https://abc.supabase.co"), "apiUrl"));

  it.each(NONLOCAL_VARIABLES)(
    "refuses the variable %s set to %s before any query without echoing it",
    (name, value) => expectNonlocal({ env: { [name]: value } }, name),
  );

  it.each([
    LOCAL_URL,
    "postgresql://postgres@localhost/postgres?sslmode=disable",
    "postgres://postgres:pw@[::1]:5432/postgres",
  ])("accepts %s", async (databaseUrl) => {
    const env = {
      SUPABASE_DB_URL: databaseUrl,
      PGHOST: "/var/run/postgresql",
      VITE_SUPABASE_URL: "http://localhost:54341",
      HOMEPAGE: "https://example.com",
      DB_HOSTNAME: "localhost",
      CRM_BASE_URL: "http://127.0.0.1:5175",
      API_URL: "http://localhost:54321",
      GITHUB_API_URL: "https://api.github.com",
    };

    const point = await capture({
      ...postgres(databaseUrl, "http://127.0.0.1:54341"),
      env,
    });

    expect(point).toMatchObject({ delivery: "off" });
  });
});

describe("reporting without workbook values", () => {
  const VALUES = [...WORKBOOK.master.slice(1), ...WORKBOOK.working.slice(1)]
    .flat()
    .filter((cell) => cell.length > 3);

  const expectSanitized = (evidence: string) => {
    const text = evidence.replace(/[0-9a-f]{40,}/g, "");
    expect(VALUES.filter((value) => text.includes(value))).toEqual([]);
    expect(text).not.toMatch(/SYN-|@|:\/\//);
  };

  it("keeps workbook values out of the restore point and the report", async () => {
    await apply();
    await database.exec("delete from public.contact_restrictions");
    await database.exec(
      "update public.contact_research_snapshots set scores = '{}', sales_profile = 'Other'",
    );

    const evidence = JSON.stringify([await capture(), await compare()]);

    expect(VALUES).toContain("SYN-0001");
    expect(evidence).toContain('"ok":false');
    expectSanitized(evidence);
  });

  it("keeps workbook values out of the rehearsal evidence", async () => {
    const point = await capture();
    const rolledBack = await rehearse(point, { connection: corruptApply() });
    const applied = await rehearse(point);

    const evidence = JSON.stringify([rolledBack, applied]);

    expect(evidence).toContain('"outcome":"rolled_back"');
    expectSanitized(evidence);
  });

  it("keeps the values in a database error out of the refusal", async () => {
    await apply();
    const failing: Connection = {
      query: async (sql, params) => {
        if (!sql.includes("select")) return database.query(sql, params);
        throw Object.assign(new Error("SYN-0001 alder@example.com"), {
          code: "XX000",
          detail: "Key (npi)=(0000000101)",
        });
      },
    };

    const error = await catchError(compare({ connection: failing }));

    expect(error).toMatchObject({ code: "XX000" });
    expectSanitized(serialize(error));
  });

  it("refuses a revision that is not a commit without echoing it", async () => {
    const { statements, connection } = watchQueries();

    const error = await catchError(
      compare({ connection, revision: "SYN-0001 at HEAD" }),
    );

    expect(error).toMatchObject({ code: "invalid_revision" });
    expect(statements).toEqual([]);
    expectSanitized(serialize(error));
  });
});

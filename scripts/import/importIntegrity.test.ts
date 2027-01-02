import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

const SCOPE = { source: "workbook", fixtureRunId: null };
const EXPECTED = { prospects: 6, working: 4, suppressed: 2, missingNpi: 2 };
const NPI = "0000000101";

let template: PGliteInterface;
let database: PGliteInterface;
let dir: string;

beforeAll(async () => {
  template = await createTestDatabase();
}, 60_000);

afterAll(() => template.close());

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "import-integrity-"));
  database = await template.clone();
}, 30_000);

afterEach(async () => {
  rmSync(dir, { recursive: true });
  await database.close();
});

const queryAll = async (sql: string) =>
  (await database.query<Record<string, unknown>>(sql)).rows;

const addContact = (id: number, npi: string, fixtureRunId?: string) =>
  database.exec(`
    insert into public.contacts (id, first_name, last_name, avatar, fixture_run_id)
    values (${id}, 'Known', 'Contact', '{}', ${fixtureRunId ? `'${fixtureRunId}'` : "null"});
    insert into public.contact_identifiers (contact_id, type, value) values (${id}, 'npi', '${npi}')`);

describe("stale import batch (#305 f-4)", () => {
  const writeSheet = (sheet: "master" | "working", rows: string[][]) => {
    const file = path.join(dir, `${sheet}.csv`);
    writeFileSync(file, rows.map((cells) => cells.join(",")).join("\n"));
    return file;
  };

  const captureUnsentBatch = async ({ doNotContact = "No" } = {}) => {
    const flag = fixture.master[0].indexOf("Do Not Contact");
    const paths = {
      master: writeSheet(
        "master",
        fixture.master.map((row) =>
          row[0] === "SYN-0001" ? row.with(flag, doNotContact) : row,
        ),
      ),
      working: writeSheet("working", fixture.working),
    };
    const reviewed = { paths, expected: EXPECTED, scope: SCOPE };
    const { decisionDigest } = await previewImport({
      ...reviewed,
      connection: database,
    });
    let batch: unknown;
    const connection: Connection = {
      query: (sql, params) => {
        if (!sql.includes("apply_import_batch")) {
          return database.query(sql, params);
        }
        batch = params?.[0];
        return Promise.reject(new Error("Prepared only"));
      },
    };
    const approval = {
      inputDigest: digestExports(paths),
      decisionDigest,
      approvedBy: "operator-1",
    };
    await expect(
      applyImport({ ...reviewed, approval, connection }),
    ).rejects.toThrow("Prepared only");
    return batch;
  };

  const applyBatch = async (batch: unknown) => {
    await database.exec("set role service_role");
    try {
      const { rows } = await database.query<{ replayed: boolean }>(
        "select replayed from public.apply_import_batch($1::jsonb)",
        [batch],
      );
      return rows[0];
    } finally {
      await database.exec("reset role");
    }
  };

  const readRow = () =>
    queryAll(`
      select sheet, outcome, contact_source_id from public.crm_import_batch_rows
      where source_id = 'SYN-0001' order by sheet`);

  const QUARANTINED = ["master", "working"].map((sheet) => ({
    sheet,
    outcome: "quarantined",
    contact_source_id: null,
  }));

  const readWrites = async () => {
    const [writes] = await queryAll(`
      select
        (select jsonb_agg(contact_id) from public.contact_identifiers where value = '${NPI}') as holders,
        (select count(*)::int from public.contacts where last_name = 'Alder') as contacts,
        (select count(*)::int from public.contact_sources where source_id = 'SYN-0001') as sources,
        (select count(*)::int from public.contact_research where source_id = 'SYN-0001') as snapshots,
        (select count(*)::int from public.crm_activity_events) as touches,
        (select count(*)::int from public.contact_channels where value = 'alder@example.com') as channels,
        (select count(*)::int from public.contact_company_memberships where contact_id = 901) as memberships`);
    return writes;
  };

  const NOTHING_FROM_THE_ROW = {
    holders: [901],
    contacts: 0,
    sources: 0,
    snapshots: 0,
    touches: 0,
    channels: 0,
    memberships: 0,
  };

  const listRestrictions = () =>
    queryAll(`
      select contact_id, source, reason_code from public.contact_restrictions
      order by contact_id`);

  it("quarantines a new prospect whose NPI a restricted contact gained since", async () => {
    const batch = await captureUnsentBatch();
    await addContact(901, NPI);
    await database.exec(`
      insert into public.contact_restrictions (contact_id, source, reason_code)
      values (901, 'manual', 'requested')`);

    await applyBatch(batch);

    expect(await readWrites()).toEqual(NOTHING_FROM_THE_ROW);
    expect(
      await queryAll(`
        select value from public.contact_outreach_eligibility
        where is_eligible and scope = 'direct' order by 1`),
    ).toEqual([{ value: "cedar@example.com" }]);
    expect(await readRow()).toEqual(QUARANTINED);
    expect(await listRestrictions()).toEqual([
      { contact_id: 901, source: "manual", reason_code: "requested" },
    ]);
    expect(
      await queryAll(`
        select source_id, outcome from public.crm_import_batch_rows
        where sheet = 'master' and source_id <> 'SYN-0001' order by 1`),
    ).toEqual(
      ["SYN-0002", "SYN-0003", "SYN-0005"].map((source_id) => ({
        source_id,
        outcome: "created",
      })),
    );
  });

  it("restricts the matched contact and the new NPI holder when the row says do not contact", async () => {
    await addContact(901, NPI);
    const batch = await captureUnsentBatch({ doNotContact: "Yes" });
    await addContact(902, NPI);

    await applyBatch(batch);

    expect(await readRow()).toEqual(QUARANTINED);
    expect(await readWrites()).toEqual({
      ...NOTHING_FROM_THE_ROW,
      holders: [901, 902],
    });
    expect(await listRestrictions()).toEqual(
      [901, 902].map((contact_id) => ({
        contact_id,
        source: "import",
        reason_code: "source_flag",
      })),
    );
  });

  it.each([
    [
      "gained another NPI",
      "insert into public.contact_identifiers (contact_id, type, value) values (901, 'npi', '0000000199')",
    ],
    [
      "was bound to another source row",
      "insert into public.contact_sources (source, source_id, contact_id) values ('workbook', 'SYN-0999', 901)",
    ],
  ])("quarantines a row whose matched contact %s since", async (_, crmEdit) => {
    await addContact(901, NPI);
    const batch = await captureUnsentBatch();
    await database.exec(crmEdit);

    await applyBatch(batch);

    expect(await readRow()).toEqual(QUARANTINED);
    expect(await readWrites()).toEqual(NOTHING_FROM_THE_ROW);
  });

  it("ignores an NPI holder in another fixture scope", async () => {
    const batch = await captureUnsentBatch();
    await database.exec(
      "insert into public.fixture_runs (run_id) values ('other-run')",
    );
    await addContact(901, NPI, "other-run");

    await applyBatch(batch);

    expect(await readRow()).toMatchObject([
      { sheet: "master", outcome: "created" },
      { sheet: "working", outcome: "created" },
    ]);
  });

  it("writes nothing when a batch with a quarantined row is applied again", async () => {
    const batch = await captureUnsentBatch({ doNotContact: "Yes" });
    await addContact(901, NPI);
    const readAll = async () => [
      await readRow(),
      await readWrites(),
      await listRestrictions(),
      await queryAll(`
        select
          (select count(*)::int from public.contacts) as contacts,
          (select count(*)::int from public.crm_import_batch_rows) as rows,
          (select count(*)::int from public.crm_audit_events) as audits`),
    ];

    const first = await applyBatch(batch);
    const stored = await readAll();
    const second = await applyBatch(batch);

    expect([first, second]).toEqual([{ replayed: false }, { replayed: true }]);
    expect(stored[0]).toEqual(QUARANTINED);
    expect(await readAll()).toEqual(stored);
  });
});

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PGlite } from "@electric-sql/pglite";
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
import { SOURCE_MAPPING } from "./columns.ts";
import { parseExports } from "./parse.ts";
import {
  type Connection,
  type ExpectedCounts,
  previewImport,
  reconcileImport,
} from "./preview.ts";
import { resolveImport } from "./resolve.ts";

type Cells = Record<string, string>;
type Workbook = { master: Cells[]; working: Cells[] };

const BASELINE: ExpectedCounts = {
  prospects: 1021,
  working: 270,
  suppressed: 5,
  missingNpi: 9,
};
const SMALL: ExpectedCounts = {
  prospects: 40,
  working: 12,
  suppressed: 2,
  missingNpi: 3,
};
const SCOPE = { source: "workbook", fixtureRunId: null };

const toId = (index: number) => `GEN-${String(index + 1).padStart(4, "0")}`;
const toNpi = (index: number) => String(index + 1).padStart(10, "0");
const range = <T>(length: number, toItem: (index: number) => T) =>
  Array.from({ length }, (_, index) => toItem(index));

const generateWorkbook = (size: ExpectedCounts): Workbook => ({
  master: range(size.prospects, (index) => {
    const office = Math.floor(index / 3);
    const isSuppressed = index < size.suppressed;
    const lacksNpi = !isSuppressed && index < size.suppressed + size.missingNpi;
    return {
      "Prospect ID": toId(index),
      "First Name": "Synthetic",
      "Last Name": `Canary${index}`,
      NPI: lacksNpi ? "" : toNpi(index),
      "Practice Name": `Fixture Office ${office}`,
      "Practice City": "Testville",
      "Practice State": "MA",
      "Practice Zip": "00101",
      "Direct Email": `canary${index}@example.invalid`,
      "Practice Phone": "555-010-0100",
      "Sales Profile": "Canary profile",
      "RCM Firm": office % 2 === 0 ? "Fixture RCM Partners" : "",
      "Do Not Contact": isSuppressed ? "Yes" : "",
    };
  }),
  working: range(size.working, (index) => ({
    "Prospect ID": toId(size.prospects - 1 - index),
    "Working Priority": String(index + 1),
  })),
});

const editRow = (rows: Cells[], index: number, cells: Cells) =>
  rows.with(index, { ...rows.at(index), ...cells });

let dir: string;
let database: PGlite;

beforeAll(async () => {
  database = await createTestDatabase();
  await database.exec(`
    insert into public.fixture_runs (run_id) values ('other-run');
    insert into public.contacts (id, first_name, last_name, fixture_run_id) values
      (901, 'Known', 'Conflict', null),
      (902, 'Fixture', 'Only', 'other-run');
    insert into public.contact_sources (source, source_id, contact_id) values
      ('workbook', 'KNOWN-1', 901),
      ('workbook', 'KNOWN-2', 902);
    insert into public.contact_identifiers (contact_id, type, value) values
      (901, 'npi', '9000000001'),
      (902, 'npi', '9000000002');
  `);
}, 60_000);

afterAll(() => database.close());

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "preview-import-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true });
});

const writeSheet = (sheet: "master" | "working", rows: Cells[]) => {
  const headers = SOURCE_MAPPING[sheet].map(({ header }) => header);
  const file = path.join(dir, `${sheet}.csv`);
  const lines = rows.map((cells) =>
    headers.map((header) => cells[header] ?? "").join(","),
  );
  writeFileSync(file, [headers.join(","), ...lines].join("\n"));
  return file;
};

const writeWorkbook = ({ master, working }: Workbook) => ({
  master: writeSheet("master", master),
  working: writeSheet("working", working),
});

const preview = (
  workbook: Workbook,
  expected: ExpectedCounts,
  connection: Connection = database,
) =>
  previewImport({
    paths: writeWorkbook(workbook),
    expected,
    connection,
    scope: SCOPE,
  });

const readTables = async () => {
  const { rows: tables } = await database.query<{ name: string }>(`
    select format('%I.%I', schemaname, tablename) as name
    from pg_tables
    where schemaname not in ('pg_catalog', 'information_schema')
    order by 1`);
  const contents: Record<string, { count: number; digest: string }> = {};
  for (const { name } of tables) {
    const { rows } = await database.query<{ count: number; digest: string }>(
      `select count(*)::int as count,
        md5(coalesce(string_agg(item::text, '|' order by item::text), '')) as digest
      from ${name} item`,
    );
    contents[name] = rows[0];
  }
  return contents;
};

describe("reconciliation of a generated workbook", () => {
  it.each([
    ["the baseline", BASELINE],
    ["another size", SMALL],
  ])("accounts for every source ID of %s", async (_, size) => {
    const ids = range(size.prospects, toId);
    const suppressedIds = ids.slice(0, size.suppressed);
    const missingNpiIds = ids.slice(
      size.suppressed,
      size.suppressed + size.missingNpi,
    );

    const report = await preview(generateWorkbook(size), size);

    expect(report.differences).toEqual([]);
    expect(report.rejected).toEqual([]);
    expect(report.rows).toEqual({
      master: { source: size.prospects, accepted: size.prospects, rejected: 0 },
      working: { source: size.working, accepted: size.working, rejected: 0 },
    });
    expect(report.cohorts).toMatchObject({
      prospects: { source: size.prospects, acceptedIds: ids },
      working: { source: size.working, acceptedIds: ids.slice(-size.working) },
      suppressed: { source: size.suppressed, acceptedIds: suppressedIds },
      missingNpi: { source: size.missingNpi, acceptedIds: missingNpiIds },
    });
  });

  it("lists a quarantined prospect as rejected in each of its cohorts", async () => {
    const { master, working } = generateWorkbook(SMALL);
    const report = await preview(
      {
        master: editRow(master, 0, { NPI: "9000000001" }),
        working: editRow(working, 0, { "Prospect ID": toId(0) }),
      },
      SMALL,
    );

    expect(report.cohorts.prospects).toMatchObject({
      source: 40,
      accepted: 39,
      rejectedIds: [toId(0)],
    });
    expect(report.cohorts.suppressed).toMatchObject({
      source: 2,
      acceptedIds: [toId(1)],
      rejectedIds: [toId(0)],
    });
    expect(report.cohorts.working.rejectedIds).toEqual([toId(0)]);
    expect(report.differences).toEqual([
      {
        cohort: "prospects",
        expected: 40,
        source: 40,
        accepted: 39,
        reasons: ["source_npi_conflict"],
      },
      {
        cohort: "working",
        expected: 12,
        source: 12,
        accepted: 11,
        reasons: ["quarantined_prospect"],
      },
      {
        cohort: "suppressed",
        expected: 2,
        source: 2,
        accepted: 1,
        reasons: ["source_npi_conflict"],
      },
    ]);
  });
});

describe("differences from the expected counts", () => {
  const changes: [string, (workbook: Workbook) => Workbook, string[][]][] = [
    [
      "a prospect is dropped",
      ({ master, working }) => ({ master: master.toSpliced(20, 1), working }),
      [["prospects", "count_below_expected"]],
    ],
    [
      "a prospect is added",
      ({ master, working }) => ({
        master: [
          ...master,
          { ...master[20], "Prospect ID": "GEN-NEW", NPI: "8000000001" },
        ],
        working,
      }),
      [["prospects", "count_above_expected"]],
    ],
    [
      "a row is repeated",
      ({ master, working }) => ({ master: [...master, master[20]], working }),
      [["prospects", "duplicate_row"]],
    ],
    [
      "a suppressed row loses its source ID",
      ({ master, working }) => ({
        master: editRow(master, 0, { "Prospect ID": "" }),
        working,
      }),
      [
        ["prospects", "count_below_expected", "missing_source_id"],
        ["suppressed", "count_below_expected", "missing_source_id"],
      ],
    ],
    [
      "a do-not-contact flag is cleared",
      ({ master, working }) => ({
        master: editRow(master, 0, { "Do Not Contact": "" }),
        working,
      }),
      [["suppressed", "count_below_expected"]],
    ],
    [
      "another NPI goes missing",
      ({ master, working }) => ({
        master: editRow(master, 20, { NPI: "" }),
        working,
      }),
      [["missingNpi", "count_above_expected"]],
    ],
    [
      "an NPI is malformed rather than missing",
      ({ master, working }) => ({
        master: editRow(master, 20, { NPI: "12345" }),
        working,
      }),
      [["prospects", "malformed_value"]],
    ],
    [
      "a working membership is dropped",
      ({ master, working }) => ({ master, working: working.slice(1) }),
      [["working", "count_below_expected"]],
    ],
    [
      "a working membership matches no prospect",
      ({ master, working }) => ({
        master,
        working: editRow(working, 0, { "Prospect ID": "GEN-NOBODY" }),
      }),
      [["working", "unmatched_source_id"]],
    ],
  ];

  it.each(changes)("explains when %s", async (_, change, differences) => {
    const report = await preview(change(generateWorkbook(SMALL)), SMALL);

    expect(
      report.differences.map(({ cohort, reasons }) => [cohort, ...reasons]),
    ).toEqual(differences);
  });

  it("reports a source row that has no decision", () => {
    const staged = parseExports(writeWorkbook(generateWorkbook(SMALL)));
    const resolution = resolveImport(staged, { contacts: [], companies: [] });
    const withLostRow = {
      ...resolution,
      accepted: resolution.accepted.toSpliced(20, 1),
    };

    const { cohorts, differences } = reconcileImport(
      staged,
      withLostRow,
      SMALL,
    );

    expect(cohorts.prospects.rejectedIds).toEqual([toId(20)]);
    expect(differences).toEqual([
      {
        cohort: "prospects",
        expected: 40,
        source: 40,
        accepted: 39,
        reasons: ["unaccounted_row"],
      },
    ]);
  });

  it("keeps cell values out of the report", async () => {
    const { master, working } = generateWorkbook(SMALL);

    const report = await preview(
      {
        master: [
          ...editRow(master, 0, { NPI: "CANARY-NPI" }),
          { ...master[20], "Last Name": "CanaryTwin" },
        ],
        working,
      },
      SMALL,
    );

    expect(report.rejectedByReason).toMatchObject({
      malformed_value: 1,
      conflicting_source_id: 2,
    });
    expect(JSON.stringify(report)).not.toMatch(
      /canary|fixture|testville|example|555|0000000/i,
    );
  });

  it("refuses an export that lacks a mapped column", async () => {
    const paths = writeWorkbook(generateWorkbook(SMALL));
    writeFileSync(paths.working, "Prospect ID\nGEN-0001");

    const refused = previewImport({
      paths,
      expected: SMALL,
      connection: database,
      scope: SCOPE,
    });

    await expect(refused).rejects.toThrow("working missing_column");
  });
});

describe("database access", () => {
  it("leaves every table as it was", async () => {
    const before = await readTables();

    await preview(generateWorkbook(BASELINE), BASELINE);

    expect(before["public.contacts"].count).toBe(2);
    expect(await readTables()).toEqual(before);
  });

  it("refuses a write that runs inside the preview and then releases the connection", async () => {
    const before = await readTables();
    const writingConnection: Connection = {
      query: async (sql, params) => {
        if (sql.includes("jsonb_build_object")) {
          await database.query(
            "insert into public.companies (name) values ('Smuggled')",
          );
        }
        return database.query(sql, params);
      },
    };

    const refused = preview(generateWorkbook(SMALL), SMALL, writingConnection);

    await expect(refused).rejects.toThrow("read-only transaction");
    expect(await readTables()).toEqual(before);
  });

  it("refuses a connection with an open transaction and keeps its pending work", async () => {
    await database.query("begin");
    try {
      await database.query(
        "insert into public.companies (name) values ('Pending')",
      );
      const before = await readTables();

      const refused = preview(generateWorkbook(SMALL), SMALL);
      await Promise.allSettled([refused]);

      expect(before["public.companies"].count).toBe(1);
      expect(await readTables()).toEqual(before);
      await expect(refused).rejects.toThrow("open transaction");
      await database.query(
        "insert into public.companies (name) values ('Still writable')",
      );
    } finally {
      await database.query("rollback");
    }
  });

  it("previews on a connection whose earlier transaction has ended", async () => {
    await database.query("begin");
    await database.query("select 1");
    await database.query("commit");

    const report = await preview(generateWorkbook(SMALL), SMALL);

    expect(report.differences).toEqual([]);
  });

  it("ignores contacts of a fixture run outside the scope", async () => {
    const { master, working } = generateWorkbook(SMALL);

    const report = await preview(
      { master: editRow(master, 20, { NPI: "9000000002" }), working },
      SMALL,
    );

    expect(report.differences).toEqual([]);
  });
});

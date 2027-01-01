import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PGliteInterface } from "@electric-sql/pglite";
import Papa from "papaparse";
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
import { parseExports } from "./parse.ts";
import { type Connection, previewImport } from "./preview.ts";
import { convertProviderExports } from "./providerExports.ts";
import { isSensitiveText } from "./providerExportText.ts";
import { compareAppliedBatch } from "./reconcile.ts";

const FIXTURES = path.join(import.meta.dirname, "fixtures/provider-exports");
const SCOPE = { source: "workbook", fixtureRunId: null };
const EXPECTED = { prospects: 6, working: 4, suppressed: 1, missingNpi: 1 };
const SECRET = "TEST-CANARY";
const SUMMARY = `Independent practice, reviewed by ${SECRET}`;

type Paths = { master: string; working: string };

let template: PGliteInterface;
let database: PGliteInterface;
let root: string;
let converted: Paths;

beforeAll(async () => {
  template = await createTestDatabase();
}, 60_000);

afterAll(() => template.close());

beforeEach(async () => {
  root = mkdtempSync(path.join(tmpdir(), "sales-profile-"));
  database = await template.clone();

  const inputDir = path.join(root, "in");
  const outputDir = path.join(root, "out");
  cpSync(FIXTURES, inputDir, { recursive: true });
  writeFileSync(
    path.join(inputDir, "sales_profiles.csv"),
    Papa.unparse([
      ["prospect_id", "profile_summary", "research_source"],
      ["SYN-P01", SUMMARY, ""],
    ]),
  );
  convertProviderExports({ inputDir, outputDir });
  converted = {
    master: path.join(outputDir, "master.csv"),
    working: path.join(outputDir, "working.csv"),
  };
}, 30_000);

afterEach(async () => {
  rmSync(root, { recursive: true });
  await database.close();
});

const writeWorkbookWithRawSummary = (): Paths => {
  const { data, meta } = Papa.parse<Record<string, string>>(
    readFileSync(converted.master, "utf8").trim(),
    { header: true },
  );
  const master = path.join(root, "raw-master.csv");
  writeFileSync(
    master,
    Papa.unparse(
      data.map((record) =>
        record["Prospect ID"] === "SYN-P01"
          ? { ...record, "Sales Profile": SUMMARY }
          : record,
      ),
      { columns: meta.fields },
    ),
  );
  return { master, working: converted.working };
};

const readStagedProfile = (paths: Paths) =>
  parseExports(paths).master.find(({ values }) => values.sourceId === "SYN-P01")
    ?.values.salesProfile;

const apply = async (paths: Paths, connection: Connection = database) => {
  const input = { paths, expected: EXPECTED, connection, scope: SCOPE };
  const { decisionDigest } = await previewImport(input);
  await database.exec("set role service_role");
  try {
    return await applyImport({
      ...input,
      approval: {
        inputDigest: digestExports(paths),
        decisionDigest,
        approvedBy: "operator-1",
      },
    });
  } finally {
    await database.exec("reset role");
  }
};

const APPLY_CALL = "public.apply_import_batch($1::jsonb)";

type Batch = { prospects: { source_id: string; sales_profile: unknown }[] };

const captureBatch = async (paths: Paths): Promise<Batch> => {
  const scratch = await template.clone();
  const batches: string[] = [];
  try {
    await apply(paths, {
      query: (sql: string, params?: unknown[]) => {
        if (sql.includes(APPLY_CALL)) batches.push(params?.[0] as string);
        return scratch.query(sql, params);
      },
    });
  } finally {
    await scratch.close();
  }
  return JSON.parse(batches[0]);
};

const callBatchFunction = async (batch: Batch) => {
  await database.exec("set role service_role");
  try {
    const { rows } = await database.query<{ replayed: boolean }>(
      `select replayed from ${APPLY_CALL}`,
      [JSON.stringify(batch)],
    );
    return rows[0].replayed;
  } finally {
    await database.exec("reset role");
  }
};

const countProfiles = async () => {
  const { rows } = await database.query(`
    select count(*)::int as prospects, count(sales_profile)::int as profiles
    from public.contact_research`);
  return rows[0];
};

const listTablesWithSecret = async () => {
  const { rows } = await database.query<{ name: string }>(`
    select format('%I.%I', schemaname, tablename) as name
    from pg_tables where schemaname not in ('pg_catalog', 'information_schema')`);
  const found: string[] = [];
  for (const { name } of rows) {
    const { rows: matches } = await database.query(
      `select 1 from ${name} item where strpos(item::text, $1) > 0 limit 1`,
      [SECRET],
    );
    if (matches.length > 0) found.push(name);
  }
  return found;
};

describe("an unapproved summary never reaches the CRM", () => {
  it.each<[string, () => Paths, boolean]>([
    ["the converted workbook", () => converted, false],
    [
      "a workbook that holds the raw summary",
      writeWorkbookWithRawSummary,
      true,
    ],
  ])("by import or replay of %s", async (_, toPaths, isRaw) => {
    const paths = toPaths();
    expect(isSensitiveText(SUMMARY)).toBe(false);
    expect(readStagedProfile(paths) === (isRaw ? SUMMARY : null)).toBe(true);

    const imported = await apply(paths);

    expect(imported.replayed).toBe(false);
    expect(await countProfiles()).toEqual({ prospects: 6, profiles: 0 });
    expect(await listTablesWithSecret()).toEqual([]);

    const replay = await apply(paths);

    expect(replay).toMatchObject({
      batchId: imported.batchId,
      replayed: true,
    });
    expect(await countProfiles()).toEqual({ prospects: 6, profiles: 0 });
    expect(await listTablesWithSecret()).toEqual([]);
  });

  it("by a direct call or replay of the batch function", async () => {
    const batch = await captureBatch(writeWorkbookWithRawSummary());
    expect(JSON.stringify(batch).includes(SECRET)).toBe(false);
    const withSummary = {
      ...batch,
      prospects: batch.prospects.map((prospect) =>
        prospect.source_id === "SYN-P01"
          ? { ...prospect, sales_profile: SUMMARY }
          : prospect,
      ),
    };
    expect(JSON.stringify(withSummary).includes(SECRET)).toBe(true);

    for (const isReplay of [false, true]) {
      expect(await callBatchFunction(withSummary)).toBe(isReplay);
      expect(await countProfiles()).toEqual({ prospects: 6, profiles: 0 });
      expect(await listTablesWithSecret()).toEqual([]);
    }
  });

  it("and a stored one is a mismatch until a manual edit overrides it", async () => {
    const paths = writeWorkbookWithRawSummary();
    await apply(paths);
    const compare = () =>
      compareAppliedBatch({
        target: { kind: "pglite" },
        env: {},
        connection: database,
        paths,
        scope: SCOPE,
        revision: "a".repeat(40),
      });
    const before = await compare();
    await database.query(
      `update public.contact_research_snapshots set sales_profile = $1
       where contact_source_id = (select id from public.contact_sources where source_id = 'SYN-P01')`,
      [SUMMARY],
    );

    const after = await compare();
    await database.query(
      `insert into public.contact_research_edits (contact_id, sales_profile)
       select contact_id, '' from public.contact_sources where source_id = 'SYN-P01'`,
    );
    const overridden = await compare();

    expect(before.mismatches).toEqual([]);
    expect(after.mismatches).toEqual([{ check: "profile", position: 1 }]);
    expect(JSON.stringify(after).includes(SECRET)).toBe(false);
    expect(overridden.mismatches).toEqual([]);
  });
});

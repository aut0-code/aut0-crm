import {
  appendFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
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
  onTestFinished,
  vi,
} from "vitest";
import { createTestDatabase } from "../../supabase/functions/mcp/testDatabase.ts";
import {
  assertPreviewReadyForApply,
  type OperatorPreview,
  OperatorPreviewError,
  previewOperatorImport,
} from "./operator.ts";
import { computeBindingDigest } from "./operatorApproval.ts";
import type { Connection } from "./preview.ts";
import { convertProviderExports } from "./providerExports.ts";

type Input = Parameters<typeof previewOperatorImport>[0];

const FIXTURES = path.join(import.meta.dirname, "fixtures/provider-exports");
const BASELINE = {
  prospects: 1021,
  working: 270,
  suppressed: 5,
  missingNpi: 9,
};
const SCOPE = { source: "workbook", fixtureRunId: null };
const REVISION = "a".repeat(40);

const EXPLANATIONS: NonNullable<Input["explanations"]> = {
  prospects: {
    reasons: ["count_below_expected", "duplicate_row"],
    note: "The synthetic exports are small.",
  },
  working: {
    reasons: ["count_below_expected", "unmatched_source_id"],
    note: "The synthetic exports are small.",
  },
  suppressed: {
    reasons: ["count_below_expected"],
    note: "The synthetic exports are small.",
  },
  missingNpi: {
    reasons: ["count_below_expected"],
    note: "The synthetic exports are small.",
  },
};

const INSERT_BIRCH = `
  with birch as (
    insert into public.contacts (first_name, last_name)
    values ('Synthetic', 'Birch') returning id
  )
  insert into public.contact_sources (source, source_id, contact_id)
  select 'workbook', 'SYN-P02', id from birch`;

vi.setConfig({ testTimeout: 30_000 });

let template: PGliteInterface;
let database: PGliteInterface;
let root: string;
let inputDir: string;
let scratchDir: string;

beforeAll(async () => {
  template = await createTestDatabase();
  await template.exec(`
    insert into public.companies (name, city, state_abbr)
    values ('Fixture Surgical Group', 'Testville', 'MA');
    with alder as (
      insert into public.contacts (first_name, last_name)
      values ('Synthetic', 'Alder') returning id
    ), identifier as (
      insert into public.contact_identifiers (contact_id, type, value)
      select id, 'npi', '0000000201' from alder
    )
    insert into public.contact_sources (source, source_id, contact_id)
    select 'workbook', 'SYN-P01', id from alder;
  `);
}, 60_000);

afterAll(() => template.close());

beforeEach(() => {
  database = template;
  root = mkdtempSync(path.join(tmpdir(), "operator-import-"));
  inputDir = path.join(root, "in");
  scratchDir = path.join(root, "scratch");
  cpSync(FIXTURES, inputDir, { recursive: true });
  mkdirSync(scratchDir);
  vi.stubEnv("TMPDIR", scratchDir);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true });
});

const useClone = async () => {
  const clone = await template.clone();
  onTestFinished(() => clone.close());
  database = clone;
};

const preview = (changes: Partial<Input> = {}) =>
  previewOperatorImport({
    inputDir,
    connection: database,
    scope: SCOPE,
    revision: REVISION,
    expected: BASELINE,
    ...changes,
  });

const resolveAll = ({ decisions }: OperatorPreview) =>
  Object.fromEntries(decisions.map(({ key, outcome }) => [key, outcome]));

const previewReady = async (changes: Partial<Input> = {}) =>
  preview({
    explanations: EXPLANATIONS,
    resolutions: resolveAll(await preview()),
    ...changes,
  });

const catchRefusal = async (run: () => unknown) => {
  try {
    await run();
  } catch (error) {
    if (error instanceof OperatorPreviewError) {
      return { code: error.code, names: error.names };
    }
    throw error;
  }
  throw new Error("Expected a refusal");
};

const readDatabase = async () => {
  const { rows: tables } = await database.query<{ name: string }>(`
    select format('%I.%I', schemaname, tablename) as name from pg_tables
    where schemaname not in ('pg_catalog', 'information_schema')
    order by 1`);
  const contents: Record<string, unknown> = {};
  for (const { name } of tables) {
    const { rows } = await database.query(
      `select count(*)::int as count,
        md5(coalesce(string_agg(item::text, '|' order by item::text), '')) as digest
      from ${name} item`,
    );
    contents[name] = rows[0];
  }
  const { rows: sequences } = await database.query(`
    select schemaname, sequencename, last_value::text from pg_sequences
    order by 1, 2`);
  return { contents, sequences };
};

const withEditBetweenReads = (): Connection => {
  let reads = 0;
  return {
    query: async (sql, params) => {
      if (sql.startsWith("begin")) {
        reads += 1;
        if (reads === 2) await database.exec(INSERT_BIRCH);
      }
      return database.query<Record<string, unknown>>(sql, params);
    },
  };
};

describe("previewOperatorImport", () => {
  it("shows what the import of the transformed synthetic exports would do", async () => {
    const report = await preview();

    expect(report).toMatchObject({
      scope: SCOPE,
      revision: REVISION,
      mappingVersion: 2,
      canonicalMappingVersion: 1,
    });
    expect(report.cohorts).toMatchObject({
      prospects: {
        expected: 1021,
        source: 6,
        accepted: 6,
        acceptedIds: [
          "SYN-P01",
          "SYN-P02",
          "SYN-P03",
          "SYN-P04",
          "SYN-P05",
          "SYN-P08",
        ],
        reasons: ["count_below_expected", "duplicate_row"],
      },
      working: {
        expected: 270,
        source: 4,
        accepted: 3,
        rejectedIds: ["SYN-P99"],
        reasons: ["count_below_expected", "unmatched_source_id"],
      },
      suppressed: { expected: 5, source: 1, acceptedIds: ["SYN-P04"] },
      missingNpi: { expected: 9, source: 1, acceptedIds: ["SYN-P02"] },
    });
    expect(report.baselineDeltas).toEqual({
      prospects: -1015,
      working: -266,
      suppressed: -4,
      missingNpi: -8,
    });
    expect(report.proposed).toEqual({
      contacts: { create: 5, match: 1 },
      companies: { create: 5, match: 1 },
      links: {
        practiceMemberships: 6,
        rcmPracticeLinks: 1,
        workingPriorities: 3,
      },
    });
    expect(report.exclusions).toEqual({
      prospects: { "excluded_value:notes": 1 },
      working: {},
      profiles: {},
      firmLinks: {},
      npiQuarantine: { "excluded_value:quarantine_reason": 1 },
    });
    expect(
      report.quarantines.exports.map(
        ({ file, row, outcome }) => `${file}:${row}:${outcome}`,
      ),
    ).toEqual([
      "prospects:7:held",
      "prospects:8:held",
      "prospects:10:rejected",
      "working:5:held",
      "working:6:unmatched",
      "profiles:4:unmatched",
      "firmLinks:3:unmatched",
      "npiQuarantine:2:held",
    ]);
    expect(report.quarantines.crm).toMatchObject([
      { sheet: "master", sourceId: "SYN-P08", reasons: ["duplicate_row"] },
      {
        sheet: "working",
        sourceId: "SYN-P99",
        reasons: ["unmatched_source_id"],
      },
    ]);
    expect(report.suppression).toEqual({
      source: 1,
      accepted: 1,
      rejected: 0,
      heldByCode: { ambiguous_name: 1, quarantined: 1, held_prospect: 1 },
    });
    expect(Object.values(report.digests)).toEqual(
      Array(4).fill(expect.stringMatching(/^[0-9a-f]{64}$/)),
    );
    expect(report.previewDigest).toMatch(/^[0-9a-f]{64}$/);
  });

  it("keeps cell values and the digests of private text out of the report", async () => {
    const isPublic = (header: string) =>
      ["prospect_id", "rank", "lead_score"].includes(header);
    const cells = readdirSync(FIXTURES).flatMap((file) =>
      Papa.parse<Record<string, string>>(
        readFileSync(path.join(FIXTURES, file), "utf8").trim(),
        { header: true },
      ).data.flatMap((row) =>
        Object.entries(row).flatMap(([header, value]) =>
          isPublic(header) || value.length < 4 ? [] : [value],
        ),
      ),
    );
    const { summaryPendingReview } = convertProviderExports({
      inputDir,
      outputDir: path.join(root, "converted"),
    });
    const digests = summaryPendingReview.map(({ digest }) => digest);

    const text = JSON.stringify(await previewReady());

    expect(cells).toContain("NOTES-CANARY");
    expect(digests).toHaveLength(1);
    expect(
      [...cells, ...digests, "The synthetic exports are small."].filter(
        (value) => text.includes(value),
      ),
    ).toEqual([]);
  });

  it("removes the converted exports, also after a refusal", async () => {
    await useClone();
    await preview();
    await catchRefusal(() => preview({ connection: withEditBetweenReads() }));

    expect(readdirSync(scratchDir)).toEqual([]);
  });

  it("refuses an invalid revision before it reads the exports", async () => {
    const refusal = await catchRefusal(() =>
      preview({ revision: "main", inputDir: path.join(root, "absent") }),
    );

    expect(refusal).toEqual({ code: "invalid_revision", names: [] });
  });

  it("refuses when the CRM changes between its two reads", async () => {
    await useClone();
    const refusal = await catchRefusal(() =>
      preview({ connection: withEditBetweenReads() }),
    );

    expect(refusal).toEqual({ code: "preview_drift", names: [] });
  });

  it("gives the same digest for the same input in any key order", async () => {
    const first = await previewReady();
    const reversed = Object.fromEntries(
      Object.entries(resolveAll(first)).toReversed(),
    );

    const second = await previewReady({ resolutions: reversed });

    expect(second).toEqual(first);
  });

  it.each<[string, () => Partial<Input> | Promise<Partial<Input>>]>([
    [
      "an export byte",
      () => {
        appendFileSync(path.join(inputDir, "working_list.csv"), "\n");
        return {};
      },
    ],
    [
      "a CRM record",
      async () => {
        await useClone();
        await database.exec(INSERT_BIRCH);
        return {};
      },
    ],
    ["the revision", () => ({ revision: "b".repeat(40) })],
    ["the scope", () => ({ scope: { ...SCOPE, fixtureRunId: "run-1" } })],
    [
      "the note of an explanation",
      () => ({
        explanations: {
          ...EXPLANATIONS,
          working: { ...EXPLANATIONS.working!, note: "Another reason." },
        },
      }),
    ],
    ["a resolution", () => ({ resolutions: {} })],
  ])("gives another digest after a change of %s", async (_, change) => {
    const before = await previewReady();
    const resolutions = resolveAll(before);

    const after = await previewReady({ resolutions, ...(await change()) });

    expect(after.previewDigest).not.toBe(before.previewDigest);
  });
});

describe("assertPreviewReadyForApply", () => {
  it("returns the values that the owner approval binds", async () => {
    const report = await previewReady();

    const settled = assertPreviewReadyForApply(
      JSON.parse(JSON.stringify(report)),
    );

    expect(report).toMatchObject({ readyForApply: true, blockingReasons: [] });
    expect(settled).toEqual({
      scope: SCOPE,
      releaseRevision: REVISION,
      sourceInputDigest: report.digests.sourceInputDigest,
      transformedInputDigest: report.digests.transformedInputDigest,
      mappingVersion: 2,
      canonicalMappingVersion: 1,
      decisionDigest: report.digests.decisionDigest,
      previewDigest: report.previewDigest,
    });
    const binding = {
      ...settled,
      target: {
        environment: "local_synthetic" as const,
        projectRef: "synthetic",
        databaseHost: "localhost",
        databaseName: "synthetic",
      },
      backupId: "synthetic-backup",
      backupDigest: "0".repeat(64),
    };
    expect(computeBindingDigest(binding)).not.toBe(
      computeBindingDigest({ ...binding, previewDigest: "0".repeat(64) }),
    );
  });

  it.each<[string, NonNullable<Input["explanations"]>, string[]]>([
    ["has no explanation", {}, Object.keys(BASELINE)],
    [
      "has an explanation that misses a reason",
      {
        ...EXPLANATIONS,
        prospects: { reasons: ["count_below_expected"], note: "Small." },
      },
      ["prospects"],
    ],
    [
      "has an explanation without a note",
      { ...EXPLANATIONS, working: { ...EXPLANATIONS.working!, note: " " } },
      ["working"],
    ],
  ])(
    "refuses while a cohort difference %s",
    async (_, explanations, cohorts) => {
      const report = await previewReady({ explanations });

      const refusal = await catchRefusal(() =>
        assertPreviewReadyForApply(report),
      );

      expect(report.readyForApply).toBe(false);
      expect(refusal).toEqual({
        code: "unexplained_discrepancies",
        names: cohorts,
      });
    },
  );

  it("refuses while flagged rows have no resolution and names each one", async () => {
    const report = await previewReady({ resolutions: {} });

    const refusal = await catchRefusal(() =>
      assertPreviewReadyForApply(report),
    );

    expect(report.readyForApply).toBe(false);
    expect(refusal).toEqual({
      code: "unresolved_decisions",
      names: [
        "held:prospects:7:ambiguous_name",
        "held:prospects:8:quarantined",
        "held:working:5:held_prospect",
        "unmatched:working:6",
        "unmatched:profiles:4",
        "unmatched:firmLinks:3",
        "review:working:2:undated_outreach",
        "review:working:3:undated_outreach",
        "review:profiles:2:unlinked_source",
        "review:profiles:3:unlinked_source",
        "pending:profile_summary:SYN-P01",
        "rejected:master:8:duplicate_row",
        "rejected:working:5:unmatched_source_id",
      ],
    });
  });

  it("expects a held row that still brings in its Do Not Contact to be accepted", async () => {
    const file = path.join(inputDir, "prospects.csv");
    const { data } = Papa.parse<Record<string, string>>(
      readFileSync(file, "utf8").trim(),
      { header: true },
    );
    const changes: Record<string, Record<string, string>> = {
      "SYN-P04": { phone: "", email: "", group_name: "", city: "Testville 2" },
      "SYN-P05": { do_not_contact: "Yes" },
    };
    writeFileSync(
      file,
      Papa.unparse(
        data.map((row) => ({ ...row, ...changes[row.prospect_id] })),
      ),
    );

    const report = await preview();

    expect(report.cohorts.suppressed.acceptedIds).toContain("SYN-P04");
    expect(report.decisions).toContainEqual({
      key: "held:prospects:5:unreviewed_text",
      outcome: "accept_as_mapped",
    });
  });

  it("refuses a resolution that the import would not carry out", async () => {
    const held = "held:prospects:7:ambiguous_name";
    const reviewed = "review:working:2:undated_outreach";
    const report = await previewReady({
      resolutions: {
        ...resolveAll(await preview()),
        [held]: "accept_as_mapped",
        [reviewed]: "leave_out",
      },
    });

    const refusal = await catchRefusal(() =>
      assertPreviewReadyForApply(report),
    );

    expect(refusal).toEqual({
      code: "unresolved_decisions",
      names: [held, reviewed],
    });
  });

  it("refuses a preview that was edited after its digest was computed", async () => {
    const report = await previewReady({ resolutions: {} });

    const refusal = await catchRefusal(() =>
      assertPreviewReadyForApply({ ...report, unresolvedDecisions: [] }),
    );

    expect(refusal).toEqual({ code: "preview_tampered", names: [] });
  });
});

describe("database writes", () => {
  it("leaves every table and sequence as it was, ready or refused", async () => {
    const before = await readDatabase();

    assertPreviewReadyForApply(await previewReady());
    const unexplained = await previewReady({ explanations: {} });
    const unresolved = await previewReady({ resolutions: {} });
    const refusals = [
      await catchRefusal(() => assertPreviewReadyForApply(unexplained)),
      await catchRefusal(() => assertPreviewReadyForApply(unresolved)),
      await catchRefusal(() => preview({ revision: "main" })),
    ];

    expect(refusals.map(({ code }) => code)).toEqual([
      "unexplained_discrepancies",
      "unresolved_decisions",
      "invalid_revision",
    ]);
    expect(before.contents).toMatchObject({
      "public.contacts": { count: 1 },
      "public.crm_import_batches": { count: 0 },
    });
    expect(await readDatabase()).toEqual(before);
  });

  it("changes nothing beyond somebody else's edit when it refuses for drift", async () => {
    await useClone();
    await database.exec(INSERT_BIRCH);
    const edited = await readDatabase();
    await useClone();
    await catchRefusal(() => preview({ connection: withEditBetweenReads() }));
    const after = await readDatabase();

    const counts = (contents: Record<string, unknown>) =>
      Object.entries(contents).map(([name, value]) => [
        name,
        (value as { count: number }).count,
      ]);
    expect(counts(after.contents)).toEqual(counts(edited.contents));
    expect(after.sequences).toEqual(edited.sequences);
  });

  it("runs every read in a transaction that refuses writes", async () => {
    const statements: string[] = [];
    await preview({
      connection: {
        query: async (sql, params) => {
          statements.push(sql.trim().split(/\s+/).slice(0, 4).join(" "));
          return database.query<Record<string, unknown>>(sql, params);
        },
      },
    });

    const read = [
      "begin transaction read only",
      expect.stringMatching(/^select/),
      "rollback",
    ];
    expect(statements).toEqual(["savepoint preview_import", ...read, ...read]);
  });
});

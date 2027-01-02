import { spawnSync } from "node:child_process";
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
import type * as NodeFs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { inspect } from "node:util";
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
  type Evidence,
  type EvidenceKind,
  type Ledger,
  type Outcome,
  type OutcomeId,
  RELEASE_IDS,
} from "../acceptance/ledger.ts";
import {
  assertCleanupEvidence,
  assertOperatorEntry,
  assertPreviewReadyForApply,
  assertReleaseEvidence,
  assertRestorableBackup,
  assertUnambiguousTarget,
  OperatorGateError,
  type OperatorPreview,
  OperatorPreviewError,
  previewOperatorImport,
} from "./operator.ts";
import { computeBindingDigest } from "./operatorApproval.ts";
import type { Connection } from "./preview.ts";
import { convertProviderExports } from "./providerExports.ts";

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof NodeFs>();
  return {
    ...fs,
    rmSync: vi.fn(fs.rmSync),
    writeFileSync: vi.fn(fs.writeFileSync),
  };
});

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

const insertNpiHolder = (npi: string) => `
  with holder as (
    insert into public.contacts (first_name, last_name)
    values ('Synthetic', 'Holder') returning id
  ), identifier as (
    insert into public.contact_identifiers (contact_id, type, value)
    select id, 'npi', '${npi}' from holder
  )
  insert into public.contact_sources (source, source_id, contact_id)
  select 'workbook', 'SYN-OTHER', id from holder`;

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

type Row = Record<string, string>;

const editExport = (filename: string, edit: (rows: Row[]) => Row[]) => {
  const file = path.join(inputDir, filename);
  const { data } = Papa.parse<Row>(readFileSync(file, "utf8").trim(), {
    header: true,
  });
  writeFileSync(file, Papa.unparse(edit(data)));
};

const changeRows = (filename: string, changes: Record<string, Row>) =>
  editExport(filename, (rows) =>
    rows.map((row) => ({ ...row, ...changes[row.prospect_id] })),
  );

const REACHED = { "Did we reach out to them?": "Yes" };

/** SYN-P04 is then written only for its Do Not Contact, without its unreviewed city. */
const makeSuppressionOnly = () =>
  changeRows("prospects.csv", {
    "SYN-P04": { phone: "", email: "", group_name: "", city: "Testville 2" },
    "SYN-P05": { do_not_contact: "Yes" },
  });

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
    if (
      error instanceof OperatorPreviewError ||
      error instanceof OperatorGateError
    ) {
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

  it.each([
    ["not a number", Number("1,021")],
    ["infinite", Infinity],
    ["negative", -1],
    ["a fraction", 1.5],
    ["missing", undefined],
  ])("refuses an expected count that is %s", async (_, count) => {
    const refusal = await catchRefusal(() =>
      preview({
        expected: { ...BASELINE, prospects: count as number },
        inputDir: path.join(root, "absent"),
      }),
    );

    expect(refusal).toEqual({
      code: "invalid_expected_count",
      names: ["prospects"],
    });
  });

  it("accepts an expected count of zero", async () => {
    const report = await preview({ expected: { ...BASELINE, suppressed: 0 } });

    expect(report.baselineDeltas.suppressed).toBe(1);
    expect(report.cohorts.suppressed.reasons).toEqual(["count_above_expected"]);
  });

  it("refuses a role that row-level security would show fewer records", async () => {
    await useClone();
    await database.exec(insertNpiHolder("0000000203"));
    const { quarantines } = await preview();
    await database.exec("set role authenticated");

    const refused = preview();

    await expect(refused).rejects.toMatchObject({ code: "42501" });
    expect(quarantines.crm).toContainEqual({
      sheet: "master",
      row: expect.any(Number),
      sourceId: "SYN-P03",
      reasons: ["source_npi_conflict"],
    });
  });

  it("gives the same preview to a role that bypasses row-level security", async () => {
    await useClone();
    const before = await preview();
    await database.exec("set role service_role");

    const after = await preview();

    expect(after).toEqual(before);
  });

  it("refuses when an export changes after its conversion", async () => {
    const refusal = await catchRefusal(() =>
      preview({
        connection: {
          query: async (sql, params) => {
            changeRows("working_list.csv", { "SYN-P05": REACHED });
            return database.query<Record<string, unknown>>(sql, params);
          },
        },
      }),
    );

    expect(refusal).toEqual({ code: "preview_drift", names: [] });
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
    makeSuppressionOnly();

    const report = await preview();

    expect(report.cohorts.suppressed.acceptedIds).toContain("SYN-P04");
    expect(report.decisions).toContainEqual({
      key: "held:prospects:5:unreviewed_text",
      outcome: "accept_as_mapped",
    });
  });

  it("expects every flagged row to be left out when the CRM stops the import", async () => {
    await useClone();
    await database.exec(insertNpiHolder("0000000204"));
    makeSuppressionOnly();
    changeRows("working_list.csv", { "SYN-P06": REACHED, "SYN-P99": REACHED });

    const report = await preview();

    expect(report.proposed.contacts).toEqual({ create: 0, match: 0 });
    expect(report.decisions.map(({ key }) => key)).toEqual(
      expect.arrayContaining([
        "held:prospects:5:unreviewed_text",
        "review:working:2:undated_outreach",
        "review:working:5:undated_outreach",
        "review:working:6:undated_outreach",
        "review:profiles:2:unlinked_source",
        "pending:profile_summary:SYN-P01",
        "rejected:master:5:source_npi_conflict",
      ]),
    );
    expect(
      report.decisions.filter(({ outcome }) => outcome !== "leave_out"),
    ).toEqual([]);
  });

  it("expects a flagged row to be accepted only if the import takes that row", async () => {
    await useClone();
    await database.exec(insertNpiHolder("0000000203"));
    changeRows("working_list.csv", {
      "SYN-P05": REACHED,
      "SYN-P06": REACHED,
      "SYN-P99": REACHED,
    });
    editExport("working_list.csv", (rows) => [...rows, rows[1]]);

    const outcomes = resolveAll(await preview());

    expect(outcomes).toMatchObject({
      "review:working:2:undated_outreach": "leave_out",
      "review:working:3:undated_outreach": "accept_as_mapped",
      "review:working:4:undated_outreach": "accept_as_mapped",
      "review:working:5:undated_outreach": "leave_out",
      "review:working:6:undated_outreach": "leave_out",
      "review:working:7:undated_outreach": "leave_out",
      "review:profiles:2:unlinked_source": "accept_as_mapped",
      "review:profiles:3:unlinked_source": "accept_as_mapped",
      "pending:profile_summary:SYN-P01": "accept_as_mapped",
    });
  });

  it("expects a flagged row to be accepted if only the CRM can place its prospect", async () => {
    await useClone();
    await database.exec(`
      insert into public.companies (name, city, state_abbr)
      values ('Fixture RCM Partners', 'Mocksbury', 'CT')`);
    editExport("prospects.csv", (rows) => [
      ...rows,
      {
        ...rows[0],
        prospect_id: "SYN-P09",
        npi: "0000000209",
        provider_name: "Synthetic Juniper",
        facility_name: "Fixture RCM Partners",
        city: "Mocksbury",
        state: "CT",
        lead_score: "NOT_A_NUMBER",
        phone: "555-0109",
        email: "juniper@example.com",
      },
    ]);
    changeRows("working_list.csv", { "SYN-P05": REACHED });
    editExport("working_list.csv", (rows) => [...rows, rows[2]]);

    const report = await preview();

    expect(report.quarantines.exports).toContainEqual(
      expect.objectContaining({ file: "working", row: 4, outcome: "rejected" }),
    );
    expect(report.cohorts.working.acceptedIds).toContain("SYN-P05");
    expect(resolveAll(report)).toMatchObject({
      "review:working:4:undated_outreach": "accept_as_mapped",
      "review:working:7:undated_outreach": "leave_out",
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

  it.each([
    ["NaN", NaN],
    ["the null that JSON makes of it", null],
  ])("refuses a preview with an expected count of %s", async (_, count) => {
    const { cohorts, baselineDeltas, ...report } = await previewReady();
    const expected = count as number;

    const refusal = await catchRefusal(() =>
      assertPreviewReadyForApply({
        ...report,
        cohorts: { ...cohorts, prospects: { ...cohorts.prospects, expected } },
        baselineDeltas: { ...baselineDeltas, working: expected },
      }),
    );

    expect(refusal).toEqual({
      code: "invalid_expected_count",
      names: ["prospects", "working"],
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

// Every private value below contains "canary", so one search shows whether a refusal repeats any of them.
const ENTRY = {
  actorType: "human",
  actorId: "canary-operator",
  channel: "operator_cli",
  interactiveConfirmation: true,
};
const HOST = "db.canaryref.supabase.co";
const POOLER = "canary-1.pooler.supabase.com";
const TARGET = {
  environment: "staging" as const,
  projectRef: "canaryref",
  databaseHost: HOST,
  databaseName: "template1",
};
const OTHER_TARGET = { ...TARGET, projectRef: "canaryother" };
const DATABASE_URL = `postgresql://postgres:canary-password@${HOST}:5432/template1`;
const OTHER_URL = "postgresql://postgres:canary-password@canary-other/db";
const OPERATOR_ENV = {
  DATABASE_URL,
  PGHOST: HOST,
  SUPABASE_URL: "https://canaryref.supabase.co",
  SUPABASE_PROJECT_REF: "canaryref",
  SMTP_PASSWORD: "canary-smtp",
};
const OTHER_REVISION = "b".repeat(40);
const SHA256 = "c".repeat(64);
const HOUR_MS = 3_600_000;

const CLEANED_AT = "2026-01-06T12:00:00Z";
const BACKED_UP_AT = "2026-01-06T13:00:00Z";
const RESTORED_AT = "2026-01-06T14:00:00Z";
const NOW = new Date("2026-01-06T15:00:00Z");
const FUTURE = "2026-01-06T16:00:00Z";

const CLEARED_RUN = {
  runId: "canary-run",
  status: "cleared",
  digest: SHA256,
  correlationId: "00000000-0000-4000-8000-000000000001",
  remaining: 0,
};
const CLEANUP = {
  version: 1,
  revision: REVISION,
  target: TARGET,
  verifiedAt: CLEANED_AT,
  runs: [
    CLEARED_RUN,
    { ...CLEARED_RUN, runId: "canary-run-2", status: "already_clear" },
  ],
};
const RESTORE_TEST = {
  status: "verified",
  restoredAt: RESTORED_AT,
  destination: { projectRef: "canaryrestore", databaseName: "postgres" },
};
const BACKUP = {
  version: 1,
  backupId: "canary-backup",
  provider: "canary-provider",
  target: TARGET,
  revision: REVISION,
  createdAt: BACKED_UP_AT,
  digest: SHA256,
  restoreTest: RESTORE_TEST,
};

const BEFORE_DEPLOY = "2026-01-06T09:00:00Z";
const DEPLOYED = "2026-01-06T10:00:00Z";
const ACCEPTED = "2026-01-06T11:00:00Z";

const recordEvidence = (kind: EvidenceKind, recordedAt: string): Evidence => ({
  kind,
  result: "PASS",
  revision: REVISION,
  recordedBy: kind === "grok" ? "canary-grok" : "canary-qa",
  recordedAt,
  reference: "canary-reference",
});

const acceptOutcome = (id: OutcomeId, index: number): Outcome => ({
  id,
  disposition: "active",
  tickets: [
    {
      id: index + 1,
      kind: "issue",
      parent: null,
      superseded: false,
      attempts: [
        {
          number: 1,
          head: REVISION,
          base: OTHER_REVISION,
          builder: "canary-builder",
          reviewer: "canary-reviewer",
          verdict: "APPROVE",
          queuedAt: "2026-01-05T09:00:00Z",
          startedAt: "2026-01-05T09:10:00Z",
          finishedAt: "2026-01-05T09:40:00Z",
          spendUsd: null,
        },
      ],
    },
  ],
  evidence: [
    recordEvidence("qa", BEFORE_DEPLOY),
    recordEvidence("negative-control", BEFORE_DEPLOY),
    recordEvidence("readback", ACCEPTED),
    recordEvidence("grok", ACCEPTED),
    ...(id === "P2"
      ? [
          recordEvidence("reconciliation", BEFORE_DEPLOY),
          recordEvidence("cleanup", BEFORE_DEPLOY),
        ]
      : []),
  ],
  interventions: [],
  outsideWork: [],
});

const COMPLETE: Ledger = {
  name: "canary-ledger",
  release: {
    revision: REVISION,
    deployment: { revision: REVISION, deployedAt: DEPLOYED },
  },
  setupWork: [],
  outcomes: RELEASE_IDS.map(acceptOutcome),
};

const changeOutcome = (
  id: OutcomeId,
  change: (outcome: Outcome) => Partial<Outcome>,
): Ledger => ({
  ...COMPLETE,
  outcomes: COMPLETE.outcomes.map((outcome) =>
    outcome.id === id ? { ...outcome, ...change(outcome) } : outcome,
  ),
});

const changeEvidence = (kind: EvidenceKind, changes: Partial<Evidence>) =>
  changeOutcome("P3", ({ evidence }) => ({
    evidence: evidence.map((entry) =>
      entry.kind === kind ? { ...entry, ...changes } : entry,
    ),
  }));

const ACCEPTANCE = path.join(import.meta.dirname, "../acceptance");
const INCOMPLETE_LEDGERS: [string, Ledger][] = [
  [
    "has no deployment",
    { ...COMPLETE, release: { revision: REVISION, deployment: null } },
  ],
  [
    "was deployed at another revision",
    {
      ...COMPLETE,
      release: {
        revision: REVISION,
        deployment: { revision: OTHER_REVISION, deployedAt: DEPLOYED },
      },
    },
  ],
  ["lacks P7", { ...COMPLETE, outcomes: COMPLETE.outcomes.slice(0, -1) }],
  [
    "has a builder who reviewed their own work",
    changeOutcome("P1", ({ tickets: [ticket] }) => ({
      tickets: [
        {
          ...ticket,
          attempts: [{ ...ticket.attempts[0], reviewer: "canary-builder" }],
        },
      ],
    })),
  ],
  [
    "has QA recorded by the builder",
    changeEvidence("qa", { recordedBy: "canary-builder" }),
  ],
  [
    "has Grok evidence recorded by the reviewer",
    changeEvidence("grok", { recordedBy: "canary-reviewer" }),
  ],
  [
    "has Grok evidence from before the deployment",
    changeEvidence("grok", { recordedAt: BEFORE_DEPLOY }),
  ],
  ["has a failed check", changeEvidence("readback", { result: "FAIL" })],
  [
    "lacks the P2 cleanup evidence",
    changeOutcome("P2", ({ evidence }) => ({
      evidence: evidence.filter(({ kind }) => kind !== "cleanup"),
    })),
  ],
  [
    "is the committed pilot ledger",
    JSON.parse(readFileSync(path.join(ACCEPTANCE, "pilotLedger.json"), "utf8")),
  ],
];
const INVALID_LEDGER: Ledger = {
  ...COMPLETE,
  outcomes: [...COMPLETE.outcomes, COMPLETE.outcomes[0]],
};

const checkEntry = (
  changes: Record<string, unknown>,
  env: Record<string, string> = OPERATOR_ENV,
) => assertOperatorEntry({ ...ENTRY, ...changes }, env);

const checkTarget = (
  changes: Partial<Parameters<typeof assertUnambiguousTarget>[0]> = {},
) =>
  assertUnambiguousTarget({
    declared: TARGET,
    expected: TARGET,
    connection: database,
    env: OPERATOR_ENV,
    ...changes,
  });

const checkEnv = (env: Record<string, string>) =>
  checkTarget({ env: { ...OPERATOR_ENV, ...env } });

const checkRelease = (ledger: unknown, revision = REVISION) =>
  assertReleaseEvidence({ ledger, revision });

const checkCleanup = (evidence: unknown, maxAgeMs?: number) =>
  assertCleanupEvidence({
    evidence,
    revision: REVISION,
    target: TARGET,
    now: NOW,
    maxAgeMs,
  });

const checkBackup = (
  backup: unknown,
  changes: Partial<Parameters<typeof assertRestorableBackup>[0]> = {},
) =>
  assertRestorableBackup({
    backup,
    target: TARGET,
    revision: REVISION,
    cleanupVerifiedAt: CLEANED_AT,
    now: NOW,
    ...changes,
  });

const checkRestore = (changes: Record<string, unknown>) =>
  checkBackup({ ...BACKUP, restoreTest: { ...RESTORE_TEST, ...changes } });

const passEveryGate = async () => {
  checkEntry({});
  await checkTarget();
  checkRelease(COMPLETE);
  const { verifiedAt } = checkCleanup(CLEANUP);
  return checkBackup(BACKUP, { cleanupVerifiedAt: verifiedAt });
};

type Case = [title: string, run: () => unknown, ...names: string[]];

const listRefusals = (code: string, cases: Case[]) =>
  cases.map(([title, run, ...names]) => ({ title, run, code, names }));

const changeBackup = (changes: Record<string, unknown>) =>
  checkBackup({ ...BACKUP, ...changes });
const changeCleanup = (changes: Record<string, unknown>) =>
  checkCleanup({ ...CLEANUP, ...changes });
const expectTarget = (
  changes: Partial<typeof TARGET>,
  env: Record<string, string> = {},
) => {
  const target = { ...TARGET, ...changes };
  return checkTarget({ declared: target, expected: target, env });
};
const withOpenTransaction = async () => {
  await database.query("begin");
  try {
    return await checkTarget();
  } finally {
    await database.query("rollback");
  }
};

const { restoreTest: _, ...UNTESTED_BACKUP } = BACKUP;
const listMissing = (...given: string[]) =>
  Object.keys(UNTESTED_BACKUP)
    .filter((field) => !given.includes(field))
    .map((field) => `backup.${field}`);

const MARKERS = [
  ["CI", "true"],
  ["CI", "false"],
  ["GITHUB_ACTIONS", "true"],
  ["CLAUDECODE", "1"],
  ["ORCH_JOB_ID", "canary-job"],
  ["CODEX_SANDBOX", "canary-sandbox"],
];

const GATE_REFUSALS = [
  ...listRefusals("non_operator_entry", [
    ["an agent", () => checkEntry({ actorType: "agent" }), "entry.actorType"],
    [
      "a service account",
      () => checkEntry({ actorType: "service_account" }),
      "entry.actorType",
    ],
    [
      "a bad actor ID",
      () => checkEntry({ actorId: "a canary" }),
      "entry.actorId",
    ],
    [
      "another channel",
      () => checkEntry({ channel: "canary" }),
      "entry.channel",
    ],
    [
      "an unconfirmed entry",
      () => checkEntry({ interactiveConfirmation: undefined }),
      "entry.interactiveConfirmation",
    ],
    [
      "an entry with an unknown key",
      () => checkEntry({ extra: "canary" }),
      "entry",
    ],
    ...MARKERS.map(([name, value]): Case => [
      `an entry with ${name}=${value}`,
      () => checkEntry({}, { [name]: value }),
      name,
    ]),
  ]),
  ...listRefusals("target_missing", [
    ["no target", () => checkTarget({ declared: undefined }), "declared"],
    [
      "a target with an unknown key",
      () => checkTarget({ declared: { ...TARGET, extra: "canary" } }),
      "declared",
    ],
    ["no expected target", () => checkTarget({ expected: null }), "expected"],
  ]),
  ...listRefusals("target_mismatch", [
    [
      "a target in another project and environment",
      () =>
        checkTarget({
          expected: { ...OTHER_TARGET, environment: "production" },
        }),
      "environment",
      "projectRef",
    ],
    [
      "a connection to another database",
      () => expectTarget({ databaseName: "template1-canary" }),
      "databaseName",
    ],
    [
      "a database URL of another host",
      () => expectTarget({}, { DATABASE_URL: OTHER_URL }),
      "DATABASE_URL",
    ],
    [
      "a Postgres URL of another host in any variable",
      () => expectTarget({}, { LEGACY: OTHER_URL }),
      "LEGACY",
    ],
    [
      "another project",
      () => expectTarget({}, { SUPABASE_PROJECT_REF: "canaryother" }),
      "SUPABASE_PROJECT_REF",
    ],
    [
      "the API of another project",
      () =>
        expectTarget({}, { SUPABASE_URL: "https://canaryother.supabase.co" }),
      "SUPABASE_URL",
    ],
    [
      "a pooler URL of another project",
      () =>
        expectTarget(
          { databaseHost: POOLER },
          { DATABASE_URL: `postgres://postgres.canaryother:pw@${POOLER}/db` },
        ),
      "DATABASE_URL",
    ],
    [
      "a pooler user of another project",
      () =>
        expectTarget(
          { databaseHost: POOLER },
          { PGUSER: "postgres.canaryother" },
        ),
      "PGUSER",
    ],
    [
      "a direct URL whose user names another project",
      () =>
        expectTarget(
          {},
          { DATABASE_URL: `postgres://u.canaryother@${HOST}/template1` },
        ),
      "DATABASE_URL",
    ],
    [
      "a project under another variable prefix",
      () => expectTarget({}, { VITE_SUPABASE_PROJECT_ID: "canaryother" }),
      "VITE_SUPABASE_PROJECT_ID",
    ],
    [
      "a URL of another database",
      () =>
        expectTarget({}, { DATABASE_URL: `postgres://u@${HOST}/canary-other` }),
      "DATABASE_URL",
    ],
    ...["PGDATABASE", "POSTGRES_DB", "DB_NAME"].map((name): Case => [
      `another database in ${name}`,
      () => expectTarget({}, { [name]: "canary-other" }),
      name,
    ]),
    ...[
      "db.canaryother.supabase.co",
      "DB.CANARYOTHER.SUPABASE.CO.",
      "canaryother.supabase.co",
      "db.canaryother-rr-us-east-1-abcde.supabase.co",
    ].map((databaseHost): Case => [
      `the declared host ${databaseHost} of another project`,
      () => expectTarget({ databaseHost }),
      "databaseHost",
      "projectRef",
    ]),
  ]),
  ...listRefusals("target_ambiguous", [
    [
      "URLs of two hosts",
      () => checkEnv({ SUPABASE_DB_URL: OTHER_URL }),
      "DATABASE_URL",
      "PGHOST",
      "SUPABASE_DB_URL",
    ],
    ["a host list", () => checkEnv({ PGHOST: `${HOST},canary` }), "PGHOST"],
    [
      "a connection string",
      () => checkEnv({ DATABASE_URL: "host=canary dbname=db" }),
      "DATABASE_URL",
    ],
    ["a service", () => checkEnv({ PGSERVICE: "canary" }), "PGSERVICE"],
    [
      "a service file",
      () => checkEnv({ PGSERVICEFILE: "/canary" }),
      "PGSERVICEFILE",
    ],
    [
      "a URL that parsers read differently",
      () => checkEnv({ DATABASE_URL: `postgres://u@canary@${HOST}/db` }),
      "DATABASE_URL",
    ],
    [
      "a URL that redirects its host",
      () => checkEnv({ DATABASE_URL: `${DATABASE_URL}?hostaddr=192.0.2.1` }),
      "DATABASE_URL",
    ],
    [
      "a server address next to a host name",
      () => checkEnv({ PGHOSTADDR: "192.0.2.1" }),
      "DATABASE_URL",
      "PGHOST",
      "PGHOSTADDR",
    ],
    [
      "two projects",
      () => checkEnv({ SUPABASE_PROJECT_ID: "canaryother" }),
      "SUPABASE_URL",
      "SUPABASE_PROJECT_REF",
      "SUPABASE_PROJECT_ID",
    ],
    [
      "two databases",
      () =>
        checkEnv({
          PGDATABASE: "canary-other",
          SUPABASE_DB_URL: `postgres://${HOST}/canary-other`,
        }),
      "DATABASE_URL",
      "PGDATABASE",
      "SUPABASE_DB_URL",
    ],
    [
      "a pooler URL and a user of two projects",
      () =>
        expectTarget(
          { databaseHost: POOLER },
          {
            PGUSER: "postgres.canaryother",
            DATABASE_URL: `postgresql://postgres.canaryref@${POOLER}/template1`,
          },
        ),
      "PGUSER",
      "DATABASE_URL",
    ],
    [
      "connection options that name a pooler project",
      () => checkEnv({ PGOPTIONS: "reference=canaryother" }),
      "PGOPTIONS",
    ],
    [
      "a connection string that only names a database",
      () => checkEnv({ LEGACY: "dbname=canary-other" }),
      "LEGACY",
    ],
    ...[
      `${HOST},canary-other`,
      "db.canaryother.supabase.co:5432",
      OTHER_URL,
    ].map((databaseHost): Case => [
      `the declared host ${databaseHost}`,
      () => expectTarget({ databaseHost }),
      "databaseHost",
    ]),
    [
      "a pooler without its project",
      () =>
        checkEnv({ PGHOST: POOLER, DATABASE_URL: `postgres://u@${POOLER}/db` }),
      "DATABASE_URL",
      "PGHOST",
    ],
  ]),
  ...listRefusals("open_transaction", [
    ["a connection with an open transaction", withOpenTransaction],
  ]),
  ...listRefusals("release_evidence_invalid", [
    ["no ledger", () => checkRelease(undefined), "ledger"],
    [
      "a ledger that lists an outcome twice",
      () => checkRelease(INVALID_LEDGER),
      "ledger.outcomes",
    ],
  ]),
  ...listRefusals("release_revision_mismatch", [
    [
      "a complete ledger of another revision",
      () => checkRelease(COMPLETE, OTHER_REVISION),
      "ledger.release.revision",
    ],
  ]),
  ...listRefusals(
    "release_evidence_incomplete",
    INCOMPLETE_LEDGERS.map(([title, ledger]): Case => [
      `a ledger that ${title}`,
      () => checkRelease(ledger, ledger.release.revision),
    ]),
  ),
  ...listRefusals("cleanup_evidence_missing", [
    ["no cleanup evidence", () => checkCleanup(undefined)],
  ]),
  ...listRefusals("cleanup_evidence_invalid", [
    ["a bare string as cleanup", () => checkCleanup("canary"), "evidence"],
    [
      "a cleanup without runs",
      () => changeCleanup({ runs: [] }),
      "evidence.runs",
    ],
    [
      "a partial cleanup",
      () => changeCleanup({ runs: [{ ...CLEARED_RUN, status: "partial" }] }),
      "evidence.runs.0.status",
    ],
    [
      "a cleanup that lists a run twice",
      () => changeCleanup({ runs: [CLEARED_RUN, CLEARED_RUN] }),
      "evidence.runs",
    ],
    ...[
      "*",
      "ab",
      "Canary-run",
      "canary_run",
      "canary--run",
      "canary-run-",
      `canary-${"r".repeat(34)}`,
    ].map((runId): Case => [
      `a cleanup of the impossible run ${runId}`,
      () => changeCleanup({ runs: [{ ...CLEARED_RUN, runId }] }),
      "evidence.runs.0.runId",
    ]),
    [
      "a cleanup time in microseconds",
      () => changeCleanup({ verifiedAt: "2026-01-06T12:00:00.000999Z" }),
      "evidence.verifiedAt",
    ],
    [
      "a backup compared with a cleanup time in microseconds",
      () =>
        checkBackup(
          { ...BACKUP, createdAt: "2026-01-06T12:00:00.000Z" },
          { cleanupVerifiedAt: "2026-01-06T12:00:00.000999Z" },
        ),
      "cleanupVerifiedAt",
    ],
    [
      "a cleanup of another revision",
      () => changeCleanup({ revision: OTHER_REVISION }),
      "evidence.revision",
    ],
    [
      "a cleanup of another target",
      () => changeCleanup({ target: OTHER_TARGET }),
      "evidence.target.projectRef",
    ],
    [
      "a cleanup from the future",
      () => changeCleanup({ verifiedAt: FUTURE }),
      "evidence.verifiedAt",
    ],
  ]),
  ...listRefusals("cleanup_incomplete", [
    [
      "a cleanup that left a record",
      () => changeCleanup({ runs: [{ ...CLEARED_RUN, remaining: 1 }] }),
      "evidence.runs.0.remaining",
    ],
  ]),
  ...listRefusals("cleanup_evidence_stale", [
    [
      "a cleanup older than the limit",
      () => checkCleanup(CLEANUP, 2 * HOUR_MS),
      "evidence.verifiedAt",
    ],
    [
      "a cleanup older than a day under a looser limit",
      () =>
        checkCleanup(
          { ...CLEANUP, verifiedAt: "2026-01-05T14:00:00Z" },
          48 * HOUR_MS,
        ),
      "evidence.verifiedAt",
    ],
    [
      "a cleanup under a limit that is not a number",
      () => checkCleanup(CLEANUP, NaN),
      "evidence.verifiedAt",
    ],
  ]),
  ...listRefusals("backup_missing", [
    ["no backup", () => checkBackup(undefined)],
  ]),
  ...listRefusals("backup_invalid", [
    ["a bare backup digest", () => checkBackup(SHA256), "backup"],
    [
      "a backup with only a digest",
      () => checkBackup({ digest: SHA256 }),
      ...listMissing("digest"),
    ],
    [
      "a backup with only an ID and a digest",
      () => checkBackup({ backupId: "canary-backup", digest: SHA256 }),
      ...listMissing("backupId", "digest"),
    ],
    [
      "a backup with an unknown key",
      () => changeBackup({ extra: "canary" }),
      "backup",
    ],
    [
      "a restore that precedes its backup by microseconds",
      () =>
        changeBackup({
          createdAt: "2026-01-06T13:00:00.000999Z",
          restoreTest: {
            ...RESTORE_TEST,
            restoredAt: "2026-01-06T13:00:00.000001Z",
          },
        }),
      "backup.createdAt",
    ],
  ]),
  ...listRefusals("backup_target_mismatch", [
    [
      "a backup of another target",
      () => changeBackup({ target: OTHER_TARGET }),
      "backup.target.projectRef",
    ],
    [
      "a backup of another revision",
      () => changeBackup({ revision: OTHER_REVISION }),
      "backup.revision",
    ],
  ]),
  ...listRefusals("backup_unverified_restore", [
    [
      "a backup that was never restored",
      () => checkBackup(UNTESTED_BACKUP),
      "backup.restoreTest",
    ],
    [
      "a failed restore test",
      () => checkRestore({ status: "failed" }),
      "backup.restoreTest.status",
    ],
    [
      "a restore time in microseconds",
      () => checkRestore({ restoredAt: "2026-01-06T14:00:00.000001Z" }),
      "backup.restoreTest.restoredAt",
    ],
    [
      "a restore test one millisecond before the backup",
      () =>
        changeBackup({
          createdAt: "2026-01-06T13:00:00.002Z",
          restoreTest: {
            ...RESTORE_TEST,
            restoredAt: "2026-01-06T13:00:00.001Z",
          },
        }),
      "backup.restoreTest.restoredAt",
    ],
    [
      "a restore test from before the backup",
      () => checkRestore({ restoredAt: CLEANED_AT }),
      "backup.restoreTest.restoredAt",
    ],
    [
      "a restore test from the future",
      () => checkRestore({ restoredAt: FUTURE }),
      "backup.restoreTest.restoredAt",
    ],
    [
      "a restore into the target itself",
      () =>
        checkRestore({
          destination: { projectRef: "canaryref", databaseName: "copy" },
        }),
      "backup.restoreTest.destination.projectRef",
    ],
  ]),
  ...listRefusals("backup_before_cleanup", [
    [
      "a backup from before the cleanup",
      () => changeBackup({ createdAt: "2026-01-06T11:59:59Z" }),
      "backup.createdAt",
    ],
  ]),
  ...listRefusals("backup_stale", [
    [
      "a backup older than the limit",
      () => checkBackup(BACKUP, { maxAgeMs: HOUR_MS }),
      "backup.createdAt",
    ],
    [
      "a backup from the future",
      () => changeBackup({ createdAt: FUTURE }),
      "backup.createdAt",
    ],
  ]),
];

describe("operator gates", () => {
  it("accept complete evidence and return the backup that the owner approves", async () => {
    const accepted = await passEveryGate();

    expect(accepted).toEqual({
      backupId: "canary-backup",
      backupDigest: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
  });

  it.each(GATE_REFUSALS)("refuse $title", async ({ run, code, names }) => {
    const error: unknown = await Promise.resolve()
      .then(run)
      .catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(OperatorGateError);
    const { message, stack, ...fields } = error as OperatorGateError;
    expect(fields).toEqual({ name: "OperatorGateError", code, names });
    expect(`${message} ${stack}`).not.toMatch(/canary/i);
  });

  it("read the process environment by default", async () => {
    vi.stubEnv("CI", "true");
    vi.stubEnv("PGSERVICE", "canary-service");

    const entry = await catchRefusal(() => assertOperatorEntry(ENTRY));
    const target = await catchRefusal(() => checkTarget({ env: undefined }));

    expect(entry).toEqual({
      code: "non_operator_entry",
      names: expect.arrayContaining(["CI"]),
    });
    expect(target).toEqual({
      code: "target_ambiguous",
      names: expect.arrayContaining(["PGSERVICE"]),
    });
  });

  it.each([
    ["no database variable", TARGET, {}],
    [
      "a pooler URL that names the project",
      { ...TARGET, databaseHost: POOLER },
      {
        DATABASE_URL: `postgres://postgres.canaryref:pw@${POOLER}:6543/template1`,
        PGUSER: "postgres.canaryref",
        PGDATABASE: "template1",
      },
    ],
    [
      "a pooler user without a project next to a URL with one",
      { ...TARGET, databaseHost: POOLER },
      {
        DATABASE_URL: `postgres://postgres.canaryref@${POOLER}/template1`,
        PGUSER: "postgres",
      },
    ],
    [
      "a local API and database",
      { ...TARGET, databaseHost: "127.0.0.1" },
      { SUPABASE_URL: "http://127.0.0.1:54321/rest/v1", PGHOST: "127.0.0.1" },
    ],
    [
      "a dotted role on a host outside Supabase",
      { ...TARGET, databaseHost: "127.0.0.1" },
      {
        PGUSER: "canary.role",
        DATABASE_URL: "postgres://canary.role@127.0.0.1/template1",
      },
    ],
  ])("accept an environment with %s", async (_, target, env) => {
    const accepted = await checkTarget({
      declared: target,
      expected: target,
      env,
    });

    expect(accepted).toEqual(target);
  });

  it.each([
    ["backupId", { backupId: "canary-backup-2" }],
    ["provider", { provider: "canary-provider-2" }],
    ["createdAt", { createdAt: "2026-01-06T13:00:01Z" }],
    ["digest", { digest: "d".repeat(64) }],
    [
      "restoreTest",
      { restoreTest: { ...RESTORE_TEST, restoredAt: "2026-01-06T14:00:01Z" } },
    ],
  ])("give another backup digest after a change of %s", (_, changes) => {
    const { backupDigest } = checkBackup({ ...BACKUP, ...changes });

    expect(backupDigest).not.toBe(checkBackup(BACKUP).backupDigest);
  });

  it.each(["abc", "0-run", `canary-${"r".repeat(33)}`])(
    "accept a cleanup of the run %s",
    (runId) => {
      const runs = [{ ...CLEARED_RUN, runId }];

      expect(changeCleanup({ runs })).toEqual({ verifiedAt: CLEANED_AT });
    },
  );

  it("accept a backup and its restore one millisecond apart", () => {
    const accepted = changeBackup({
      createdAt: "2026-01-06T13:00:00.001Z",
      restoreTest: { ...RESTORE_TEST, restoredAt: "2026-01-06T13:00:00.002Z" },
    });

    expect(accepted.backupId).toBe("canary-backup");
  });

  it("keep only the SQLSTATE of a driver error", async () => {
    const connection = {
      query: async () => {
        throw Object.assign(new Error("canary"), {
          code: "28P01",
          detail: "canary",
        });
      },
    };

    const error: unknown = await checkTarget({ connection }).catch(
      (thrown: unknown) => thrown,
    );

    expect(error).toEqual(new OperatorGateError("28P01"));
    expect(inspect(error)).not.toMatch(/canary/);
  });
});

describe("assertReleaseEvidence", () => {
  const SCORECARD = path.join(ACCEPTANCE, "scorecard.ts");

  it.each<[string, Ledger, number, string | undefined]>([
    ["is complete", COMPLETE, 0, undefined],
    ["lists an outcome twice", INVALID_LEDGER, 2, "release_evidence_invalid"],
    ...INCOMPLETE_LEDGERS.map(
      ([title, ledger]): [string, Ledger, number, string] => [
        title,
        ledger,
        3,
        "release_evidence_incomplete",
      ],
    ),
  ])(
    "decides as the scorecard CLI for a ledger that %s",
    async (_, ledger, status, code) => {
      const file = path.join(root, "ledger.json");
      writeFileSync(file, JSON.stringify(ledger));
      const cli = spawnSync(process.execPath, [SCORECARD, "release", file]);

      const check = () => checkRelease(ledger, ledger.release.revision);

      expect(cli.status).toBe(status);
      if (code === undefined) expect(check).not.toThrow();
      else expect(check).toThrow(expect.objectContaining({ code }));
      expect(readdirSync(scratchDir)).toEqual([]);
    },
  );

  it.each(["/bin/true", "/bin/false", "/absent"])(
    "refuses when %s runs instead of the scorecard",
    async (command) => {
      const node = process.execPath;
      onTestFinished(() => {
        process.execPath = node;
      });
      process.execPath = command;

      const refusal = await catchRefusal(() => checkRelease(COMPLETE));

      expect(refusal).toEqual({ code: "release_check_failed", names: [] });
      expect(readdirSync(scratchDir)).toEqual([]);
    },
  );

  const findScratchLedger = () => {
    const [directory] = readdirSync(scratchDir);
    return path.join(scratchDir, directory, "ledger.json");
  };

  it.each<[string, () => void]>([
    [
      "create its scratch directory",
      () => vi.stubEnv("TMPDIR", path.join(scratchDir, "missing-canary")),
    ],
    [
      "write the ledger",
      () =>
        vi.mocked(writeFileSync).mockImplementationOnce(() => {
          throw new Error("ENOSPC: canary");
        }),
    ],
    [
      "remove its scratch directory",
      () =>
        vi.mocked(rmSync).mockImplementationOnce(() => {
          throw new Error(`EACCES: ${findScratchLedger()} canary`);
        }),
    ],
  ])("refuses without a path when it cannot %s", (_, breakScratch) => {
    breakScratch();

    let error: unknown;
    try {
      checkRelease(COMPLETE);
    } catch (thrown) {
      error = thrown;
    }

    expect(error).toEqual(new OperatorGateError("release_check_failed"));
    expect(inspect(error)).not.toMatch(/canary/);
  });

  it("keeps the operator's environment out of the scorecard", () => {
    vi.stubEnv("NODE_OPTIONS", "--require=/absent.cjs");

    expect(() => checkRelease(COMPLETE)).not.toThrow();
  });
});

describe("database writes", () => {
  it("leaves every table and sequence as it was after every gate", async () => {
    const before = await readDatabase();

    await passEveryGate();
    for (const { run } of GATE_REFUSALS) await catchRefusal(run);

    expect(before.contents).toMatchObject({ "public.contacts": { count: 1 } });
    expect(await readDatabase()).toEqual(before);
  });

  it("reads only the database name for the target gate", async () => {
    const statements: string[] = [];
    await checkTarget({
      connection: {
        query: async (sql, params) => {
          statements.push(sql);
          return database.query<Record<string, unknown>>(sql, params);
        },
      },
    });

    expect(statements).toEqual([
      "savepoint preview_import",
      "begin transaction read only",
      "set local row_security = off",
      "select current_database() as name",
      "rollback",
    ]);
  });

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
    expect(statements).toEqual([
      "savepoint preview_import",
      ...read,
      read[0],
      "set local row_security =",
      ...read.slice(1),
    ]);
  });
});

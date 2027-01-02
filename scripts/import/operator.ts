import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Papa from "papaparse";
import { z } from "zod";
import { ledgerSchema } from "../acceptance/ledger.ts";
import { digestExports } from "./apply.ts";
import type {
  OperatorTarget,
  OwnerApprovalBinding,
} from "./operatorApproval.ts";
import { parseExports } from "./parse.ts";
import {
  type Connection,
  digestDecisions,
  type ExpectedCounts,
  hasOpenTransaction,
  KNOWN_RECORDS,
  previewImport,
  type RecordScope,
} from "./preview.ts";
import {
  convertProviderExports,
  PROVIDER_EXPORT_MAPPING,
} from "./providerExports.ts";
import { collapseSpaces } from "./providerExportText.ts";
import { type KnownRecords, resolveImport } from "./resolve.ts";

type Converted = ReturnType<typeof convertProviderExports>;
type Resolved = ReturnType<typeof resolveImport>;
type LivePreview = Awaited<ReturnType<typeof previewImport>>;
type CohortName = keyof ExpectedCounts;
type DifferenceReason = LivePreview["differences"][number]["reasons"][number];
type ExportPaths = Parameters<typeof digestExports>[0];
type Position = Pick<Converted["reconciliation"][number], "file" | "row">;

/** What the import does with a flagged item. A resolution counts only if it names the same outcome. */
type DecisionOutcome = "leave_out" | "accept_as_mapped";
type Decision = { key: string; outcome: DecisionOutcome };

/** Why a cohort differs from its expected count. It must cover every reason of the difference. */
type Explanations = Partial<
  Record<CohortName, { reasons: readonly DifferenceReason[]; note: string }>
>;

/** Maps the `key` of a decision in the preview to the outcome the operator agreed to. */
type Resolutions = Readonly<Record<string, DecisionOutcome>>;

type PreviewErrorCode =
  | "invalid_expected_count"
  | "invalid_revision"
  | "preview_drift"
  | "preview_tampered"
  | "unexplained_discrepancies"
  | "unresolved_decisions";

/** `names` holds cohort names or decision keys, which can include a source ID. */
export class OperatorPreviewError extends Error {
  readonly code: PreviewErrorCode;
  readonly names: readonly string[];

  constructor(code: PreviewErrorCode, names: readonly string[] = []) {
    const list = names.length > 0 ? ` (${names.join(", ")})` : "";
    super(`The operator preview was refused: ${code}${list}`);
    this.name = "OperatorPreviewError";
    this.code = code;
    this.names = names;
  }
}

const COHORTS = [
  "prospects",
  "working",
  "suppressed",
  "missingNpi",
] as const satisfies readonly CohortName[];

const isCount = (value: number) => Number.isSafeInteger(value) && value >= 0;

const sortKeys = (_: string, value: unknown) =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(
        Object.entries(value).toSorted(([a], [b]) => (a < b ? -1 : 1)),
      )
    : value;

const digestJson = (domain: string, value: unknown) =>
  createHash("sha256")
    .update(`${domain}\n`)
    .update(JSON.stringify(value, sortKeys))
    .digest("hex");

const resolveLive = async (
  paths: ExportPaths,
  connection: Connection,
  { source, fixtureRunId }: RecordScope,
) => {
  const staged = parseExports(paths);
  await connection.query("begin transaction read only");
  try {
    // Without this, a role that RLS restricts would match the exports only with the records it can see.
    await connection.query("set local row_security = off");
    const { rows } = await connection.query(KNOWN_RECORDS, [
      source,
      fixtureRunId,
    ]);
    return resolveImport(staged, rows[0].known as KnownRecords);
  } finally {
    await connection.query("rollback");
  }
};

const countProposed = ({ accepted, accounts, rcmLinks, working }: Resolved) => {
  const split = (ids: readonly (number | null)[]) => ({
    create: ids.filter((id) => id === null).length,
    match: ids.filter((id) => id !== null).length,
  });
  return {
    contacts: split(accepted.map(({ contactId }) => contactId)),
    companies: split(accounts.map(({ companyId }) => companyId)),
    links: {
      practiceMemberships: accepted.filter(({ practice }) => practice !== null)
        .length,
      rcmPracticeLinks: rcmLinks.length,
      workingPriorities: working.filter(
        ({ workingPriority }) => workingPriority !== null,
      ).length,
    },
  };
};

const listExclusions = ({ exceptions }: Converted) =>
  Object.fromEntries(
    Object.entries(exceptions).map(([file, counts]) => [
      file,
      Object.fromEntries(
        Object.entries(counts).filter(([code]) =>
          code.startsWith("excluded_value:"),
        ),
      ),
    ]),
  );

const countHeldByCode = ({ held }: Converted) =>
  Object.fromEntries(
    [
      ...Map.groupBy(
        held.flatMap(({ codes }) => codes),
        (code) => code,
      ),
    ].map(([code, { length }]) => [code, length]),
  );

const toPosition = ({ file, row }: Position) => `${file}:${row}`;

/** The conversion reports flagged rows by position only, so this reads their prospect IDs again. */
const createIdReader = (inputDir: string, { digests }: Converted) => {
  const readIds = (file: Position["file"]) => {
    const { filename } = PROVIDER_EXPORT_MAPPING.files[file];
    const bytes = readFileSync(path.join(inputDir, filename));
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (digest !== digests.inputs[file]) {
      throw new OperatorPreviewError("preview_drift");
    }
    const text = new TextDecoder().decode(bytes).replace(/\r\n?/g, "\n");
    const { data } = Papa.parse<string[]>(text, {
      delimiter: ",",
      newline: "\n",
    });
    const column = data[0].map(collapseSpaces).indexOf("prospect_id");
    return data.map((cells) => collapseSpaces(cells[column] ?? ""));
  };
  const files = Object.keys(
    PROVIDER_EXPORT_MAPPING.files,
  ) as Position["file"][];
  const ids = new Map(files.map((file) => [file, readIds(file)]));
  return ({ file, row }: Position) => ids.get(file)?.[row - 1] ?? "";
};

/**
 * The positions of the export rows that the import takes. The conversion decides in an empty CRM, so its
 * `accepted` and `rejected` only show that a row was written. Of the copies of a row, the import takes one.
 */
const findImportedRows = (
  { reconciliation }: Converted,
  { accepted, working }: Resolved,
  readId: (item: Position) => string,
): ReadonlySet<string> => {
  const prospectIds = new Set(accepted.map(({ sourceId }) => sourceId));
  const workingIds = new Set(working.map(({ sourceId }) => sourceId));
  const written = reconciliation.filter(
    (item) =>
      (item.outcome === "accepted" || item.outcome === "rejected") &&
      (item.file === "working" ? workingIds : prospectIds).has(readId(item)),
  );
  const copies = Map.groupBy(written, (item) =>
    item.file === "prospects" || item.file === "working"
      ? `${item.file}:${readId(item)}`
      : toPosition(item),
  );
  return new Set(
    [...copies.values()].map((rows) =>
      toPosition(rows.find(({ outcome }) => outcome === "accepted") ?? rows[0]),
    ),
  );
};

const listDecisions = (
  converted: Converted,
  resolution: Resolved,
  importedRows: ReadonlySet<string>,
): Decision[] => {
  const { held, review, reconciliation } = converted;
  const prospectIds = new Set(
    resolution.accepted.map(({ sourceId }) => sourceId),
  );
  const toOutcome = (isImported: boolean): DecisionOutcome =>
    isImported ? "accept_as_mapped" : "leave_out";
  const pending = [
    ...converted.summaryPendingReview,
    ...converted.specialtyPendingReview,
    ...converted.sourcePendingReview,
  ];
  const decisions: Decision[] = [
    ...held.flatMap((item) =>
      item.codes.map((code): Decision => ({
        key: `held:${toPosition(item)}:${code}`,
        outcome: toOutcome(importedRows.has(toPosition(item))),
      })),
    ),
    ...reconciliation
      .filter(({ outcome }) => outcome === "unmatched")
      .map((item): Decision => ({
        key: `unmatched:${toPosition(item)}`,
        outcome: "leave_out",
      })),
    ...review.flatMap((item) =>
      item.codes.map((code): Decision => ({
        key: `review:${toPosition(item)}:${code}`,
        outcome: toOutcome(importedRows.has(toPosition(item))),
      })),
    ),
    ...pending.map(({ field, prospectId }): Decision => ({
      key: `pending:${field}:${prospectId}`,
      outcome: toOutcome(prospectIds.has(prospectId)),
    })),
    ...resolution.rejected.flatMap(({ sheet, row, reasons }) =>
      reasons.map((reason): Decision => ({
        key: `rejected:${sheet}:${row}:${reason}`,
        outcome: "leave_out",
      })),
    ),
  ];
  return [...new Map(decisions.map((item) => [item.key, item])).values()];
};

const listUnexplained = (
  differences: LivePreview["differences"],
  explanations: Explanations,
) =>
  differences.flatMap(({ cohort, reasons }) => {
    const explanation = explanations[cohort];
    const isExplained =
      explanation !== undefined &&
      explanation.note.trim() !== "" &&
      reasons.every((reason) => explanation.reasons.includes(reason));
    return isExplained ? [] : [cohort];
  });

const listUnresolved = (
  decisions: readonly Decision[],
  resolutions: Resolutions,
) =>
  decisions.flatMap(({ key, outcome }) =>
    resolutions[key] === outcome ? [] : [key],
  );

const mapCohorts = <T>(
  cohorts: LivePreview["cohorts"],
  toValue: (cohort: LivePreview["cohorts"][CohortName]) => T,
) =>
  Object.fromEntries(
    Object.entries(cohorts).map(([name, cohort]) => [name, toValue(cohort)]),
  ) as Record<CohortName, T>;

const buildReport = ({
  converted,
  live,
  resolution,
  importedRows,
  transformedInputDigest,
  scope,
  revision,
  explanations,
  resolutions,
}: {
  converted: Converted;
  live: LivePreview;
  resolution: Resolved;
  importedRows: ReadonlySet<string>;
  transformedInputDigest: string;
  scope: RecordScope;
  revision: string;
  explanations: Explanations;
  resolutions: Resolutions;
}) => {
  const decisions = listDecisions(converted, resolution, importedRows);
  const unexplainedDiscrepancies = listUnexplained(
    live.differences,
    explanations,
  );
  const unresolvedDecisions = listUnresolved(decisions, resolutions);
  const blockingReasons: PreviewErrorCode[] = [
    ...(unexplainedDiscrepancies.length > 0
      ? ["unexplained_discrepancies" as const]
      : []),
    ...(unresolvedDecisions.length > 0
      ? ["unresolved_decisions" as const]
      : []),
  ];

  return {
    scope: { source: scope.source, fixtureRunId: scope.fixtureRunId },
    revision,
    mappingVersion: converted.mappingVersion,
    canonicalMappingVersion: converted.canonicalVersion,
    digests: {
      sourceInputDigest: digestJson(
        "aut0-provider-exports-v1",
        converted.digests.inputs,
      ),
      transformedInputDigest,
      decisionDigest: live.decisionDigest,
      reviewDigest: digestJson("aut0-operator-review-v1", {
        explanations,
        resolutions,
      }),
    },
    cohorts: live.cohorts,
    baselineDeltas: mapCohorts(
      live.cohorts,
      ({ source, expected }) => source - expected,
    ),
    proposed: countProposed(resolution),
    exclusions: listExclusions(converted),
    quarantines: {
      exports: converted.reconciliation.filter(
        ({ outcome }) => outcome !== "accepted",
      ),
      crm: live.rejected,
      crmByReason: live.rejectedByReason,
    },
    suppression: {
      source: live.cohorts.suppressed.source,
      accepted: live.cohorts.suppressed.accepted,
      rejected: live.cohorts.suppressed.rejected,
      heldByCode: countHeldByCode(converted),
    },
    differences: live.differences,
    decisions,
    unexplainedDiscrepancies,
    unresolvedDecisions,
    blockingReasons,
    readyForApply: blockingReasons.length === 0,
  };
};

const digestReport = (report: ReturnType<typeof buildReport>) =>
  digestJson("aut0-operator-preview-v1", report);

export type OperatorPreview = ReturnType<typeof buildReport> & {
  previewDigest: string;
};

/** Every comparison with NaN is false, so it would hide a difference from the expected count. */
const assertExpectedCounts = (isValid: (cohort: CohortName) => boolean) => {
  const invalid = COHORTS.filter((cohort) => !isValid(cohort));
  if (invalid.length > 0) {
    throw new OperatorPreviewError("invalid_expected_count", invalid);
  }
};

/**
 * Converts the provider exports in `inputDir` and reports what an import would do. It writes nothing
 * to the database and keeps no converted file.
 * The report holds only source IDs, positions, mapped field names, counts, codes and digests.
 * Throws if the connection has an open transaction, row-level security would hide records from its role, or
 * an export or the decisions change while it runs.
 */
export const previewOperatorImport = async ({
  inputDir,
  connection,
  scope,
  revision,
  expected,
  explanations = {},
  resolutions = {},
}: {
  inputDir: string;
  connection: Connection;
  scope: RecordScope;
  revision: string;
  expected: ExpectedCounts;
  explanations?: Explanations;
  resolutions?: Resolutions;
}): Promise<OperatorPreview> => {
  if (!/^[0-9a-f]{40}$/.test(revision)) {
    throw new OperatorPreviewError("invalid_revision");
  }
  assertExpectedCounts((cohort) => isCount(expected[cohort]));
  const outputDir = mkdtempSync(path.join(tmpdir(), "operator-preview-"));
  try {
    const converted = convertProviderExports({ inputDir, outputDir });
    const paths = {
      master: path.join(outputDir, "master.csv"),
      working: path.join(outputDir, "working.csv"),
    };
    const live = await previewImport({ paths, expected, connection, scope });
    const resolution = await resolveLive(paths, connection, scope);
    if (digestDecisions(resolution, scope) !== live.decisionDigest) {
      throw new OperatorPreviewError("preview_drift");
    }
    const report = buildReport({
      converted,
      live,
      resolution,
      importedRows: findImportedRows(
        converted,
        resolution,
        createIdReader(inputDir, converted),
      ),
      transformedInputDigest: digestExports(paths),
      scope,
      revision,
      explanations,
      resolutions,
    });
    return { ...report, previewDigest: digestReport(report) };
  } finally {
    rmSync(outputDir, { recursive: true, force: true });
  }
};

/**
 * Throws unless the preview matches its digest, every discrepancy is explained and every decision is resolved.
 * Returns the part of the owner approval that the preview settles. It authorizes nothing by itself.
 */
export const assertPreviewReadyForApply = (
  preview: OperatorPreview,
): Omit<OwnerApprovalBinding, "target" | "backupId" | "backupDigest"> => {
  const { previewDigest, ...report } = preview;
  // JSON turns NaN into null, so the digest cannot tell them apart.
  assertExpectedCounts(
    (cohort) =>
      isCount(report.cohorts[cohort].expected) &&
      Number.isSafeInteger(report.baselineDeltas[cohort]),
  );
  if (digestReport(report) !== previewDigest) {
    throw new OperatorPreviewError("preview_tampered");
  }
  const { unexplainedDiscrepancies, unresolvedDecisions, digests } = report;
  if (unexplainedDiscrepancies.length > 0) {
    throw new OperatorPreviewError(
      "unexplained_discrepancies",
      unexplainedDiscrepancies,
    );
  }
  if (unresolvedDecisions.length > 0) {
    throw new OperatorPreviewError("unresolved_decisions", unresolvedDecisions);
  }
  return {
    scope: report.scope,
    releaseRevision: report.revision,
    sourceInputDigest: digests.sourceInputDigest,
    transformedInputDigest: digests.transformedInputDigest,
    mappingVersion: report.mappingVersion,
    canonicalMappingVersion: report.canonicalMappingVersion,
    decisionDigest: digests.decisionDigest,
    previewDigest,
  };
};

/** `code` is a code of a gate or a SQLSTATE. `names` holds field or variable names, never values. */
export class OperatorGateError extends Error {
  readonly code: string;
  readonly names: readonly string[];

  constructor(code: string, names: readonly string[] = []) {
    const list = names.length > 0 ? ` (${names.join(", ")})` : "";
    super(`The operator gate was refused: ${code}${list}`);
    this.name = "OperatorGateError";
    this.code = code;
    this.names = names;
  }
}

type Env = Readonly<Record<string, string | undefined>>;
type Release = { revision: string; target: OperatorTarget };
type Freshness = { now: Date; maxAgeMs?: number };

const DAY_MS = 86_400_000;
const RELEASE_TIMEOUT_MS = 30_000;
const SCORECARD = path.join(import.meta.dirname, "../acceptance/scorecard.ts");

const NAME = z.string().regex(/^\S{1,255}$/);
const SHA256 = z.string().regex(/^[0-9a-f]{64}$/);
const COMMIT = z.string().regex(/^[0-9a-f]{40}$/);
// `Date.parse` drops everything below a millisecond, which would hide the order of two times.
const TIME = z.iso.datetime().refine((time) => !/\.\d{4}/.test(time));
// The format that scripts/fixtures/cleanupCRM.ts accepts.
const RUN_ID = z.string().regex(/^(?=.{3,40}$)[a-z0-9]+(-[a-z0-9]+)*$/);

const TARGET = z.strictObject({
  environment: z.enum(["local_synthetic", "staging", "production"]),
  projectRef: NAME,
  databaseHost: NAME,
  databaseName: NAME,
}) satisfies z.ZodType<OperatorTarget>;

const OPERATOR_ENTRY = z.strictObject({
  actorType: z.literal("human"),
  actorId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:@-]{0,63}$/),
  channel: z.literal("operator_cli"),
  interactiveConfirmation: z.literal(true),
});

const CLEARED_RUN = z.strictObject({
  runId: RUN_ID,
  status: z.enum(["cleared", "already_clear"]),
  digest: SHA256,
  correlationId: z.uuid(),
  remaining: z.int().nonnegative(),
});

const CLEANUP_EVIDENCE = z.strictObject({
  version: z.literal(1),
  revision: COMMIT,
  target: TARGET,
  verifiedAt: TIME,
  runs: z
    .array(CLEARED_RUN)
    .nonempty()
    .refine(
      (runs) => new Set(runs.map((run) => run.runId)).size === runs.length,
    ),
});

const RESTORE_TEST = z.strictObject({
  status: z.literal("verified"),
  restoredAt: TIME,
  destination: z.strictObject({ projectRef: NAME, databaseName: NAME }),
});

const PLATFORM_BACKUP = z.strictObject({
  version: z.literal(1),
  backupId: NAME,
  provider: NAME,
  target: TARGET,
  revision: COMMIT,
  createdAt: TIME,
  digest: SHA256,
  restoreTest: z.unknown().optional(),
});

const refuseIf = (
  isRefused: boolean,
  code: string,
  names: readonly string[] = [],
) => {
  if (isRefused) throw new OperatorGateError(code, names);
};

const refuseListed = (code: string, names: readonly string[]) =>
  refuseIf(names.length > 0, code, names);

/** Zod's messages can quote a rejected key, so a refusal keeps only the path of each issue. */
const parseInput = <T>(
  schema: z.ZodType<T>,
  value: unknown,
  code: string,
  root: string,
): T => {
  const { success, data, error } = schema.safeParse(value);
  if (success) return data;
  const paths = error.issues.map((issue) => [root, ...issue.path].join("."));
  throw new OperatorGateError(code, [...new Set(paths)]);
};

const listTargetDifferences = (a: OperatorTarget, b: OperatorTarget) =>
  TARGET.keyof().options.filter((field) => a[field] !== b[field]);

const assertSameRelease = (
  evidence: Release,
  { revision, target }: Release,
  code: string,
  root: string,
) => {
  const fields = listTargetDifferences(evidence.target, target);
  refuseListed(code, [
    ...(evidence.revision === revision ? [] : [`${root}.revision`]),
    ...fields.map((field) => `${root}.target.${field}`),
  ]);
};

/** False for an invalid time or limit too, because every comparison with NaN is false. */
const isFresh = (time: string, { now, maxAgeMs = DAY_MS }: Freshness) => {
  const age = now.getTime() - Date.parse(time);
  return age >= 0 && age <= Math.min(maxAgeMs, DAY_MS);
};

const AUTOMATION_MARKER =
  /^(CI|GITHUB_ACTIONS|GITLAB_CI|BUILDKITE|JENKINS_URL|VERCEL|NETLIFY|AWS_LAMBDA_FUNCTION_NAME|DENO_DEPLOYMENT_ID|CLAUDECODE|CURSOR_AGENT|ORCH_JOB_ID|CODEX_.*)$/;

/**
 * Throws unless a person confirmed this run at the operator CLI. Any value of an automation or agent
 * variable refuses, `CI=false` too.
 */
export const assertOperatorEntry = (
  entry: unknown,
  env: Env = process.env,
): void => {
  const code = "non_operator_entry";
  parseInput(OPERATOR_ENTRY, entry, code, "entry");
  refuseListed(
    code,
    Object.keys(env).filter(
      (name) => env[name] && AUTOMATION_MARKER.test(name),
    ),
  );
};

type Selector = "host" | "project" | "database";
type Selection = Partial<Record<Selector, string>> & { isAmbiguous?: boolean };

const AMBIGUOUS: Selection = { isAmbiguous: true };

// The narrow form of `PLAIN_URL` in reconcile.ts, because libpq and URL parsers disagree on where a host ends.
const PLAIN_URL =
  /^([a-z]+):\/\/(?:([^\s/?#@\\]*)@)?([\w.-]+|\[[\da-f:]+\])(?::\d+)?(?:\/([\w./~-]*))?(?:\?(?:(?:sslmode|connect_timeout|application_name)=[\w.-]*(?:&|$))*)?$/i;
const CONNINFO = /\b(host(addr)?|service|dbname)\s*=/i;
const DATABASE_VARIABLE = /SUPABASE|DATABASE|POSTGRES|^PG|^(DB|SB)_/;
// Every project of a region shares this host. Only the user, `<role>.<project>`, tells them apart.
const POOLER_HOST = /\.pooler\.supabase\.com$/;
// One host name, IP address or socket directory, without a port.
const SINGLE_HOST = /^([\w.-]+|[\da-f:.]+|\/[^\s,]*)$/;
// A read replica adds a suffix to the project.
const PROJECT_HOST = /^(?:db\.)?([a-z0-9]+)(?:-[a-z0-9-]+)?\.supabase\.co$/;

const normalizeHost = (host: string) =>
  host.toLowerCase().replace(/^\[|\]$|\.$/g, "");

/** Only Supabase reads a project from the user. Elsewhere a role name can hold a dot. */
const readUserProject = (user: string, host: string) =>
  POOLER_HOST.test(host) || PROJECT_HOST.test(host)
    ? /^[^:]*\.([^.:]+)(?::|$)/.exec(user)?.[1]
    : undefined;

const readUrl = (url: string): Selection => {
  const [, scheme, user = "", urlHost, database] = PLAIN_URL.exec(url) ?? [];
  if (urlHost === undefined) return AMBIGUOUS;
  const host = normalizeHost(urlHost);
  const isApi = /^https?$/i.test(scheme);
  const apiProject = isApi ? PROJECT_HOST.exec(host)?.[1] : undefined;
  if (apiProject !== undefined) return { project: apiProject };
  const project = readUserProject(user, host);
  if (POOLER_HOST.test(host) && project === undefined) return AMBIGUOUS;
  return { host, project, database: (!isApi && database) || undefined };
};

const readHost = (value: string): Selection => {
  const host = normalizeHost(value);
  return /[\s,]/.test(host) || POOLER_HOST.test(host) ? AMBIGUOUS : { host };
};

const readSelection = (
  name: string,
  value: string,
  targetHost: string,
): Selection => {
  if (/^PGSERVICE(FILE)?$/.test(name)) return AMBIGUOUS;
  // The pooler also takes its project from the option `reference`.
  if (name === "PGOPTIONS" && /reference/i.test(value)) return AMBIGUOUS;
  if (CONNINFO.test(value)) return AMBIGUOUS;
  if (/^\s*postgres[^:]*:\/\//i.test(value)) return readUrl(value);
  if (!DATABASE_VARIABLE.test(name)) return {};
  if (/PROJECT_(REF|ID)$/.test(name)) return { project: value };
  if (/UR[LI]$/.test(name) || value.includes("://")) return readUrl(value);
  if (/HOST(ADDR|NAME)?$/.test(name)) return readHost(value);
  if (/USER(NAME)?$/.test(name)) {
    return { project: readUserProject(value, targetHost) };
  }
  return /(DATABASE|DB)(_?NAME)?$/.test(name) ? { database: value } : {};
};

/** A direct Supabase host names its project, so the declaration can contradict itself. */
const assertConsistentTarget = (
  { projectRef }: OperatorTarget,
  host: string,
) => {
  refuseIf(!SINGLE_HOST.test(host), "target_ambiguous", ["databaseHost"]);
  const project = PROJECT_HOST.exec(host)?.[1] ?? projectRef;
  refuseIf(project !== projectRef, "target_mismatch", [
    "databaseHost",
    "projectRef",
  ]);
};

const assertEnvSelectsTarget = (
  env: Env,
  target: OperatorTarget,
  targetHost: string,
) => {
  const selections = Object.entries(env).flatMap(([name, value]) =>
    value ? [{ name, ...readSelection(name, value, targetHost) }] : [],
  );
  const listNames = (isListed: (selection: Selection) => boolean) =>
    selections.filter(isListed).map(({ name }) => name);
  const assertOnly = (key: Selector, wanted: string) => {
    const values = new Set(selections.flatMap((item) => item[key] ?? []));
    const isSplit = values.size > 1;
    refuseListed(
      isSplit ? "target_ambiguous" : "target_mismatch",
      listNames(
        ({ [key]: value }) =>
          value !== undefined && (isSplit || value !== wanted),
      ),
    );
  };
  refuseListed(
    "target_ambiguous",
    listNames(({ isAmbiguous }) => isAmbiguous === true),
  );
  assertOnly("host", targetHost);
  assertOnly("project", target.projectRef);
  assertOnly("database", target.databaseName);
};

/** A driver's error can hold the query, the row or the server address. Only its SQLSTATE is kept. */
const withoutErrorDetails = (connection: Connection): Connection => ({
  query: async (sql, params) => {
    try {
      return await connection.query(sql, params);
    } catch (error) {
      const code = String((error as { code?: unknown } | null)?.code);
      const isSqlState = /^[0-9A-Z]{5}$/.test(code);
      throw new OperatorGateError(isSqlState ? code : "query_failed");
    }
  },
});

const readOnly = async <T>(
  connection: Connection,
  run: (connection: Connection) => Promise<T>,
): Promise<T> => {
  const reader = withoutErrorDetails(connection);
  refuseIf(await hasOpenTransaction(reader), "open_transaction");
  await reader.query("begin transaction read only");
  try {
    await reader.query("set local row_security = off");
    return await run(reader);
  } finally {
    await reader.query("rollback");
  }
};

/**
 * Returns the declared target. Throws unless it is the expected one, every database variable in `env`
 * selects it and `connection` is open on a database of its name.
 * The gate cannot see the server behind `connection`, and a target names no port. The caller must open
 * the connection to the declared target.
 */
export const assertUnambiguousTarget = async ({
  declared,
  expected,
  connection,
  env = process.env,
}: {
  declared: unknown;
  expected: unknown;
  connection: Connection;
  env?: Env;
}): Promise<OperatorTarget> => {
  const target = parseInput(TARGET, declared, "target_missing", "declared");
  const approved = parseInput(TARGET, expected, "target_missing", "expected");
  refuseListed("target_mismatch", listTargetDifferences(target, approved));
  const host = normalizeHost(target.databaseHost);
  assertConsistentTarget(target, host);
  assertEnvSelectsTarget(env, target, host);
  const { rows } = await readOnly(connection, (reader) =>
    reader.query("select current_database() as name"),
  );
  const isConnected = rows[0]?.name === target.databaseName;
  refuseIf(!isConnected, "target_mismatch", ["databaseName"]);
  return target;
};

const runScorecard = (ledger: unknown) => {
  const directory = mkdtempSync(path.join(tmpdir(), "operator-release-"));
  try {
    const file = path.join(directory, "ledger.json");
    writeFileSync(file, JSON.stringify(ledger), { mode: 0o600 });
    return spawnSync(process.execPath, [SCORECARD, "release", file], {
      env: {},
      encoding: "utf8",
      maxBuffer: Infinity,
      timeout: RELEASE_TIMEOUT_MS,
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};

/** A file system error holds the path, which comes from the environment. */
const runScorecardWithoutErrorDetails = (ledger: unknown) => {
  try {
    return runScorecard(ledger);
  } catch {
    throw new OperatorGateError("release_check_failed");
  }
};

/**
 * Throws unless the `release` gate of the acceptance scorecard accepts the ledger and the ledger is about
 * `revision`. The scorecard itself decides, in a process that gets none of the operator's environment.
 */
export const assertReleaseEvidence = ({
  ledger,
  revision,
}: {
  ledger: unknown;
  revision: string;
}): void => {
  const invalid = "release_evidence_invalid";
  const parsed = parseInput(ledgerSchema, ledger, invalid, "ledger");
  refuseIf(parsed.release.revision !== revision, "release_revision_mismatch", [
    "ledger.release.revision",
  ]);
  const { status, stdout } = runScorecardWithoutErrorDetails(parsed);
  refuseIf(status === 3, "release_evidence_incomplete");
  // A Node without `import.meta.main` exits with 0 and never runs the scorecard.
  const isAccepted = status === 0 && /^result=PASS$/m.test(stdout);
  refuseIf(!isAccepted, "release_check_failed");
};

/**
 * Throws unless recent evidence for this release and target shows that no fixture run left a record.
 * `maxAgeMs` can only shorten the limit of a day.
 */
export const assertCleanupEvidence = ({
  evidence,
  ...expected
}: { evidence: unknown } & Release & Freshness): { verifiedAt: string } => {
  const isMissing = evidence === undefined || evidence === null;
  refuseIf(isMissing, "cleanup_evidence_missing");
  const invalid = "cleanup_evidence_invalid";
  const cleanup = parseInput(CLEANUP_EVIDENCE, evidence, invalid, "evidence");
  assertSameRelease(cleanup, expected, invalid, "evidence");
  const { verifiedAt, runs } = cleanup;
  const isFuture = Date.parse(verifiedAt) > expected.now.getTime();
  refuseIf(isFuture, invalid, ["evidence.verifiedAt"]);
  refuseListed(
    "cleanup_incomplete",
    runs.flatMap(({ remaining }, index) =>
      remaining > 0 ? [`evidence.runs.${index}.remaining`] : [],
    ),
  );
  refuseIf(!isFresh(verifiedAt, expected), "cleanup_evidence_stale", [
    "evidence.verifiedAt",
  ]);
  return { verifiedAt };
};

/**
 * Throws unless a recent platform backup of the cleaned target was restored into another project.
 * Returns the backup part of the owner approval. Its digest covers the whole record, so the owner vouches
 * for the restore test too. The gate itself cannot see whether the backup exists.
 * `maxAgeMs` can only shorten the limit of a day.
 */
export const assertRestorableBackup = ({
  backup,
  cleanupVerifiedAt,
  ...expected
}: {
  backup: unknown;
  cleanupVerifiedAt: string;
} & Release &
  Freshness): Pick<OwnerApprovalBinding, "backupId" | "backupDigest"> => {
  refuseIf(backup === undefined || backup === null, "backup_missing");
  const parsed = parseInput(
    PLATFORM_BACKUP,
    backup,
    "backup_invalid",
    "backup",
  );
  assertSameRelease(parsed, expected, "backup_target_mismatch", "backup");
  const { backupId, createdAt } = parsed;
  refuseIf(!isFresh(createdAt, expected), "backup_stale", ["backup.createdAt"]);
  const cleanedAt = parseInput(
    TIME,
    cleanupVerifiedAt,
    "cleanup_evidence_invalid",
    "cleanupVerifiedAt",
  );
  const isCleaned = Date.parse(createdAt) >= Date.parse(cleanedAt);
  refuseIf(!isCleaned, "backup_before_cleanup", ["backup.createdAt"]);

  const unverified = "backup_unverified_restore";
  const root = "backup.restoreTest";
  const test = parseInput(RESTORE_TEST, parsed.restoreTest, unverified, root);
  const restoredAt = Date.parse(test.restoredAt);
  const isAfterBackup =
    restoredAt >= Date.parse(createdAt) && restoredAt <= expected.now.getTime();
  refuseIf(!isAfterBackup, unverified, [`${root}.restoredAt`]);
  const isOverTarget =
    test.destination.projectRef === expected.target.projectRef;
  refuseIf(isOverTarget, unverified, [`${root}.destination.projectRef`]);

  const backupDigest = digestJson("aut0-platform-backup-v1", parsed);
  return { backupId, backupDigest };
};

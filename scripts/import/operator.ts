import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { digestExports } from "./apply.ts";
import type { OwnerApprovalBinding } from "./operatorApproval.ts";
import { parseExports } from "./parse.ts";
import {
  type Connection,
  digestDecisions,
  type ExpectedCounts,
  KNOWN_RECORDS,
  previewImport,
  type RecordScope,
} from "./preview.ts";
import { convertProviderExports } from "./providerExports.ts";
import { type KnownRecords, resolveImport } from "./resolve.ts";

type Converted = ReturnType<typeof convertProviderExports>;
type Resolved = ReturnType<typeof resolveImport>;
type LivePreview = Awaited<ReturnType<typeof previewImport>>;
type CohortName = keyof ExpectedCounts;
type DifferenceReason = LivePreview["differences"][number]["reasons"][number];
type ExportPaths = Parameters<typeof digestExports>[0];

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

const listDecisions = (
  converted: Converted,
  rejected: LivePreview["rejected"],
): Decision[] => {
  const { held, review, reconciliation } = converted;
  const toPosition = ({ file, row }: { file: string; row: number }) =>
    `${file}:${row}`;
  const outcomes = new Map(
    reconciliation.map((item) => [toPosition(item), item.outcome]),
  );
  const isImportedAsSuppression = (item: Converted["held"][number]) =>
    outcomes.get(toPosition(item)) === "accepted";
  const pending = [
    ...converted.summaryPendingReview,
    ...converted.specialtyPendingReview,
    ...converted.sourcePendingReview,
  ];
  const decisions: Decision[] = [
    ...held.flatMap((item) =>
      item.codes.map((code): Decision => ({
        key: `held:${toPosition(item)}:${code}`,
        outcome: isImportedAsSuppression(item)
          ? "accept_as_mapped"
          : "leave_out",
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
        outcome: "accept_as_mapped",
      })),
    ),
    ...pending.map(({ field, prospectId }): Decision => ({
      key: `pending:${field}:${prospectId}`,
      outcome: "accept_as_mapped",
    })),
    ...rejected.flatMap(({ sheet, row, reasons }) =>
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
  transformedInputDigest,
  scope,
  revision,
  explanations,
  resolutions,
}: {
  converted: Converted;
  live: LivePreview;
  resolution: Resolved;
  transformedInputDigest: string;
  scope: RecordScope;
  revision: string;
  explanations: Explanations;
  resolutions: Resolutions;
}) => {
  const decisions = listDecisions(converted, live.rejected);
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

/**
 * Converts the provider exports in `inputDir` and reports what an import would do. It writes nothing
 * to the database and keeps no converted file.
 * The report holds only source IDs, positions, mapped field names, counts, codes and digests.
 * Throws if the connection has an open transaction or a CRM edit changes the decisions between its two reads.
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

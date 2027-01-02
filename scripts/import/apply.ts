import { createHash } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseExports } from "./parse.ts";
import {
  type Connection,
  digestDecisions,
  type ExpectedCounts,
  hasOpenTransaction,
  KNOWN_RECORDS,
  reconcileImport,
  type RecordScope,
} from "./preview.ts";
import { type KnownRecords, resolveImport } from "./resolve.ts";

type StagedImport = ReturnType<typeof parseExports>;
type Resolution = ReturnType<typeof resolveImport>;
type Prospect = StagedImport["master"][number]["values"];
type ExportPaths = Record<"master" | "working", string>;

/** Names the operator, the `digestExports` value of the files they reviewed and the preview's `decisionDigest`. */
export type Approval = {
  inputDigest: string;
  decisionDigest: string;
  approvedBy: string;
};

export class ImportApprovalError extends Error {
  readonly code:
    "invalid_approval" | "input_digest_mismatch" | "decisions_changed";

  constructor(code: ImportApprovalError["code"]) {
    super(`The import is not approved: ${code}`);
    this.name = "ImportApprovalError";
    this.code = code;
  }
}

/** `code` is a `crm_import_*` hint, a SQLSTATE or a code of this script. `position` counts the batch's prospects from 1. */
export class ImportApplyError extends Error {
  readonly code: string;
  readonly position: number | null;

  constructor(code: string, position: number | null = null) {
    const place = position === null ? "" : ` at prospect ${position}`;
    super(`The import was not applied: ${code}${place}`);
    this.name = "ImportApplyError";
    this.code = code;
    this.position = position;
  }
}

/** Covers the sheet each byte belongs to, so moving a row between the files changes the digest. */
export const digestExports = (paths: ExportPaths) => {
  const hash = createHash("sha256").update("aut0-import-v1\n");
  for (const sheet of ["master", "working"] as const) {
    const bytes = readFileSync(paths[sheet]);
    hash.update(`${sheet} ${bytes.length}\n`).update(bytes);
  }
  return hash.digest("hex");
};

const readSnapshot = (paths: ExportPaths) => {
  const dir = mkdtempSync(path.join(tmpdir(), "apply-import-"));
  try {
    const copies = {
      master: path.join(dir, "master.csv"),
      working: path.join(dir, "working.csv"),
    };
    copyFileSync(paths.master, copies.master);
    copyFileSync(paths.working, copies.working);
    return { inputDigest: digestExports(copies), staged: parseExports(copies) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const TOUCH_CHANNELS = new Map([
  ["email", "email"],
  ["phone", "call"],
  ["call", "call"],
  ["text", "text"],
  ["sms", "text"],
  ["meeting", "meeting"],
]);

const listTouches = ({
  lastOutreachDate,
  lastOutreachChannel,
  lastOutreachOutcome,
}: Prospect) =>
  lastOutreachDate === null
    ? []
    : [
        {
          channel:
            TOUCH_CHANNELS.get(lastOutreachChannel?.toLowerCase() ?? "") ??
            "note",
          direction: "outbound",
          occurred_at: `${lastOutreachDate}T00:00:00Z`,
          summary: lastOutreachOutcome ?? "Imported outreach",
        },
      ];

const listChannels = (
  emails: readonly (string | null)[],
  phones: readonly (string | null)[],
) => {
  const toChannels = (kind: string, values: readonly (string | null)[]) =>
    [...new Set(values)]
      .filter((value) => value !== null)
      .toSorted()
      .map((value) => ({ kind, value }));
  return [...toChannels("email", emails), ...toChannels("phone", phones)];
};

const dropNulls = (scores: Record<string, number | null>) =>
  Object.fromEntries(
    Object.entries(scores).filter(([, score]) => score !== null),
  );

/** Maps the accepted rows to the argument of `public.apply_import_batch`. Rejected rows are only counted. */
const buildImportBatch = (
  staged: StagedImport,
  { accepted, accounts, rcmLinks, working, counts }: Resolution,
  {
    scope,
    approval,
    capturedAt,
  }: { scope: RecordScope; approval: Approval; capturedAt?: string },
) => {
  const valuesByRow = new Map(
    staged.master.map(({ row, values }) => [row, values]),
  );
  const priorities = new Map(
    working.map(({ sourceId, workingPriority }) => [sourceId, workingPriority]),
  );
  const prospects = accepted.map((prospect) => ({
    ...prospect,
    values: valuesByRow.get(prospect.row)!,
  }));

  return {
    source: scope.source,
    fixture_run_id: scope.fixtureRunId,
    input_digest: approval.inputDigest,
    approved_by: approval.approvedBy,
    captured_at: capturedAt,
    counts: {
      master_accepted: counts.master.accepted,
      master_rejected: counts.master.rejected,
      working_accepted: counts.working.accepted,
      working_rejected: counts.working.rejected,
      ...Object.fromEntries(
        Object.entries(counts.rejectedByReason).map(([reason, count]) => [
          `rejected_${reason}`,
          count,
        ]),
      ),
    },
    accounts: accounts.map(({ key, companyId, name, city, state, zip }) => {
      const rows = prospects.filter(({ practice }) => practice === key);
      return {
        key,
        company_id: companyId,
        name,
        city,
        state,
        zip,
        channels: listChannels(
          rows.map(({ values }) => values.practiceEmail),
          rows.map(({ values }) => values.practicePhone),
        ),
      };
    }),
    rcm_links: rcmLinks.map(({ rcmFirm, practice }) => ({
      rcm_key: rcmFirm,
      practice_key: practice,
    })),
    prospects: prospects.map(({ sourceId, contactId, practice, values }) => ({
      source_id: sourceId,
      contact_id: contactId,
      first_name: values.firstName,
      last_name: values.lastName,
      title: values.specialty,
      npi: values.npi,
      practice_key: practice,
      in_working_sheet: priorities.has(sourceId),
      do_not_contact: values.doNotContact,
      scores: dropNulls({
        research: values.researchScore,
        working_priority: priorities.get(sourceId) ?? null,
      }),
      // No approval record exists yet, so no workbook text is an approved summary.
      sales_profile: null,
      relationship_flags: { known: values.knownRelationship },
      channels: listChannels([values.directEmail], [values.directPhone]),
      touches: listTouches(values),
    })),
  };
};

const assertApproval = ({
  inputDigest,
  decisionDigest,
  approvedBy,
}: Approval) => {
  const isValid =
    [inputDigest, decisionDigest].every((digest) =>
      /^[0-9a-f]{64}$/.test(digest),
    ) && /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,63}$/.test(approvedBy);
  if (!isValid) throw new ImportApprovalError("invalid_approval");
};

/** PGlite attaches the statement's parameters, which hold the batch, to its errors. Only the codes are kept. */
const withoutRowValues = (error: unknown) => {
  const isOwnError =
    error instanceof ImportApplyError || error instanceof ImportApprovalError;
  const { code, hint, detail } = error as Record<string, unknown>;
  if (isOwnError || typeof code !== "string") return error;
  const isImportHint = typeof hint === "string" && /^crm_import_/.test(hint);
  const position = /^prospect (\d+)$/.exec(String(detail))?.[1];
  return new ImportApplyError(
    isImportHint ? hint : code,
    position ? Number(position) : null,
  );
};

const inTransaction = async <T>(
  connection: Connection,
  work: () => Promise<T>,
) => {
  // One snapshot, so an edit committed after the decisions were checked cannot change what is written.
  await connection.query("begin isolation level repeatable read");
  try {
    const result = await work();
    await connection.query("commit");
    return result;
  } catch (error) {
    const failure = withoutRowValues(error);
    try {
      await connection.query("rollback");
    } catch (rollbackError) {
      throw new AggregateError(
        [failure, rollbackError],
        "The import failed and its transaction could not be rolled back",
      );
    }
    throw failure;
  }
};

const findAppliedBatch = async (
  connection: Connection,
  { source, fixtureRunId }: RecordScope,
) => {
  const { rows } = await connection.query(
    `select id::text as "batchId", input_digest as "inputDigest" from public.crm_import_batches
     where source = $1 and fixture_run_id is not distinct from $2`,
    [source, fixtureRunId],
  );
  return rows[0] as { batchId: string; inputDigest: string } | undefined;
};

const listQuarantined = async (connection: Connection, batchId: string) => {
  const { rows } = await connection.query(
    `select source_id as "sourceId" from public.crm_import_batch_rows
     where batch_id = $1::bigint and sheet = 'master' and outcome = 'quarantined'
     order by source_id collate "C"`,
    [batchId],
  );
  return (rows as { sourceId: string }[]).map(({ sourceId }) => sourceId);
};

type AppliedImport = {
  batchId: string;
  replayed: boolean;
  /** Source IDs held back because the CRM gained a conflicting identity after the batch was resolved. */
  quarantined: string[];
  report: ReturnType<typeof reconcileImport>;
};

/**
 * Applies the reviewed decisions in one transaction, or changes nothing.
 * Applying the same exports again to the same scope writes nothing and returns `replayed: true`,
 * whatever changed in the CRM since. The report of a replay describes the CRM as it is now.
 * The connection needs the `service_role` grants. Throws if it has an open transaction.
 * `beforeCommit` runs inside the transaction, also for a replay. If it throws, nothing is committed.
 */
export const applyImport = async ({
  paths,
  expected,
  approval,
  connection,
  scope,
  capturedAt,
  beforeCommit,
}: {
  paths: ExportPaths;
  expected: ExpectedCounts;
  approval: Approval;
  connection: Connection;
  scope: RecordScope;
  capturedAt?: string;
  beforeCommit?: (applied: AppliedImport) => Promise<void>;
}): Promise<AppliedImport> => {
  assertApproval(approval);
  const { inputDigest, staged } = readSnapshot(paths);
  if (inputDigest !== approval.inputDigest) {
    throw new ImportApprovalError("input_digest_mismatch");
  }
  if (await hasOpenTransaction(connection)) {
    throw new Error("The import connection already has an open transaction");
  }

  const writeBatch = async () => {
    const appliedBatch = await findAppliedBatch(connection, scope);
    if (appliedBatch && appliedBatch.inputDigest !== inputDigest) {
      throw new ImportApplyError("crm_import_digest_mismatch");
    }

    const { rows: knownRows } = await connection.query(KNOWN_RECORDS, [
      scope.source,
      scope.fixtureRunId,
    ]);
    const resolution = resolveImport(
      staged,
      knownRows[0].known as KnownRecords,
    );
    const report = reconcileImport(staged, resolution, expected);
    if (appliedBatch) {
      const { batchId } = appliedBatch;
      const quarantined = await listQuarantined(connection, batchId);
      return { batchId, replayed: true, quarantined, report };
    }

    if (digestDecisions(resolution, scope) !== approval.decisionDigest) {
      throw new ImportApprovalError("decisions_changed");
    }
    if (resolution.accepted.length === 0) {
      throw new ImportApplyError("no_accepted_rows");
    }
    const batch = buildImportBatch(staged, resolution, {
      scope,
      approval,
      capturedAt,
    });

    const { rows: applied } = await connection.query(
      "select batch_id::text as batch_id from public.apply_import_batch($1::jsonb)",
      [JSON.stringify(batch)],
    );
    const batchId = applied[0].batch_id as string;

    const { rows: stored } = await connection.query(
      "select count(*)::int as count from public.crm_import_batch_rows where batch_id = $1::bigint",
      [batchId],
    );
    const expectedRows = resolution.accepted.length + resolution.working.length;
    if (stored[0].count !== expectedRows) {
      throw new ImportApplyError("incomplete_batch");
    }

    const quarantined = await listQuarantined(connection, batchId);
    return { batchId, replayed: false, quarantined, report };
  };

  return inTransaction(connection, async () => {
    const applied = await writeBatch();
    await beforeCommit?.(applied);
    return applied;
  });
};

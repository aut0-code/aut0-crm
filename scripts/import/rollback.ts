import { applyImport, digestExports, ImportApplyError } from "./apply.ts";
import {
  type Connection,
  type ExpectedCounts,
  previewImport,
  type RecordScope,
} from "./preview.ts";
import {
  assertLocalTarget,
  assertNoMarkedFixtures,
  compareUncommittedBatch,
  CutoverGuardError,
  type CutoverTarget,
  type RestorePoint,
  verifyRestorePoint,
} from "./reconcile.ts";

type BatchComparison = Awaited<ReturnType<typeof compareUncommittedBatch>>;
type Differences = Awaited<ReturnType<typeof previewImport>>["differences"];

/**
 * Holds only digests, counts, codes, check names, table names and positions.
 * `restoreVerified` and `restoreRefusal` say whether the database matches the restore point again after a rollback.
 * They are null when nothing was rolled back.
 */
export type RehearsalEvidence = {
  revision: string;
  outcome: "applied" | "replayed" | "rolled_back" | "replay_mismatch";
  batchId: string | null;
  restorePointDigest: string;
  inputDigest: string;
  decisionDigest: string;
  differences: Differences;
  checked: BatchComparison["checked"];
  mismatches: BatchComparison["mismatches"];
  restoreVerified: boolean | null;
  restoreRefusal: { code: string; names: readonly string[] } | null;
};

const findRefusal = async (check: Parameters<typeof verifyRestorePoint>[0]) => {
  try {
    await verifyRestorePoint(check);
    return null;
  } catch (error) {
    if (error instanceof CutoverGuardError) return error;
    throw error;
  }
};

const BATCH_MISMATCH = "batch_mismatch";

/**
 * Rehearses the one-time import on a local database: checks the restore point, previews, applies and compares.
 * The comparison runs before the commit, so a batch that differs from the workbook is never stored.
 * A scope that already holds the batch is only compared. Any refusal throws and leaves the database as it was.
 */
export const rehearseCutover = async ({
  target,
  env = process.env,
  connection,
  paths,
  expected,
  scope,
  revision,
  restorePoint,
  approvedBy,
  now = new Date(),
}: {
  target: CutoverTarget;
  env?: Record<string, string | undefined>;
  connection: Connection;
  paths: Record<"master" | "working", string>;
  expected: ExpectedCounts;
  scope: RecordScope;
  revision: string;
  restorePoint: unknown;
  approvedBy: string;
  now?: Date;
}): Promise<RehearsalEvidence> => {
  assertLocalTarget(target, env);
  const access = { target, env, connection, scope, revision };
  const restoreCheck = { ...access, point: restorePoint, now };

  const refusal = await findRefusal(restoreCheck);
  const isSecondRun = refusal?.code === "already_applied";
  if (refusal && !isSecondRun) throw refusal;
  const { digest: restorePointDigest } = restorePoint as RestorePoint;

  const inputDigest = digestExports(paths);
  const { decisionDigest, differences } = await previewImport({
    paths,
    expected,
    connection,
    scope,
  });

  let comparison!: BatchComparison;
  let isReplay = isSecondRun;
  try {
    await applyImport({
      paths,
      expected,
      approval: { inputDigest, decisionDigest, approvedBy },
      connection,
      scope,
      beforeCommit: async ({ replayed }) => {
        if (isSecondRun && !replayed) {
          throw new CutoverGuardError("restore_point_stale");
        }
        if (!replayed) await assertNoMarkedFixtures(connection, scope);
        isReplay = replayed;
        comparison = await compareUncommittedBatch({ ...access, paths });
        if (!comparison.ok) throw new ImportApplyError(BATCH_MISMATCH);
      },
    });
  } catch (error) {
    const isMismatch =
      error instanceof ImportApplyError && error.code === BATCH_MISMATCH;
    if (!isMismatch) throw error;
  }

  const { ok, batchId, checked, mismatches } = comparison;
  const evidence = {
    revision,
    batchId,
    restorePointDigest,
    inputDigest,
    decisionDigest,
    differences,
    checked,
    mismatches,
    restoreVerified: null,
    restoreRefusal: null,
  };
  if (ok) return { ...evidence, outcome: isReplay ? "replayed" : "applied" };
  if (isReplay) return { ...evidence, outcome: "replay_mismatch" };

  const restoreRefusal = await findRefusal(restoreCheck);
  return {
    ...evidence,
    outcome: "rolled_back",
    batchId: null,
    restoreVerified: restoreRefusal === null,
    restoreRefusal: restoreRefusal && {
      code: restoreRefusal.code,
      names: restoreRefusal.names,
    },
  };
};

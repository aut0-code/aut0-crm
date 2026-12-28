import { createHash } from "node:crypto";
import { parseExports } from "./parse.ts";
import { type KnownRecords, type Reason, resolveImport } from "./resolve.ts";

type StagedImport = ReturnType<typeof parseExports>;
type Resolution = ReturnType<typeof resolveImport>;
type SheetName = "master" | "working";
type Cohort = "prospects" | "working" | "suppressed" | "missingNpi";

/** How many distinct source IDs the operator expects in each cohort. */
export type ExpectedCounts = Record<Cohort, number>;

type DifferenceReason =
  Reason | "count_below_expected" | "count_above_expected" | "unaccounted_row";

/** One idle database connection. A pool could run each statement on a different one. */
export type Connection = {
  query: (
    sql: string,
    params?: unknown[],
  ) => Promise<{ rows: Record<string, unknown>[] }>;
};

/** `source` is `contact_sources.source`. A null `fixtureRunId` means real records only. */
export type RecordScope = { source: string; fixtureRunId: string | null };

export const KNOWN_RECORDS = `
  select jsonb_build_object(
    'contacts', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', contact.id,
        'sourceIds', array(
          select origin.source_id from public.contact_sources origin
          where origin.contact_id = contact.id and origin.source = $1
        ),
        'npis', array(
          select identifier.value from public.contact_identifiers identifier
          where identifier.contact_id = contact.id and identifier.type = 'npi'
        )
      ) order by contact.id), '[]')
      from public.contacts contact
      where contact.fixture_run_id is not distinct from $2
    ),
    'companies', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', company.id,
        'name', company.name,
        'city', company.city,
        'state', company.state_abbr,
        'zip', company.zipcode
      ) order by company.id), '[]')
      from public.companies company
      where company.fixture_run_id is not distinct from $2
    )
  ) as known`;

const NO_ACTIVE_TRANSACTION = "25P01";

/** Postgres accepts a savepoint only inside a transaction. Releasing it leaves that transaction as it was. */
export const hasOpenTransaction = async (connection: Connection) => {
  try {
    await connection.query("savepoint preview_import");
  } catch (error) {
    if ((error as { code?: unknown }).code === NO_ACTIVE_TRANSACTION) {
      return false;
    }
    throw error;
  }
  await connection.query("release savepoint preview_import");
  return true;
};

const readKnownRecords = async (
  connection: Connection,
  { source, fixtureRunId }: RecordScope,
) => {
  if (await hasOpenTransaction(connection)) {
    throw new Error("The preview connection already has an open transaction");
  }
  await connection.query("begin transaction read only");
  try {
    const { rows } = await connection.query(KNOWN_RECORDS, [
      source,
      fixtureRunId,
    ]);
    return rows[0].known as KnownRecords;
  } finally {
    await connection.query("rollback");
  }
};

type SourceRow = { row: number; values: { sourceId: string | null } };
type RowReasons = ReadonlyMap<number, readonly DifferenceReason[]>;

const listRowReasons = (
  sheet: SheetName,
  accepted: readonly { row: number }[],
  { rejected }: Resolution,
): RowReasons =>
  new Map<number, readonly DifferenceReason[]>([
    ...accepted.map(({ row }) => [row, []] as const),
    ...rejected
      .filter((rejection) => rejection.sheet === sheet)
      .map(({ row, reasons }) => [row, reasons] as const),
  ]);

const listIds = (rows: readonly SourceRow[]) =>
  [...new Set(rows.flatMap(({ values }) => values.sourceId ?? []))].toSorted();

const reconcileCohort = (
  rows: readonly SourceRow[],
  rowReasons: RowReasons,
  expected: number,
) => {
  const ids = listIds(rows);
  const acceptedIds = listIds(
    rows.filter(({ row }) => rowReasons.get(row)?.length === 0),
  );
  const rejectedIds = ids.filter((id) => !acceptedIds.includes(id));
  const reasons = new Set<DifferenceReason>([
    ...(ids.length < expected ? ["count_below_expected" as const] : []),
    ...(ids.length > expected ? ["count_above_expected" as const] : []),
    ...rows.flatMap(
      ({ row }) => rowReasons.get(row) ?? ["unaccounted_row" as const],
    ),
  ]);

  return {
    expected,
    source: ids.length,
    accepted: acceptedIds.length,
    rejected: rejectedIds.length,
    acceptedIds,
    rejectedIds,
    rowsWithoutId: rows
      .filter(({ values }) => values.sourceId === null)
      .map(({ row }) => row),
    reasons: [...reasons].toSorted(),
  };
};

/**
 * Compares every source row with its decision and each cohort with its expected count.
 * The report holds only source IDs, row and column numbers, mapped field names, counts and codes.
 */
export const reconcileImport = (
  staged: StagedImport,
  resolution: Resolution,
  expected: ExpectedCounts,
) => {
  const { master, working, issues } = staged;
  const masterReasons = listRowReasons(
    "master",
    resolution.accepted,
    resolution,
  );
  const workingReasons = listRowReasons(
    "working",
    resolution.working,
    resolution,
  );
  const malformedNpiRows = new Set(
    issues.flatMap((issue) =>
      issue.code === "malformed_value" &&
      issue.sheet === "master" &&
      issue.field === "npi"
        ? [issue.row]
        : [],
    ),
  );
  const reconcileMaster = (cohort: Cohort, rows: StagedImport["master"]) =>
    reconcileCohort(rows, masterReasons, expected[cohort]);

  const cohorts = {
    prospects: reconcileMaster("prospects", master),
    working: reconcileCohort(working, workingReasons, expected.working),
    suppressed: reconcileMaster(
      "suppressed",
      master.filter(({ values }) => values.doNotContact === true),
    ),
    missingNpi: reconcileMaster(
      "missingNpi",
      master.filter(
        ({ row, values }) => values.npi === null && !malformedNpiRows.has(row),
      ),
    ),
  } satisfies Record<Cohort, unknown>;

  return {
    rows: {
      master: { source: master.length, ...resolution.counts.master },
      working: { source: working.length, ...resolution.counts.working },
    },
    cohorts,
    rejected: resolution.rejected,
    rejectedByReason: resolution.counts.rejectedByReason,
    issues,
    differences: Object.entries(cohorts)
      .filter(([, { reasons }]) => reasons.length > 0)
      .map(([cohort, { expected, source, accepted, reasons }]) => ({
        cohort: cohort as Cohort,
        expected,
        source,
        accepted,
        reasons,
      })),
  };
};

/** Changes when the import would accept other rows or bind one to another contact or company. */
export const digestDecisions = (
  resolution: Resolution,
  { source, fixtureRunId }: RecordScope,
) =>
  createHash("sha256")
    .update(JSON.stringify([source, fixtureRunId, resolution]))
    .digest("hex");

/**
 * Reports what an import would do. The database refuses any write while it reads.
 * The operator approves the report by its `decisionDigest`.
 * Throws if the connection has an open transaction, because ending the preview would end it too.
 */
export const previewImport = async ({
  paths,
  expected,
  connection,
  scope,
}: {
  paths: Record<SheetName, string>;
  expected: ExpectedCounts;
  connection: Connection;
  scope: RecordScope;
}) => {
  const staged = parseExports(paths);
  const known = await readKnownRecords(connection, scope);
  const resolution = resolveImport(staged, known);
  return {
    ...reconcileImport(staged, resolution, expected),
    decisionDigest: digestDecisions(resolution, scope),
  };
};

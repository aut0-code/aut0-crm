import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { isIPv4 } from "node:net";
import { z } from "zod";
import { digestExports } from "./apply.ts";
import { type AppliedRow, findEligibilityMismatches } from "./eligibility.ts";
import { parseExports } from "./parse.ts";
import {
  type Connection,
  hasOpenTransaction,
  KNOWN_RECORDS,
  type RecordScope,
} from "./preview.ts";
import { type KnownRecords, resolveImport } from "./resolve.ts";

type Env = Record<string, string | undefined>;

/** Where the caller opened `connection`. The guard checks this declaration, not the connection's socket. */
export type CutoverTarget =
  | { kind: "pglite" }
  | { kind: "postgres"; databaseUrl: string; apiUrl?: string };

type CutoverAccess = {
  target: CutoverTarget;
  env?: Env;
  connection: Connection;
};

/** `code` is a code of this script or a SQLSTATE. `names` holds argument, variable or table names, never values. */
export class CutoverGuardError extends Error {
  readonly code: string;
  readonly names: readonly string[];

  constructor(code: string, names: readonly string[] = []) {
    const list = names.length > 0 ? ` (${names.join(", ")})` : "";
    super(`The cutover check was refused: ${code}${list}`);
    this.name = "CutoverGuardError";
    this.code = code;
    this.names = names;
  }
}

const isLoopback = (host: string) =>
  /^(localhost|\[?::1\]?)$/i.test(host) ||
  (isIPv4(host) && host.startsWith("127."));

// libpq and URL parsers disagree on where a host ends, so only this narrow form is accepted.
// Of the libpq parameters, host, hostaddr and service could all redirect a loopback URL.
const PLAIN_URL =
  /^([a-z]+):\/\/(?:[^\s/?#@\\]*@)?([\w.-]+|\[[\da-f:]+\])(?::\d+)?(?:\/[\w./~-]*)?(?:\?(?:(?:sslmode|connect_timeout|application_name)=[\w.-]*(?:&|$))*)?$/i;

const isLoopbackUrl = (url: string, scheme = /./) => {
  const [, urlScheme, host] = PLAIN_URL.exec(url) ?? [];
  return host !== undefined && scheme.test(urlScheme) && isLoopback(host);
};

const HOSTED_SELECTOR =
  /^(PGSERVICE(FILE)?|SUPABASE_(ACCESS_TOKEN|PROJECT_(ID|REF)))$/;

const LOCAL_URL_VARIABLE = /^(CRM_BASE_URL|API_URL)$/;
const CONNINFO_HOST = /\b(host(addr)?|service)\s*=/i;

/**
 * The lane rule of `isHostedVariable` in scripts/factory-setup.sh, plus libpq host lists, service files and
 * connection strings, `*_HOSTNAME` and the app's own URLs. Those two URLs are matched by their whole name,
 * because CI sets variables such as GITHUB_API_URL.
 */
const isNonlocalVariable = (name: string, value: string) => {
  if (HOSTED_SELECTOR.test(name)) return true;
  if (/^\s*postgres[^:]*:\/\//i.test(value)) return !isLoopbackUrl(value);
  if (CONNINFO_HOST.test(value)) return true;
  if (LOCAL_URL_VARIABLE.test(name)) return !isLoopbackUrl(value);
  if (!/SUPABASE|DATABASE|POSTGRES|^PG|^(DB|SB|S3|VITE)_/.test(name)) {
    return false;
  }
  if (/HOST(ADDR|NAME)?$/.test(name)) {
    return !/^\/[^,]*$/.test(value) && !isLoopback(value);
  }
  const isAddress = /UR[LI]$/.test(name) || value.includes("://");
  return isAddress && !isLoopbackUrl(value);
};

/** Throws unless the target and every database variable in `env` point at this machine. */
export const assertLocalTarget = (
  target: CutoverTarget,
  env: Env = process.env,
) => {
  const isLocalApi =
    target.kind === "pglite" ||
    target.apiUrl === undefined ||
    isLoopbackUrl(target.apiUrl, /^https?$/i);
  const isLocalDatabase =
    target.kind === "pglite" ||
    isLoopbackUrl(target.databaseUrl, /^postgres(ql)?$/i);
  const refusedVariables = Object.entries(env).flatMap(([name, value]) =>
    value && isNonlocalVariable(name, value) ? [name] : [],
  );
  const names = [
    ...(isLocalDatabase ? [] : ["databaseUrl"]),
    ...(isLocalApi ? [] : ["apiUrl"]),
    ...refusedVariables,
  ];
  if (names.length > 0) throw new CutoverGuardError("nonlocal_target", names);
};

const REVISION = /^[0-9a-f]{40}$/;

const assertRevision = (revision: string) => {
  if (!REVISION.test(revision)) throw new CutoverGuardError("invalid_revision");
};

/** A driver's error can hold the row, the parameters or the server address. Only its code is kept. */
const withoutErrorDetails = (connection: Connection): Connection => ({
  query: async (sql, params) => {
    try {
      return await connection.query(sql, params);
    } catch (error) {
      const { code } = error as { code?: unknown };
      throw new CutoverGuardError(
        typeof code === "string" ? code : "query_failed",
      );
    }
  },
});

const readConsistently = async (connection: Connection) => {
  // Without this, a role that RLS restricts would digest and compare only the rows it can see.
  await connection.query("set local row_security = off");
  await connection.query("set local timezone = 'UTC'");
  await connection.query("set local datestyle = 'ISO, YMD'");
};

const readOnly = async <T>(
  unsafeConnection: Connection,
  work: (connection: Connection) => Promise<T>,
) => {
  const connection = withoutErrorDetails(unsafeConnection);
  if (await hasOpenTransaction(connection)) {
    throw new CutoverGuardError("open_transaction");
  }
  await connection.query(
    "begin transaction isolation level repeatable read, read only",
  );
  try {
    await readConsistently(connection);
    return await work(connection);
  } finally {
    await connection.query("rollback");
  }
};

/** Rolling back to the savepoint also reverts the settings, so the caller's transaction can write again. */
const readOnlyInTransaction = async <T>(
  unsafeConnection: Connection,
  work: (connection: Connection) => Promise<T>,
) => {
  const connection = withoutErrorDetails(unsafeConnection);
  await connection.query("savepoint cutover_compare");
  try {
    await connection.query("set local transaction_read_only = on");
    await readConsistently(connection);
    return await work(connection);
  } finally {
    await connection.query("rollback to savepoint cutover_compare");
  }
};

const RESTORE_TABLES = [
  "companies",
  "contact_channels",
  "contact_company_memberships",
  "contact_identifiers",
  "contact_research_edits",
  "contact_research_snapshots",
  "contact_restrictions",
  "contact_sources",
  "contacts",
  "crm_activity_events",
  "crm_audit_events",
  "crm_import_batch_rows",
  "crm_import_batches",
  "crm_outreach_approval_decisions",
  "crm_outreach_draft_recipients",
  "crm_outreach_draft_revisions",
  "crm_outreach_drafts",
  "fixture_runs",
  "rcm_practice_links",
] as const;

const SHA256 = z.string().regex(/^[0-9a-f]{64}$/);
const ROW_COUNT = z.number().int().nonnegative();

const RESTORE_POINT = z.strictObject({
  version: z.literal(1),
  revision: z.string().regex(REVISION),
  capturedAt: z.iso.datetime(),
  scope: z.strictObject({
    source: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/),
    fixtureRunId: z
      .string()
      .regex(/^[a-z0-9][a-z0-9._-]{2,63}$/)
      .nullable(),
  }),
  delivery: z.enum(["off", "on"]),
  markedFixtureRows: ROW_COUNT,
  tables: z.record(
    z.enum(RESTORE_TABLES),
    z.strictObject({ rows: ROW_COUNT, digest: SHA256 }),
  ),
  digest: SHA256,
});

/** Counts and digests of the tables an import writes, and of what decides whether it may be delivered. */
export type RestorePoint = z.infer<typeof RESTORE_POINT>;

const digestRestorePoint = (point: Omit<RestorePoint, "digest">) =>
  createHash("sha256")
    .update(
      JSON.stringify([
        point.version,
        point.revision,
        point.capturedAt,
        point.scope.source,
        point.scope.fixtureRunId,
        point.delivery,
        point.markedFixtureRows,
        RESTORE_TABLES.map((table) => [
          table,
          point.tables[table].rows,
          point.tables[table].digest,
        ]),
      ]),
    )
    .digest("hex");

const TABLE_DIGESTS = RESTORE_TABLES.map(
  (table) => `
    select '${table}' as name, count(*)::int as rows, encode(sha256(convert_to(
      coalesce(string_agg(item::text, E'\\n' order by item::text collate "C"), ''), 'UTF8'
    )), 'hex') as digest
    from public.${table} item`,
).join(" union all ");

const readTables = async (connection: Connection) => {
  const { rows } = await connection.query(TABLE_DIGESTS);
  return Object.fromEntries(
    rows.map(({ name, rows: count, digest }) => [
      name,
      { rows: count, digest },
    ]),
  ) as RestorePoint["tables"];
};

const APPEND_ONLY_HISTORY = "crm_audit_events";

const FIXTURE_TABLES = `
  select format('%I.%I', namespace.nspname, class.relname) as name
  from pg_catalog.pg_attribute attribute
  join pg_catalog.pg_class class on class.oid = attribute.attrelid
  join pg_catalog.pg_namespace namespace on namespace.oid = class.relnamespace
  where namespace.nspname = 'public'
    and class.relkind in ('r', 'p')
    and attribute.attname = 'fixture_run_id'
    and class.relname <> '${APPEND_ONLY_HISTORY}'`;

const countFixtureRows = async (connection: Connection) => {
  const { rows: tables } = await connection.query(FIXTURE_TABLES);
  const counts = tables.map(
    ({ name }) =>
      `(select count(*) from ${name} where fixture_run_id is not null)`,
  );
  const { rows } = await connection.query(
    `select (${counts.join(" + ")})::int as count`,
  );
  return rows[0].count as number;
};

const refuseMarkedFixtures = (
  { fixtureRunId }: RecordScope,
  markedRows: number,
) => {
  if (fixtureRunId === null && markedRows > 0) {
    throw new CutoverGuardError("dirty_fixtures");
  }
};

const DELIVERY_VARIABLES =
  /^(MAILGUN_API_KEY|POSTMARK_(API|SERVER)_TOKEN|(RESEND|SENDGRID)_API_KEY|SMTP_(HOST|URL)|TWILIO_AUTH_TOKEN)$/;

const readDelivery = async (
  connection: Connection,
  { fixtureRunId }: RecordScope,
  env: Env,
) => {
  const providers = Object.keys(env).filter(
    (name) => env[name] && DELIVERY_VARIABLES.test(name),
  );
  const { rows } = await connection.query(
    `select exists (
       select 1
       from public.crm_outreach_approval_state approval
       join public.crm_outreach_drafts draft on draft.id = approval.draft_id
       where approval.is_approved and draft.fixture_run_id is not distinct from $1
     ) as "hasApproval"`,
    [fixtureRunId],
  );
  const isOn = providers.length > 0 || rows[0].hasApproval === true;
  return { isOn, providers };
};

const findBatch = async (
  connection: Connection,
  { source, fixtureRunId }: RecordScope,
) => {
  const { rows } = await connection.query(
    `select id::text as id, input_digest as "inputDigest", counts, (
       select count(*)::int from public.crm_import_batch_rows
       where batch_id = batch.id and sheet = 'working'
     ) as "workingRows"
     from public.crm_import_batches batch
     where source = $1 and fixture_run_id is not distinct from $2`,
    [source, fixtureRunId],
  );
  return rows[0] as
    | {
        id: string;
        inputDigest: string;
        counts: Record<string, number>;
        workingRows: number;
      }
    | undefined;
};

/** Records the state as it is. `verifyRestorePoint` decides whether an import may follow it. */
export const captureRestorePoint = async ({
  target,
  env = process.env,
  connection: unsafeConnection,
  scope,
  revision,
  now = new Date(),
}: CutoverAccess & {
  scope: RecordScope;
  revision: string;
  now?: Date;
}): Promise<RestorePoint> => {
  assertLocalTarget(target, env);
  assertRevision(revision);
  return readOnly(unsafeConnection, async (connection) => {
    const { isOn } = await readDelivery(connection, scope, env);
    const point = {
      version: 1 as const,
      revision,
      capturedAt: now.toISOString(),
      scope: { source: scope.source, fixtureRunId: scope.fixtureRunId },
      delivery: isOn ? ("on" as const) : ("off" as const),
      markedFixtureRows: await countFixtureRows(connection),
      tables: await readTables(connection),
    };
    return { ...point, digest: digestRestorePoint(point) };
  });
};

export const saveRestorePoint = (path: string, point: RestorePoint) =>
  writeFileSync(path, `${JSON.stringify(point, null, 2)}\n`, {
    mode: 0o600,
    flag: "wx",
  });

export const loadRestorePoint = (path: string): unknown => {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    throw new CutoverGuardError("restore_point_missing");
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new CutoverGuardError("restore_point_invalid");
  }
};

const parseRestorePoint = (point: unknown) => {
  if (point === undefined || point === null) {
    throw new CutoverGuardError("restore_point_missing");
  }
  const { data, success } = RESTORE_POINT.safeParse(point);
  if (!success) throw new CutoverGuardError("restore_point_invalid");
  if (digestRestorePoint(data) !== data.digest) {
    throw new CutoverGuardError("restore_point_tampered");
  }
  return data;
};

const DEFAULT_MAX_AGE_MS = 30 * 60 * 1000;

/**
 * Returns the restore point if an import may start from it. It must be recent, unedited and of this revision and scope,
 * the database must still match it, delivery must be off, and a scope of real records must hold no marked fixtures.
 */
export const verifyRestorePoint = async ({
  target,
  env = process.env,
  connection: unsafeConnection,
  point: unverifiedPoint,
  scope,
  revision,
  now = new Date(),
  maxAgeMs = DEFAULT_MAX_AGE_MS,
}: CutoverAccess & {
  point: unknown;
  scope: RecordScope;
  revision: string;
  now?: Date;
  maxAgeMs?: number;
}): Promise<RestorePoint> => {
  assertLocalTarget(target, env);
  const point = parseRestorePoint(unverifiedPoint);

  const age = now.getTime() - Date.parse(point.capturedAt);
  const isCurrent =
    age >= 0 &&
    age <= maxAgeMs &&
    point.revision === revision &&
    point.scope.source === scope.source &&
    point.scope.fixtureRunId === scope.fixtureRunId;
  if (!isCurrent) throw new CutoverGuardError("restore_point_stale");

  return readOnly(unsafeConnection, async (connection) => {
    const tables = await readTables(connection);
    const changed = RESTORE_TABLES.filter(
      (table) =>
        tables[table].rows !== point.tables[table].rows ||
        tables[table].digest !== point.tables[table].digest,
    );
    if (await findBatch(connection, scope)) {
      throw new CutoverGuardError("already_applied");
    }
    if (changed.length > 0) {
      throw new CutoverGuardError("restore_point_stale", changed);
    }

    const { isOn, providers } = await readDelivery(connection, scope, env);
    if (isOn || point.delivery === "on") {
      throw new CutoverGuardError("delivery_enabled", providers);
    }
    refuseMarkedFixtures(scope, point.markedFixtureRows);
    refuseMarkedFixtures(scope, await countFixtureRows(connection));
    return point;
  });
};

/** Repeats the fixture check of `verifyRestorePoint` in the open transaction of `connection`. */
export const assertNoMarkedFixtures = (
  connection: Connection,
  scope: RecordScope,
) =>
  readOnlyInTransaction(connection, async (reader) =>
    refuseMarkedFixtures(scope, await countFixtureRows(reader)),
  );

const CHECKS = [
  "batch",
  "priority",
  "profile",
  "suppression",
  "links",
  "eligibility",
  "delivery",
] as const;

type Check = (typeof CHECKS)[number];

type Outcome = { check: Check; position: number | null; isMatch: boolean };

type AppliedProspect = {
  sourceId: string;
  isWorking: boolean;
  isBound: boolean;
  scores: Record<string, number | null> | null;
  salesProfile: string | null;
  inWorkingCohort: boolean | null;
  knownRelationship: boolean | null;
  isProfileEdited: boolean;
  isCohortEdited: boolean;
  isRelationshipEdited: boolean;
  isSuppressed: boolean;
  hasDraft: boolean;
  firmLinks: { company_id: number }[] | null;
};

const APPLIED_PROSPECTS = `
  select
    trace.source_id as "sourceId",
    exists (
      select 1 from public.crm_import_batch_rows working
      where working.batch_id = trace.batch_id and working.sheet = 'working' and working.source_id = trace.source_id
        and working.contact_source_id = trace.contact_source_id
    ) as "isWorking",
    coalesce(
      origin.source = batch.source and origin.source_id = trace.source_id
        and origin.fixture_run_id is not distinct from batch.fixture_run_id,
      false
    ) as "isBound",
    research.scores,
    research.sales_profile as "salesProfile",
    research.in_working_cohort as "inWorkingCohort",
    (research.relationship_flags ->> 'known')::boolean as "knownRelationship",
    edit.sales_profile is not null as "isProfileEdited",
    edit.in_working_cohort is not null as "isCohortEdited",
    coalesce(edit.relationship_flags ? 'known', false) as "isRelationshipEdited",
    exists (
      select 1 from public.contact_restrictions restriction
      where restriction.contact_id = origin.contact_id
        and restriction.source = 'import' and restriction.reason_code = 'source_flag'
    ) as "isSuppressed",
    exists (
      select 1 from public.crm_outreach_draft_recipients recipient
      where recipient.contact_id = origin.contact_id
    ) as "hasDraft",
    research.firm_links as "firmLinks"
  from public.crm_import_batch_rows trace
  join public.crm_import_batches batch on batch.id = trace.batch_id
  left join public.contact_sources origin on origin.id = trace.contact_source_id
  left join public.contact_research research
    on research.contact_id = origin.contact_id
    and research.source = origin.source
    and research.source_id = origin.source_id
  left join public.contact_research_edits edit on edit.contact_id = origin.contact_id
  where trace.batch_id = $1::bigint and trace.sheet = 'master'
  order by trace.source_id collate "C"`;

type CompanyId = number | null;

type ExpectedProspect = AppliedRow & {
  isWorking: boolean;
  workingPriority: number | null;
  practiceId: CompanyId;
  rcmFirmIds: CompanyId[];
};

/**
 * Decides from the exports which prospects the batch may hold and which of them are in the working cohort.
 * Companies are read back because they can settle which practice a row means. Contacts are left out, because
 * after the import they hold its own bindings.
 */
const readExpectedProspects = async (
  connection: Connection,
  staged: ReturnType<typeof parseExports>,
  { source, fixtureRunId }: RecordScope,
) => {
  const { rows } = await connection.query(KNOWN_RECORDS, [
    source,
    fixtureRunId,
  ]);
  const { companies } = rows[0].known as KnownRecords;
  const { accepted, accounts, rcmLinks, working } = resolveImport(staged, {
    contacts: [],
    companies,
  });
  const companyIds = new Map(
    accounts.map(({ key, companyId }) => [key, companyId]),
  );
  const findCompanyId = (key: string | null) =>
    key === null ? null : (companyIds.get(key) ?? null);
  const valuesByRow = new Map(
    staged.master.map(({ row, values }) => [row, values]),
  );
  const priorities = new Map(
    working.map(({ sourceId, workingPriority }) => [sourceId, workingPriority]),
  );
  return new Map(
    accepted.map(({ row, sourceId, practice }): [string, ExpectedProspect] => [
      sourceId,
      {
        sourceId,
        practice,
        values: valuesByRow.get(row)!,
        isWorking: priorities.has(sourceId),
        workingPriority: priorities.get(sourceId) ?? null,
        practiceId: findCompanyId(practice),
        rcmFirmIds: rcmLinks
          .filter((link) => link.practice === practice)
          .map(({ rcmFirm }) => findCompanyId(rcmFirm)),
      },
    ]),
  );
};

const toLinkKey = (rcmFirmId: CompanyId, practiceId: CompanyId) =>
  `${rcmFirmId} ${practiceId}`;

const readRcmLinks = async (
  connection: Connection,
  prospects: readonly ExpectedProspect[],
): Promise<ReadonlySet<string>> => {
  const practiceIds = prospects.flatMap(({ practiceId }) => practiceId ?? []);
  const { rows } = await connection.query(
    `select rcm_company_id::text || ' ' || practice_company_id::text as link
     from public.rcm_practice_links
     where practice_company_id = any($1::bigint[])`,
    [[...new Set(practiceIds)]],
  );
  return new Set(rows.map(({ link }) => link as string));
};

const includesWorkbookLinks = (
  { firmLinks }: AppliedProspect,
  { practice, practiceId, rcmFirmIds }: ExpectedProspect,
  rcmLinks: ReadonlySet<string>,
) =>
  practice === null ||
  (firmLinks !== null &&
    firmLinks.some((link) => link.company_id === practiceId) &&
    rcmFirmIds.every((id) => rcmLinks.has(toLinkKey(id, practiceId))));

const compareProspect = (
  applied: AppliedProspect,
  position: number,
  expected: ExpectedProspect | undefined,
  hasExpectedEligibility: boolean,
  rcmLinks: ReadonlySet<string>,
): Outcome[] => {
  const toOutcome = (check: Check, isMatch: boolean): Outcome => ({
    check,
    position,
    isMatch,
  });
  if (!expected) return [toOutcome("batch", false)];

  const { scores } = applied;
  const { values, isWorking, workingPriority } = expected;
  return [
    toOutcome("batch", applied.isBound && applied.isWorking === isWorking),
    toOutcome(
      "priority",
      (scores?.research ?? null) === values.researchScore &&
        (scores?.working_priority ?? null) === workingPriority &&
        (applied.isCohortEdited || applied.inWorkingCohort === isWorking),
    ),
    toOutcome(
      "profile",
      (applied.isProfileEdited || applied.salesProfile === null) &&
        (applied.isRelationshipEdited ||
          applied.knownRelationship === values.knownRelationship),
    ),
    toOutcome(
      "suppression",
      applied.isSuppressed === (values.doNotContact === true),
    ),
    toOutcome("links", includesWorkbookLinks(applied, expected, rcmLinks)),
    toOutcome("eligibility", hasExpectedEligibility),
    toOutcome("delivery", !applied.hasDraft),
  ];
};

type Comparison = CutoverAccess & {
  paths: Record<"master" | "working", string>;
  scope: RecordScope;
  revision: string;
};

const compareBatch = async ({
  target,
  env = process.env,
  connection: unsafeConnection,
  paths,
  scope,
  revision,
  read,
}: Comparison & { read: typeof readOnly }) => {
  assertLocalTarget(target, env);
  assertRevision(revision);
  const staged = parseExports(paths);
  const inputDigest = digestExports(paths);

  return read(unsafeConnection, async (connection) => {
    const batch = await findBatch(connection, scope);
    if (!batch) throw new CutoverGuardError("batch_missing");
    if (batch.inputDigest !== inputDigest) {
      throw new CutoverGuardError("input_digest_mismatch");
    }
    const { rows } = await connection.query(APPLIED_PROSPECTS, [batch.id]);
    const applied = rows as AppliedProspect[];
    const { isOn } = await readDelivery(connection, scope, env);

    const expected = await readExpectedProspects(connection, staged, scope);
    const matched = applied.flatMap(
      ({ sourceId }) => expected.get(sourceId) ?? [],
    );
    const misreported = await findEligibilityMismatches(
      connection,
      batch.id,
      matched,
    );
    const rcmLinks = await readRcmLinks(connection, matched);
    const { counts, workingRows } = batch;
    const isComplete =
      applied.length === counts.master_accepted &&
      matched.filter(({ isWorking }) => isWorking).length ===
        counts.working_accepted &&
      workingRows === counts.working_accepted &&
      staged.master.length ===
        counts.master_accepted + counts.master_rejected &&
      staged.working.length ===
        counts.working_accepted + counts.working_rejected;
    const outcomes: Outcome[] = [
      { check: "batch", position: null, isMatch: isComplete },
      { check: "delivery", position: null, isMatch: !isOn },
      ...applied.flatMap((prospect, index) =>
        compareProspect(
          prospect,
          index + 1,
          expected.get(prospect.sourceId),
          !misreported.has(prospect.sourceId),
          rcmLinks,
        ),
      ),
    ];
    const mismatches = outcomes
      .filter(({ isMatch }) => !isMatch)
      .map(({ check, position }) => ({ check, position }));

    return {
      ok: mismatches.length === 0,
      revision,
      batchId: batch.id,
      inputDigest,
      checked: Object.fromEntries(
        CHECKS.map((check) => [
          check,
          outcomes.filter((outcome) => outcome.check === check).length,
        ]),
      ) as Record<Check, number>,
      mismatches,
    };
  });
};

/**
 * Compares the applied batch of `scope` with the exports it came from. The database refuses any write meanwhile.
 * The report holds only digests, counts, check names and positions. `checked` counts the comparisons made.
 * `position` counts the batch's prospects from 1, like `ImportApplyError`. Null means the batch as a whole.
 * A field that sales edited by hand is not compared. Run it right after the import: later CRM work shows as a mismatch.
 */
export const compareAppliedBatch = (input: Comparison) =>
  compareBatch({ ...input, read: readOnly });

/** `compareAppliedBatch` for a batch that the open transaction of `connection` has not committed yet. */
export const compareUncommittedBatch = (input: Comparison) =>
  compareBatch({ ...input, read: readOnlyInTransaction });

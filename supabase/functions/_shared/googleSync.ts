import {
  parseAccountEmail,
  toAccountId,
  type GoogleConsentConfig,
} from "./googleConsent.ts";

export const GOOGLE_SYNC_SOURCES = ["gmail", "calendar"] as const;

const BASE_BACKOFF_SECONDS = 60;
const MAX_BACKOFF_SECONDS = 3600;
const RESYNC_DELAY_SECONDS = 1;
const LEASE_LOST_HINT = "crm_sync_lease_lost";

export type GoogleSyncSource = (typeof GOOGLE_SYNC_SOURCES)[number];

export type SyncStream = {
  accountEmail: string;
  accountId: string;
  source: GoogleSyncSource;
};

export type SyncSelection = {
  gmail: { labelIds: readonly string[]; query?: string };
  calendar: { calendarId: string };
};

type ReadFailureCode =
  "cursor_expired" | "rate_limited" | "provider_unavailable" | "access_revoked";

export type SyncErrorCode =
  ReadFailureCode | "processing_failed" | "disconnected";

/**
 * The last page has no `nextPageToken` and must carry the checkpoint for the
 * next run. That checkpoint must cover every change since this run's first page.
 */
export type SyncPosition =
  | { nextPageToken: string; checkpoint: string | null }
  | { nextPageToken: null; checkpoint: string };

export type SyncItem = { providerItemId: string; payload: unknown };
export type SyncEvent = SyncItem & { eventKey: string };

type SyncPage = { ok: true; items: readonly SyncItem[] } & SyncPosition;

type SyncFailure<Code extends SyncErrorCode> = {
  ok: false;
  reason: Code;
  retryAfterSeconds?: number;
};

export type ReadPageRequest = {
  stream: SyncStream;
  selection: SyncSelection;
  checkpoint: string | null;
  pageToken: string | null;
};
export type ReadPageResult = SyncPage | SyncFailure<ReadFailureCode>;

/** Reads only what `selection` names for the stream's source, also when `checkpoint` is null. */
export type GoogleSyncReader = {
  readPage(request: ReadPageRequest): Promise<ReadPageResult>;
};

export type GoogleConnectionStatus =
  "connected" | "reconnect_needed" | "disconnected" | "missing";

export type GoogleSyncAccess = {
  connectionStatus(accountEmail: string): Promise<GoogleConnectionStatus>;
};

type SqlQuery = (
  text: string,
  params: unknown[],
) => Promise<{ rows: unknown[] }>;

/** Commits when `run` resolves and rolls back when it rejects. */
type SqlTransaction = (
  run: (query: SqlQuery) => Promise<void>,
) => Promise<void>;

/**
 * Writes only through `query`: its transaction holds the stream's lease, so a
 * worker that lost the lease cannot overwrite newer events. Pages can be delivered
 * again, so an `eventKey` seen before may update its result but never add one.
 */
export type GoogleSyncSink = {
  processPage(
    stream: SyncStream,
    events: SyncEvent[],
    query: SqlQuery,
  ): Promise<void>;
};

type LeaseResult = "ok" | "lease_lost";

export type SyncCursorStore = {
  /** Returns null while another lease is live or a backoff has not elapsed. */
  claim(
    stream: SyncStream,
    leaseSeconds: number,
  ): Promise<{
    leaseId: string;
    checkpoint: string | null;
    pageToken: string | null;
    failureCount: number;
  } | null>;
  /** Runs `write` only under a live lease, and blocks a new claim until it commits. */
  writeUnderLease(
    stream: SyncStream,
    leaseId: string,
    write: (query: SqlQuery) => Promise<void>,
  ): Promise<LeaseResult>;
  /**
   * Clears the failure count. A page with a next token renews the lease; the
   * last page stores its checkpoint and releases the lease.
   */
  advance(
    stream: SyncStream,
    leaseId: string,
    position: SyncPosition,
  ): Promise<LeaseResult>;
  fail(
    stream: SyncStream,
    leaseId: string,
    failure: {
      errorCode: SyncErrorCode;
      retryAfterSeconds: number;
      shouldResetCursor: boolean;
    },
  ): Promise<LeaseResult>;
  /** Ends the lease and keeps the position, so the next run can claim at once. */
  release(stream: SyncStream, leaseId: string): Promise<LeaseResult>;
};

export type SyncReport = {
  accountId: string;
  source: GoogleSyncSource;
  outcome:
    | "completed"
    | "paused"
    | "skipped"
    | "failed"
    | "lease_lost"
    | "not_designated";
  pages: number;
  items: number;
  errorCode?: SyncErrorCode;
};

export type GoogleSyncOptions = {
  accounts: readonly string[];
  selection: SyncSelection;
  leaseSeconds: number;
  maxPagesPerRun: number;
  /** No stream or page starts from this time on. */
  deadline?: Date;
};

export type GoogleSyncDeps = {
  config: GoogleConsentConfig;
  reader: GoogleSyncReader;
  access: GoogleSyncAccess;
  sink: GoogleSyncSink;
  cursors: SyncCursorStore;
  now?: () => Date;
};

const isLeaseLost = (error: unknown): boolean => {
  // deno-postgres nests the server's error fields under `fields`; PGlite does not.
  const { hint, fields } = (error ?? {}) as {
    hint?: string;
    fields?: { hint?: string };
  };
  return (hint ?? fields?.hint) === LEASE_LOST_HINT;
};

/** Both must run as the owner of `crm_google_sync_cursors`; `service_role` cannot read or lock its rows. */
export const createSqlSyncCursorStore = (
  query: SqlQuery,
  transaction: SqlTransaction,
): SyncCursorStore => {
  const runFenced = async (
    text: string,
    params: unknown[],
  ): Promise<LeaseResult> => {
    try {
      await query(text, params);
      return "ok";
    } catch (error) {
      if (isLeaseLost(error)) return "lease_lost";
      throw error;
    }
  };

  return {
    claim: async ({ accountId, source }, leaseSeconds) => {
      const claimed = await query(
        "select lease_id, checkpoint, page_token from crm_private.claim_google_sync_stream($1, $2, $3)",
        [accountId, source, leaseSeconds],
      );
      if (claimed.rows.length === 0) return null;
      const lease = claimed.rows[0] as {
        lease_id: string;
        checkpoint: string | null;
        page_token: string | null;
      };
      const failures = await query(
        "select failure_count from public.crm_google_sync_cursors where account_id = $1 and source = $2",
        [accountId, source],
      );
      const { failure_count } = failures.rows[0] as { failure_count: number };
      return {
        leaseId: lease.lease_id,
        checkpoint: lease.checkpoint,
        pageToken: lease.page_token,
        failureCount: failure_count,
      };
    },
    writeUnderLease: async ({ accountId, source }, leaseId, write) => {
      let result: LeaseResult = "lease_lost";
      await transaction(async (transactionQuery) => {
        const lease = await transactionQuery(
          `select 1 from public.crm_google_sync_cursors
           where account_id = $1 and source = $2
             and lease_id = $3 and lease_expires_at > clock_timestamp()
           for update`,
          [accountId, source, leaseId],
        );
        if (lease.rows.length === 0) return;
        await write(transactionQuery);
        result = "ok";
      });
      return result;
    },
    advance: ({ accountId, source }, leaseId, { nextPageToken, checkpoint }) =>
      runFenced(
        "select crm_private.advance_google_sync_cursor($1, $2, $3, $4, $5, $6)",
        [
          accountId,
          source,
          leaseId,
          nextPageToken,
          checkpoint,
          nextPageToken === null,
        ],
      ),
    fail: (
      { accountId, source },
      leaseId,
      { errorCode, retryAfterSeconds, shouldResetCursor },
    ) =>
      runFenced(
        "select crm_private.fail_google_sync_stream($1, $2, $3, $4, $5, $6)",
        [
          accountId,
          source,
          leaseId,
          errorCode,
          retryAfterSeconds,
          shouldResetCursor,
        ],
      ),
    release: ({ accountId, source }, leaseId) =>
      runFenced("select crm_private.release_google_sync_stream($1, $2, $3)", [
        accountId,
        source,
        leaseId,
      ]),
  };
};

export const sha256Hex = async (value: string): Promise<string> => {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
};

const toEventKey = (
  { accountId, source }: SyncStream,
  providerItemId: string,
): Promise<string> => sha256Hex(`${accountId}:${source}:${providerItemId}`);

const toSelectionKey = (
  source: GoogleSyncSource,
  { gmail, calendar }: SyncSelection,
): Promise<string> =>
  sha256Hex(
    JSON.stringify(
      source === "gmail"
        ? [[...new Set(gmail.labelIds)].sort(), gmail.query ?? ""]
        : [calendar.calendarId],
    ),
  );

// Google's tokens are valid only for the selection they were issued for, so each
// is stored with its selection's key. An empty token stays empty for the store to refuse.
const bindToken = (selectionKey: string, token: string): string =>
  token && `${selectionKey}.${token}`;

const unbindToken = (
  selectionKey: string,
  stored: string | null,
): string | null =>
  stored?.startsWith(`${selectionKey}.`)
    ? stored.slice(selectionKey.length + 1)
    : null;

const bindPosition = (
  selectionKey: string,
  { nextPageToken, checkpoint }: SyncPosition,
): SyncPosition =>
  nextPageToken === null
    ? { nextPageToken, checkpoint: bindToken(selectionKey, checkpoint) }
    : {
        nextPageToken: bindToken(selectionKey, nextPageToken),
        checkpoint: null,
      };

const toRetrySeconds = (
  { reason, retryAfterSeconds = 0 }: SyncFailure<SyncErrorCode>,
  failureCount: number,
): number => {
  if (reason === "cursor_expired") return RESYNC_DELAY_SECONDS;
  const requested = Number.isFinite(retryAfterSeconds)
    ? Math.ceil(retryAfterSeconds)
    : 0;
  return Math.min(
    Math.max(requested, BASE_BACKOFF_SECONDS * 2 ** failureCount),
    MAX_BACKOFF_SECONDS,
  );
};

// Thrown reader and sink errors can quote mail, so only a fixed code leaves here.
const processNextPage = async (
  request: ReadPageRequest,
  leaseId: string,
  { access, cursors, reader, sink }: GoogleSyncDeps,
): Promise<SyncPage | SyncFailure<SyncErrorCode> | "lease_lost"> => {
  const { stream } = request;
  let page: ReadPageResult;
  try {
    const status = await access.connectionStatus(stream.accountEmail);
    if (status === "reconnect_needed") {
      return { ok: false, reason: "access_revoked" };
    }
    if (status !== "connected") return { ok: false, reason: "disconnected" };
    page = await reader.readPage(request);
  } catch {
    return { ok: false, reason: "provider_unavailable" };
  }
  if (!page.ok) return page;

  try {
    const events = await Promise.all(
      page.items.map(async ({ providerItemId, payload }) => ({
        eventKey: await toEventKey(stream, providerItemId),
        providerItemId,
        payload,
      })),
    );
    const written = await cursors.writeUnderLease(stream, leaseId, (query) =>
      sink.processPage(stream, events, query),
    );
    if (written === "lease_lost") return written;
  } catch {
    return { ok: false, reason: "processing_failed" };
  }
  return page;
};

const isPastDeadline = (
  { deadline }: GoogleSyncOptions,
  { now = () => new Date() }: GoogleSyncDeps,
): boolean => deadline !== undefined && now() >= deadline;

const syncStream = async (
  stream: SyncStream,
  options: GoogleSyncOptions,
  deps: GoogleSyncDeps,
): Promise<SyncReport> => {
  const { selection, leaseSeconds, maxPagesPerRun } = options;
  const { cursors } = deps;
  let pages = 0;
  let items = 0;
  const report = (
    outcome: SyncReport["outcome"],
    error?: { errorCode: SyncErrorCode },
  ): SyncReport => ({
    accountId: stream.accountId,
    source: stream.source,
    outcome,
    pages,
    items,
    ...error,
  });

  const claim = await cursors.claim(stream, leaseSeconds);
  if (!claim) return report("skipped");
  const { leaseId } = claim;
  const selectionKey = await toSelectionKey(stream.source, selection);
  const checkpoint = unbindToken(selectionKey, claim.checkpoint);
  let pageToken = unbindToken(selectionKey, claim.pageToken);
  let { failureCount } = claim;

  while (pages < maxPagesPerRun && !isPastDeadline(options, deps)) {
    const page = await processNextPage(
      { stream, selection, checkpoint, pageToken },
      leaseId,
      deps,
    );
    if (page === "lease_lost") return report("lease_lost");
    if (!page.ok) {
      const errorCode = page.reason;
      const recorded = await cursors.fail(stream, leaseId, {
        errorCode,
        retryAfterSeconds: toRetrySeconds(page, failureCount),
        shouldResetCursor: errorCode === "cursor_expired",
      });
      return recorded === "ok"
        ? report("failed", { errorCode })
        : report("lease_lost");
    }

    const advanced = await cursors.advance(
      stream,
      leaseId,
      bindPosition(selectionKey, page),
    );
    if (advanced === "lease_lost") return report("lease_lost");
    pages += 1;
    items += page.items.length;
    if (page.nextPageToken === null) return report("completed");
    pageToken = page.nextPageToken;
    failureCount = 0;
  }
  const released = await cursors.release(stream, leaseId);
  return report(released === "ok" ? "paused" : released);
};

const assertBoundedSelection = ({ gmail, calendar }: SyncSelection) => {
  const hasLabels =
    gmail.labelIds.length > 0 && gmail.labelIds.every((id) => id.trim());
  if (!hasLabels || !calendar.calendarId.trim()) {
    throw new Error("Google sync needs a Gmail label and a calendar");
  }
};

/**
 * Syncs each account and source on its own cursor. A cursor store error does not
 * stop the other streams; it is rethrown in an AggregateError after they finish.
 * A stream that the deadline keeps from starting has no report.
 */
export const runGoogleSync = async (
  options: GoogleSyncOptions,
  deps: GoogleSyncDeps,
): Promise<SyncReport[]> => {
  assertBoundedSelection(options.selection);
  const reports: SyncReport[] = [];
  const storeErrors: unknown[] = [];

  for (const account of options.accounts) {
    const accountEmail = parseAccountEmail(account) ?? account;
    const isDesignated = deps.config.designatedAccounts.includes(accountEmail);
    const accountId = await toAccountId(accountEmail);
    for (const source of GOOGLE_SYNC_SOURCES) {
      if (isPastDeadline(options, deps)) break;
      if (!isDesignated) {
        reports.push({
          accountId,
          source,
          outcome: "not_designated",
          pages: 0,
          items: 0,
        });
        continue;
      }
      try {
        reports.push(
          await syncStream({ accountEmail, accountId, source }, options, deps),
        );
      } catch (error) {
        storeErrors.push(error);
      }
    }
  }

  if (storeErrors.length > 0) {
    throw new AggregateError(storeErrors, "Google sync cursor store failed");
  }
  return reports;
};

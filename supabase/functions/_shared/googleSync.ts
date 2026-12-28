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

/**
 * Resolves only after every event is stored durably. Pages can be delivered
 * again, so an `eventKey` seen before may update its result but never add one.
 */
export type GoogleSyncSink = {
  processPage(stream: SyncStream, events: SyncEvent[]): Promise<void>;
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
};

export type GoogleSyncDeps = {
  config: GoogleConsentConfig;
  reader: GoogleSyncReader;
  access: GoogleSyncAccess;
  sink: GoogleSyncSink;
  cursors: SyncCursorStore;
};

type SqlQuery = (
  text: string,
  params: unknown[],
) => Promise<{ rows: unknown[] }>;

const isLeaseLost = (error: unknown): boolean => {
  // deno-postgres nests the server's error fields under `fields`; PGlite does not.
  const { hint, fields } = (error ?? {}) as {
    hint?: string;
    fields?: { hint?: string };
  };
  return (hint ?? fields?.hint) === LEASE_LOST_HINT;
};

/** `query` must run as the owner of `crm_google_sync_cursors`; `service_role` cannot read `failure_count`. */
export const createSqlSyncCursorStore = (query: SqlQuery): SyncCursorStore => {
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
  };
};

const toEventKey = async (
  { accountId, source }: SyncStream,
  providerItemId: string,
): Promise<string> => {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${accountId}:${source}:${providerItemId}`),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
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
  { access, reader, sink }: GoogleSyncDeps,
): Promise<SyncPage | SyncFailure<SyncErrorCode>> => {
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
    await sink.processPage(stream, events);
  } catch {
    return { ok: false, reason: "processing_failed" };
  }
  return page;
};

const syncStream = async (
  stream: SyncStream,
  { selection, leaseSeconds, maxPagesPerRun }: GoogleSyncOptions,
  deps: GoogleSyncDeps,
): Promise<SyncReport> => {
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
  const { leaseId, checkpoint } = claim;
  let { pageToken, failureCount } = claim;

  while (pages < maxPagesPerRun) {
    const page = await processNextPage(
      { stream, selection, checkpoint, pageToken },
      deps,
    );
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

    const advanced = await cursors.advance(stream, leaseId, page);
    if (advanced === "lease_lost") return report("lease_lost");
    pages += 1;
    items += page.items.length;
    if (page.nextPageToken === null) return report("completed");
    pageToken = page.nextPageToken;
    failureCount = 0;
  }
  return report("paused");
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

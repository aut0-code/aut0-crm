import { z } from "../_vendor/esm/zod.js";
import {
  getGoogleAccess,
  GoogleConsentError,
  type GoogleConsentDeps,
} from "./googleConsent.ts";
import type {
  GoogleSyncReader,
  ReadPageRequest,
  ReadPageResult,
  SyncItem,
} from "./googleSync.ts";

const API_ROOT = "https://gmail.googleapis.com/gmail/v1/users/me/";
const DEFAULT_TIMEOUT_MS = 10_000;
const FIRST_RUN_SECONDS = 30 * 24 * 60 * 60;
const MAX_MESSAGES_PER_PAGE = 50;
const MAX_REQUESTS_IN_FLIGHT = 5;
const MAX_CURSOR_COLUMN_LENGTH = 1024;
const SELECTION_KEY_PREFIX_LENGTH = 65;
const MAX_TOKEN_LENGTH = MAX_CURSOR_COLUMN_LENGTH - SELECTION_KEY_PREFIX_LENGTH;
const METADATA_HEADERS = [
  "From",
  "To",
  "Cc",
  "Bcc",
  "Message-ID",
  "In-Reply-To",
  "Auto-Submitted",
  "Precedence",
  "List-Id",
  "List-Unsubscribe",
  "Subject",
];
// Without a `fields` mask, Google also returns `snippet`, which is body text.
const LABEL_PARAMS = { format: "minimal", fields: "labelIds" };
const METADATA_PARAMS = {
  format: "metadata",
  metadataHeaders: METADATA_HEADERS,
  fields: "id,threadId,labelIds,internalDate,payload/headers",
};
// Google leaves these out of a list unless asked.
const HIDDEN_LABELS = ["SPAM", "TRASH"];
const QUOTA_REASONS = [
  "rateLimitExceeded",
  "userRateLimitExceeded",
  "dailyLimitExceeded",
  "quotaExceeded",
];
const REVOKED_CONSENT_CODES = [
  "reconnect_required",
  "capability_missing",
  "connection_missing",
  "connection_disconnected",
];

const historyIdSchema = z.string().regex(/^\d+$/);
const profileSchema = z.object({ historyId: historyIdSchema });
const messageListSchema = z.object({
  messages: z.array(z.object({ id: z.string() })).default([]),
  nextPageToken: z.string().optional(),
});
const historyListSchema = z.object({
  history: z
    .array(
      z.object({
        messagesAdded: z
          .array(
            z.object({
              message: z.object({
                id: z.string(),
                labelIds: z.array(z.string()).optional(),
              }),
            }),
          )
          .default([]),
      }),
    )
    .default([]),
  historyId: historyIdSchema,
  nextPageToken: z.string().optional(),
});
const messageSchema = z.object({
  id: z.string(),
  threadId: z.string(),
  labelIds: z.array(z.string()).default([]),
  internalDate: z.string(),
  payload: z.object({
    headers: z
      .array(z.object({ name: z.string(), value: z.string() }))
      .default([]),
  }),
});
const messageLabelsSchema = messageSchema.pick({ labelIds: true });
const errorSchema = z.object({
  error: z.object({
    message: z.string().default(""),
    errors: z.array(z.object({ reason: z.string() })).default([]),
  }),
});

const listPositionSchema = z.object({
  mode: z.literal("list"),
  checkpoint: historyIdSchema,
  afterSeconds: z.number().int(),
  gmailPageToken: z.string().nullable(),
});
const historyPositionSchema = z.object({
  mode: z.literal("history"),
  startHistoryId: historyIdSchema,
  checkpoint: historyIdSchema.nullable(),
  gmailPageToken: z.string().nullable(),
  coveredCount: z.number().int().nonnegative(),
});
const positionSchema = z.discriminatedUnion("mode", [
  listPositionSchema,
  historyPositionSchema,
]);

type GmailMessage = z.infer<typeof messageSchema>;
type ListPosition = z.infer<typeof listPositionSchema>;
type HistoryPosition = z.infer<typeof historyPositionSchema>;
type ReadFailure = Omit<Extract<ReadPageResult, { ok: false }>, "ok">;
type GmailResponse = { status: number; headers: Headers; body: string };
type GmailParams = Record<string, string | number | readonly string[] | null>;

export type GmailReaderDeps = {
  /**
   * Returns an access token for the `read_mail` capability, and throws a
   * `GoogleConsentError` when there is none. `rejectedToken` is a token that Google
   * just refused, so it must not be returned again.
   */
  getAccess: (accountId: string, rejectedToken?: string) => Promise<string>;
  fetch: typeof fetch;
  now: () => Date;
  timeoutMs?: number;
};

export const gmailAccess =
  (consentDeps: GoogleConsentDeps): GmailReaderDeps["getAccess"] =>
  async (accountId, rejectedAccessToken) => {
    const { accessToken } = await getGoogleAccess(
      accountId,
      "read_mail",
      consentDeps,
      { rejectedAccessToken },
    );
    return accessToken;
  };

class GmailReadError extends Error {
  readonly failure: ReadFailure;

  constructor(failure: ReadFailure) {
    super(failure.reason);
    this.failure = failure;
  }
}

const fail = (reason: ReadFailure["reason"]) => new GmailReadError({ reason });

const parseJson = <T>(schema: z.ZodType<T>, text: string): T | undefined => {
  try {
    return schema.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
};

const encodePosition = (position: ListPosition | HistoryPosition): string => {
  const token = btoa(JSON.stringify(position));
  if (token.length > MAX_TOKEN_LENGTH) throw fail("provider_unavailable");
  return token;
};

const decodePosition = (pageToken: string): ListPosition | HistoryPosition => {
  let text: string;
  try {
    text = atob(pageToken);
  } catch {
    throw fail("cursor_expired");
  }
  const position = parseJson(positionSchema, text);
  if (!position) throw fail("cursor_expired");
  return position;
};

const toRetryAfterSeconds = (
  headers: Headers,
  message: string,
  now: Date,
): number | undefined => {
  // Gmail often names the time only in the message: "Retry after <ISO date>".
  const value =
    headers.get("Retry-After") ?? /Retry after (\S+Z)/i.exec(message)?.[1];
  if (!value) return undefined;
  if (/^\d+$/.test(value)) return Number(value);
  const seconds = Math.ceil((Date.parse(value) - now.getTime()) / 1000);
  return Number.isNaN(seconds) ? undefined : Math.max(seconds, 0);
};

const toReadError = (
  { status, headers, body }: GmailResponse,
  now: Date,
): GmailReadError => {
  const error = parseJson(errorSchema, body)?.error;
  const isQuota =
    status === 403 &&
    error?.errors.some(({ reason }) => QUOTA_REASONS.includes(reason));
  if (status === 429 || isQuota) {
    const retryAfterSeconds = toRetryAfterSeconds(
      headers,
      error?.message ?? "",
      now,
    );
    return new GmailReadError({
      reason: "rate_limited",
      ...(retryAfterSeconds !== undefined && { retryAfterSeconds }),
    });
  }
  return fail(
    status === 401 || status === 403
      ? "access_revoked"
      : "provider_unavailable",
  );
};

const toUrl = (path: string, params: GmailParams): URL => {
  const url = new URL(path, API_ROOT);
  Object.entries(params).forEach(([name, value]) =>
    [value ?? []]
      .flat()
      .forEach((entry) => url.searchParams.append(name, String(entry))),
  );
  return url;
};

const createGmailClient = (
  accountId: string,
  { getAccess, fetch, now, timeoutMs = DEFAULT_TIMEOUT_MS }: GmailReaderDeps,
) => {
  let initialToken: Promise<string> | undefined;
  let refreshedToken: Promise<string> | undefined;

  const requestToken = async (
    ...args: Parameters<GmailReaderDeps["getAccess"]>
  ): Promise<string> => {
    try {
      return await getAccess(...args);
    } catch (error) {
      const isRevoked =
        error instanceof GoogleConsentError &&
        REVOKED_CONSENT_CODES.includes(error.code);
      throw fail(isRevoked ? "access_revoked" : "provider_unavailable");
    }
  };

  const send = async (
    url: URL,
    token: string,
    cancelled?: AbortSignal,
  ): Promise<GmailResponse> => {
    cancelled?.throwIfAborted();
    const timeout = AbortSignal.timeout(timeoutMs);
    try {
      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
        signal: cancelled ? AbortSignal.any([cancelled, timeout]) : timeout,
      });
      const { status, headers } = response;
      return { status, headers, body: await response.text() };
    } catch {
      throw fail("provider_unavailable");
    }
  };

  return {
    async request(
      path: string,
      params: GmailParams,
      cancelled?: AbortSignal,
    ): Promise<GmailResponse> {
      const url = toUrl(path, params);
      if (!refreshedToken) {
        initialToken ??= requestToken(accountId);
        const token = await initialToken;
        const response = await send(url, token, cancelled);
        if (response.status !== 401) return response;
        cancelled?.throwIfAborted();
        refreshedToken ??= requestToken(accountId, token);
      }
      return send(url, await refreshedToken, cancelled);
    },
    parse<T>(schema: z.ZodType<T>, response: GmailResponse): T {
      if (response.status !== 200) throw toReadError(response, now());
      const parsed = parseJson(schema, response.body);
      if (!parsed) throw fail("provider_unavailable");
      return parsed;
    },
  };
};

type GmailClient = ReturnType<typeof createGmailClient>;

/** The first failure cancels the rest, and nothing is still running when this settles. */
const mapInFlight = async <T, R>(
  items: readonly T[],
  run: (item: T, cancelled: AbortSignal) => Promise<R>,
): Promise<R[]> => {
  const results: R[] = [];
  const batch = new AbortController();
  let next = 0;
  const work = async () => {
    while (next < items.length && !batch.signal.aborted) {
      const index = next;
      next += 1;
      try {
        results[index] = await run(items[index], batch.signal);
      } catch (error) {
        batch.abort(error);
      }
    }
  };
  await Promise.all(Array.from({ length: MAX_REQUESTS_IN_FLIGHT }, work));
  batch.signal.throwIfAborted();
  return results;
};

/**
 * Asks for headers only once a message is known to be selected. `knownLabels`
 * saves the label request for the messages it holds.
 */
const fetchSelectedMessages = async (
  client: GmailClient,
  ids: readonly string[],
  labelIds: readonly string[],
  knownLabels: ReadonlyMap<string, readonly string[] | undefined> = new Map(),
): Promise<GmailMessage[]> => {
  const isSelected = (labels: readonly string[]) =>
    labels.some((label) => labelIds.includes(label));
  const messages = await mapInFlight(ids, async (id, cancelled) => {
    const get = async <T>(schema: z.ZodType<T>, params: GmailParams) => {
      const path = `messages/${encodeURIComponent(id)}`;
      const response = await client.request(path, params, cancelled);
      return response.status === 404 ? null : client.parse(schema, response);
    };
    const known = knownLabels.get(id);
    const labels =
      known ?? (await get(messageLabelsSchema, LABEL_PARAMS))?.labelIds;
    if (!labels || !isSelected(labels)) return null;
    const message = await get(messageSchema, METADATA_PARAMS);
    return message && isSelected(known ?? message.labelIds) ? message : null;
  });
  return messages.filter((message) => message !== null);
};

const toItem = ({
  id,
  threadId,
  labelIds,
  internalDate,
  payload,
}: GmailMessage): SyncItem => ({
  providerItemId: id,
  payload: { id, threadId, labelIds, internalDate, payload },
});

const toPage = (
  messages: readonly GmailMessage[],
  next: ListPosition | HistoryPosition | null,
  checkpoint: string,
): ReadPageResult => ({
  ok: true,
  items: messages.map(toItem),
  ...(next
    ? { nextPageToken: encodePosition(next), checkpoint: null }
    : { nextPageToken: null, checkpoint }),
});

// Google answers 400 to a page token that it no longer accepts.
const isStalePageToken = (
  { status }: GmailResponse,
  { gmailPageToken }: ListPosition | HistoryPosition,
): boolean => status === 400 && gmailPageToken !== null;

const startFirstRun = async (
  client: GmailClient,
  now: Date,
): Promise<ListPosition> => {
  const { historyId } = client.parse(
    profileSchema,
    await client.request("profile", {}),
  );
  return {
    mode: "list",
    checkpoint: historyId,
    afterSeconds: Math.floor(now.getTime() / 1000) - FIRST_RUN_SECONDS,
    gmailPageToken: null,
  };
};

/**
 * Lists every recent message and then checks its labels. A list for one label
 * misses or repeats a message whose labels change while the run is paging.
 */
const readListPage = async (
  client: GmailClient,
  labelIds: readonly string[],
  position: ListPosition,
): Promise<ReadPageResult> => {
  const { checkpoint, afterSeconds, gmailPageToken } = position;
  const response = await client.request("messages", {
    q: `after:${afterSeconds}`,
    includeSpamTrash: String(
      HIDDEN_LABELS.some((label) => labelIds.includes(label)),
    ),
    maxResults: MAX_MESSAGES_PER_PAGE,
    pageToken: gmailPageToken,
  });
  if (isStalePageToken(response, position)) throw fail("cursor_expired");
  const list = client.parse(messageListSchema, response);

  const messages = await fetchSelectedMessages(
    client,
    list.messages.map(({ id }) => id),
    labelIds,
  );
  const next = list.nextPageToken
    ? { ...position, gmailPageToken: list.nextPageToken }
    : null;
  return toPage(messages, next, checkpoint);
};

const readHistoryPage = async (
  client: GmailClient,
  labelIds: readonly string[],
  position: HistoryPosition,
): Promise<ReadPageResult> => {
  const { startHistoryId, gmailPageToken, coveredCount } = position;
  const response = await client.request("history", {
    startHistoryId,
    historyTypes: "messageAdded",
    maxResults: MAX_MESSAGES_PER_PAGE,
    pageToken: gmailPageToken,
  });
  if (response.status === 404 || isStalePageToken(response, position)) {
    throw fail("cursor_expired");
  }
  const list = client.parse(historyListSchema, response);
  // The first page's id also covers what arrives while later pages are read.
  const checkpoint = position.checkpoint ?? list.historyId;

  // Google does not promise `labelIds` here.
  const historyLabels = new Map(
    list.history
      .flatMap(({ messagesAdded }) => messagesAdded)
      .map(({ message }) => [message.id, message.labelIds]),
  );
  const end = coveredCount + MAX_MESSAGES_PER_PAGE;
  const messages = await fetchSelectedMessages(
    client,
    [...historyLabels.keys()].slice(coveredCount, end),
    labelIds,
    historyLabels,
  );

  const nextGmailPage = list.nextPageToken
    ? {
        ...position,
        checkpoint,
        gmailPageToken: list.nextPageToken,
        coveredCount: 0,
      }
    : null;
  const next =
    end < historyLabels.size
      ? { ...position, checkpoint, coveredCount: end }
      : nextGmailPage;
  return toPage(messages, next, checkpoint);
};

const readGmailPage = async (
  { stream, selection, checkpoint, pageToken }: ReadPageRequest,
  deps: GmailReaderDeps,
): Promise<ReadPageResult> => {
  // The history API cannot apply a search query, so later runs would read too much.
  if (stream.source !== "gmail" || selection.gmail.query) {
    throw fail("provider_unavailable");
  }
  const { labelIds } = selection.gmail;
  const stored = pageToken === null ? null : decodePosition(pageToken);
  const client = createGmailClient(stream.accountId, deps);

  if (stored?.mode === "list") return readListPage(client, labelIds, stored);
  if (stored) return readHistoryPage(client, labelIds, stored);
  if (checkpoint === null) {
    const start = await startFirstRun(client, deps.now());
    return readListPage(client, labelIds, start);
  }
  return readHistoryPage(client, labelIds, {
    mode: "history",
    startHistoryId: checkpoint,
    checkpoint: null,
    gmailPageToken: null,
    coveredCount: 0,
  });
};

/**
 * Reads the metadata of selected messages: those of the last 30 days on a first
 * run, then those added since the checkpoint. It never asks for a message body.
 */
export const createGmailReader = (deps: GmailReaderDeps): GoogleSyncReader => ({
  async readPage(request) {
    try {
      return await readGmailPage(request, deps);
    } catch (error) {
      if (error instanceof GmailReadError) {
        return { ok: false, ...error.failure };
      }
      throw error;
    }
  },
});

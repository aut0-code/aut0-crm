import { z } from "../_vendor/esm/zod.js";
import { GoogleConsentError } from "./googleConsent.ts";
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
// Without a mask, Google also returns `snippet`, which is body text.
const MESSAGE_FIELDS =
  "id,threadId,labelIds,historyId,internalDate,payload/headers";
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
  historyId: historyIdSchema,
  internalDate: z.string(),
  payload: z.object({
    headers: z
      .array(z.object({ name: z.string(), value: z.string() }))
      .default([]),
  }),
});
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
  labelIndex: z.number().int().nonnegative(),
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

const encodePosition = (position: ListPosition | HistoryPosition): string =>
  btoa(JSON.stringify(position));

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

  const send = async (url: URL, token: string): Promise<GmailResponse> => {
    try {
      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(timeoutMs),
      });
      const { status, headers } = response;
      return { status, headers, body: await response.text() };
    } catch {
      throw fail("provider_unavailable");
    }
  };

  return {
    async request(path: string, params: GmailParams): Promise<GmailResponse> {
      const url = toUrl(path, params);
      if (!refreshedToken) {
        initialToken ??= requestToken(accountId);
        const token = await initialToken;
        const response = await send(url, token);
        if (response.status !== 401) return response;
        refreshedToken ??= requestToken(accountId, token);
      }
      return send(url, await refreshedToken);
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

const mapInFlight = async <T, R>(
  items: readonly T[],
  run: (item: T) => Promise<R>,
): Promise<R[]> => {
  const results: R[] = [];
  let next = 0;
  const work = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      try {
        results[index] = await run(items[index]);
      } catch (error) {
        next = items.length;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: MAX_REQUESTS_IN_FLIGHT }, work));
  return results;
};

const fetchMessages = async (
  client: GmailClient,
  ids: readonly string[],
): Promise<GmailMessage[]> => {
  const messages = await mapInFlight(ids, async (id) => {
    const response = await client.request(
      `messages/${encodeURIComponent(id)}`,
      {
        format: "metadata",
        metadataHeaders: METADATA_HEADERS,
        fields: MESSAGE_FIELDS,
      },
    );
    return response.status === 404
      ? null
      : client.parse(messageSchema, response);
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
    labelIndex: 0,
    gmailPageToken: null,
  };
};

/** Reads one label at a time, because Gmail lists only messages that have every label asked for. */
const readListPage = async (
  client: GmailClient,
  labelIds: readonly string[],
  position: ListPosition,
): Promise<ReadPageResult> => {
  const { checkpoint, afterSeconds, labelIndex, gmailPageToken } = position;
  if (labelIndex >= labelIds.length) throw fail("cursor_expired");
  const response = await client.request("messages", {
    labelIds: labelIds[labelIndex],
    q: `after:${afterSeconds}`,
    maxResults: MAX_MESSAGES_PER_PAGE,
    pageToken: gmailPageToken,
  });
  if (isStalePageToken(response, position)) throw fail("cursor_expired");
  const list = client.parse(messageListSchema, response);

  const earlierLabels = labelIds.slice(0, labelIndex);
  // A message that changed during the run may have gained its earlier label after that label was listed.
  const wasListedEarlier = (message: GmailMessage) =>
    earlierLabels.some((label) => message.labelIds.includes(label)) &&
    BigInt(message.historyId) <= BigInt(checkpoint);
  const messages = await fetchMessages(
    client,
    list.messages.map(({ id }) => id),
  );

  const nextLabel =
    labelIndex + 1 < labelIds.length
      ? { ...position, labelIndex: labelIndex + 1, gmailPageToken: null }
      : null;
  const next = list.nextPageToken
    ? { ...position, gmailPageToken: list.nextPageToken }
    : nextLabel;
  return toPage(
    messages.filter((message) => !wasListedEarlier(message)),
    next,
    checkpoint,
  );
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

  // Google does not promise `labelIds` here, so the fetched message decides when they are missing.
  const historyLabels = new Map(
    list.history
      .flatMap(({ messagesAdded }) => messagesAdded)
      .map(({ message }) => [message.id, message.labelIds]),
  );
  const isSelected = (labels: readonly string[]) =>
    labels.some((label) => labelIds.includes(label));
  const end = coveredCount + MAX_MESSAGES_PER_PAGE;
  const ids = [...historyLabels.keys()]
    .slice(coveredCount, end)
    .filter((id) => isSelected(historyLabels.get(id) ?? labelIds));
  const messages = await fetchMessages(client, ids);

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
  return toPage(
    messages.filter((message) =>
      isSelected(historyLabels.get(message.id) ?? message.labelIds),
    ),
    next,
    checkpoint,
  );
};

const readGmailPage = async (
  { stream, selection, checkpoint, pageToken }: ReadPageRequest,
  deps: GmailReaderDeps,
): Promise<ReadPageResult> => {
  // The history API cannot apply a search query, so later runs would read too much.
  if (stream.source !== "gmail" || selection.gmail.query) {
    throw fail("provider_unavailable");
  }
  // Page tokens hold a label's index, and a selection is the same in any label order.
  const labelIds = [...new Set(selection.gmail.labelIds)].sort();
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

import { setTimeout as delay } from "node:timers/promises";

/** Marks every synthetic subject, body, snippet and provider error, so a leak is easy to find. */
export const SYNTHETIC_MARKER = "SYNTH-SENSITIVE";
export const SYNTHETIC_SENDER = "jane@clinic.example.test";

const API_ROOT = "/gmail/v1/users/me/";

type StoredMessage = {
  id: string;
  labelIds: string[];
  receivedAt: number;
  historyId: number;
};

type HistoryRecord = { id: number; added: string[] };

export type FakeGmailRequest = { url: URL; path: string; token: string };

type Handler = (signal: AbortSignal) => Response | Promise<Response>;
type Interception = { path: RegExp; handler: Handler };

const json = (body: unknown, status = 200, headers: HeadersInit = {}) =>
  new Response(JSON.stringify(body), { status, headers });

export const googleError = (
  status: number,
  {
    reason = "backendError",
    message = "",
    headers = {},
  }: { reason?: string; message?: string; headers?: HeadersInit } = {},
): Response => {
  const text = `${SYNTHETIC_MARKER} ${SYNTHETIC_SENDER} ${message}`;
  return json(
    {
      error: {
        code: status,
        message: text,
        errors: [{ domain: "global", reason, message: text }],
      },
    },
    status,
    headers,
  );
};

/** Settles only when the caller gives up on the request. */
export const hang: Handler = (signal) =>
  new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason));
  });

const messageHeaders = (id: string) => [
  { name: "From", value: `Synthetic Person <${SYNTHETIC_SENDER}>` },
  { name: "To", value: "sales@example.test" },
  { name: "Subject", value: `${SYNTHETIC_MARKER} subject` },
  { name: "Message-ID", value: `<${id}@mail.example.test>` },
  { name: "X-Synthetic-Route", value: SYNTHETIC_MARKER },
];

const renderMessage = (
  { id, labelIds, receivedAt, historyId }: StoredMessage,
  params: URLSearchParams,
) => {
  const wanted = params
    .getAll("metadataHeaders")
    .map((name) => name.toLowerCase());
  const isMetadata = params.get("format") === "metadata";
  const headers = messageHeaders(id).filter(
    ({ name }) => !isMetadata || wanted.includes(name.toLowerCase()),
  );
  const content = { data: `${SYNTHETIC_MARKER} body` };
  const message = {
    id,
    threadId: id,
    labelIds,
    historyId: String(historyId),
    internalDate: String(receivedAt),
    snippet: `${SYNTHETIC_MARKER} snippet`,
    payload: isMetadata
      ? { mimeType: "text/plain", headers }
      : { mimeType: "text/plain", headers, body: content, parts: [content] },
  };
  const fields = params.get("fields")?.split(",");
  if (!fields) return message;
  const picked = Object.fromEntries(
    Object.entries(message).filter(([key]) => fields.includes(key)),
  );
  return fields.includes("payload/headers")
    ? { ...picked, payload: { headers } }
    : picked;
};

/** An in-memory mailbox behind the Gmail REST endpoints that the reader calls. */
export const createFakeGmail = ({ hasHistoryLabels = false } = {}) => {
  const messages = new Map<string, StoredMessage>();
  const history: HistoryRecord[] = [];
  const requests: FakeGmailRequest[] = [];
  let interceptions: Interception[] = [];
  let onRequest: (request: FakeGmailRequest) => void = () => {};
  let acceptedToken = "token-1";
  let pageLimit = Infinity;
  let historyId = 1000;
  let oldestHistoryId = 0;
  let delivered = 0;
  let inFlight = 0;
  let peakInFlight = 0;

  const record = (added: string[]) => {
    historyId += 1;
    history.push({ id: historyId, added });
    return historyId;
  };

  const listMessages = (params: URLSearchParams): Response => {
    const after = /^after:(\d+)$/.exec(params.get("q") ?? "")?.[1];
    const [issuedFor, anchor] = params.get("pageToken")?.split("_") ?? [];
    if (!after || (issuedFor && issuedFor !== after)) return googleError(400);
    const labelIds = params.getAll("labelIds");
    const hidden =
      params.get("includeSpamTrash") === "true" ? [] : ["SPAM", "TRASH"];
    const sortKey = ({ id, receivedAt }: StoredMessage) => `${receivedAt}${id}`;
    const matches = [...messages.values()]
      .filter((message) => message.receivedAt > Number(after) * 1000)
      .filter((message) =>
        labelIds.every((label) => message.labelIds.includes(label)),
      )
      .filter(
        (message) => !hidden.some((label) => message.labelIds.includes(label)),
      )
      .filter((message) => !anchor || sortKey(message) < anchor)
      .sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : -1));
    const page = matches.slice(
      0,
      Math.min(pageLimit, Number(params.get("maxResults") ?? 100)),
    );
    const last = page.at(-1);
    return json({
      ...(page.length > 0 && {
        messages: page.map(({ id }) => ({ id, threadId: id })),
      }),
      ...(last &&
        page.length < matches.length && {
          nextPageToken: `${after}_${sortKey(last)}`,
        }),
    });
  };

  const listHistory = (params: URLSearchParams): Response => {
    const start = Number(params.get("startHistoryId"));
    if (start < oldestHistoryId) return googleError(404);
    const from = Number(params.get("pageToken") ?? start);
    const matches = history.filter(
      ({ id, added }) => id > from && added.length > 0,
    );
    const page = matches.slice(0, Number(params.get("maxResults") ?? 100));
    return json({
      ...(page.length > 0 && {
        history: page.map(({ id, added }) => ({
          id: String(id),
          messagesAdded: added.map((messageId) => ({
            message: {
              id: messageId,
              threadId: messageId,
              ...(hasHistoryLabels && {
                labelIds: messages.get(messageId)?.labelIds,
              }),
            },
          })),
        })),
      }),
      ...(page.length < matches.length && {
        nextPageToken: String(page.at(-1)?.id),
      }),
      historyId: String(historyId),
    });
  };

  const route = ({ url, path }: FakeGmailRequest): Response => {
    if (path === "profile") {
      return json({
        emailAddress: "sales@example.test",
        historyId: String(historyId),
      });
    }
    if (path === "messages") return listMessages(url.searchParams);
    if (path === "history") return listHistory(url.searchParams);
    const message = messages.get(path.replace("messages/", ""));
    return message
      ? json(renderMessage(message, url.searchParams))
      : googleError(404);
  };

  const respond = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const authorization = new Headers(init?.headers).get("Authorization") ?? "";
    const request = {
      url,
      path: url.pathname.replace(API_ROOT, ""),
      token: authorization.replace("Bearer ", ""),
    };
    requests.push(request);
    onRequest(request);
    await delay(1, undefined, { signal: init?.signal ?? undefined });
    if (request.token !== acceptedToken) return googleError(401);
    const interception = interceptions.find(({ path }) =>
      path.test(request.path),
    );
    if (!interception) return route(request);
    interceptions = interceptions.filter((entry) => entry !== interception);
    return interception.handler(init?.signal ?? new AbortController().signal);
  };

  const fakeFetch: typeof fetch = async (input, init) => {
    inFlight += 1;
    peakInFlight = Math.max(peakInFlight, inFlight);
    try {
      return await respond(input, init);
    } finally {
      inFlight -= 1;
    }
  };

  return {
    fetch: fakeFetch,
    requests,
    get historyId() {
      return String(historyId);
    },
    get inFlight() {
      return inFlight;
    },
    get peakInFlight() {
      return peakInFlight;
    },
    /** Puts all `count` messages into one history record. */
    deliver(labelIds: string[], receivedAt: Date, count = 1): string[] {
      const ids = Array.from({ length: count }, () => {
        delivered += 1;
        return `18c${delivered.toString(16).padStart(13, "0")}`;
      });
      const added = record(ids);
      ids.forEach((id) =>
        messages.set(id, {
          id,
          labelIds,
          receivedAt: receivedAt.getTime(),
          historyId: added,
        }),
      );
      return ids;
    },
    relabel(id: string, labelIds: string[]) {
      const message = messages.get(id);
      if (!message) throw new Error("No such synthetic message");
      messages.set(id, { ...message, labelIds, historyId: record([]) });
    },
    remove(id: string) {
      messages.delete(id);
      record([]);
    },
    expireHistory() {
      oldestHistoryId = historyId + 1;
    },
    acceptOnly(token: string) {
      acceptedToken = token;
    },
    /** Lists fewer messages per page than `maxResults` asks for, as Gmail may. */
    limitPages(size: number) {
      pageLimit = size;
    },
    /** Answers the next request whose path matches instead of the mailbox. */
    interceptNext(path: RegExp, handler: Handler) {
      interceptions = [...interceptions, { path, handler }];
    },
    onRequest(hook: (request: FakeGmailRequest) => void) {
      onRequest = hook;
    },
  };
};

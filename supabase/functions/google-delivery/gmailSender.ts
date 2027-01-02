import { z } from "../_vendor/esm/zod.js";
import {
  getGoogleAccess,
  GoogleConsentError,
  type GoogleConsentDeps,
  type GoogleConsentErrorCode,
} from "../_shared/googleConsent.ts";
import { sha256Hex } from "../_shared/googleSync.ts";
import { TransportRejectedError } from "../_shared/outbox.ts";
import { MAX_FUTURE_SKEW_MS } from "../_shared/salesPrivacy.ts";

const MESSAGES_URL = "https://gmail.googleapis.com/gmail/v1/users/me/messages";
const MESSAGE_LINK_PREFIX = "https://mail.google.com/mail/u/0/#all/";
const SENT_LABEL = "SENT";
// Gmail replaces a Message-ID that a client sets, so the key has its own header.
// The short name keeps the line within MAX_LINE_LENGTH.
const DELIVERY_KEY_HEADER = "X-Aut0-Ref";
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_CLOCK_SKEW_MS = 5_000;
const DEFAULT_MAX_CANDIDATES = 100;

const MAX_ADDRESS_LENGTH = 254;
const MAX_LINE_LENGTH = 76;
// RFC 2047 allows 76 characters in a line that holds an encoded-word. 39 bytes
// make a word of 64, which leaves room for "Subject: ".
const MAX_ENCODED_WORD_BYTES = 39;
const ADDRESS = /^[\w.!#$%&'*+/=?^`{|}~-]+@[a-z\d-]+(?:\.[a-z\d-]+)+$/i;
const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;
const NAME_SPECIALS = /[()<>@,;:\\".[\]]/;
const QUOTED_OR_COMMENT = /"(?:[^"\\]|\\.)*"|\((?:[^()\\]|\\.)*\)/g;
// A name that Gmail decoded can hold an unquoted comma or at sign, but only
// another mailbox has an at sign with a separator after it.
const MAILBOX_BEFORE_LAST = /@[^,;]*[,;]/;

const REJECTION_CODES: ReadonlyMap<number, string> = new Map([
  [400, "gmail_bad_request"],
  [401, "gmail_unauthorized"],
  [403, "gmail_forbidden"],
  [404, "gmail_not_found"],
  [422, "gmail_unprocessable"],
  [429, "gmail_rate_limited"],
]);
const NO_ACCESS_CODES: readonly GoogleConsentErrorCode[] = [
  "connection_missing",
  "connection_disconnected",
  "reconnect_required",
  "capability_missing",
  "account_not_designated",
  "scope_insufficient",
  "scope_excessive",
];

const gmailIdSchema = z.string().regex(/^[\w-]{1,256}$/);
const acceptedSchema = z.object({ id: gmailIdSchema, threadId: gmailIdSchema });
const messageSchema = acceptedSchema.extend({
  labelIds: z.array(z.string()).optional(),
  internalDate: z.string().regex(/^\d{1,15}$/),
  payload: z.object({
    headers: z
      .array(z.object({ name: z.string(), value: z.string() }))
      .default([]),
  }),
});
const messageListSchema = z.object({
  messages: z.array(z.object({ id: gmailIdSchema })).default([]),
  nextPageToken: z.string().optional(),
});

type GmailMessage = z.infer<typeof messageSchema>;
type GmailResponse = { status: number; body: string | null };

export type RawPlainTextEmailInput = {
  from: string;
  to: string;
  fromName?: string | null;
  toName?: string | null;
  subject: string;
  body: string;
  /** Names the delivery attempt, so that `findSentMessage` can tell its message from a similar one. */
  deliveryKey: string;
};

export type SendMessageInput = RawPlainTextEmailInput & { accountId: string };

export type FindSentMessageInput = {
  accountId: string;
  to: string;
  subject: string;
  deliveryKey: string;
  claimedAt: Date;
  /** Defaults to now. */
  windowEnd?: Date;
  clockSkewMs?: number;
  maxCandidates?: number;
};

export type SentMessageMetadata = {
  rfcMessageId: string;
  internalDate: string;
  sourceEventId: string;
  occurredAt: string;
  sourceUrl: string;
};

export type SentMessageMatch = {
  messageId: string;
  threadId: string;
  metadata: SentMessageMetadata;
};

/** `metadata` is null when Gmail accepted the message but could not be read afterwards. */
export type SendMessageResult = Omit<SentMessageMatch, "metadata"> & {
  metadata: SentMessageMetadata | null;
};

export type GmailSenderDeps = {
  /**
   * Returns an access token, and throws a `GoogleConsentError` when there is
   * none. `rejectedAccessToken` is a token that Google just refused.
   */
  getAccess: (
    accountId: string,
    rejectedAccessToken?: string,
  ) => Promise<string>;
  fetch: typeof fetch;
  now?: () => Date;
  timeoutMs?: number;
};

export type GmailSender = {
  /**
   * Throws `TransportRejectedError` only when Gmail definitely did not accept
   * the message, and `GmailDeliveryUnknownError` otherwise.
   */
  sendMessage: (
    input: SendMessageInput,
    signal?: AbortSignal,
  ) => Promise<SendMessageResult>;
  /**
   * Looks for a message that an earlier attempt may have sent, and never sends.
   * Returns null only after a complete search, and throws
   * `GmailDeliveryUnknownError` when it could not finish one.
   */
  findSentMessage: (
    input: FindSentMessageInput,
    signal?: AbortSignal,
  ) => Promise<SentMessageMatch | null>;
};

const UNKNOWN_MESSAGES = {
  acceptance_unknown: "It is unknown whether Gmail accepted the message",
  search_failed: "Sent mail could not be searched",
} as const;

/** Carries no cause, because the original error can quote addresses or content. */
export class GmailDeliveryUnknownError extends Error {
  readonly code: keyof typeof UNKNOWN_MESSAGES;

  constructor(code: keyof typeof UNKNOWN_MESSAGES) {
    super(UNKNOWN_MESSAGES[code]);
    this.code = code;
  }
}

export const gmailSendAccess =
  (consentDeps: GoogleConsentDeps): GmailSenderDeps["getAccess"] =>
  async (accountId, rejectedAccessToken) => {
    const { accessToken } = await getGoogleAccess(
      accountId,
      "send_mail",
      consentDeps,
      { rejectedAccessToken },
    );
    return accessToken;
  };

const isAddress = (value: string): boolean =>
  value.length <= MAX_ADDRESS_LENGTH && ADDRESS.test(value);

const sanitizeHeaderText = (text: string): string =>
  text
    .replace(/[\r\n]+/g, " ")
    .replace(/\p{Cc}/gu, "")
    .trim();

const toBase64 = (text: string): string => {
  let binary = "";
  for (const byte of new TextEncoder().encode(text)) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
};

const fromBase64 = (encoded: string): string =>
  new TextDecoder("utf-8", { ignoreBOM: true }).decode(
    Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0)),
  );

/** Splits between code points, because each encoded-word must decode on its own. */
const toEncodedWords = (text: string): string => {
  const chunks = [""];
  let size = 0;
  for (const char of text) {
    const charSize = new TextEncoder().encode(char).length;
    if (size + charSize > MAX_ENCODED_WORD_BYTES) {
      chunks.push("");
      size = 0;
    }
    chunks[chunks.length - 1] += char;
    size += charSize;
  }
  return chunks.map((chunk) => `=?UTF-8?B?${toBase64(chunk)}?=`).join("\r\n ");
};

const fitsOnLine = (line: string): boolean =>
  PRINTABLE_ASCII.test(line) &&
  !line.includes("=?") &&
  line.length <= MAX_LINE_LENGTH;

const toSubjectHeader = (rawSubject: string): string => {
  const subject = sanitizeHeaderText(rawSubject);
  const line = `Subject: ${subject}`;
  return fitsOnLine(line) ? line : `Subject: ${toEncodedWords(subject)}`;
};

const toMailboxHeader = (
  field: "From" | "To",
  address: string,
  rawName?: string | null,
): string => {
  const name = sanitizeHeaderText(rawName ?? "");
  if (!name) return `${field}: ${address}`;
  const phrase = NAME_SPECIALS.test(name)
    ? `"${name.replace(/["\\]/g, "\\$&")}"`
    : name;
  const line = `${field}: ${phrase} <${address}>`;
  return fitsOnLine(line)
    ? line
    : `${field}: ${toEncodedWords(name)}\r\n <${address}>`;
};

/** Returns the base64url form that Gmail's `raw` field takes. */
export const buildRawPlainTextEmail = ({
  from,
  to,
  fromName,
  toName,
  subject,
  body,
  deliveryKey,
}: RawPlainTextEmailInput): string => {
  if (!isAddress(from) || !isAddress(to)) {
    throw new TransportRejectedError("invalid_message");
  }
  const bodyLines = toBase64(body).match(/.{1,76}/g) ?? [];
  const message = [
    toMailboxHeader("From", from, fromName),
    toMailboxHeader("To", to, toName),
    toSubjectHeader(subject),
    `${DELIVERY_KEY_HEADER}: ${deliveryKey}`,
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    ...bodyLines,
  ].join("\r\n");
  return btoa(message)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
};

const parseOk = <T>(
  schema: z.ZodType<T>,
  { status, body }: GmailResponse,
): T | undefined => {
  if (status !== 200 || body === null) return undefined;
  try {
    return schema.safeParse(JSON.parse(body)).data;
  } catch {
    return undefined;
  }
};

const toUrl = (path: string, params: [string, string][]): string =>
  `${MESSAGES_URL}${path}?${new URLSearchParams(params)}`;

// Without a `fields` mask, Gmail also returns `snippet`, which is body text.
const toMetadataUrl = (
  id: string,
  headers: string[],
  extraFields: string[] = [],
): string =>
  toUrl(`/${encodeURIComponent(id)}`, [
    ["format", "metadata"],
    ...headers.map((name): [string, string] => ["metadataHeaders", name]),
    [
      "fields",
      [
        "id",
        "threadId",
        ...extraFields,
        "internalDate",
        "payload/headers",
      ].join(","),
    ],
  ]);

const createGmailClient = (
  accountId: string,
  { getAccess, fetch, timeoutMs = DEFAULT_TIMEOUT_MS }: GmailSenderDeps,
  signal?: AbortSignal,
) => {
  let token: string | undefined;

  const call = async (
    url: string,
    accessToken: string,
    json?: string,
  ): Promise<GmailResponse> => {
    signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(timeoutMs);
    const response = await fetch(url, {
      method: json === undefined ? "GET" : "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(json !== undefined && { "Content-Type": "application/json" }),
      },
      body: json,
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    const body = await response.text().catch(() => null);
    return { status: response.status, body };
  };

  return async (url: string, json?: string): Promise<GmailResponse> => {
    token ??= await getAccess(accountId);
    const response = await call(url, token, json);
    if (response.status !== 401) return response;
    signal?.throwIfAborted();
    token = await getAccess(accountId, token);
    return call(url, token, json);
  };
};

type GmailClient = ReturnType<typeof createGmailClient>;

const headerValues = ({ payload }: GmailMessage, name: string): string[] =>
  payload.headers
    .filter((header) => header.name.toLowerCase() === name)
    .map(({ value }) => value.trim())
    .filter(Boolean);

const toMatch = async (
  message: GmailMessage,
  now: Date,
): Promise<SentMessageMatch | null> => {
  const { id, threadId, internalDate } = message;
  const [rfcMessageId] = headerValues(message, "message-id");
  const sentAt = Number(internalDate);
  if (!rfcMessageId || sentAt > now.getTime() + MAX_FUTURE_SKEW_MS) return null;
  return {
    messageId: id,
    threadId,
    metadata: {
      rfcMessageId,
      internalDate,
      sourceEventId: await sha256Hex(rfcMessageId),
      occurredAt: new Date(sentAt).toISOString(),
      sourceUrl: `${MESSAGE_LINK_PREFIX}${id}`,
    },
  };
};

const postMessage = async (client: GmailClient, raw: string) => {
  let response: GmailResponse;
  try {
    response = await client(`${MESSAGES_URL}/send`, JSON.stringify({ raw }));
  } catch (error) {
    const hasNoAccess =
      error instanceof GoogleConsentError &&
      NO_ACCESS_CODES.includes(error.code);
    throw hasNoAccess
      ? new TransportRejectedError("google_access_revoked")
      : new GmailDeliveryUnknownError("acceptance_unknown");
  }
  const rejectionCode = REJECTION_CODES.get(response.status);
  if (rejectionCode) throw new TransportRejectedError(rejectionCode);
  const accepted = parseOk(acceptedSchema, response);
  if (!accepted) throw new GmailDeliveryUnknownError("acceptance_unknown");
  return accepted;
};

const tryReadBack = async (
  client: GmailClient,
  { id, threadId }: z.infer<typeof acceptedSchema>,
  now: () => Date,
): Promise<SentMessageMetadata | null> => {
  try {
    const url = toMetadataUrl(id, ["Message-ID"]);
    const message = parseOk(messageSchema, await client(url));
    if (message?.id !== id || message.threadId !== threadId) return null;
    return (await toMatch(message, now()))?.metadata ?? null;
  } catch {
    return null;
  }
};

const decodeEncodedWords = (text: string): string => {
  try {
    return text
      .replace(/\?=\s+(?==\?)/g, "?=")
      .replace(/=\?UTF-8\?B\?([^?]*)\?=/gi, (_, encoded: string) =>
        fromBase64(encoded),
      );
  } catch {
    return text;
  }
};

const unfold = (value: string): string => value.replace(/\r?\n(?=[ \t])/g, "");

const hasRawOrDecodedSubject = (
  message: GmailMessage,
  subject: string,
): boolean => {
  const value = unfold(headerValues(message, "subject")[0] ?? "");
  return [value, decodeEncodedWords(value)].includes(
    sanitizeHeaderText(subject),
  );
};

const hasDeliveryKey = (message: GmailMessage, deliveryKey: string): boolean =>
  headerValues(message, DELIVERY_KEY_HEADER.toLowerCase()).includes(
    deliveryKey,
  );

const isOnlyTo = (message: GmailMessage, address: string): boolean => {
  const [to, ...otherTo] = headerValues(message, "to");
  const copied = ["cc", "bcc"].flatMap((name) => headerValues(message, name));
  if (!to || otherTo.length > 0 || copied.length > 0) return false;
  const mailbox = unfold(to).replace(QUOTED_OR_COMMENT, '""').toLowerCase();
  if (mailbox === address) return true;
  const bracketed = `<${address}>`;
  return (
    mailbox.endsWith(bracketed) &&
    !MAILBOX_BEFORE_LAST.test(mailbox.slice(0, -bracketed.length))
  );
};

/** Gmail lists the newest first, so a partial list can lack the earliest match. */
const listSentTo = async (
  client: GmailClient,
  address: string,
  afterSeconds: number,
  maxCandidates: number,
): Promise<string[]> => {
  let ids: string[] = [];
  let pageToken: string | undefined;
  do {
    const url = toUrl("", [
      ["labelIds", SENT_LABEL],
      ["q", `to:${address} after:${afterSeconds}`],
      ["maxResults", String(maxCandidates)],
      ["fields", "messages/id,nextPageToken"],
      ...(pageToken ? [["pageToken", pageToken] as [string, string]] : []),
    ]);
    const listed = parseOk(messageListSchema, await client(url));
    if (!listed) throw new Error("Unreadable list");
    ids = [...ids, ...listed.messages.map(({ id }) => id)];
    pageToken = listed.nextPageToken;
    const canContinue =
      listed.messages.length > 0 && ids.length < maxCandidates;
    if (pageToken && !canContinue) throw new Error("Incomplete search");
  } while (pageToken);
  return ids;
};

const readCandidates = async (
  client: GmailClient,
  ids: string[],
): Promise<GmailMessage[]> => {
  const messages: GmailMessage[] = [];
  for (const id of ids) {
    const response = await client(
      toMetadataUrl(
        id,
        ["To", "Cc", "Bcc", "Subject", "Message-ID", DELIVERY_KEY_HEADER],
        ["labelIds"],
      ),
    );
    if (response.status === 404) continue;
    const message = parseOk(messageSchema, response);
    if (!message) throw new Error("Unreadable message");
    messages.push(message);
  }
  return messages;
};

const findInSentMail = async (
  client: GmailClient,
  {
    to,
    subject,
    deliveryKey,
    claimedAt,
    windowEnd,
    clockSkewMs = DEFAULT_CLOCK_SKEW_MS,
    maxCandidates = DEFAULT_MAX_CANDIDATES,
  }: FindSentMessageInput,
  now: Date,
): Promise<SentMessageMatch | null> => {
  if (!isAddress(to)) throw new Error("Invalid recipient");
  const address = to.toLowerCase();
  const earliest = claimedAt.getTime() - clockSkewMs;
  const latest = (windowEnd ?? now).getTime() + clockSkewMs;
  const ids = await listSentTo(
    client,
    address,
    // Gmail compares whole seconds, so the query starts one second early.
    Math.floor(earliest / 1000) - 1,
    maxCandidates,
  );
  const messages = await readCandidates(client, ids);

  const sentAt = ({ internalDate }: GmailMessage) => Number(internalDate);
  const matches = messages
    .filter(({ labelIds }) => labelIds?.includes(SENT_LABEL) ?? true)
    .filter((message) => sentAt(message) >= earliest)
    .filter((message) => sentAt(message) <= latest)
    .filter((message) => hasDeliveryKey(message, deliveryKey))
    .filter((message) => isOnlyTo(message, address))
    .filter((message) => hasRawOrDecodedSubject(message, subject))
    .sort((a, b) => sentAt(a) - sentAt(b));
  for (const message of matches) {
    const match = await toMatch(message, now);
    if (match) return match;
  }
  return null;
};

export const createGmailSender = (deps: GmailSenderDeps): GmailSender => {
  const { now = () => new Date() } = deps;
  return {
    async sendMessage({ accountId, ...email }, signal) {
      const raw = buildRawPlainTextEmail(email);
      const client = createGmailClient(accountId, deps, signal);
      const accepted = await postMessage(client, raw);
      return {
        messageId: accepted.id,
        threadId: accepted.threadId,
        metadata: await tryReadBack(client, accepted, now),
      };
    },
    async findSentMessage(input, signal) {
      const client = createGmailClient(input.accountId, deps, signal);
      try {
        return await findInSentMail(client, input, now());
      } catch {
        throw new GmailDeliveryUnknownError("search_failed");
      }
    },
  };
};

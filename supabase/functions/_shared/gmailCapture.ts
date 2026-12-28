import { z } from "npm:zod@^4.3.6";
import {
  sha256Hex,
  type GoogleSyncSink,
  type SyncEvent,
  type SyncStream,
} from "./googleSync.ts";
import {
  MAX_FUTURE_SKEW_MS,
  type Direction,
  type ParticipantRef,
  type SalesSummaryRecord,
} from "./salesPrivacy.ts";

const ACTIVITY_SOURCE = "gmail";
const ACTIVITY_CHANNEL = "email";
const MESSAGE_URL_PREFIX = "https://mail.google.com/mail/u/0/#all/";
const SENT_LABEL = "SENT";
const EXCLUDED_LABELS = ["DRAFT", "SPAM", "TRASH"];

const QUOTED_OR_COMMENT = /"(?:[^"\\]|\\.)*"|\((?:[^()\\]|\\.)*\)/g;
const GROUP_LABEL = /^[^@<>]*:/;
const MAILBOX = /^(?:[^<>]*<([^<>]*)>|([^<>]*))$/;
const ADDRESS = /^[^\s@\p{Cc}]+@[^\s@\p{Cc}]+$/u;

const SUMMARIES = {
  inbound: {
    first: "Received a sales email",
    reply: "Received a reply in a sales email thread",
  },
  outbound: {
    first: "Sent a sales email",
    reply: "Sent a reply in a sales email thread",
  },
} as const satisfies Record<Direction, Record<"first" | "reply", string>>;

const gmailHeadersOnlySchema = z.object({
  id: z.string().regex(/^[0-9a-f]{1,32}$/),
  labelIds: z.array(z.string()).default([]),
  internalDate: z
    .string()
    .regex(/^\d+$/)
    .transform(Number)
    .refine((time) => time <= Date.now() + MAX_FUTURE_SKEW_MS),
  payload: z.object({
    headers: z.array(z.object({ name: z.string(), value: z.string() })),
  }),
});

type GmailMessage = z.infer<typeof gmailHeadersOnlySchema>;

type Query = Parameters<GoogleSyncSink["processPage"]>[2];

type Envelope = Pick<SalesSummaryRecord, "occurred_at" | "source_url"> & {
  source_event_id: string;
  isSent: boolean;
  isReply: boolean;
  from: string;
  recipients: string[];
};

type SkipReason = "duplicate" | "unrelated" | "invalid";
type SkipCounts = Record<SkipReason, number>;

type Directory = {
  internal: ReadonlySet<string>;
  saleIds: ReadonlyMap<string, number>;
  contactIds: ReadonlyMap<string, number | null>;
};

export type GmailPage = {
  stream: SyncStream;
  events: readonly SyncEvent[];
  designatedAccounts: readonly string[];
};

/**
 * `contact_id` is null when the message does not identify one person.
 * `participant_ids` then still lists the contacts whose own address is on it.
 */
export type EmailActivity = SalesSummaryRecord & {
  source_event_id: string;
  contact_id: number | null;
};

/**
 * Must store the activities through `query`, once per `source_event_id`: the
 * sync cursor moves past them, and a replayed page delivers them again.
 */
export type HoldForReview = (
  activities: readonly EmailActivity[],
  query: Query,
) => Promise<void>;

export type GmailCaptureReport = {
  logged: number;
  already_logged: number;
  held: number;
  skipped: SkipCounts;
};

const headerValues = ({ payload }: GmailMessage, name: string): string[] =>
  payload.headers
    .filter((header) => header.name.toLowerCase() === name)
    .map(({ value }) => value.trim())
    .filter(Boolean);

const parseAddresses = (headers: string[]): (string | undefined)[] =>
  headers
    .flatMap((header) => header.replace(QUOTED_OR_COMMENT, " ").split(/[,;]/))
    .map((entry) => entry.replace(GROUP_LABEL, "").trim())
    .filter(Boolean)
    .map((entry) => {
      const [, bracketed, bare] = MAILBOX.exec(entry) ?? [];
      const address = (bracketed ?? bare ?? "").trim().toLowerCase();
      return ADDRESS.test(address) ? address : undefined;
    });

const isExcluded = (message: GmailMessage): boolean =>
  message.labelIds.some((label) => EXCLUDED_LABELS.includes(label)) ||
  headerValues(message, "auto-submitted").some(
    (value) => value.toLowerCase() !== "no",
  );

const readEnvelope = async ({
  eventKey,
  payload,
}: SyncEvent): Promise<Envelope | SkipReason> => {
  const parsed = gmailHeadersOnlySchema.safeParse(payload);
  if (!parsed.success) return "invalid";
  const message = parsed.data;
  if (isExcluded(message)) return "unrelated";
  const [from, ...otherSenders] = parseAddresses(headerValues(message, "from"));
  if (!from || otherSenders.length > 0) return "invalid";
  // Each account's copy has its own Gmail ID and time but the same Message-ID.
  const [messageId] = headerValues(message, "message-id");
  return {
    source_event_id: messageId ? await sha256Hex(messageId) : eventKey,
    occurred_at: new Date(message.internalDate).toISOString(),
    source_url: `${MESSAGE_URL_PREFIX}${message.id}`,
    isSent: message.labelIds.includes(SENT_LABEL),
    isReply: headerValues(message, "in-reply-to").length > 0,
    from,
    recipients: parseAddresses(
      ["to", "cc", "bcc"].flatMap((name) => headerValues(message, name)),
    ).filter((address) => address !== undefined),
  };
};

const loadDirectory = async (
  addresses: string[],
  designatedAccounts: readonly string[],
  query: Query,
): Promise<Directory> => {
  const sales = await query(
    `select lower(btrim(email)) as email, id from public.sales
     where lower(btrim(email)) = any($1::text[])`,
    [addresses],
  );
  const contacts = await query(
    `select email, contact_id from public.email_reply_matches
     where email = any($1::text[])`,
    [addresses],
  );
  const saleIds = new Map(
    (sales.rows as { email: string; id: number | bigint }[]).map(
      ({ email, id }) => [email, Number(id)],
    ),
  );
  return {
    internal: new Set([...designatedAccounts, ...saleIds.keys()]),
    saleIds,
    contactIds: new Map(
      (
        contacts.rows as { email: string; contact_id: number | bigint | null }[]
      ).map(({ email, contact_id }) => [
        email,
        contact_id === null ? null : Number(contact_id),
      ]),
    ),
  };
};

const toRefs = (
  kind: ParticipantRef["kind"],
  ids: (number | null | undefined)[],
): ParticipantRef[] =>
  [...new Set(ids)].flatMap((id) => (id == null ? [] : [{ kind, id }]));

const toActivity = (
  { isSent, isReply, from, recipients, ...record }: Envelope,
  accountEmail: string,
  { internal, saleIds, contactIds }: Directory,
): EmailActivity | "unrelated" => {
  const direction = isSent || internal.has(from) ? "outbound" : "inbound";
  const external = [from, ...recipients].filter(
    (address) => !internal.has(address),
  );
  if (!external.some((address) => contactIds.has(address))) return "unrelated";

  const contacts = toRefs(
    "contact",
    external.map((address) => contactIds.get(address)),
  );
  const contactId =
    direction === "inbound"
      ? contactIds.get(from)
      : contacts.length === 1
        ? contacts[0].id
        : null;
  return {
    ...record,
    direction,
    summary: SUMMARIES[direction][isReply ? "reply" : "first"],
    contact_id: contactId ?? null,
    participant_ids: [
      ...contacts,
      ...toRefs(
        "sale",
        [accountEmail, from, ...recipients].map((address) =>
          saleIds.get(address),
        ),
      ),
    ],
  };
};

/** Turns each eligible message into one activity that holds none of its text or addresses. */
export const translateGmailPage = async (
  { stream, events, designatedAccounts }: GmailPage,
  query: Query,
): Promise<{ activities: EmailActivity[]; skipped: SkipCounts }> => {
  const envelopes = await Promise.all(events.map(readEnvelope));
  const directory = await loadDirectory(
    [
      stream.accountEmail,
      ...envelopes.flatMap((envelope) =>
        typeof envelope === "string"
          ? []
          : [envelope.from, ...envelope.recipients],
      ),
    ],
    designatedAccounts,
    query,
  );
  const seen = new Set<string>();
  const results = envelopes.map((envelope) => {
    if (typeof envelope === "string") return envelope;
    if (seen.has(envelope.source_event_id)) return "duplicate";
    seen.add(envelope.source_event_id);
    return toActivity(envelope, stream.accountEmail, directory);
  });
  const countOf = (reason: SkipReason) =>
    results.filter((result) => result === reason).length;
  return {
    activities: results.filter((result) => typeof result !== "string"),
    skipped: {
      duplicate: countOf("duplicate"),
      unrelated: countOf("unrelated"),
      invalid: countOf("invalid"),
    },
  };
};

const listLoggedIds = async (
  activities: EmailActivity[],
  query: Query,
): Promise<Set<string>> => {
  const { rows } = await query(
    `select source_event_id from public.crm_activity_events
     where source = $1 and source_event_id = any($2::text[])`,
    [ACTIVITY_SOURCE, activities.map(({ source_event_id }) => source_event_id)],
  );
  return new Set(
    (rows as { source_event_id: string }[]).map(
      ({ source_event_id }) => source_event_id,
    ),
  );
};

const logActivity = (
  { participant_ids: _participants, ...event }: EmailActivity,
  query: Query,
) =>
  query("select * from public.log_crm_activity($1::text::jsonb)", [
    JSON.stringify({
      ...event,
      source: ACTIVITY_SOURCE,
      channel: ACTIVITY_CHANNEL,
    }),
  ]);

const capturePage = async (
  page: GmailPage,
  query: Query,
  holdForReview: HoldForReview,
): Promise<GmailCaptureReport> => {
  if (page.stream.source !== "gmail") throw new Error("Not a Gmail page");
  const { activities, skipped } = await translateGmailPage(page, query);
  // log_crm_activity refuses a known message with another time, and each account's copy has its own.
  const loggedIds = await listLoggedIds(activities, query);
  const fresh = activities.filter(
    ({ source_event_id }) => !loggedIds.has(source_event_id),
  );
  const resolved = fresh.filter(({ contact_id }) => contact_id !== null);
  const unresolved = fresh.filter(({ contact_id }) => contact_id === null);
  for (const activity of resolved) await logActivity(activity, query);
  if (unresolved.length > 0) await holdForReview(unresolved, query);
  return {
    logged: resolved.length,
    already_logged: activities.length - fresh.length,
    held: unresolved.length,
    skipped,
  };
};

/**
 * Logs each message that identifies one contact and hands the rest to `holdForReview`.
 * Run it in the sync sink's transaction, so a failure leaves no part of the page.
 */
export const captureGmailPage = async (
  page: GmailPage,
  query: Query,
  holdForReview: HoldForReview,
): Promise<GmailCaptureReport> => {
  try {
    return await capturePage(page, query, holdForReview);
  } catch {
    // The original error can quote addresses, so it is not attached.
    throw new Error("Gmail capture failed");
  }
};

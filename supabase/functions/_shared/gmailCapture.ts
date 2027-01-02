import { z } from "../_vendor/esm/zod.js";
import { SALES_WORD } from "./emailSubjectWords.ts";
import {
  addParticipants,
  fillSubjects,
  holdParticipants,
  loadMessageStates,
  lockCapture,
  logActivity,
  recordCopies,
  removeActivity,
  type MessageState,
  type Query,
} from "./gmailCaptureStore.ts";
import { sha256Hex, type SyncEvent, type SyncStream } from "./googleSync.ts";
import {
  findTextReasons,
  hasVisibleText,
  MAX_FUTURE_SKEW_MS,
  type Direction,
  type ParticipantRef,
  type SalesSummaryRecord,
} from "./salesPrivacy.ts";

const MESSAGE_URL_PREFIX = "https://mail.google.com/mail/u/0/#all/";
const SENT_LABEL = "SENT";
const EXCLUDED_LABELS = [
  "DRAFT",
  "SPAM",
  "TRASH",
  "CATEGORY_PROMOTIONS",
  "CATEGORY_SOCIAL",
  "CATEGORY_FORUMS",
];
const MAILING_LIST_HEADERS = ["list-id", "list-unsubscribe"];
const BULK_PRECEDENCE = /^(?:bulk|list|junk)$/i;

const QUOTED_OR_COMMENT = /"(?:[^"\\]|\\.)*"|\((?:[^()\\]|\\.)*\)/g;
const GROUP_LABEL = /^[^@<>]*:/;
const MAILBOX = /^(?:[^<>]*<([^<>]*)>|([^<>]*))$/;
const ADDRESS = /^[^\s@\p{Cc}]+@[^\s@\p{Cc}]+$/u;

const MAX_SUBJECT_LENGTH = 200;
const UNSTORABLE_CHAR = /[\p{Cc}\p{Cs}]/u;
// Keep the patterns below in sync with crm_private.is_email_subject in supabase/schemas/01_tables.sql.
// Only this screen also limits the words outside SALES_WORD and the form of MONTH_DATE.
// A pattern cannot tell a name from other words, so a subject that mentions a patient or "PT" may hold
// only the words below.
const BUSINESS_TERM = String.raw`billing|coding|services?|clinics?|facilit(y|ies)|practices?|centers?|departments?|programs?|rates?|pricing|revenue|reimbursements?`;
// April and June are also names, so a month needs its own day or year. It has none after a comma, as in
// "Deck, April 12", or before the rest of another date or time, as in "April 12/31/1990", "April 12. 03. 1990"
// or "June 09:30". Only years and clock times may be the next numbers, as in "April 12, 2027" or "June 1 3pm".
// Unicode has many commas and signs that look like one, so any non-ASCII sign but a dash counts as a comma.
const COMMA = String.raw`(,|[^\p{ASCII}\p{L}\p{N}\p{Z}\p{Pd}])`;
const CLOCK_TIME = String.raw`(0?[1-9]|1[0-2])(:[0-5]\d)?\s?[ap]\.?m|([01]?\d|2[0-3]):[0-5]\d(?!\s?[ap]\.?m)`;
const YEAR_OR_TIME = String.raw`[\s,]+((19|20)\d{2}|${CLOCK_TIME})(?!\p{N})`;
const OTHER_NUMBER = String.raw`(${YEAR_OR_TIME})*(?!${YEAR_OR_TIME})[^\p{L}\p{N}]*\p{N}`;
const MONTH_DATE = String.raw`(?<!${COMMA}[^\p{L}\p{N}]*)(january|february|march|april|may|june|july|august|september|october|november|december)\s+(0?[1-9]|[12]\d|3[01]|(19|20)\d{2})(?!\s*[/:\p{Pd}]|${OTHER_NUMBER})`;
const SAFE_WORD = String.raw`and|or|on|at|in|for|of|the|to|with|about|our|your|today|tomorrow|tonight|(mon|tues|wednes|thurs|fri|satur|sun)day|${MONTH_DATE}|\d{1,2}(:[0-5]\d)?\s?[ap]\.?m|\d{1,2}:[0-5]\d|\d{1,4}|q[1-4]|[ecmp][sd]t|[ecm]t|utc|gmt|intro|demo|call|meeting|webinar|invite|invitation|reminder|follow|up|review|update|sales|team`;
const INPATIENT_TERM = String.raw`(in|out)patients?(\s+(and|or)\s+(in|out)patients?)?\s+(${BUSINESS_TERM})`;
const PACIFIC_TIME = String.raw`(\d{1,2}(:[0-5]\d)?\s?[ap]\.?m\.?|\d{1,2}:[0-5]\d)[\s(]{0,2}p\.?t`;
const SAFE_PHRASE = `(${INPATIENT_TERM}|${PACIFIC_TIME}|${BUSINESS_TERM}|${SAFE_WORD})`;
const SAFE_SEPARATOR = String.raw`[\s().,;!?/|&+-]`;
const SAFE_SUBJECT = new RegExp(
  String.raw`^(\s*(re|fwd?)\s*:)*${SAFE_SEPARATOR}*${SAFE_PHRASE}(${SAFE_SEPARATOR}+${SAFE_PHRASE})*${SAFE_SEPARATOR}*$`,
  "iu",
);
const WORD_ENDING_IN_PT = String.raw`accept|except|concept|intercept|receipt|rcpt|(java|type|tran|manu|post)?script|attempt|prompt|exempt|preempt|adopt|adapt|opt|apt|appt|dept|sept|cpt|ppt|(chat)?gpt|kept|excerpt|interrupt|disrupt|corrupt|bankrupt|abrupt|encrypt|decrypt|egypt`;
const WORD_STARTING_WITH_PT = "pt(o|a|an|p|sd|osis)";
const PT_LABEL_PREFIX = "in|out|new|old|our|my|your|his|her|their|the|[ap]m";
const PATIENT_MENTIONS = [
  /patient|name\s*[:#=]|(?<![a-z])(in|out)?p[\s._/-]{0,2}t(s|s?names?)?(?![a-z])|\d\s?[ap]\.?m\.?p[\s._/-]{0,2}ts?(?![a-z])/i,
  new RegExp(
    String.raw`(?<![a-z])(?!(${WORD_ENDING_IN_PT})s?(?![a-z]))[a-z]+p([._/-]\s?)?t(s|s?names?)?(?![a-z])`,
    "i",
  ),
  new RegExp(
    String.raw`(?<![a-z])(?!${WORD_STARTING_WITH_PT}(?![a-z]))(${PT_LABEL_PREFIX})?pt[a-z]`,
    "i",
  ),
  /Pts?(?![a-z])|(?<![A-Z])PT[A-Z][a-z]/,
];
// Organizations are known by form, never by being the only unlisted word, which may be a patient's name.
const BRAND_NAME =
  /(?<!\p{L})\p{Lu}\p{Ll}+(Bank|Care|Health|Labs|Soft|Tech)(['’]s)?(?!\p{L})/gu;
const SPECIALTY_GROUP = String.raw`\p{L}+ology\s+(groups?|clinics?|practices?|centers?|departments?)`;
const SALES_PHRASE = String.raw`e?claim\s+reviews?|prompt\s+payments?`;
const REPEATED_LETTER = String.raw`(?<letter>\p{L})\k<letter>{9,}`;
const KNOWN_WORD = new RegExp(
  String.raw`(?<!\p{L})(${SPECIALTY_GROUP}|${SALES_PHRASE}|${REPEATED_LETTER}|${PACIFIC_TIME}|${BUSINESS_TERM}|${SAFE_WORD}|${SALES_WORD})(?!\p{L})`,
  "giu",
);
// Symbols can spell a name too, as in circled letters, flags or Braille, and Unicode has too many to list.
// So beside the known words only these may stand, once NFKD has turned each compatibility form into its letters.
// The range left out of the emoji is the Enclosed Alphanumeric Supplement: letters in circles, squares and flags.
const WORDLESS_TEXT =
  /^(?:(?![A-Za-z\u{1f100}-\u{1f1ff}])[\p{ASCII}\p{Z}\p{P}\p{Nd}\p{No}€£¥←-⇿\p{Extended_Pictographic}\p{Emoji_Modifier}]|\u200d|\u20e3|\ufe0e|\ufe0f)*$/u;
const DISPUTE_MENTION =
  /claim|clm|dispute|appeal|arbitration|denial|(?<![a-z])e?(i\.?d\.?r|e\.?o\.?b)|(i\.?d\.?r|e\.?o\.?b)s?(?![a-z])/i;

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

type Envelope = Pick<SalesSummaryRecord, "occurred_at" | "source_url"> & {
  source_event_id: string;
  subject: string | null;
  copyKey: string;
  isSent: boolean;
  isReply: boolean;
  from: string;
  recipients: string[];
};

type SkipReason = "unrelated" | "invalid";
type SkipCounts = Record<SkipReason | "duplicate", number>;

type Directory = {
  internal: ReadonlySet<string>;
  saleIds: ReadonlyMap<string, number | null>;
  contactIds: ReadonlyMap<string, number | null>;
};

type MessageCopy = { copyKey: string; activity: EmailActivity };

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
  subject: string | null;
  contact_id: number | null;
};

/**
 * Must store the activities through `query`, once per `source_event_id`: the
 * sync cursor moves past them. A held message is delivered again only when a new
 * copy of it arrives. It then lists every participant known so far, which must
 * replace those of the stored item. Capture itself stores the subjects.
 */
export type HoldForReview = (
  activities: readonly EmailActivity[],
  query: Query,
) => Promise<void>;

/** Counts messages. `held` also counts those that an earlier page handed to review. */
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
  ) ||
  MAILING_LIST_HEADERS.some((name) => headerValues(message, name).length > 0) ||
  headerValues(message, "precedence").some((value) =>
    BULK_PRECEDENCE.test(value),
  );

/**
 * A name cannot be told from other words, and a listed word may be a surname, as in "Quick, Jane".
 * So any letter left outside the known words refuses the subject, also the "s" of "Quick's",
 * and so does any sign that could stand for a letter.
 */
const mayNamePatient = (text: string): boolean =>
  !WORDLESS_TEXT.test(
    text.replace(BRAND_NAME, " ").replace(KNOWN_WORD, " ").normalize("NFKD"),
  );

const isSafeSubject = (text: string): boolean =>
  hasVisibleText(text) &&
  findTextReasons(text).length === 0 &&
  (SAFE_SUBJECT.test(text) ||
    (!PATIENT_MENTIONS.some((pattern) => pattern.test(text)) &&
      !mayNamePatient(text))) &&
  !(DISPUTE_MENTION.test(text) && /\p{N}/u.test(text));

const readSubject = (message: GmailMessage): string | null => {
  const [raw] = headerValues(message, "subject");
  if (!raw || !isSafeSubject(raw)) return null;
  // Code points, as PostgreSQL's length() counts them.
  const subject = Array.from(raw.replace(/\s+/g, " "))
    .slice(0, MAX_SUBJECT_LENGTH)
    .join("")
    .trim();
  return isSafeSubject(subject) && !UNSTORABLE_CHAR.test(subject)
    ? subject
    : null;
};

const readEnvelope = async (
  { eventKey, payload }: SyncEvent,
  accountId: string,
): Promise<Envelope | SkipReason> => {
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
    subject: readSubject(message),
    copyKey: await sha256Hex(`${accountId}:${message.id}`),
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

const toIdMap = (
  entries: [string, number | bigint | null][],
): Map<string, number | null> =>
  new Map(
    entries.map(([email, id]) => [email, id === null ? null : Number(id)]),
  );

const loadDirectory = async (
  addresses: string[],
  designatedAccounts: readonly string[],
  query: Query,
): Promise<Directory> => {
  const sales = await query(
    `select address.email,
       coalesce(
         min(sale.id) filter (where address.is_primary),
         case when count(distinct sale.id) = 1 then min(sale.id) end
       ) as id
     from public.sales sale
     cross join lateral (
       select lower(btrim(sale.email)) as email, true as is_primary
       union all
       select lower(btrim(alias)), false
       from jsonb_array_elements_text(sale.secondary_emails) as alias
     ) as address
     where address.email = any($1::text[])
       and sale.fixture_run_id is not distinct from crm_private.current_fixture_run_id()
     group by address.email`,
    [addresses],
  );
  const contacts = await query(
    `select email, contact_id from public.email_reply_matches
     where email = any($1::text[])
       and fixture_run_id is not distinct from crm_private.current_fixture_run_id()`,
    [addresses],
  );
  const saleIds = toIdMap(
    (sales.rows as { email: string; id: number | bigint | null }[]).map(
      ({ email, id }) => [email, id],
    ),
  );
  return {
    internal: new Set([...designatedAccounts, ...saleIds.keys()]),
    saleIds,
    contactIds: toIdMap(
      (
        contacts.rows as { email: string; contact_id: number | bigint | null }[]
      ).map(({ email, contact_id }) => [email, contact_id]),
    ),
  };
};

const toRefs = (
  kind: ParticipantRef["kind"],
  ids: (number | null | undefined)[],
): ParticipantRef[] =>
  [...new Set(ids)].flatMap((id) => (id == null ? [] : [{ kind, id }]));

const toActivity = (
  { copyKey: _copyKey, isSent, isReply, from, recipients, ...record }: Envelope,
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

const mergeParticipants = (
  known: ParticipantRef[],
  added: ParticipantRef[],
): ParticipantRef[] => [
  ...known,
  ...added.filter(
    ({ kind, id }) =>
      !known.some(
        (participant) => participant.kind === kind && participant.id === id,
      ),
  ),
];

/** Names a contact only if every copy does: a recipient in Bcc shows only on the sender's copy. */
const mergeCopies = (copies: MessageCopy[]): EmailActivity => {
  const [first, ...others] = copies.map(({ activity }) => activity);
  return others.reduce(
    (merged, { subject, contact_id, participant_ids }) => ({
      ...merged,
      subject: merged.subject ?? subject,
      contact_id: merged.contact_id === contact_id ? contact_id : null,
      participant_ids: mergeParticipants(
        merged.participant_ids,
        participant_ids,
      ),
    }),
    first,
  );
};

const readMessages = async (
  { stream, events, designatedAccounts }: GmailPage,
  query: Query,
): Promise<{ messages: MessageCopy[][]; skipped: SkipCounts }> => {
  if (
    stream.source !== "gmail" ||
    !designatedAccounts.includes(stream.accountEmail)
  ) {
    throw new Error("Not a Gmail page of a designated account");
  }
  const results = await Promise.all(
    events.map((event) => readEnvelope(event, stream.accountId)),
  );
  const envelopes = results.filter((result) => typeof result !== "string");
  const directory = await loadDirectory(
    [
      stream.accountEmail,
      ...envelopes.flatMap(({ from, recipients }) => [from, ...recipients]),
    ],
    designatedAccounts,
    query,
  );
  const messageIds = [
    ...new Set(envelopes.map(({ source_event_id }) => source_event_id)),
  ];
  const messages = messageIds
    .map((id) =>
      envelopes
        .filter(({ source_event_id }) => source_event_id === id)
        .flatMap((envelope) => {
          const activity = toActivity(envelope, stream.accountEmail, directory);
          return activity === "unrelated"
            ? []
            : [{ copyKey: envelope.copyKey, activity }];
        }),
    )
    .filter((copies) => copies.length > 0);
  const countOf = (reason: SkipReason) =>
    results.filter((result) => result === reason).length;
  return {
    messages,
    skipped: {
      duplicate: envelopes.length - messageIds.length,
      unrelated: countOf("unrelated") + messageIds.length - messages.length,
      invalid: countOf("invalid"),
    },
  };
};

/** Turns each eligible message into one activity that holds its screened subject but no other text or address. */
export const translateGmailPage = async (
  page: GmailPage,
  query: Query,
): Promise<{ activities: EmailActivity[]; skipped: SkipCounts }> => {
  const { messages, skipped } = await readMessages(page, query);
  return { activities: messages.map(mergeCopies), skipped };
};

const captureMessage = async (
  copies: MessageCopy[],
  state: MessageState | undefined,
  query: Query,
): Promise<"logged" | "already_logged" | "held" | EmailActivity> => {
  const eventId = state?.eventId ?? null;
  const wasHeld = state?.hasAmbiguousCopy ?? false;
  // A replayed copy cannot change a decision, or an address that became shared would undo it.
  const evidence =
    wasHeld || eventId !== null
      ? copies.filter(({ copyKey }) => !state?.copyKeys.has(copyKey))
      : copies;
  if (evidence.length === 0)
    return wasHeld && eventId === null ? "held" : "already_logged";

  const activity = mergeCopies(evidence);
  const loggedContactId = state?.contactId ?? null;
  const isAmbiguous =
    activity.contact_id === null ||
    (loggedContactId !== null && loggedContactId !== activity.contact_id);
  await recordCopies(
    activity.source_event_id,
    evidence.map(({ copyKey }) => copyKey),
    isAmbiguous,
    query,
  );
  if (wasHeld || isAmbiguous) {
    const removed =
      wasHeld || eventId === null ? [] : await removeActivity(eventId, query);
    const participants = await holdParticipants(
      activity.source_event_id,
      mergeParticipants(removed, activity.participant_ids),
      query,
    );
    // An activity for a held message was logged by whoever reviewed it, so it stays.
    if (!wasHeld || eventId === null)
      return { ...activity, contact_id: null, participant_ids: participants };
  }
  if (eventId !== null) {
    await addParticipants(eventId, activity.participant_ids, query);
    return "already_logged";
  }
  await logActivity(activity, query);
  return "logged";
};

const capturePage = async (
  page: GmailPage,
  query: Query,
  holdForReview: HoldForReview,
): Promise<GmailCaptureReport> => {
  const { messages, skipped } = await readMessages(page, query);
  await lockCapture(query);
  const messageIdOf = ([{ activity }]: MessageCopy[]) =>
    activity.source_event_id;
  const states = await loadMessageStates(messages.map(messageIdOf), query);
  const outcomes: Awaited<ReturnType<typeof captureMessage>>[] = [];
  for (const copies of messages) {
    const state = states.get(messageIdOf(copies));
    outcomes.push(await captureMessage(copies, state, query));
  }
  const unresolved = outcomes.filter((outcome) => typeof outcome !== "string");
  if (unresolved.length > 0) await holdForReview(unresolved, query);
  await fillSubjects(messages.map(mergeCopies), query);
  const countOf = (name: "logged" | "already_logged" | "held") =>
    outcomes.filter((outcome) => outcome === name).length;
  return {
    logged: countOf("logged"),
    already_logged: countOf("already_logged"),
    held: countOf("held") + unresolved.length,
    skipped,
  };
};

/**
 * Logs each message that identifies one contact and hands the rest to `holdForReview`.
 * A later copy that names another contact or none moves the message from the timeline to review.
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

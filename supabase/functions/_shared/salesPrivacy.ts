export type Direction = "inbound" | "outbound";

export type ParticipantRef = { kind: "contact" | "sale"; id: number };

export type SalesSummaryRecord = {
  direction: Direction;
  occurred_at: string;
  participant_ids: ParticipantRef[];
  source_url: string;
  summary: string;
};

export type FieldErrorCode =
  "missing" | "invalid" | "too_long" | "not_access_controlled";

export type FieldError = {
  field: keyof SalesSummaryRecord | "input";
  code: FieldErrorCode;
};

export type ReasonCode =
  | "patient_detail"
  | "dispute_detail"
  | "raw_mail"
  | "attachment"
  | "unrelated_content";

export type SalesSummaryResult =
  | { status: "accepted"; record: SalesSummaryRecord }
  | { status: "review"; reasons: ReasonCode[] }
  | { status: "rejected"; errors: FieldError[] };

export type SalesSummaryLogEvent =
  | {
      status: "accepted";
      direction: Direction;
      occurred_at: string;
      participant_count: number;
    }
  | { status: "review"; reasons: ReasonCode[] }
  | { status: "rejected"; errors: FieldError[] };

export type SalesSummaryOptions = {
  sourceHosts?: readonly string[];
  now?: Date;
};

type ForbiddenRule = {
  reason: ReasonCode;
  key: RegExp;
  content: readonly RegExp[];
};

type ScanOutcome = { reasons: ReasonCode[]; isIncomplete: boolean };

type Checked<T> = { value: T } | { code: FieldErrorCode };

export const MAX_SUMMARY_LENGTH = 500;
export const MAX_PARTICIPANTS = 50;
export const MAX_FUTURE_SKEW_MS = 24 * 60 * 60 * 1000;
export const MAX_SCAN_DEPTH = 8;
export const MAX_SCAN_NODES = 2_000;
export const DEFAULT_SOURCE_HOSTS: readonly string[] = [
  "mail.google.com",
  "calendar.google.com",
];

const ISO_WITH_OFFSET =
  /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(\.\d{1,6})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

const BEARER_QUERY_KEYS = new Set([
  "token",
  "sig",
  "signature",
  "key",
  "access_token",
]);
const SIGNED_QUERY_PREFIX = "x-amz-";
const SESSIONLESS_PATH_SEGMENTS = new Set(["ical", "embed"]);

const OPAQUE_BASE64_RUN =
  /(?<![\w+/-])(?=[\w+/-]*[A-Z])(?=[\w+/-]*[a-z])(?=[\w+/-]*[\d+/])[\w+/-]{64}/;

const CALENDAR_HOST = "calendar.google.com";
const CALENDAR_EVENT_ID_KEY = "eid";
const URL_DECODE_PASSES = 3;
const URL_DELIMITERS = /[/?&#;=]/g;
const POPULATED_URL_VALUE = /=(?=\s*[^\s&#])/g;
const POPULATED_URL_KEY = new RegExp(
  `(?:^|[?&#;])([^/?&#;=]+)${POPULATED_URL_VALUE.source}`,
  "g",
);
const MAIL_LINK_KEY = /^(?:su|details)$/;
const GMAIL_SEARCH_OPERATOR =
  /^(https:\/\/mail\.google\.com\/[^#]*#search\/)(?:bcc|cc|from|subject|to):(?=\S)/;
const CALENDAR_TEMPLATE_TITLE_KEY =
  /^(https:\/\/calendar\.google\.com\/[^?#]*\?(?=(?:[^#]*&)?action=TEMPLATE(?:[&#]|$))(?:[^#]*&)?)text(?==)/;

// IANA-registered mail fields plus common unregistered ones. Date is matched
// separately because "Date:" is also ordinary prose.
// https://www.iana.org/assignments/message-headers
const MAIL_HEADER_NAMES = `
  Accept-Language Alternate-Recipient Apparently-To Archived-At
  Authentication-Results Author Auto-Submitted Autocrypt Autoforwarded
  Autosubmitted Base Bcc Cc Comments Conversion Conversion-With-Loss
  DL-Expansion-History Deferred-Delivery Delivered-To Delivery-Date
  Disclose-Recipients DKIM-Signature DomainKey-Signature EDIINT-Features
  Eesst-Version Encoding Encrypted Envelope-From Envelope-To Errors-To Expires
  Expiry-Date Face Feedback-ID Form-Sub From Generate-Delivery-Report HP-Outer
  Importance In-Reply-To Incomplete-Copy Jabber-ID Keywords Language
  Latest-Delivery-Time Mail-Followup-To Mail-Reply-To Message-Context Message-ID
  Message-Type MIME-Version MT-Priority Obsoletes Organization
  Original-Encoded-Information-Types Original-From Original-Message-ID
  Original-Recipient Original-Subject Originator-Return-Address PICS-Label
  Precedence Prevent-NonDelivery-Report Priority Privicon Received Received-SPF
  References Reply-By Reply-To Require-Recipient-Valid-Since Return-Path
  Return-Receipt-To Sender Sensitivity SIO-Label SIO-Label-History Solicitation
  Subject Supersedes Thread-Index Thread-Topic TLS-Required To User-Agent
  VBR-Info Wrong-Recipient
`
  .trim()
  .split(/\s+/)
  .join("|");
const MAIL_HEADER_FAMILIES =
  "ARC|BIMI|CFBL|Content|Discarded-X400|Disposition-Notification|Downgraded|List|MMHS|Resent|TLS-Report|X|X400";
const MAIL_HEADER_FIELD = String.raw`(?:${MAIL_HEADER_NAMES}|(?:${MAIL_HEADER_FAMILIES})-[a-z\d-]+)`;
const MAIL_HEADER_NAME = new RegExp(`^${MAIL_HEADER_FIELD}$`, "i");
// U+2800 renders blank but is category So, so no Unicode property here covers it.
const INVISIBLE_CLASSES = String.raw`\p{Cf}\p{Default_Ignorable_Code_Point}\u2800`;
const INVISIBLE_CHARS = new RegExp(`[${INVISIBLE_CLASSES}]`, "gu");
const VISIBLE_CHAR = new RegExp(`[^${INVISIBLE_CLASSES}\\p{Z}\\p{C}]`, "u");
// Same blanks as in crm_private.is_sales_summary, because Postgres does not match all of them with \s.
const BLANK_CHARS =
  /[\u0085\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000\ufeff]/g;
const HEADER_PADDING = String.raw`[${INVISIBLE_CLASSES}\p{Z}\t\v\f*]*`;
const LINE_PADDING = String.raw`[${INVISIBLE_CLASSES}\p{Zs}\t\v\f*]*`;
const MAIL_HEADER_LINE = new RegExp(
  `^${LINE_PADDING}${MAIL_HEADER_FIELD}${HEADER_PADDING}:`,
  "imu",
);
const DATE_HEADER_LINE = new RegExp(
  String.raw`^${LINE_PADDING}Date${HEADER_PADDING}:[ \t*]*(?:[a-z]{3},\s*)?\d{1,2}\s+[a-z]{3}\s+\d{4}`,
  "imu",
);
const QUOTED_LINE = new RegExp(
  String.raw`^[${INVISIBLE_CLASSES}\p{Zs}\t\v\f\u0085]*>`,
  "mu",
);
const REPLY_BLANK = String.raw`[${INVISIBLE_CLASSES}\s\u0085]`;
const REPLY_ATTRIBUTION = new RegExp(
  String.raw`(?<![a-z])On${REPLY_BLANK}[\s\S]{1,200}?${REPLY_BLANK}wrote:`,
  "iu",
);
const INVISIBLE_TOLERANT_RULES = new Set([
  MAIL_HEADER_LINE,
  DATE_HEADER_LINE,
  QUOTED_LINE,
  REPLY_ATTRIBUTION,
]);

export const BULK_MAIL_WORDING =
  /unsubscribe|out of office|automatic reply|auto-?reply|mailer-daemon|delivery status notification/i;

const MONTH =
  "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const DAY = String.raw`\d{1,2}(?:st|nd|rd|th)?`;
const buildFullDate = (year: string, shortYear: string): string =>
  [
    String.raw`(?<!\d)(?:${DAY}[\s.,/-]+(?:of\s+)?(?:\d{1,2}|${MONTH})[\s.,/-]+${year}`,
    String.raw`${MONTH}[\s.,/-]+${DAY}[\s.,/-]+${year}`,
    String.raw`${year}(?:[./-]\d{1,2}[./-]|[\s.,/-]+${MONTH}[\s.,/-]+)${DAY}`,
    String.raw`\d{1,2}[./-]\d{1,2}[./-]${shortYear})(?!\d)`,
  ].join("|");
// Anywhere near a patient, a full date up to 2024 is read as a birth date. Later ones can be scheduling dates,
// and so can two-digit years from 25 to 29.
const PAST_DATE = buildFullDate(
  String.raw`(?:19\d{2}|20[01]\d|202[0-4])`,
  String.raw`(?:[013-9]\d|2[0-4])`,
);
// Right next to "patient" and a name, a full date of any year is read as a birth date. Words are read as a name
// unless one of them is a work word. In brackets, or after the date, only the first word counts, because a surname
// can be a work word. Event words are not surnames, so one may also come later in brackets, or second after the
// date. Plurals are listed one by one, because some, such as "Weeks", are surnames. A short weekday is not a name
// either when the date comes next, or a time of day and then the date, a work word or an event word. After a clock
// time and "PT", a topic word counts like a time of day, and a link word may come next. "Sun" is also a surname, so
// it always needs that clock time.
const ANY_DATE = buildFullDate(String.raw`(?:19|20)\d{2}`, String.raw`\d{2}`);
const EVENT_WORD = `
  demo follow-up go-live kickoff launch meeting meetings migration onboarding review reviews rollout
  training trainings walkthrough webinar zoom
`
  .trim()
  .split(/\s+/)
  .join("|");
const WORK_WORD = `
  about access after agreed agreement appointment asked at balance before begin billing booked by
  call called canceled care check clinic communication confirmed contract coordinator coverage data
  due education eligibility engagement enrollment estimate experience facing feedback financial flow
  follow for form friday group insurance intake invoice kiosk list live load meets message met
  monday moved next notice office on open outreach packet panel payment pilot portal postponed
  practice pricing program project proposal ready recall referral registration relations reminder
  renewal replied report rescheduled retention said satisfaction saturday scheduled scheduling
  service session signed since software start started statement step success sunday support survey
  system team thursday to today tomorrow tuesday until update visit volume wants wednesday week with
  workflow appointments calls clinics contracts enrollments estimates forms intakes invoices
  payments portals programs referrals registrations reminders renewals reports statements surveys
  systems updates visits workflows balances collection collections count financing messaging no-show
  no-shows resume resumes self-pay texting this w/
`
  .trim()
  .split(/\s+/)
  .join("|");
const NAME_GAP = String.raw`[\s.,;|/\u2013\u2014-]*\s`;
const WEEKDAY_GAP = String.raw`[\s.,;([\u2013\u2014-]+`;
const TIME_OF_DAY = String.raw`(?:(?:(?:early|mid|late|later|just|right|shortly|soon|first\s+thing)[\s-]+)?(?:(?:in|at|after|before|around|about|by|over|during|until|till|from|past)\s+)?(?:the\s+)?(?:(?:early|mid|late)[\s-]+)?(?:morning|afternoon|evening|night|noon|mid-?day|midnight|lunch(?:[\s-]?time)?|breakfast|dinner|(?:(?:business|office)\s+)?hours|close\s+of\s+business|cob|eod|end\s+of\s+(?:the\s+)?day)(?:\s+[ecmp][sd]?t)?|[ap]\.?m|tonight|first\s+thing|(?:this|next)\s+week)`;
const LINK_WORD = "(?:after|at|before|by|in|on|until|via|with|w/)";
const TOPIC_WORD = String.raw`(?:about|for|booked|canceled|confirmed|moved|postponed|rescheduled|scheduled)(?:\s+the)?`;
const AFTER_CLOCK_TIME = String.raw`(?<=\d(?:\s*[ap]\.?m\.?)?\s*pt${NAME_GAP}[a-z]+(?:${WEEKDAY_GAP})?)`;
const WEEKDAY_DETAIL = String.raw`(?:${TIME_OF_DAY}|${AFTER_CLOCK_TIME}${TOPIC_WORD})${WEEKDAY_GAP}`;
const SHORT_WEEKDAY = String.raw`(?:mon|tues?|wed|thu(?:rs?)?|fri|sat|sun${AFTER_CLOCK_TIME})${WEEKDAY_GAP}(?:(?:${WEEKDAY_DETAIL})?(?:(?:the\s+)?\d|${MONTH}(?![a-z]))|${WEEKDAY_DETAIL}(?:${WORK_WORD}|${EVENT_WORD})(?![a-z])|${AFTER_CLOCK_TIME}(?!${TIME_OF_DAY})${LINK_WORD}(?![a-z]))`;
const buildNameStart = (maxWords: number, maxEventWords = maxWords): string =>
  String.raw`(?!(?:[^\s\d]+\s+){0,${maxWords - 1}}[^\s\da-z]*(?:${WORK_WORD})(?![a-z]))(?!(?:[^\s\d]+\s+){0,${maxEventWords - 1}}[^\s\da-z]*(?:${EVENT_WORD})(?![a-z]))(?!${SHORT_WEEKDAY})[^\s\d.,;()[|/\u2013\u2014-]`;

const FORBIDDEN_RULES: readonly ForbiddenRule[] = [
  {
    reason: "patient_detail",
    key: /(?:^|_)(?:patient|medical_record|diagnos[ei]s|icd|(?:dob|date_of_birth|birth_?date|mrn|chart_number|phi|ssn|social_security)s?(?:_|$))/,
    content: [
      /(?<![a-z])(?:MRN|D[\s._/-]{0,3}O[\s._/-]{0,3}B|SSN|date[\s._/-]{0,3}of[\s._/-]{0,3}birth|birth[\s_-]?dates?|medical record (?:number|no))(?![a-z])/i,
      /(?<![a-z])patient(?:'s)?[\s_-]*(?:id|name|mrn|dob|record|chart)(?![a-z])/i,
      /(?<![a-z])(?:(?:patient|pt)\s*[:#=]\s*\S|patients\s*[:#=]\s*[a-z])/i,
      /(?<![a-z])(?:born|birth[\s_-]?day)[\s:#=,(-]*(?:(?:on|is|was|the)\s+){0,2}(?:\d{1,4}(?:st|nd|rd|th)?[\s./-]+(?:of\s+)?[a-z\d]{1,9}[\s.,/-]+\d{2,4}|[a-z]{3,9}\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{2,4})(?!\d)/i,
      /(?<![a-z])(?:patient|pt)(?![a-z]).{0,80}(?:(?<![a-z])born(?![a-z])|(?<!\d)(?:\d{1,2}(?:st|nd|rd|th)?[\s./-]+(?:of\s+)?[a-z\d]{1,9}[\s.,/-]+19\d{2}|19\d{2}[./-]\d{1,2}[./-]\d{1,2}|[a-z]{3,9}\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+19\d{2})(?!\d))/is,
      new RegExp(
        String.raw`(?<![a-z])(?:born|birth[\s_-]?day)[\s:#=,(-]*(?:(?:on|is|was|the)\s+){0,2}(?:${MONTH}[\s.,/-]+${DAY}[\s.,/-]+\d{2,4}|\d{4}[\s.,/-]+(?:\d{1,2}|${MONTH})[\s.,/-]+${DAY})(?!\d)`,
        "i",
      ),
      new RegExp(
        String.raw`(?<![a-z])(?:patient|pt)(?![a-z]).{0,80}${PAST_DATE}`,
        "is",
      ),
      new RegExp(
        String.raw`${PAST_DATE}.{0,80}(?<![a-z])(?:patient|pt)(?![a-z])`,
        "is",
      ),
      new RegExp(
        String.raw`(?<![a-z])(?:patient|pt)(?![a-z])${NAME_GAP}${buildNameStart(6)}[^\s\d]*(?:\s+[^\s\d]+){0,5}\s*${ANY_DATE}`,
        "i",
      ),
      new RegExp(
        String.raw`(?<![a-z])(?:patient|pt)(?![a-z])${NAME_GAP}${buildNameStart(1, 6)}[^\s\d]*(?:\s+[^\s\d]+){0,5}\s*[(\[]\s*${ANY_DATE}`,
        "i",
      ),
      new RegExp(
        String.raw`${ANY_DATE}[\s.,;:)\]-]+(?:patient|pt)(?![a-z])${NAME_GAP}${buildNameStart(1, 2)}`,
        "i",
      ),
      /(?<![a-z])(?:ICD[- ]?(?:9|10)(?:-(?:CM|PCS))?|diagnosis|dx)(?: codes?)?(?:\s*[:#=]\s*\S|\s+[a-z]\d{2})/i,
    ],
  },
  {
    reason: "dispute_detail",
    key: /(?:^|_)(?:dispute|claim|appeal|idr|arbitration|denial|remittance|(?:eob|era)s?(?:_|$))/,
    content: [
      /(?<![a-z])(?:claim|dispute|appeal|idr|arbitration|eob|denial)(?:[\s_-]*[:#=]\s*|[\s_-]+(?:id|no\.?|number|code|case|ref(?:erence)?)(?![a-z])[\s:#=]*)\S{0,40}\d/i,
      /(?<![a-z])(?:claim|dispute|appeal|idr|arbitration|eob|denial)[\s_-]+(?:[a-z]{1,5}-?)?\d{4}/i,
      /(?<![a-z])(?:claim|dispute|appeal|idr|arbitration|eob|denial)[\s_-]*id(?![a-z])/i,
      /(?<![a-z])(?:claim|dispute|appeal|idr|arbitration|eob|denial)(?:[\s_-]+(?:no|number|code|case|ref(?:erence)?|details?|reason|amount|status|outcome)\.?){1,3}\s*[:#=]\s*\S/i,
      /^[ \t]*(?:claim|dispute|appeal|denial)\s*[:#=]\s*\S/im,
    ],
  },
  {
    reason: "raw_mail",
    key: /^(?:body|html|text|(?:text|html|email|message)_body|body_(?:text|html)|raw(?:_(?:e?mail|message))?|mime|(?:mail_|email_)?headers|snippet|eml|rfc_?822)$/,
    content: [
      MAIL_HEADER_LINE,
      DATE_HEADER_LINE,
      /data:[^,\s]{0,100};base64,/i,
      OPAQUE_BASE64_RUN,
    ],
  },
  {
    reason: "attachment",
    key: /(?:^|_)attachment|^(?:files|file_?name|file_(?:data|content|url)|blobs)$/,
    content: [
      /\S\.(?:pdf|docx?|xlsx?|pptx?|csv|png|jpe?g|gif|tiff?|eml|msg|zip)(?![a-z\d])/i,
      /Content-Disposition:\s*attachment/i,
      /(?<![a-z])(?:(?:see|find) attached(?![a-z])|attachments?\s*:)/i,
    ],
  },
  {
    reason: "unrelated_content",
    key: /^(?:unrelated|quoted_(?:text|reply)|thread_history|newsletter|mailing_list|auto_reply|out_of_office|mailbox_dump)/,
    content: [
      QUOTED_LINE,
      REPLY_ATTRIBUTION,
      /--[ \t]*original message|forwarded message/i,
      BULK_MAIL_WORDING,
    ],
  },
];

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const toSnakeCase = (key: string): string =>
  key
    .replace(/([a-z\d])([A-Z])/g, "$1_$2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1_$2")
    .replace(/[^A-Za-z\d]+/g, "_")
    .replace(/^_|_$/g, "")
    .toLowerCase();

export const findKeyReasons = (key: string): ReasonCode[] => {
  const name = toSnakeCase(key);
  return FORBIDDEN_RULES.filter((rule) => rule.key.test(name)).map(
    ({ reason }) => reason,
  );
};

export const hasVisibleText = (text: string): boolean =>
  VISIBLE_CHAR.test(text);

export const findTextReasons = (
  text: string,
  shouldTest: (pattern: RegExp) => boolean = () => true,
): ReasonCode[] => {
  const visibleText = text.replace(INVISIBLE_CHARS, "");
  const spacedText = text.replace(BLANK_CHARS, " ");
  const matches = (pattern: RegExp) =>
    pattern.test(spacedText) ||
    (visibleText !== text &&
      INVISIBLE_TOLERANT_RULES.has(pattern) &&
      pattern.test(visibleText));
  return FORBIDDEN_RULES.filter(({ content }) =>
    content.some((pattern) => shouldTest(pattern) && matches(pattern)),
  ).map(({ reason }) => reason);
};

const decodeUrlText = (url: string): string =>
  new URLSearchParams(`url=${url.replaceAll("&", "%26")}`).get("url") ?? url;

// Decoding turns an encoded "#", "&" or space at the start of a value into a
// delimiter, so the "_" keeps the value populated at the next level.
const decodeUrlParameters = (url: string): string =>
  decodeUrlText(url.replace(POPULATED_URL_VALUE, "=_"));

const listUrlDecodings = (
  url: string,
  decode = decodeUrlText,
  passes = URL_DECODE_PASSES,
): string[] =>
  passes === 0
    ? [url]
    : [url, ...listUrlDecodings(decode(url), decode, passes - 1)];

const omitCalendarEventId = (value: string): string => {
  if (!URL.canParse(value)) return value;
  const url = new URL(value);
  if (url.host === CALENDAR_HOST) {
    url.searchParams.delete(CALENDAR_EVENT_ID_KEY);
  }
  return url.href;
};

const omitGmailSearchOperator = (text: string): string =>
  text.replace(GMAIL_SEARCH_OPERATOR, "$1");

const omitCalendarTitleKey = (url: string): string =>
  url.replace(CALENDAR_TEMPLATE_TITLE_KEY, "$1");

const isMailHeaderKey = (key: string): boolean => {
  const camelCaseSplit = toSnakeCase(key);
  const camelCaseIntact = toSnakeCase(key.toLowerCase());
  return [camelCaseSplit, camelCaseIntact].some((name) =>
    MAIL_HEADER_NAME.test(name.replace(/_/g, "-")),
  );
};

const isSignedQueryKey = (key: string): boolean =>
  key.toLowerCase().startsWith(SIGNED_QUERY_PREFIX);

const findUrlKeyReasons = (
  key: string,
  isRejectedLink: boolean,
): ReasonCode[] => {
  const isMailField =
    MAIL_LINK_KEY.test(toSnakeCase(key)) ||
    (isMailHeaderKey(key) && !(isRejectedLink && isSignedQueryKey(key)));
  return isMailField ? ["raw_mail"] : findKeyReasons(key);
};

const findUrlReasons = (value: string): ReasonCode[] => {
  // AWS "X-Amz-*" keys also fit the "X-*" mail family. Exempting them on a link
  // that checkSourceUrl does not reject would accept a nested header.
  const isRejectedLink =
    URL.canParse(value) && isPublicOrSignedLink(new URL(value));
  const isOpaqueRule = (pattern: RegExp) => pattern === OPAQUE_BASE64_RUN;
  return [
    ...listUrlDecodings(
      omitCalendarTitleKey(value),
      decodeUrlParameters,
    ).flatMap((text) =>
      [...text.matchAll(POPULATED_URL_KEY)].flatMap(([, key]) =>
        findUrlKeyReasons(key, isRejectedLink),
      ),
    ),
    ...listUrlDecodings(value)
      .map(omitGmailSearchOperator)
      .flatMap((text) =>
        // Line-anchored rules must also match at the start of a URL component.
        [text, text.replace(URL_DELIMITERS, "\n")].flatMap((variant) =>
          findTextReasons(variant, (pattern) => !isOpaqueRule(pattern)),
        ),
      ),
    ...listUrlDecodings(omitCalendarEventId(value)).flatMap((text) =>
      findTextReasons(text, isOpaqueRule),
    ),
  ];
};

const findContentReasons = (key: string, value: string): ReasonCode[] =>
  key === "source_url" ? findUrlReasons(value) : findTextReasons(value);

const isEmptyValue = (value: unknown): boolean => {
  if (value == null || value === false) return true;
  if (typeof value === "string") return !value.trim();
  if (Array.isArray(value)) return value.length === 0;
  return (
    Object.prototype.toString.call(value) === "[object Object]" &&
    Object.keys(value).length === 0
  );
};

const scanForForbidden = (...roots: unknown[]): ScanOutcome => {
  const found = new Set<ReasonCode>();
  const seen = new WeakSet<object>();
  let nodeCount = 0;
  let isIncomplete = false;

  const addAll = (reasons: ReasonCode[]) =>
    reasons.forEach((reason) => found.add(reason));

  const visitProperty = (parent: object, key: string, depth: number) => {
    const keyReasons = findKeyReasons(key);
    try {
      const value: unknown = Reflect.get(parent, key);
      if (!isEmptyValue(value)) addAll(keyReasons);
      visit(value, key, depth);
    } catch {
      addAll(keyReasons);
      isIncomplete = true;
    }
  };

  const visit = (value: unknown, key: string, depth: number) => {
    nodeCount += 1;
    if (depth > MAX_SCAN_DEPTH || nodeCount > MAX_SCAN_NODES) {
      isIncomplete = true;
      return;
    }
    if (typeof value === "string") addAll(findContentReasons(key, value));
    if (typeof value !== "object" || value === null || seen.has(value)) return;
    seen.add(value);
    for (const childKey of Object.keys(value)) {
      if (nodeCount > MAX_SCAN_NODES) return;
      visitProperty(value, childKey, depth + 1);
    }
  };

  roots.forEach((root) => visitProperty({ root }, "root", 0));
  return {
    reasons: FORBIDDEN_RULES.map(({ reason }) => reason).filter((reason) =>
      found.has(reason),
    ),
    isIncomplete,
  };
};

const isCalendarDate = (date: string): boolean => {
  const midnight = new Date(`${date}T00:00:00Z`);
  return (
    !Number.isNaN(midnight.getTime()) && midnight.toISOString().startsWith(date)
  );
};

const checkDirection = (value: unknown): Checked<Direction> => {
  if (value == null) return { code: "missing" };
  return value === "inbound" || value === "outbound"
    ? { value }
    : { code: "invalid" };
};

const checkOccurredAt = (value: unknown, now: Date): Checked<string> => {
  if (value == null) return { code: "missing" };
  if (typeof value !== "string") return { code: "invalid" };
  const [, date, fraction = ""] = ISO_WITH_OFFSET.exec(value) ?? [];
  if (!date || !isCalendarDate(date)) return { code: "invalid" };
  const occurredAt = new Date(value);
  if (occurredAt.getTime() > now.getTime() + MAX_FUTURE_SKEW_MS) {
    return { code: "invalid" };
  }
  const microseconds = fraction.slice(".000".length).padEnd(3, "0");
  const utc = occurredAt.toISOString();
  return {
    value: microseconds === "000" ? utc : utc.replace("Z", `${microseconds}Z`),
  };
};

const toParticipantRef = (entry: unknown): ParticipantRef | undefined => {
  if (!isObject(entry)) return undefined;
  const { kind, id } = entry;
  if (kind !== "contact" && kind !== "sale") return undefined;
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) {
    return undefined;
  }
  return { kind, id };
};

const checkParticipants = (value: unknown): Checked<ParticipantRef[]> => {
  if (value == null) return { code: "missing" };
  if (!Array.isArray(value)) return { code: "invalid" };
  if (value.length === 0) return { code: "missing" };
  if (value.length > MAX_PARTICIPANTS) return { code: "too_long" };
  const refs = Array.from(value, toParticipantRef);
  if (!refs.every((ref) => ref !== undefined)) return { code: "invalid" };
  const refsByKey = new Map(refs.map((ref) => [`${ref.kind}:${ref.id}`, ref]));
  return { value: [...refsByKey.values()] };
};

const isPublicOrSignedLink = (url: URL): boolean =>
  url.pathname
    .split("/")
    .some((segment) => SESSIONLESS_PATH_SEGMENTS.has(segment.toLowerCase())) ||
  [...url.searchParams].some(([rawKey, value]) => {
    const key = rawKey.toLowerCase();
    return (
      BEARER_QUERY_KEYS.has(key) ||
      isSignedQueryKey(key) ||
      (key === "usp" && value.toLowerCase() === "sharing")
    );
  });

const checkSourceUrl = (
  value: unknown,
  sourceHosts: readonly string[],
): Checked<string> => {
  if (value == null) return { code: "missing" };
  if (typeof value !== "string" || !URL.canParse(value)) {
    return { code: "invalid" };
  }
  const url = new URL(value);
  const isAccessControlled =
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    sourceHosts.includes(url.host) &&
    !isPublicOrSignedLink(url);
  return isAccessControlled
    ? { value: url.href }
    : { code: "not_access_controlled" };
};

const checkSummary = (value: unknown): Checked<string> => {
  if (value == null) return { code: "missing" };
  if (typeof value !== "string") return { code: "invalid" };
  const summary = value.trim();
  if (!summary) return { code: "missing" };
  if (summary.length > MAX_SUMMARY_LENGTH) return { code: "too_long" };
  return { value: summary };
};

type CheckedFields = {
  [Field in keyof SalesSummaryRecord]: Checked<SalesSummaryRecord[Field]>;
};

const collectErrors = (checked: CheckedFields): FieldError[] =>
  (Object.keys(checked) as (keyof SalesSummaryRecord)[]).flatMap((field) => {
    const result = checked[field];
    return "code" in result ? [{ field, code: result.code }] : [];
  });

const projectRecord = ({
  direction,
  occurred_at,
  participant_ids,
  source_url,
  summary,
}: CheckedFields): SalesSummaryRecord | undefined => {
  if (
    "code" in direction ||
    "code" in occurred_at ||
    "code" in participant_ids ||
    "code" in source_url ||
    "code" in summary
  ) {
    return undefined;
  }
  return {
    direction: direction.value,
    occurred_at: occurred_at.value,
    participant_ids: participant_ids.value,
    source_url: source_url.value,
    summary: summary.value,
  };
};

const readApprovedFields = (
  input: Record<string, unknown>,
): Record<keyof SalesSummaryRecord, unknown> | undefined => {
  try {
    const { direction, occurred_at, participant_ids, source_url, summary } =
      input;
    return { direction, occurred_at, participant_ids, source_url, summary };
  } catch {
    return undefined;
  }
};

const rejectInput = (): SalesSummaryResult => ({
  status: "rejected",
  errors: [{ field: "input", code: "invalid" }],
});

const screenAndCheck = (
  input: unknown,
  sourceHosts: readonly string[],
  now: Date,
): SalesSummaryResult => {
  if (!isObject(input)) return rejectInput();
  const fields = readApprovedFields(input);
  const { reasons, isIncomplete } = scanForForbidden(fields, input);
  if (reasons.length > 0) return { status: "review", reasons };
  if (!fields || isIncomplete) return rejectInput();
  const checked: CheckedFields = {
    direction: checkDirection(fields.direction),
    occurred_at: checkOccurredAt(fields.occurred_at, now),
    participant_ids: checkParticipants(fields.participant_ids),
    source_url: checkSourceUrl(fields.source_url, sourceHosts),
    summary: checkSummary(fields.summary),
  };
  const record = projectRecord(checked);
  if (!record) return { status: "rejected", errors: collectErrors(checked) };
  // Normalizing a value can form forbidden text that its raw input did not hold.
  const projected = scanForForbidden(record);
  return projected.reasons.length > 0
    ? { status: "review", reasons: projected.reasons }
    : { status: "accepted", record };
};

export const validateSalesSummary = (
  input: unknown,
  {
    sourceHosts = DEFAULT_SOURCE_HOSTS,
    now = new Date(),
  }: SalesSummaryOptions = {},
): SalesSummaryResult => {
  try {
    return screenAndCheck(input, sourceHosts, now);
  } catch {
    return rejectInput();
  }
};

export const toLogEvent = (
  result: SalesSummaryResult,
): SalesSummaryLogEvent => {
  if (result.status === "rejected") {
    return {
      status: "rejected",
      errors: result.errors.map(({ field, code }) => ({ field, code })),
    };
  }
  if (result.status === "review") {
    return { status: "review", reasons: [...result.reasons] };
  }
  const { direction, occurred_at, participant_ids } = result.record;
  return {
    status: "accepted",
    direction,
    occurred_at,
    participant_count: participant_ids.length,
  };
};

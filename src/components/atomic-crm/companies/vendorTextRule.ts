import type { Company } from "../types";
import { MAX_VENDOR_TEXT_LENGTH } from "./vendorFacts";

const OPAQUE_RUN =
  /(?<![\w+/-])(?=[\w+/-]*[A-Z])(?=[\w+/-]*[a-z])(?=[\w+/-]*[\d+/])[\w+/-]{64}/;

// Same blanks as in crm_private.is_sales_summary, because Postgres does not match all of them with \s.
const BLANK_CHARS =
  /[\u0085\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000\ufeff]/g;

const MONTH =
  "(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sept?(ember)?|oct(ober)?|nov(ember)?|dec(ember)?)";
const DAY = String.raw`\d{1,2}(st|nd|rd|th)?`;
const buildFullDate = (year: string, shortYear: string): string =>
  [
    String.raw`(?<!\d)(${DAY}[\s.,/-]+(of\s+)?(\d{1,2}|${MONTH})[\s.,/-]+${year}`,
    String.raw`${MONTH}[\s.,/-]+${DAY}[\s.,/-]+${year}`,
    String.raw`${year}([./-]\d{1,2}[./-]|[\s.,/-]+${MONTH}[\s.,/-]+)${DAY}`,
    String.raw`\d{1,2}[./-]\d{1,2}[./-]${shortYear})(?!\d)`,
  ].join("|");
// Anywhere near a patient, a full date up to 2024 is read as a birth date. Later ones can be scheduling dates,
// and so can two-digit years from 25 to 29.
const PAST_DATE = buildFullDate(
  String.raw`(19\d{2}|20[01]\d|202[0-4])`,
  String.raw`([013-9]\d|2[0-4])`,
);
// Right next to "patient" and a name, a full date of any year is read as a birth date. Words are read as a name
// unless one of them is a work word. In brackets, or after the date, only the first word counts, because a surname
// can be a work word. Event words are not surnames, so one may also come later in brackets, or second after the
// date. Plurals are listed one by one, because some, such as "Weeks", are surnames. A short weekday is not a name
// either when the date comes next, or a time of day and then the date, a work word or an event word. After a clock
// time and "PT", a topic word counts like a time of day, and a link word may come next. "Sun" is also a surname, so
// it always needs that clock time.
const ANY_DATE = buildFullDate(String.raw`(19|20)\d{2}`, String.raw`\d{2}`);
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
const TIME_OF_DAY = String.raw`(((early|mid|late|later|just|right|shortly|soon|first\s+thing)[\s-]+)?((in|at|after|before|around|about|by|over|during|until|till|from|past)\s+)?(the\s+)?((early|mid|late)[\s-]+)?(morning|afternoon|evening|night|noon|mid-?day|midnight|lunch([\s-]?time)?|breakfast|dinner|((business|office)\s+)?hours|close\s+of\s+business|cob|eod|end\s+of\s+(the\s+)?day)(\s+[ecmp][sd]?t)?|[ap]\.?m|tonight|first\s+thing|(this|next)\s+week)`;
const LINK_WORD = "(after|at|before|by|in|on|until|via|with|w/)";
const TOPIC_WORD = String.raw`(about|for|booked|canceled|confirmed|moved|postponed|rescheduled|scheduled)(\s+the)?`;
const AFTER_CLOCK_TIME = String.raw`(?<=\d(\s*[ap]\.?m\.?)?\s*pt${NAME_GAP}[a-z]+(${WEEKDAY_GAP})?)`;
const WEEKDAY_DETAIL = String.raw`(${TIME_OF_DAY}|${AFTER_CLOCK_TIME}${TOPIC_WORD})${WEEKDAY_GAP}`;
const SHORT_WEEKDAY = String.raw`(mon|tues?|wed|thu(rs?)?|fri|sat|sun${AFTER_CLOCK_TIME})${WEEKDAY_GAP}((${WEEKDAY_DETAIL})?((the\s+)?\d|${MONTH}(?![a-z]))|${WEEKDAY_DETAIL}(${WORK_WORD}|${EVENT_WORD})(?![a-z])|${AFTER_CLOCK_TIME}(?!${TIME_OF_DAY})${LINK_WORD}(?![a-z]))`;
const buildNameStart = (maxWords: number, maxEventWords = maxWords): string =>
  String.raw`(?!([^\s\d]+\s+){0,${maxWords - 1}}[^\s\da-z]*(${WORK_WORD})(?![a-z]))(?!([^\s\d]+\s+){0,${maxEventWords - 1}}[^\s\da-z]*(${EVENT_WORD})(?![a-z]))(?!${SHORT_WEEKDAY})[^\s\d.,;()[|/\u2013\u2014-]`;

// Keep in sync with crm_private.is_sales_summary in supabase/schemas/01_tables.sql
const FORBIDDEN = [
  /(?<![a-z])(MRN|D[\s._/-]{0,3}O[\s._/-]{0,3}B|SSN|date[\s._/-]{0,3}of[\s._/-]{0,3}birth|birth[\s_-]?dates?|medical record (number|no))(?![a-z])/i,
  /(?<![a-z])patient('s)?[\s_-]*(id|name|mrn|dob|record|chart)(?![a-z])/i,
  /(?<![a-z])((patient|pt)\s*[:#=]\s*\S|patients\s*[:#=]\s*[a-z])/i,
  /(?<![a-z])(born|birth[\s_-]?day)[\s:#=,(-]*((on|is|was|the)\s+){0,2}(\d{1,4}(st|nd|rd|th)?[\s./-]+(of\s+)?[a-z\d]{1,9}[\s.,/-]+\d{2,4}|[a-z]{3,9}\.?\s+\d{1,2}(st|nd|rd|th)?,?\s+\d{2,4})(?!\d)/i,
  /(?<![a-z])(patient|pt)(?![a-z]).{0,80}((?<![a-z])born(?![a-z])|(?<!\d)(\d{1,2}(st|nd|rd|th)?[\s./-]+(of\s+)?[a-z\d]{1,9}[\s.,/-]+19\d{2}|19\d{2}[./-]\d{1,2}[./-]\d{1,2}|[a-z]{3,9}\.?\s+\d{1,2}(st|nd|rd|th)?,?\s+19\d{2})(?!\d))/is,
  new RegExp(
    String.raw`(?<![a-z])(born|birth[\s_-]?day)[\s:#=,(-]*((on|is|was|the)\s+){0,2}(${MONTH}[\s.,/-]+${DAY}[\s.,/-]+\d{2,4}|\d{4}[\s.,/-]+(\d{1,2}|${MONTH})[\s.,/-]+${DAY})(?!\d)`,
    "i",
  ),
  new RegExp(
    String.raw`(?<![a-z])(patient|pt)(?![a-z]).{0,80}${PAST_DATE}`,
    "is",
  ),
  new RegExp(
    String.raw`${PAST_DATE}.{0,80}(?<![a-z])(patient|pt)(?![a-z])`,
    "is",
  ),
  new RegExp(
    String.raw`(?<![a-z])(patient|pt)(?![a-z])${NAME_GAP}${buildNameStart(6)}[^\s\d]*(\s+[^\s\d]+){0,5}\s*${ANY_DATE}`,
    "i",
  ),
  new RegExp(
    String.raw`(?<![a-z])(patient|pt)(?![a-z])${NAME_GAP}${buildNameStart(1, 6)}[^\s\d]*(\s+[^\s\d]+){0,5}\s*[(\[]\s*${ANY_DATE}`,
    "i",
  ),
  new RegExp(
    String.raw`${ANY_DATE}[\s.,;:)\]-]+(patient|pt)(?![a-z])${NAME_GAP}${buildNameStart(1, 2)}`,
    "i",
  ),
  /(?<![a-z])(ICD[- ]?(9|10)(-(CM|PCS))?|diagnosis|dx)( codes?)?(\s*[:#=]\s*\S|\s+[a-z]\d{2})/i,
  /(?<![a-z])(claim|dispute|appeal|idr|arbitration|eob|denial)([\s_-]*[:#=]\s*|[\s_-]+(id|no\.?|number|code|case|ref(erence)?)(?![a-z])[\s:#=]*)\S{0,40}\d/i,
  /(?<![a-z])(claim|dispute|appeal|idr|arbitration|eob|denial)[\s_-]+([a-z]{1,5}-?)?\d{4}/i,
  /(?<![a-z])(claim|dispute|appeal|idr|arbitration|eob|denial)[\s_-]*id(?![a-z])/i,
  /(?<![a-z])(claim|dispute|appeal|idr|arbitration|eob|denial)([\s_-]+(no|number|code|case|ref(erence)?|details?|reason|amount|status|outcome)\.?){1,3}\s*[:#=]\s*\S/i,
  /^[ \t]*(claim|dispute|appeal|denial)\s*[:#=]\s*\S/im,
  /^[ \t*]*(from|to|cc|bcc|subject|sender|reply-to|in-reply-to|references|message-id|return-path|delivered-to|received|mime-version|(content|x|arc|list|resent|dkim)-[a-z\d-]+)[ \t*]*:/im,
  /^[ \t*]*date[ \t*]*:[ \t*]*([a-z]{3},\s*)?\d{1,2}\s+[a-z]{3}\s+\d{4}/im,
  /data:[^,\s]{0,100};base64,/i,
  /\S\.(pdf|docx?|xlsx?|pptx?|csv|png|jpe?g|gif|tiff?|eml|msg|zip)(?![a-z\d])/i,
  /(?<![a-z])((see|find) attached(?![a-z])|attachments?\s*:)/i,
  /^[ \t\v\f\u0085\u00a0\u00ad\u1680\u180e\u2000-\u200f\u2028-\u202f\u205f-\u206f\u2800\u3000\ufeff]*>/m,
  /(?<![a-z])On[\s\u0085\u00a0\u00ad\u1680\u180e\u2000-\u200f\u2028-\u202f\u205f-\u206f\u2800\u3000\ufeff].{1,200}[\s\u0085\u00a0\u00ad\u1680\u180e\u2000-\u200f\u2028-\u202f\u205f-\u206f\u2800\u3000\ufeff]wrote:/is,
  /--[ \t]*original message|forwarded message/i,
  /unsubscribe|out of office|automatic reply|auto-?reply|mailer-daemon|delivery status notification/i,
];

export const isSalesSummary = (text: string): boolean => {
  const spacedText = text.replace(BLANK_CHARS, " ");
  return (
    /\S/.test(text) &&
    Array.from(text).length <= MAX_VENDOR_TEXT_LENGTH &&
    !OPAQUE_RUN.test(text) &&
    !FORBIDDEN.some((pattern) => pattern.test(spacedText))
  );
};

export type VendorTextField = "vendor" | "handles" | "known" | "source";

type VendorTexts = Pick<
  Company,
  "vendor_name" | "vendor_handles" | "vendor_known" | "vendor_source"
>;

export const findRefusedVendorFields = ({
  vendor_name,
  vendor_handles,
  vendor_known,
  vendor_source,
}: VendorTexts): VendorTextField[] => {
  const texts: [VendorTextField, string | null | undefined][] = [
    ["vendor", vendor_name],
    ["handles", vendor_handles],
    ["known", vendor_known],
    ["source", vendor_source],
  ];
  return texts
    .filter(([, text]) => text != null && !isSalesSummary(text))
    .map(([field]) => field);
};

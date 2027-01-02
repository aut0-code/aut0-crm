// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_FUTURE_SKEW_MS,
  MAX_PARTICIPANTS,
  MAX_SCAN_DEPTH,
  MAX_SCAN_NODES,
  MAX_SUMMARY_LENGTH,
  toLogEvent,
  validateSalesSummary,
} from "./salesPrivacy";

const NOW = new Date("2026-01-02T00:00:00.000Z");
const SOURCE_URL = "https://mail.google.com/mail/u/0/#inbox/SYNTHMSG0001";
const RECORD_FIELDS = [
  "direction",
  "occurred_at",
  "participant_ids",
  "source_url",
  "summary",
];

const SCREENING_BUDGET_MS = 100;

const buildInput = (overrides: Record<string, unknown> = {}) => ({
  direction: "inbound",
  occurred_at: "2026-01-01T10:00:00+02:00",
  participant_ids: [
    { kind: "contact", id: 101 },
    { kind: "sale", id: 101 },
  ],
  source_url: SOURCE_URL,
  summary: "SYNTH-SUMMARY-0001",
  ...overrides,
});

const buildParticipants = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    kind: "contact",
    id: index + 1,
  }));

const validate = (input: unknown) => validateSalesSummary(input, { now: NOW });

const validateAccepted = (input: unknown) => {
  const result = validate(input);
  if (result.status !== "accepted") {
    throw new Error(`expected acceptance, got ${JSON.stringify(result)}`);
  }
  return result;
};

const rejections: [
  field: string,
  description: string,
  code: string,
  value: unknown,
][] = [
  ["direction", "undefined", "missing", undefined],
  ["direction", "null", "missing", null],
  ["direction", "unknown value", "invalid", "SYNTH-BAD-sideways"],
  ["occurred_at", "undefined", "missing", undefined],
  ["occurred_at", "number", "invalid", 1767261600000],
  ["occurred_at", "free text", "invalid", "SYNTH-BAD-yesterday"],
  ["occurred_at", "no offset", "invalid", "2026-01-01T10:00:00"],
  ["occurred_at", "impossible date", "invalid", "2025-02-30T10:00:00Z"],
  [
    "occurred_at",
    "finer than microseconds",
    "invalid",
    "2026-01-01T10:00:00.1234567Z",
  ],
  ["occurred_at", "far future", "invalid", "2026-01-04T00:00:00Z"],
  ["participant_ids", "undefined", "missing", undefined],
  ["participant_ids", "empty list", "missing", []],
  ["participant_ids", "non-list", "invalid", "SYNTH-BAD@example.test"],
  ["participant_ids", "email entry", "invalid", ["SYNTH-BAD@example.test"]],
  ["participant_ids", "null entry", "invalid", [null]],
  ["participant_ids", "negative id", "invalid", [{ kind: "contact", id: -1 }]],
  ["participant_ids", "string id", "invalid", [{ kind: "contact", id: "1" }]],
  ["participant_ids", "unknown kind", "invalid", [{ kind: "lead", id: 1 }]],
  [
    "participant_ids",
    "too many entries",
    "too_long",
    buildParticipants(MAX_PARTICIPANTS + 1),
  ],
  ["source_url", "undefined", "missing", undefined],
  ["source_url", "number", "invalid", 42],
  ["source_url", "unparseable", "invalid", "SYNTH-BAD not a url"],
  ...[
    ["http", "http://mail.google.com/SYNTH-BAD"],
    ["userinfo", "https://SYNTH-BAD:x@mail.google.com/mail"],
    ["foreign host", "https://example.test/SYNTH-BAD"],
    ["lookalike host", "https://mail.google.com.example.test/SYNTH-BAD"],
    ["other port", "https://mail.google.com:8443/SYNTH-BAD"],
    ["public share", "https://mail.google.com/SYNTH-BAD?usp=sharing"],
    ["token", "https://mail.google.com/mail?token=SYNTH-BAD"],
    ["AWS signature", "https://mail.google.com/m?X-Amz-Signature=SYNTH-BAD"],
    [
      "secret iCal link",
      "https://calendar.google.com/calendar/ical/x/private-SYNTH-BAD/basic.ics",
    ],
  ].map(([description, url]): (typeof rejections)[number] => [
    "source_url",
    description,
    "not_access_controlled",
    url,
  ]),
  ["summary", "undefined", "missing", undefined],
  ["summary", "blank", "missing", "   "],
  ["summary", "number", "invalid", 42],
  ["summary", "too long", "too_long", "S".repeat(MAX_SUMMARY_LENGTH + 1)],
];

const MARKER = "SYNTH-LEAK-0001";
const MAIL_URL = "https://mail.google.com/mail/";
const CALENDAR_TEMPLATE_URL =
  "https://calendar.google.com/calendar/render?action=TEMPLATE&text=Pricing";
const OPAQUE_RUN = "aB3d".repeat(16);

// Every "mail" and "MIME" field in the IANA message header registries, then
// common unregistered fields. Date and List-Unsubscribe have their own tests.
// https://www.iana.org/assignments/message-headers
const MAIL_HEADERS = `
  Accept-Language Alternate-Recipient ARC-Authentication-Results
  ARC-Message-Signature ARC-Seal Archived-At Authentication-Results
  Auto-Submitted Autoforwarded Autosubmitted Base Bcc Cc Comments
  Content-Alternative Content-Base Content-Description Content-Disposition
  Content-Duration Content-features Content-ID Content-Identifier
  Content-Language Content-Location Content-MD5 Content-Return
  Content-Transfer-Encoding Content-Translation-Type Content-Type Conversion
  Conversion-With-Loss DL-Expansion-History Deferred-Delivery Delivery-Date
  Discarded-X400-IPMS-Extensions Discarded-X400-MTS-Extensions
  Disclose-Recipients Disposition-Notification-Options
  Disposition-Notification-To DKIM-Signature Downgraded-Bcc Downgraded-Cc
  Downgraded-Disposition-Notification-To Downgraded-Final-Recipient
  Downgraded-From Downgraded-In-Reply-To Downgraded-Mail-From
  Downgraded-Message-Id Downgraded-Original-Recipient Downgraded-Rcpt-To
  Downgraded-References Downgraded-Reply-To Downgraded-Resent-Bcc
  Downgraded-Resent-Cc Downgraded-Resent-From Downgraded-Resent-Reply-To
  Downgraded-Resent-Sender Downgraded-Resent-To Downgraded-Return-Path
  Downgraded-Sender Downgraded-To Encoding Encrypted Expires Expiry-Date From
  Generate-Delivery-Report HP-Outer Importance In-Reply-To Incomplete-Copy
  Keywords Language Latest-Delivery-Time List-Archive List-Help List-ID
  List-Owner List-Post List-Subscribe
  Message-Context Message-ID Message-Type MIME-Version MMHS-Exempted-Address
  MMHS-Extended-Authorisation-Info MMHS-Subject-Indicator-Codes
  MMHS-Handling-Instructions MMHS-Message-Instructions
  MMHS-Codress-Message-Indicator MMHS-Originator-Reference
  MMHS-Primary-Precedence MMHS-Copy-Precedence MMHS-Message-Type
  MMHS-Other-Recipients-Indicator-To MMHS-Other-Recipients-Indicator-CC
  MMHS-Acp127-Message-Identifier MMHS-Originator-PLAD MT-Priority Obsoletes
  Organization Original-Encoded-Information-Types Original-From
  Original-Message-ID Original-Recipient Originator-Return-Address
  Original-Subject PICS-Label Prevent-NonDelivery-Report Priority Received
  Received-SPF References Reply-By Reply-To Require-Recipient-Valid-Since
  Resent-Bcc Resent-Cc Resent-Date Resent-From Resent-Message-ID
  Resent-Reply-To Resent-Sender Resent-To Return-Path Sender Sensitivity
  Solicitation Subject Supersedes TLS-Report-Domain TLS-Report-Submitter
  TLS-Required To VBR-Info X400-Content-Identifier X400-Content-Return
  X400-Content-Type X400-MTS-Identifier X400-Originator X400-Received
  X400-Recipients X400-Trace
  Apparently-To Author CFBL-Address CFBL-Feedback-ID Delivered-To
  EDIINT-Features Eesst-Version Errors-To Face Form-Sub Jabber-ID
  MMHS-Authorizing-Users Privicon SIO-Label SIO-Label-History Wrong-Recipient
  X-Archived-At X-Face X-Mittente X-Ricevuta X-Riferimento-Message-ID
  X-TipoRicevuta X-Trasporto X-VerificaSicurezza
  Autocrypt BIMI-Location BIMI-Selector DomainKey-Signature Envelope-From
  Envelope-To Feedback-ID Mail-Followup-To Mail-Reply-To Precedence
  Return-Receipt-To Thread-Index Thread-Topic User-Agent X-Mailer
`
  .trim()
  .split(/\s+/);

const forbidden: [
  reason: string,
  description: string,
  overrides: Record<string, unknown>,
][] = [
  ["patient_detail", "key", { patient_name: MARKER }],
  ["patient_detail", "camelCase key", { patientMRN: MARKER }],
  ["patient_detail", "nested key", { metadata: { member: { dob: MARKER } } }],
  [
    "patient_detail",
    "participant key",
    { participant_ids: [{ kind: "contact", id: 1, ssn: MARKER }] },
  ],
  ["patient_detail", "MRN text", { summary: `Call re MRN ${MARKER}` }],
  ["patient_detail", "DOB text", { summary: `DOB 1900-01-01 ${MARKER}` }],
  ["patient_detail", "ICD-10 text", { summary: `ICD-10: ${MARKER}` }],
  ["patient_detail", "text in an unknown key", { notes: `MRN: ${MARKER}` }],
  [
    "patient_detail",
    "encoded text in the source URL",
    {
      source_url: `https://mail.google.com/mail/#search/%ZZ+patient+id%3A${MARKER}`,
    },
  ],
  ["patient_detail", "bare label", { summary: `Patient: ${MARKER}` }],
  ["patient_detail", "plural label", { summary: `Patients: ${MARKER}` }],
  ["patient_detail", "short label", { summary: `Seen today. Pt: ${MARKER}` }],
  [
    "patient_detail",
    "text that forms when the source URL is normalized",
    { source_url: `${MAIL_URL}#search/MR\nN:${MARKER}` },
  ],
  [
    "patient_detail",
    "twice-encoded text in the source URL",
    { source_url: `${MAIL_URL}#search/patient%2520id%253A${MARKER}` },
  ],
  ["dispute_detail", "key", { dispute_id: MARKER }],
  ["dispute_detail", "nested key", { metadata: [{ claimNumber: MARKER }] }],
  [
    "dispute_detail",
    "participant key",
    { participant_ids: [{ kind: "contact", id: 1, claim_id: MARKER }] },
  ],
  ["dispute_detail", "claim text", { summary: `Claim #${MARKER}` }],
  ["dispute_detail", "bare claim number", { summary: `Claim 1234 ${MARKER}` }],
  ["dispute_detail", "dispute text", { summary: `Dispute ID ${MARKER}` }],
  ["dispute_detail", "IDR text", { summary: `IDR case: ${MARKER}` }],
  [
    "dispute_detail",
    "ID label with a value that has no digit",
    { summary: `Dispute ID: SYNTHETIC ${MARKER}` },
  ],
  [
    "dispute_detail",
    "ID label with no delimiter or digit",
    { summary: `Claim ID SYNTHETIC ${MARKER}` },
  ],
  [
    "dispute_detail",
    "detail label",
    { summary: `Call notes. Denial reason: untimely ${MARKER}` },
  ],
  [
    "dispute_detail",
    "bare label on its own line",
    { summary: `Hello\nDispute: untimely ${MARKER}` },
  ],
  [
    "dispute_detail",
    "source URL query key",
    { source_url: `${MAIL_URL}?claim_id=${MARKER}` },
  ],
  ["raw_mail", "key", { body: MARKER }],
  ["raw_mail", "camelCase key", { HtmlBody: MARKER }],
  ["raw_mail", "nested key", { metadata: { headers: [MARKER] } }],
  ["raw_mail", "mail headers", { summary: `Hello\nSubject: ${MARKER}` }],
  [
    "raw_mail",
    "recipient headers",
    { summary: `To: ${MARKER}@example.invalid\r\nCc: team@example.invalid` },
  ],
  ...MAIL_HEADERS.map((header): [string, string, Record<string, unknown>] => [
    "raw_mail",
    `${header} header`,
    { summary: `Hello\r\n${header}: ${MARKER}` },
  ]),
  [
    "raw_mail",
    "threading header",
    { summary: `References: <${MARKER}@example.invalid>` },
  ],
  [
    "raw_mail",
    "folded header",
    { summary: `Hello\r\nREFERENCES :\r\n <${MARKER}@example.invalid>` },
  ],
  [
    "raw_mail",
    "Date header",
    { summary: `Date: Thu, 1 Jan 2026 10:00:00 +0000\n${MARKER}` },
  ],
  ["raw_mail", "bold header", { summary: `*To:* ${MARKER}` }],
  ["raw_mail", "bold header name", { summary: `**References**: ${MARKER}` }],
  [
    "raw_mail",
    "header indented with a non-breaking space",
    { summary: `Hello\n\u00a0References: ${MARKER}` },
  ],
  [
    "raw_mail",
    "header after whitespace that trimming removes",
    { summary: `\u00a0Subject: ${MARKER}` },
  ],
  ["raw_mail", "header with no prefix", { summary: `X-Mailer: ${MARKER}` }],
  ...[
    ["a zero-width space", `\u200bX-Mailer: ${MARKER}`],
    ["a zero-width space before Subject", `\u200bSubject: ${MARKER}`],
    ["a zero-width non-joiner", `\u200cX-Mailer: ${MARKER}`],
    ["a space and a zero-width space", ` \u200bX-Mailer: ${MARKER}`],
    ["a newline and a zero-width space", `Hello\n\u200bX-Mailer: ${MARKER}`],
    ["a byte order mark", `Hello\n\ufeffX-Mailer: ${MARKER}`],
    [
      "a zero-width space before Date",
      `\u200bDate: Thu, 1 Jan 2026 10:00:00 +0000\n${MARKER}`,
    ],
    ["a combining grapheme joiner", `\u034fX-Mailer: ${MARKER}`],
    ["a Hangul filler", `\u3164X-Mailer: ${MARKER}`],
    ["a variation selector", `\ufe0fX-Mailer: ${MARKER}`],
    ["a combining grapheme joiner before Subject", `\u034fSubject: ${MARKER}`],
    [
      "a newline and a combining grapheme joiner",
      `Hello\n\u034fX-Mailer: ${MARKER}`,
    ],
    ["a newline and a Hangul filler", `Hello\n\u3164X-Mailer: ${MARKER}`],
    ["a newline and a variation selector", `Hello\n\ufe0fX-Mailer: ${MARKER}`],
    ["a space and a combining grapheme joiner", ` \u034fX-Mailer: ${MARKER}`],
    ["a CRLF and a Hangul filler", `Hello\r\n\u3164X-Mailer: ${MARKER}`],
    ["a CRLF and a variation selector", `Hello\r\n\ufe0fX-Mailer: ${MARKER}`],
    [
      "a combining grapheme joiner before Date",
      `\u034fDate: Thu, 1 Jan 2026 10:00:00 +0000\n${MARKER}`,
    ],
    [
      "a Hangul filler before Date",
      `\u3164Date: Thu, 1 Jan 2026 10:00:00 +0000\n${MARKER}`,
    ],
    [
      "a variation selector before Date",
      `\ufe0fDate: Thu, 1 Jan 2026 10:00:00 +0000\n${MARKER}`,
    ],
    ["a braille pattern blank", `\u2800X-Mailer: ${MARKER}`],
    [
      "a newline and a braille pattern blank",
      `Hello\n\u2800X-Mailer: ${MARKER}`,
    ],
    [
      "a braille pattern blank before Date",
      `\u2800Date: Thu, 1 Jan 2026 10:00:00 +0000\n${MARKER}`,
    ],
  ].map(([prefix, summary]): [string, string, Record<string, unknown>] => [
    "raw_mail",
    `header hidden by ${prefix}`,
    { summary },
  ]),
  [
    "raw_mail",
    "header with a zero-width space before the colon",
    { summary: `X-Mailer\u200b: ${MARKER}` },
  ],
  [
    "raw_mail",
    "header with a combining grapheme joiner before the colon",
    { summary: `X-Mailer\u034f: ${MARKER}` },
  ],
  [
    "raw_mail",
    "header with a Hangul filler before the colon",
    { summary: `X-Mailer\u3164: ${MARKER}` },
  ],
  [
    "raw_mail",
    "header with a variation selector before the colon",
    { summary: `X-Mailer\ufe0f: ${MARKER}` },
  ],
  [
    "raw_mail",
    "header after a line separator",
    { summary: `\u2028X-Mailer: ${MARKER}` },
  ],
  ...[
    ["a line separator", `Hello\u2028X-Mailer: ${MARKER}`],
    ["a paragraph separator", `Hello\u2029X-Mailer: ${MARKER}`],
    [
      "a line separator and a zero-width space",
      `Hello\u2028\u200bX-Mailer: ${MARKER}`,
    ],
    [
      "a line separator and split by a combining grapheme joiner",
      `Hello\u2028X-\u034fMailer: ${MARKER}`,
    ],
    [
      "a line separator before Date",
      `Hello\u2028Date: Thu, 1 Jan 2026 10:00:00 +0000\n${MARKER}`,
    ],
  ].map(([prefix, summary]): [string, string, Record<string, unknown>] => [
    "raw_mail",
    `header after text and ${prefix}`,
    { summary },
  ]),
  [
    "raw_mail",
    "X-Mailer header after a non-breaking space",
    { summary: `\u00a0X-Mailer: ${MARKER}` },
  ],
  [
    "raw_mail",
    "header with a line separator before the colon",
    { summary: `X-Mailer\u2028: ${MARKER}` },
  ],
  [
    "raw_mail",
    "header with a braille pattern blank before the colon",
    { summary: `X-Mailer\u2800: ${MARKER}` },
  ],
  ...[
    ["a combining grapheme joiner", `X-\u034fMailer: ${MARKER}`],
    [
      "a combining grapheme joiner on a later line",
      `Hello\nX-\u034fMailer: ${MARKER}`,
    ],
    ["a braille pattern blank", `X-\u2800Mailer: ${MARKER}`],
    ["a zero-width space", `Sub\u200bject: ${MARKER}`],
    [
      "a combining grapheme joiner in Date",
      `Da\u034fte: Thu, 1 Jan 2026 10:00:00 +0000\n${MARKER}`,
    ],
  ].map(([splitter, summary]): [string, string, Record<string, unknown>] => [
    "raw_mail",
    `header split by ${splitter}`,
    { summary },
  ]),
  [
    "raw_mail",
    "Date header spaced with byte order marks",
    { summary: `Date: Thu, 1\ufeffJan\ufeff2026\n${MARKER}` },
  ],
  [
    "raw_mail",
    "Date header with a paragraph separator before the colon",
    { summary: `Date\u2029: Thu, 1 Jan 2026\n${MARKER}` },
  ],
  ...[
    ["body", `?view=cm&body=${MARKER}`],
    ["encoded body key", `?view=cm&b%6Fdy=${MARKER}`],
    ["subject", `?view=cm&su=${MARKER}`],
    ["recipient", `?view=cm&to=${MARKER}@example.invalid`],
    ["fragment body", `#inbox?compose=new&body=${MARKER}`],
    [
      "nested mailto body",
      `?extsrc=mailto&url=mailto%3Aa%40example.invalid%3Fbody%3D${MARKER}`,
    ],
    ["header text", `?q=Subject%3A+${MARKER}`],
    ["threading header text", `?q=References%3A+${MARKER}`],
    ["threading key", `?view=cm&references=${MARKER}`],
    [
      "nested mailto threading key",
      `?extsrc=mailto&url=mailto%3Aa%40example.invalid%3FIn-Reply-To%3D${MARKER}`,
    ],
    [
      "nested mailto references key",
      `?extsrc=mailto&url=mailto%3Aa%40example.invalid%3FReferences%3D%3C${MARKER}%40example.invalid%3E`,
    ],
    [
      "nested mailto resent header key",
      `?extsrc=mailto&url=mailto%3Aa%40example.invalid%3FResent-Message-ID%3D%3C${MARKER}%40example.invalid%3E`,
    ],
    ["extension header key", `?view=cm&x-mailer=${MARKER}`],
    ["encoded extension header key", `?view=cm&X-M%61iler=${MARKER}`],
    [
      "nested mailto extension header key",
      `?extsrc=mailto&url=mailto%3Aa%40example.invalid%3FX-Mailer%3D${MARKER}`,
    ],
    [
      "twice-encoded nested mailto extension header key",
      `?extsrc=mailto&url=mailto%3Aa%40example.invalid%253FX-Mailer%253D${MARKER}`,
    ],
    [
      "nested mailto header key with the signed query prefix",
      `?extsrc=mailto&url=mailto%3Aa%40example.invalid%3FX-Amz-Synth%3D${MARKER}`,
    ],
    [
      "encoded extension header key with an encoded hash value",
      `?%58-Mailer=%23${MARKER}`,
    ],
    [
      "encoded content header key with an encoded hash value",
      `?Cont%65nt-Description=%23${MARKER}`,
    ],
    [
      "nested mailto encoded extension header key with an encoded hash value",
      `?extsrc=mailto&url=${encodeURIComponent(`mailto:a@example.invalid?%58-Mailer=%23${MARKER}`)}`,
    ],
    [
      "twice-encoded extension header key with an encoded ampersand value",
      `?%2558-Mailer=%26${MARKER}`,
    ],
    [
      "encoded extension header key with a space before an encoded hash",
      `?%58-Mailer=+%23${MARKER}`,
    ],
    [
      "nested mailto header key with only its question mark encoded",
      `?extsrc=mailto&url=mailto:a@example.invalid%3FX-Mailer=%23${MARKER}`,
    ],
    ...MAIL_HEADERS.map((header) => [
      `nested mailto ${header} key`,
      `?extsrc=mailto&url=mailto%3Aa%40example.invalid%3F${header}%3D${MARKER}`,
    ]),
    ["base64 run", `?q=${MARKER}${OPAQUE_RUN}`],
    ["base64 run in the fragment", `#inbox/${MARKER}${OPAQUE_RUN}`],
    ["base64 run posing as an event id", `?eid=${MARKER}${OPAQUE_RUN}`],
  ].map(([description, suffix]): [string, string, Record<string, unknown>] => [
    "raw_mail",
    `source URL ${description}`,
    { source_url: `${MAIL_URL}${suffix}` },
  ]),
  [
    "raw_mail",
    "base64 run beside a calendar event id",
    {
      source_url: `https://calendar.google.com/calendar/event?eid=x&q=${MARKER}${OPAQUE_RUN}`,
    },
  ],
  ...[
    ["header in a Gmail search", `${MAIL_URL}#search/Subject%3A+${MARKER}`],
    [
      "header after a Gmail search operator",
      `${MAIL_URL}#search/subject%3AX-Mailer%3A${MARKER}`,
    ],
    [
      "header on a later line of a Gmail search",
      `${MAIL_URL}#search/subject%3Apricing%0Asubject%3A${MARKER}`,
    ],
    [
      "header key beside a Gmail search operator",
      `${MAIL_URL}?X-Mailer=${MARKER}#search/subject%3Apricing`,
    ],
    ["search operator outside a Gmail search", `${MAIL_URL}#to%3A${MARKER}`],
    ["text key outside a Calendar template", `${MAIL_URL}?text=${MARKER}`],
    [
      "header key in a Calendar template",
      `${CALENDAR_TEMPLATE_URL}&X-Mailer=${MARKER}`,
    ],
    [
      "nested mailto header key in a Calendar template",
      `${CALENDAR_TEMPLATE_URL}&location=mailto%3Aa%40example.invalid%3FX-Mailer%3D${MARKER}`,
    ],
    [
      "nested text key in a Calendar template",
      `${CALENDAR_TEMPLATE_URL}&location=mailto%3Aa%40example.invalid%3Ftext%3D${MARKER}`,
    ],
    [
      "header in a Calendar template title",
      `${CALENDAR_TEMPLATE_URL}%0ASubject%3A+${MARKER}`,
    ],
    [
      "description in a Calendar template",
      `${CALENDAR_TEMPLATE_URL}&details=${MARKER}`,
    ],
  ].map(([description, url]): [string, string, Record<string, unknown>] => [
    "raw_mail",
    description,
    { source_url: url },
  ]),
  ["raw_mail", "base64 run", { summary: `${MARKER}${"aB3d".repeat(16)}` }],
  ["raw_mail", "data URI", { summary: `data:text/html;base64,${MARKER}` }],
  ["attachment", "key", { attachments: [{ label: MARKER }] }],
  ["attachment", "nested key", { metadata: { fileName: MARKER } }],
  ["attachment", "file name", { summary: `Sent ${MARKER}.pdf` }],
  ["attachment", "cue", { summary: `See attached ${MARKER}` }],
  ["unrelated_content", "key", { newsletter: MARKER }],
  ["unrelated_content", "nested key", { metadata: { quoted_text: MARKER } }],
  ["unrelated_content", "quoted line", { summary: `Yes\n> ${MARKER}` }],
  [
    "unrelated_content",
    "reply chain",
    { summary: `On Mon, 1 Jan 2026, ${MARKER} wrote:` },
  ],
  ...[
    ["a non-breaking space", "\u00a0"],
    ["a narrow non-breaking space", "\u202f"],
    ["an ideographic space", "\u3000"],
    ["a next line character", "\u0085"],
    ["a braille blank", "\u2800"],
    ["a zero-width space", "\u200b"],
  ].flatMap(([name, blank]): [string, string, Record<string, unknown>][] => [
    [
      "unrelated_content",
      `reply chain with ${name}`,
      { summary: `On${blank}Tue, ${MARKER}${blank}wrote:` },
    ],
    [
      "unrelated_content",
      `quoted line after ${name}`,
      { summary: `Yes\n${blank}> ${MARKER}` },
    ],
  ]),
  [
    "unrelated_content",
    "quote that starts with a non-breaking space",
    { summary: `\u00a0> Synthetic quote ${MARKER}` },
  ],
  [
    "unrelated_content",
    "reply chain split by a zero-width space",
    { summary: `On Tue, ${MARKER} wro\u200bte:` },
  ],
  ["unrelated_content", "bulk mail", { summary: `${MARKER} Unsubscribe` }],
  ["unrelated_content", "auto-reply", { summary: `Out of office ${MARKER}` }],
];

const nest = (depth: number): unknown =>
  depth === 0 ? MARKER : { child: nest(depth - 1) };

const withThrowingGetter = (key: string) =>
  Object.defineProperty(buildInput(), key, {
    enumerable: true,
    get: () => {
      throw new Error(MARKER);
    },
  });

const buildCyclicInput = () => {
  const input: Record<string, unknown> = buildInput({ notes: MARKER });
  input.self = input;
  return input;
};

const REJECTED_INPUT = {
  status: "rejected",
  errors: [{ field: "input", code: "invalid" }],
};

describe("validateSalesSummary", () => {
  it("accepts a minimal summary and returns exactly the approved fields", () => {
    const result = validateAccepted(
      buildInput({
        participant_ids: [
          { kind: "contact", id: 101 },
          { kind: "sale", id: 101 },
          { kind: "contact", id: 101 },
        ],
        summary: "  SYNTH-SUMMARY-0001  ",
      }),
    );

    expect(result.record).toEqual({
      direction: "inbound",
      occurred_at: "2026-01-01T08:00:00.000Z",
      participant_ids: [
        { kind: "contact", id: 101 },
        { kind: "sale", id: 101 },
      ],
      source_url: SOURCE_URL,
      summary: "SYNTH-SUMMARY-0001",
    });
    expect(Object.keys(result.record).sort()).toEqual(RECORD_FIELDS);
  });

  it.each([
    ["2026-01-01T08:00:00.000900Z", "2026-01-01T08:00:00.000900Z"],
    ["2026-01-01T10:00:00.1234+02:00", "2026-01-01T08:00:00.123400Z"],
    ["2026-01-01T08:00:00.123Z", "2026-01-01T08:00:00.123Z"],
    ["2026-01-01T08:00:00.123000Z", "2026-01-01T08:00:00.123Z"],
  ])("returns %s as the canonical UTC time %s", (occurred_at, expected) => {
    const { record } = validateAccepted(buildInput({ occurred_at }));

    expect(record.occurred_at).toBe(expected);
  });

  it("drops unknown fields from the record and the log event", () => {
    const input = buildInput({
      notes: "SYNTH-EXTRA-0001",
      extra_tag: "SYNTH-EXTRA-0002",
      cc: ["SYNTH-EXTRA-0003@example.test"],
      participant_ids: [
        { kind: "contact", id: 101, email: "SYNTH-EXTRA-0004@example.test" },
      ],
    });
    expect(JSON.stringify(input).match(/SYNTH-EXTRA/g)).toHaveLength(4);

    const result = validateAccepted(input);

    expect(Object.keys(result.record).sort()).toEqual(RECORD_FIELDS);
    expect(JSON.stringify(result)).not.toContain("SYNTH-EXTRA");
    expect(JSON.stringify(toLogEvent(result))).not.toContain("SYNTH-EXTRA");
  });

  it("accepts values exactly at each limit", () => {
    const result = validate(
      buildInput({
        occurred_at: new Date(NOW.getTime() + MAX_FUTURE_SKEW_MS).toISOString(),
        participant_ids: buildParticipants(MAX_PARTICIPANTS),
        summary: "S".repeat(MAX_SUMMARY_LENGTH),
      }),
    );

    expect(result.status).toBe("accepted");
  });

  it("checks the source host against the caller's list when one is given", () => {
    const options = { now: NOW, sourceHosts: ["crm.example.test"] };

    const listed = validateSalesSummary(
      buildInput({ source_url: "https://crm.example.test/activity/1" }),
      options,
    );
    const unlisted = validateSalesSummary(buildInput(), options);

    expect(listed.status).toBe("accepted");
    expect(unlisted).toEqual({
      status: "rejected",
      errors: [{ field: "source_url", code: "not_access_controlled" }],
    });
  });

  it.each(rejections)(
    "rejects %s (%s) with code %s",
    (field, _description, code, value) => {
      const result = validate(buildInput({ [field]: value }));

      expect(result).toEqual({ status: "rejected", errors: [{ field, code }] });
    },
  );

  it("reports every invalid field in one result", () => {
    const result = validate(
      buildInput({ summary: "", source_url: "x", direction: "sideways" }),
    );

    expect(result).toEqual({
      status: "rejected",
      errors: [
        { field: "direction", code: "invalid" },
        { field: "source_url", code: "invalid" },
        { field: "summary", code: "missing" },
      ],
    });
  });

  it.each([[null], [undefined], [[]], ["x"], [42]])(
    "rejects non-object input %j",
    (input) => {
      expect(validate(input)).toEqual({
        status: "rejected",
        errors: [{ field: "input", code: "invalid" }],
      });
    },
  );
});

describe("forbidden content", () => {
  const consoleSpies = () =>
    (["log", "warn", "error", "info", "debug"] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => {}),
    );
  let spies: ReturnType<typeof consoleSpies>;

  beforeEach(() => {
    spies = consoleSpies();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const expectNoLeak = (result: ReturnType<typeof validate>) => {
    expect(JSON.stringify(result)).not.toContain(MARKER);
    expect(JSON.stringify(toLogEvent(result))).not.toContain(MARKER);
    spies.forEach((spy) => expect(spy).not.toHaveBeenCalled());
  };

  it.each(forbidden)(
    "routes %s (%s) to review without leaking into result, log event, or console",
    (reason, _description, overrides) => {
      const input = buildInput(overrides);
      expect(JSON.stringify(input)).toContain(MARKER);

      const result = validate(input);

      expect(result).toEqual({ status: "review", reasons: [reason] });
      expectNoLeak(result);
    },
  );

  it.each(["List-Unsubscribe", "List-Unsubscribe-Post"])(
    "routes a %s header to review as raw mail and unrelated content",
    (header) => {
      const result = validate(
        buildInput({ summary: `Hello\r\n${header}: ${MARKER}` }),
      );

      expect(result).toEqual({
        status: "review",
        reasons: ["raw_mail", "unrelated_content"],
      });
      expectNoLeak(result);
    },
  );

  it("prefers review over rejected when forbidden markers accompany invalid fields", () => {
    const result = validate(
      buildInput({ direction: MARKER, summary: "", claim_id: MARKER }),
    );

    expect(result).toEqual({ status: "review", reasons: ["dispute_detail"] });
    expectNoLeak(result);
  });

  it("returns deduplicated canonical reasons when multiple forbidden categories appear", () => {
    const result = validate(
      buildInput({
        newsletter: MARKER,
        attachments: [MARKER],
        body: MARKER,
        claim_id: MARKER,
        dispute_id: MARKER,
        patient_id: MARKER,
      }),
    );

    expect(result).toEqual({
      status: "review",
      reasons: [
        "patient_detail",
        "dispute_detail",
        "raw_mail",
        "attachment",
        "unrelated_content",
      ],
    });
  });

  it("drops empty or nullish forbidden keys without false-positive review", () => {
    const result = validateAccepted(
      buildInput({
        attachments: [],
        body: undefined,
        claim: {},
        has_attachments: false,
        patient_id: null,
        snippet: " ",
      }),
    );

    expect(Object.keys(result.record).sort()).toEqual(RECORD_FIELDS);
  });

  it.each([
    ["sales prose", { summary: "Claims team raised a dispute: wants a demo." }],
    [
      "practice-level volumes",
      { summary: "Patients: 200 per week. Patient volume: rising." },
    ],
    [
      "dispute product talk",
      { summary: "Asked how we track each claim number and denial code." },
    ],
    ["a to-do line", { summary: "To do: send pricing\nDate: next Tuesday" }],
    [
      "prose split by line and paragraph separators",
      {
        summary:
          "Call went well\u2028Next step: send pricing\u2029Follow up Tuesday",
      },
    ],
    [
      "a to-do line after a line separator",
      { summary: "To do: send pricing\u2028Date: next Tuesday" },
    ],
    [
      "prose with a zero-width joiner",
      { summary: "Team \u{1f469}\u200d\u{1f4bb} wants a demo" },
    ],
    [
      "prose with a combining grapheme joiner",
      { summary: "Team\u034f wants a demo" },
    ],
    [
      "a long run of byte order marks with no header",
      { summary: `Hello\n${"\ufeff".repeat(400)}pricing` },
    ],
    [
      "prose with an emoji variation selector",
      { summary: "Team \u2764\ufe0f wants a demo" },
    ],
    [
      "prose with a combining grapheme joiner",
      { summary: "Follow\u034fup call scheduled for Tuesday" },
    ],
    [
      "a long run of combining grapheme joiners with no header",
      { summary: `Hello\n${"\u034f".repeat(400)}pricing` },
    ],
    [
      "a long run of Hangul fillers with no header",
      { summary: `Hello\n${"\u3164".repeat(400)}pricing` },
    ],
    [
      "a long run of variation selectors with no header",
      { summary: `Hello\n${"\ufe0f".repeat(400)}pricing` },
    ],
    [
      "prose with a braille pattern blank",
      { summary: "Team \u2800 wants a demo" },
    ],
    [
      "a long run of braille pattern blanks with no header",
      { summary: `Hello\n${"\u2800".repeat(400)}pricing` },
    ],
    [
      "header words used as prose",
      {
        summary:
          "Checked references: two clinics.\nReferences requested.\nPriority accounts: north region.\nFollow-up: send comments",
      },
    ],
    [
      "a mail link with view parameters and an empty body",
      {
        source_url: `${MAIL_URL}u/0/?ui=2&view=om&body=&permmsgid=msg-f%3A1234#label/Sales/${"aB3d".repeat(8)}`,
      },
    ],
    [
      "a nested mailto link with no header",
      {
        source_url: `${MAIL_URL}?extsrc=mailto&url=mailto%3Aa%40example.invalid`,
      },
    ],
    [
      "an encoded header key with no value before the fragment",
      { source_url: `${MAIL_URL}?%58-Mailer=&b%6Fdy=#inbox` },
    ],
    [
      "a nested link with an empty body before its own fragment",
      {
        source_url: `${MAIL_URL}?continue=${encodeURIComponent(`${MAIL_URL}?body=#inbox`)}`,
      },
    ],
    [
      "a Gmail search link with a subject operator",
      {
        source_url: `${MAIL_URL}u/0/#search/subject%3Apricing/0123456789abcdef`,
      },
    ],
    [
      "a Gmail search link with a sender operator and view parameters",
      {
        source_url: `${MAIL_URL}u/0/?tab=rm&ogbl#search/from%3A(a%40example.invalid)+pricing`,
      },
    ],
    [
      "a Calendar template link with a title",
      { source_url: CALENDAR_TEMPLATE_URL },
    ],
    [
      "a Calendar template link with its title before the action",
      {
        source_url:
          "https://calendar.google.com/calendar/render?text=Pricing&action=TEMPLATE&dates=20260105T150000Z/20260105T153000Z",
      },
    ],
    [
      "a calendar link with a long opaque event id",
      {
        source_url: `https://calendar.google.com/calendar/event?eid=${"aB3d".repeat(24)}`,
      },
    ],
    [
      "a full participant list with contact fields",
      {
        participant_ids: buildParticipants(MAX_PARTICIPANTS).map((ref) => ({
          ...ref,
          ...Object.fromEntries(
            Array.from({ length: 12 }, (_, index) => [`extra_${index}`, "x"]),
          ),
        })),
      },
    ],
    [
      "a comparison and prose with non-breaking spaces",
      { summary: "On\u00a0call, they wrote back: costs\u00a0> 5% of awards" },
    ],
  ])("accepts %s", (_description, overrides) => {
    expect(validate(buildInput(overrides)).status).toBe("accepted");
  });

  it.each([
    ["line separators", "\u2028"],
    ["paragraph separators", "\u2029"],
  ])(
    "screens a long run of %s without quadratic backtracking",
    (_description, separator) => {
      const input = buildInput({ summary: `${separator.repeat(4000)}!` });

      const startedAt = performance.now();
      const result = validateAccepted(input);
      const elapsedMs = performance.now() - startedAt;

      expect(result.record.summary).toBe("!");
      expect(elapsedMs).toBeLessThan(SCREENING_BUDGET_MS);
    },
  );

  it.each([
    ["line separators", "\u2028\u200b"],
    ["paragraph separators", "\u2029\u200b"],
  ])(
    "screens a long run of %s mixed with zero-width spaces without quadratic backtracking",
    (_description, pair) => {
      const input = buildInput({ summary: `${pair.repeat(4000)}!` });

      const startedAt = performance.now();
      const result = validate(input);
      const elapsedMs = performance.now() - startedAt;

      expect(result).toEqual({
        status: "rejected",
        errors: [{ field: "summary", code: "too_long" }],
      });
      expect(elapsedMs).toBeLessThan(SCREENING_BUDGET_MS);
    },
  );

  it.each([
    ["summary", REJECTED_INPUT],
    ["patient_mrn", { status: "review", reasons: ["patient_detail"] }],
  ])(
    "never throws and leaks no markers when reading %s throws",
    (key, expected) => {
      const input = withThrowingGetter(key);
      expect(() => Reflect.get(input, key)).toThrow(MARKER);

      const result = validate(input);

      expect(result).toEqual(expected);
      expectNoLeak(result);
    },
  );

  it.each([
    [
      "a proxy with throwing keys",
      new Proxy(buildInput({ notes: MARKER }), {
        ownKeys: () => {
          throw new Error(MARKER);
        },
      }),
      "rejected",
    ],
    ["a cyclic object", buildCyclicInput(), "accepted"],
    [
      "an over-deep object",
      buildInput({ extra: nest(MAX_SCAN_DEPTH + 1) }),
      "rejected",
    ],
    [
      "an over-large object",
      buildInput({ extra: Array(MAX_SCAN_NODES + 1).fill(MARKER) }),
      "rejected",
    ],
    [
      "an over-deep object with a forbidden key",
      buildInput({ extra: nest(MAX_SCAN_DEPTH + 1), body: MARKER }),
      "review",
    ],
  ])(
    "never throws and leaks no markers on %s",
    (_description, input, status) => {
      const result = validate(input);

      expect(result.status).toBe(status);
      expectNoLeak(result);
    },
  );

  it("screens the summary it returns when the field is inherited or changes between reads", () => {
    const text = `MRN: ${MARKER}`;
    const { summary, ...own } = buildInput();
    const inherited = Object.assign(Object.create({ summary: text }), own);
    let reads = 0;
    const changing = Object.defineProperty(buildInput(), "summary", {
      enumerable: true,
      get: () => (reads++ === 0 ? summary : text),
    });

    const results = [validate(inherited), validate(changing)];

    results.forEach((result) => {
      expect(result).toEqual({ status: "review", reasons: ["patient_detail"] });
      expectNoLeak(result);
    });
  });
});

describe("toLogEvent", () => {
  it("carries only status and allowlisted metadata for an accepted summary", () => {
    const event = toLogEvent(validate(buildInput()));

    expect(event).toEqual({
      status: "accepted",
      direction: "inbound",
      occurred_at: "2026-01-01T08:00:00.000Z",
      participant_count: 2,
    });
  });

  it("carries only status and reason codes for a review log event", () => {
    const event = toLogEvent(validate(buildInput({ body: MARKER })));

    expect(event).toEqual({ status: "review", reasons: ["raw_mail"] });
  });

  it("carries only status and error codes for a rejected summary", () => {
    const event = toLogEvent(validate(buildInput({ direction: "sideways" })));

    expect(event).toEqual({
      status: "rejected",
      errors: [{ field: "direction", code: "invalid" }],
    });
  });

  it.each(
    rejections.filter(([, , , value]) =>
      JSON.stringify(value)?.includes("SYNTH-BAD"),
    ),
  )(
    "never echoes a rejected %s (%s) in the result or log event",
    (field, _description, _code, value) => {
      const result = validate(buildInput({ [field]: value }));

      expect(result.status).toBe("rejected");
      expect(JSON.stringify(result)).not.toContain("SYNTH");
      expect(JSON.stringify(toLogEvent(result))).not.toContain("SYNTH");
    },
  );
});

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
const OPAQUE_RUN = "aB3d".repeat(16);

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
  ...["Cc", "Bcc", "Sender", "Delivered-To", "In-Reply-To", "X-Mailer"].map(
    (header): [string, string, Record<string, unknown>] => [
      "raw_mail",
      `${header} header`,
      { summary: `Hello\r\n${header}: ${MARKER}` },
    ],
  ),
  [
    "raw_mail",
    "Date header",
    { summary: `Date: Thu, 1 Jan 2026 10:00:00 +0000\n${MARKER}` },
  ],
  ["raw_mail", "bold header", { summary: `*To:* ${MARKER}` }],
  [
    "raw_mail",
    "header after whitespace that trimming removes",
    { summary: `\u00a0Subject: ${MARKER}` },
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
      "a mail link with view parameters and an empty body",
      {
        source_url: `${MAIL_URL}u/0/?ui=2&view=om&body=&permmsgid=msg-f%3A1234#label/Sales/${"aB3d".repeat(8)}`,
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
  ])("accepts %s", (_description, overrides) => {
    expect(validate(buildInput(overrides)).status).toBe("accepted");
  });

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

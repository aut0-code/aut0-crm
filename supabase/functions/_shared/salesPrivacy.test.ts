// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  MAX_FUTURE_SKEW_MS,
  MAX_PARTICIPANTS,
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
      body: "SYNTH-EXTRA-0002",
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

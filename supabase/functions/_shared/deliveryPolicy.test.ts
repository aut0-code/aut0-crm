// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  deliverAtBoundary,
  DeliveryPolicyError,
  evaluateDelivery,
  parseDeliveryConfig,
  type DeliveryAttempt,
  type DeliveryDeps,
  type DeliveryMessage,
  type DeliveryRequest,
  type DeliverySnapshot,
} from "./deliveryPolicy.ts";

const SALES = "sales@example.test";
const EVENTS = "events@example.test";
const OUTSIDER = "outsider@example.test";
const APPROVED_HASH = "a".repeat(64);
const EDITED_HASH = "b".repeat(64);
const SUBJECT = "SYNTH-SUBJECT";
const BODY = "SYNTH-BODY";
const NOW = "2026-12-28T10:00:00.000Z";

const ENABLED_ENV: Record<string, string | undefined> = {
  OUTREACH_DELIVERY_ENABLED: "true",
  OUTREACH_DELIVERY_TEST_IDENTITIES: `${SALES}, ${EVENTS}`,
};

const REQUEST: DeliveryRequest = {
  draftId: 7,
  revisionId: 21,
  contentHash: APPROVED_HASH,
  from: SALES,
  to: [EVENTS],
};

const RECIPIENT: DeliverySnapshot["recipients"][number] = {
  contactId: 3,
  address: EVENTS,
  subject: SUBJECT,
  body: BODY,
  currentAddresses: [EVENTS],
  isRestricted: false,
};

const APPROVAL: NonNullable<DeliverySnapshot["approval"]> = {
  revisionId: 21,
  contentHash: APPROVED_HASH,
  recipientCount: 1,
  decision: "approved",
  isRevoked: false,
};

const APPROVED: DeliverySnapshot = {
  currentRevisionId: 21,
  currentContentHash: APPROVED_HASH,
  recipients: [RECIPIENT],
  approval: APPROVAL,
};

const withRecipient = (
  change: Partial<typeof RECIPIENT>,
): DeliverySnapshot => ({
  ...APPROVED,
  recipients: [{ ...RECIPIENT, ...change }],
});

const withApproval = (change: Partial<typeof APPROVAL>): DeliverySnapshot => ({
  ...APPROVED,
  approval: { ...APPROVAL, ...change },
});

const createWorld = () => {
  const state = {
    env: ENABLED_ENV,
    snapshot: APPROVED as unknown,
    loadError: null as Error | null,
    transportError: null as Error | null,
    recordError: null as Error | null,
  };
  const outbox: DeliveryMessage[] = [];
  const attemptLog: string[] = [];
  const deps: DeliveryDeps = {
    getEnv: (name) => state.env[name],
    loadSnapshot: async () => {
      if (state.loadError) throw state.loadError;
      return structuredClone(state.snapshot) as DeliverySnapshot;
    },
    transport: async (message) => {
      if (state.transportError) throw state.transportError;
      outbox.push(message);
    },
    recordAttempt: async (attempt) => {
      if (state.recordError) throw state.recordError;
      attemptLog.push(JSON.stringify(attempt));
    },
    now: () => new Date(NOW),
  };
  const deliver = (request: unknown = REQUEST) =>
    deliverAtBoundary(request, deps);
  return {
    state,
    outbox,
    deliver,
    readAttemptLog: () => attemptLog.join("\n"),
    readAttempts: () =>
      attemptLog.map((entry) => JSON.parse(entry) as DeliveryAttempt),
  };
};

const failureOf = async (delivery: Promise<void>) => {
  const error = await delivery.then(
    () => null,
    (reason: unknown) => reason,
  );
  if (!(error instanceof DeliveryPolicyError)) {
    throw new Error("Expected a DeliveryPolicyError", { cause: error });
  }
  return error;
};

const attempt = (change: object) => ({
  draftId: 7,
  revisionId: 21,
  outcome: "denied",
  at: NOW,
  ...change,
});

describe("delivery policy", () => {
  it.each([
    [SALES, EVENTS],
    [EVENTS, SALES],
  ])("sends the approved content once from %s to %s", async (from, to) => {
    const world = createWorld();
    world.state.snapshot = withRecipient({
      address: to,
      currentAddresses: [to],
    });

    await world.deliver({ ...REQUEST, from, to: [to] });

    expect(world.outbox).toEqual([{ from, to, subject: SUBJECT, body: BODY }]);
    expect(world.readAttempts()).toEqual([
      attempt({ outcome: "sent", reason: null }),
    ]);
  });

  it("treats case and outer spaces in an address as unchanged", async () => {
    const world = createWorld();
    world.state.snapshot = withRecipient({
      address: "Events@Example.test",
      currentAddresses: [OUTSIDER, " EVENTS@example.test "],
    });

    await world.deliver({ ...REQUEST, to: ["EVENTS@example.test"] });

    expect(world.outbox).toHaveLength(1);
  });

  it.each([
    ["nothing is configured", {}, "config_missing"],
    [
      "the identities are missing",
      { OUTREACH_DELIVERY_ENABLED: "true" },
      "config_missing",
    ],
    [
      "the switch is unset",
      { OUTREACH_DELIVERY_TEST_IDENTITIES: `${SALES},${EVENTS}` },
      "delivery_disabled",
    ],
    [
      "the switch is false",
      { ...ENABLED_ENV, OUTREACH_DELIVERY_ENABLED: "false" },
      "delivery_disabled",
    ],
    [
      "the switch is not exactly true",
      { ...ENABLED_ENV, OUTREACH_DELIVERY_ENABLED: "TRUE" },
      "delivery_disabled",
    ],
    ...[
      ["only one identity is configured", SALES],
      ["three identities are configured", `${SALES},${EVENTS},${OUTSIDER}`],
      ["both identities are the same", `${SALES},Sales@example.test`],
      ["an identity is not an address", `${SALES},events`],
      ["an identity is blank", `${SALES},${EVENTS},`],
    ].map(([name, identities]) => [
      name,
      { ...ENABLED_ENV, OUTREACH_DELIVERY_TEST_IDENTITIES: identities },
      "config_invalid",
    ]),
  ] as [string, Record<string, string | undefined>, string][])(
    "denies when %s",
    async (_name, env, reason) => {
      const world = createWorld();
      world.state.env = env;

      const failure = await failureOf(world.deliver());

      expect(failure.code).toBe(reason);
      expect(world.outbox).toEqual([]);
      expect(world.readAttempts()).toMatchObject([
        { outcome: "denied", reason },
      ]);
    },
  );

  it.each([
    ["an extra recipient", { to: [EVENTS, OUTSIDER] }, "extra_recipient"],
    ["a repeated recipient", { to: [EVENTS, EVENTS] }, "extra_recipient"],
    ["a recipient nobody approved", { to: [SALES] }, "recipient_not_allowed"],
    ["another sender", { from: OUTSIDER }, "recipient_not_allowed"],
    ["the recipient as sender", { from: EVENTS }, "recipient_not_allowed"],
    ["CC", { cc: [SALES] }, "cc_not_allowed"],
    ["BCC", { bcc: [SALES] }, "bcc_not_allowed"],
    [
      "a calendar invitation",
      { calendarInvite: { title: "SYNTH-INVITE" } },
      "calendar_invite_not_allowed",
    ],
    ["an older revision", { revisionId: 20 }, "approval_stale"],
    ["another content hash", { contentHash: EDITED_HASH }, "approval_stale"],
  ])("denies a request with %s", async (_name, change, reason) => {
    const world = createWorld();

    const failure = await failureOf(world.deliver({ ...REQUEST, ...change }));

    expect(failure.code).toBe(reason);
    expect(world.outbox).toEqual([]);
    expect(world.readAttempts()).toMatchObject([{ outcome: "denied", reason }]);
  });

  it.each([
    ["an unknown field", { ...REQUEST, replyTo: OUTSIDER }],
    ["no recipient", { ...REQUEST, to: [] }],
    ["two addresses in one", { ...REQUEST, to: [`${EVENTS},${OUTSIDER}`] }],
    ["a malformed CC", { ...REQUEST, cc: OUTSIDER }],
    ["no body", null],
  ])("denies a malformed request with %s", async (_name, request) => {
    const world = createWorld();

    const failure = await failureOf(world.deliver(request));

    expect(failure.code).toBe("invalid_input");
    expect(world.outbox).toEqual([]);
    expect(world.readAttempts()).toEqual([
      attempt({ draftId: null, revisionId: null, reason: "invalid_input" }),
    ]);
  });

  it.each([
    [
      "the draft moved to a new revision",
      {
        ...APPROVED,
        currentRevisionId: 22,
        currentContentHash: EDITED_HASH,
      },
      "approval_stale",
    ],
    [
      "the current content differs",
      { ...APPROVED, currentContentHash: EDITED_HASH },
      "approval_stale",
    ],
    [
      "the approval is for another revision",
      withApproval({ revisionId: 20 }),
      "approval_stale",
    ],
    [
      "the approval is for other content",
      withApproval({ contentHash: EDITED_HASH }),
      "approval_stale",
    ],
    [
      "the approval is for another recipient count",
      withApproval({ recipientCount: 2 }),
      "approval_stale",
    ],
    [
      "nobody decided",
      { ...APPROVED, approval: null } satisfies DeliverySnapshot,
      "approval_missing",
    ],
    [
      "the draft was rejected",
      withApproval({ decision: "rejected" }),
      "approval_rejected",
    ],
    [
      "the approved draft has two recipients",
      {
        ...withApproval({ recipientCount: 2 }),
        recipients: [
          RECIPIENT,
          { ...RECIPIENT, contactId: 4, address: OUTSIDER },
        ],
      },
      "extra_recipient",
    ],
  ])("denies when %s", async (_name, snapshot, reason) => {
    const world = createWorld();
    world.state.snapshot = snapshot;

    const failure = await failureOf(world.deliver());

    expect(failure.code).toBe(reason);
    expect(world.outbox).toEqual([]);
    expect(world.readAttempts()).toMatchObject([{ outcome: "denied", reason }]);
  });

  it("denies an approved recipient outside the configured identities", async () => {
    const world = createWorld();
    world.state.snapshot = withRecipient({
      address: OUTSIDER,
      currentAddresses: [OUTSIDER],
    });

    const failure = await failureOf(
      world.deliver({ ...REQUEST, to: [OUTSIDER] }),
    );

    expect(failure.code).toBe("recipient_not_allowed");
    expect(world.outbox).toEqual([]);
  });
});

describe("rechecked at the delivery boundary", () => {
  const CHANGES: [string, DeliverySnapshot, string][] = [
    [
      "the recipient is suppressed",
      withRecipient({ isRestricted: true }),
      "recipient_suppressed",
    ],
    [
      "the contact's address changes",
      withRecipient({ currentAddresses: [OUTSIDER] }),
      "recipient_address_changed",
    ],
    [
      "the approval is revoked",
      withApproval({ isRevoked: true }),
      "approval_revoked",
    ],
  ];

  it.each(CHANGES)(
    "denies every attempt when %s after review",
    async (_name, changed, reason) => {
      const world = createWorld();
      const parsed = parseDeliveryConfig((name) => ENABLED_ENV[name]);
      if (!parsed.allowed) throw new Error("Expected a valid configuration");
      const review = evaluateDelivery(parsed.config, REQUEST, APPROVED);
      expect(review.allowed).toBe(true);
      world.state.snapshot = changed;

      const first = await failureOf(world.deliver());
      const retry = await failureOf(world.deliver());

      expect([first.code, retry.code]).toEqual([reason, reason]);
      expect(world.outbox).toEqual([]);
      expect(world.readAttempts()).toEqual([
        attempt({ reason }),
        attempt({ reason }),
      ]);
      for (const exposed of [world.readAttemptLog(), first.message]) {
        expect(exposed).not.toMatch(/@|SYNTH-/);
      }
    },
  );

  it.each(CHANGES)(
    "denies a retry when %s after an earlier send",
    async (_name, changed, reason) => {
      const world = createWorld();
      await world.deliver();
      world.state.snapshot = changed;

      const retry = await failureOf(world.deliver());

      expect(retry.code).toBe(reason);
      expect(world.outbox).toHaveLength(1);
      expect(world.readAttempts()).toMatchObject([
        { outcome: "sent", reason: null },
        { outcome: "denied", reason },
      ]);
    },
  );

  it("denies the next attempt once delivery is switched off", async () => {
    const world = createWorld();
    await world.deliver();
    world.state.env = { ...ENABLED_ENV, OUTREACH_DELIVERY_ENABLED: "false" };

    const retry = await failureOf(world.deliver());

    expect(retry.code).toBe("delivery_disabled");
    expect(world.outbox).toHaveLength(1);
  });

  it("denies without leaking details when the fresh read fails", async () => {
    const world = createWorld();
    world.state.loadError = new Error(`connection lost for ${EVENTS}`);

    const failure = await failureOf(world.deliver());

    expect(failure.code).toBe("snapshot_unavailable");
    expect(failure.message).not.toContain(EVENTS);
    expect(world.outbox).toEqual([]);
    expect(world.readAttempts()).toEqual([
      attempt({ reason: "snapshot_unavailable" }),
    ]);
  });

  it.each([
    ["the draft does not exist", null],
    [
      "the restriction state is unknown",
      {
        ...APPROVED,
        recipients: [{ ...RECIPIENT, isRestricted: undefined }],
      },
    ],
    [
      "the revocation state is unknown",
      { ...APPROVED, approval: { ...APPROVAL, isRevoked: undefined } },
    ],
  ])("denies when %s", async (_name, snapshot) => {
    const world = createWorld();
    world.state.snapshot = snapshot;

    const failure = await failureOf(world.deliver());

    expect(failure.code).toBe("snapshot_unavailable");
    expect(world.outbox).toEqual([]);
  });

  it("records a transport failure without the provider's error text", async () => {
    const world = createWorld();
    world.state.transportError = new Error(`550 rejected ${EVENTS}`);

    const failure = await failureOf(world.deliver());

    expect(failure.code).toBe("transport_failed");
    expect(failure.message).not.toContain(EVENTS);
    expect(world.readAttempts()).toEqual([
      attempt({ outcome: "transport_failed", reason: "transport_failed" }),
    ]);
  });

  it("tells an unrecorded send apart from an unrecorded denial", async () => {
    const world = createWorld();
    world.state.recordError = new Error("log unavailable");

    const afterSend = await failureOf(world.deliver());
    world.state.snapshot = withRecipient({ isRestricted: true });
    const afterDenial = await failureOf(world.deliver());

    expect(afterSend.code).toBe("sent_not_recorded");
    expect(afterDenial.code).toBe("attempt_not_recorded");
    expect(world.outbox).toHaveLength(1);
  });
});

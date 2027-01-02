import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DeliveryPolicyError,
  type DeliveryMessage,
  type DeliveryRequest,
  type DeliverySnapshot,
} from "./deliveryPolicy.ts";
import { toAccountId } from "./googleConsent.ts";
import {
  OutboxError,
  releaseRecipientThroughOutbox,
  releaseThroughOutbox,
  TransportRejectedError,
  type ClaimAttemptInput,
  type DeliveryAttemptState,
  type OutboxStore,
} from "./outbox.ts";

const SALES = "sales@example.test";
const EVENTS = "events@example.test";
const APPROVED_HASH = "a".repeat(64);
const TIMEOUT_MS = 5_000;

const ENABLED_ENV: Record<string, string | undefined> = {
  GOOGLE_DELIVERY_MODE: "test",
  OUTREACH_DELIVERY_ENABLED: "true",
  OUTREACH_DELIVERY_TEST_IDENTITIES: `${SALES},${EVENTS}`,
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
  subject: "SYNTH-SUBJECT",
  body: "SYNTH-BODY",
  currentAddresses: [EVENTS],
  isRestricted: false,
};

const APPROVED: DeliverySnapshot = {
  currentRevisionId: 21,
  currentContentHash: APPROVED_HASH,
  recipients: [RECIPIENT],
  approval: {
    revisionId: 21,
    contentHash: APPROVED_HASH,
    recipientCount: 1,
    decision: "approved",
    isRevoked: false,
  },
};

const SUPPRESSED: DeliverySnapshot = {
  ...APPROVED,
  recipients: [{ ...RECIPIENT, isRestricted: true }],
};

const MESSAGE: DeliveryMessage = {
  from: SALES,
  to: EVENTS,
  subject: RECIPIENT.subject,
  body: RECIPIENT.body,
};

type StoredAttempt = ClaimAttemptInput & {
  id: number;
  state: DeliveryAttemptState;
  failureCode: string | null;
};

const createInMemoryStore = () => {
  let rows: readonly StoredAttempt[] = [];
  const store: OutboxStore = {
    claim: async (input) => {
      const live = rows.find(
        ({ revisionId, contactId, state }) =>
          revisionId === input.revisionId &&
          contactId === input.contactId &&
          state !== "failed",
      );
      if (live && live.state !== "failed") {
        return { attemptId: live.id, state: live.state, isNew: false };
      }
      const id = rows.length + 1;
      rows = [...rows, { id, ...input, state: "claimed", failureCode: null }];
      return { attemptId: id, state: "claimed", isNew: true };
    },
    settle: async ({ attemptId, state, failureCode }) => {
      const row = rows.find(({ id }) => id === attemptId);
      if (row?.state !== "claimed") throw new Error("settled only once");
      const isCodeValid =
        state === "sent"
          ? failureCode === null
          : /^[a-z_]{1,40}$/.test(failureCode ?? "");
      if (!isCodeValid) throw new Error("invalid failure code");
      rows = rows.map((stored) =>
        stored === row ? { ...stored, state, failureCode } : stored,
      );
    },
  };
  return { store, readRows: () => rows };
};

const createWorld = () => {
  const { store, readRows } = createInMemoryStore();
  const state = {
    env: ENABLED_ENV,
    snapshot: APPROVED,
    transport: async (_signal: AbortSignal): Promise<void> => {},
  };
  const captured: DeliveryMessage[] = [];
  const claim = vi.fn(store.claim);
  const settle = vi.fn(store.settle);
  const release = (timeoutMs: number | undefined = TIMEOUT_MS) =>
    releaseThroughOutbox(REQUEST, {
      getEnv: (name) => state.env[name],
      loadSnapshot: async () => structuredClone(state.snapshot),
      transport: (message, signal) => {
        captured.push(message);
        return state.transport(signal);
      },
      store: { claim, settle },
      timeoutMs,
    });
  return { state, captured, claim, settle, release, readRows };
};

type WorldState = ReturnType<typeof createWorld>["state"];

const failureOf = async (release: Promise<unknown>) => {
  const error = await release.then(
    () => null,
    (reason: unknown) => reason,
  );
  if (!(error instanceof OutboxError || error instanceof DeliveryPolicyError)) {
    throw new Error("Expected a delivery error", { cause: error });
  }
  return error;
};

const createDeferred = () => {
  let resolve = () => {};
  let reject: (reason: Error) => void = () => {};
  const promise = new Promise<void>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
};

const attempt = (change: Partial<StoredAttempt>): StoredAttempt => ({
  id: 1,
  draftId: 7,
  revisionId: 21,
  contentHash: APPROVED_HASH,
  state: "sent",
  failureCode: null,
  ...change,
});

const UNKNOWN = attempt({
  state: "reconciling",
  failureCode: "acceptance_unknown",
});
const REJECTED = attempt({
  state: "failed",
  failureCode: "transport_rejected",
});

const rejectDelivery = async () => {
  throw new TransportRejectedError();
};

describe("outbox release", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("two concurrent releases of the same approved revision capture one attempt", async () => {
    const world = createWorld();
    const sending = createDeferred();
    world.state.transport = () => sending.promise;

    const releases = Promise.allSettled([world.release(), world.release()]);
    await vi.waitFor(() => expect(world.claim).toHaveBeenCalledTimes(2));
    sending.resolve();
    const outcomes = await releases;

    expect(world.captured).toEqual([MESSAGE]);
    expect(world.readRows()).toEqual([attempt({ state: "sent" })]);
    expect(outcomes).toEqual([
      { status: "fulfilled", value: { attemptId: 1, state: "sent" } },
      {
        status: "rejected",
        reason: expect.objectContaining({ code: "reconciliation_required" }),
      },
    ]);
  });

  it("default-off release captures zero", async () => {
    const world = createWorld();
    world.state.env = { ...ENABLED_ENV, OUTREACH_DELIVERY_ENABLED: undefined };

    const failure = await failureOf(world.release());

    expect(failure.code).toBe("delivery_disabled");
    expect(world.captured).toEqual([]);
    expect(world.readRows()).toEqual([]);
  });

  it.each([undefined, "", "TEST", "production"])(
    "releases nothing when the mode is %j, even to a signed contact",
    async (mode) => {
      const world = createWorld();
      world.state.env = { ...ENABLED_ENV, GOOGLE_DELIVERY_MODE: mode };
      world.state.snapshot = {
        ...APPROVED,
        recipients: [{ ...RECIPIENT, contactId: -91 }],
      };

      const failure = await failureOf(world.release());

      expect(failure.code).toBe("test_mode_required");
      expect(world.captured).toEqual([]);
      expect(world.readRows()).toEqual([]);
    },
  );

  it("a retry after a sent attempt does not send again", async () => {
    const world = createWorld();
    await world.release();

    const retry = await failureOf(world.release());

    expect(retry.code).toBe("already_sent");
    expect(world.captured).toHaveLength(1);
    expect(world.readRows()).toEqual([attempt({ state: "sent" })]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a timeout with unknown acceptance enters reconciliation and a retry does not send again", async () => {
    const world = createWorld();
    world.state.transport = () => new Promise(() => {});

    const timedOut = failureOf(world.release());
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS - 1);
    expect(world.readRows()).toEqual([attempt({ state: "claimed" })]);
    await vi.advanceTimersByTimeAsync(1);
    const failure = await timedOut;
    world.state.transport = async () => {};
    const retry = await failureOf(world.release());

    expect(failure.code).toBe("delivery_unknown");
    expect(retry.code).toBe("reconciliation_required");
    expect(world.captured).toHaveLength(1);
    expect(world.readRows()).toEqual([UNKNOWN]);
  });

  it("tells the transport not to start a send once the timeout passed", async () => {
    const world = createWorld();
    const preparing = createDeferred();
    let mayStart: boolean | undefined;
    world.state.transport = async (signal) => {
      await preparing.promise;
      mayStart = !signal.aborted;
    };

    const timedOut = failureOf(world.release());
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
    const failure = await timedOut;
    preparing.resolve();
    await vi.advanceTimersByTimeAsync(0);

    expect(failure.code).toBe("delivery_unknown");
    expect(mayStart).toBe(false);
    expect(world.readRows()).toEqual([UNKNOWN]);
  });

  it("lets the transport send when it is ready just before the timeout", async () => {
    const world = createWorld();
    const preparing = createDeferred();
    world.state.transport = async (signal) => {
      await preparing.promise;
      signal.throwIfAborted();
    };

    const release = world.release();
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS - 1);
    preparing.resolve();

    expect(await release).toEqual({ attemptId: 1, state: "sent" });
  });

  it.each([
    ["accepts", (late: ReturnType<typeof createDeferred>) => late.resolve()],
    [
      "rejects",
      (late: ReturnType<typeof createDeferred>) =>
        late.reject(new TransportRejectedError()),
    ],
  ])(
    "stays in reconciliation when the transport %s after the timeout",
    async (_name, answer) => {
      const world = createWorld();
      const late = createDeferred();
      world.state.transport = () => late.promise;
      const timedOut = failureOf(world.release());
      await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
      await timedOut;

      answer(late);
      await vi.advanceTimersByTimeAsync(0);

      expect(world.readRows()).toEqual([UNKNOWN]);
    },
  );

  it("an unexpected transport error enters reconciliation without its text", async () => {
    const world = createWorld();
    world.state.transport = () => {
      throw new Error(`connection reset for ${EVENTS}: SYNTH-BODY`);
    };

    const failure = await failureOf(world.release());
    const retry = await failureOf(world.release());

    expect([failure.code, retry.code]).toEqual([
      "delivery_unknown",
      "reconciliation_required",
    ]);
    expect(world.captured).toHaveLength(1);
    expect(world.readRows()).toEqual([UNKNOWN]);
    for (const exposed of [failure.message, retry.message]) {
      expect(exposed).not.toMatch(/@|SYNTH-/);
    }
    expect(failure.cause).toBeUndefined();
  });

  it("a retry after a definite rejection rechecks restrictions", async () => {
    const world = createWorld();
    world.state.transport = rejectDelivery;
    const rejected = await failureOf(world.release());
    world.state.snapshot = SUPPRESSED;
    world.state.transport = async () => {};

    const retry = await failureOf(world.release());

    expect(rejected.code).toBe("transport_failed");
    expect(retry.code).toBe("recipient_suppressed");
    expect(world.captured).toHaveLength(1);
    expect(world.readRows()).toEqual([REJECTED]);
  });

  it.each([
    [
      "the recipient is restricted",
      (state: WorldState) => {
        state.snapshot = SUPPRESSED;
      },
      "recipient_suppressed",
    ],
    [
      "delivery is turned off",
      (state: WorldState) => {
        state.env = { ...ENABLED_ENV, OUTREACH_DELIVERY_ENABLED: undefined };
      },
      "delivery_disabled",
    ],
    [
      "test mode ends",
      (state: WorldState) => {
        state.env = { ...ENABLED_ENV, GOOGLE_DELIVERY_MODE: undefined };
      },
      "test_mode_required",
    ],
  ])(
    "a retry does not send when %s while it waits for its claim, and sends once allowed again",
    async (_name, forbid, code) => {
      const world = createWorld();
      world.state.transport = rejectDelivery;
      await failureOf(world.release());
      world.state.transport = async () => {};
      const claiming = createDeferred();
      const claimNow = world.claim.getMockImplementation()!;
      world.claim.mockImplementationOnce(async (input) => {
        await claiming.promise;
        return claimNow(input);
      });

      const waiting = failureOf(world.release());
      await vi.waitFor(() => expect(world.claim).toHaveBeenCalledTimes(2));
      forbid(world.state);
      claiming.resolve();
      const denied = await waiting;

      expect(denied.code).toBe(code);
      expect(world.captured).toHaveLength(1);
      const history = [
        REJECTED,
        attempt({ id: 2, state: "failed", failureCode: code }),
      ];
      expect(world.readRows()).toEqual(history);

      world.state.env = ENABLED_ENV;
      world.state.snapshot = APPROVED;
      const allowed = await world.release();

      expect(allowed).toEqual({ attemptId: 3, state: "sent" });
      expect(world.captured).toHaveLength(2);
      expect(world.readRows()).toEqual([
        ...history,
        attempt({ id: 3, state: "sent" }),
      ]);
    },
  );

  it("a retry after a definite rejection that is still allowed sends once more and keeps the failed attempt", async () => {
    const world = createWorld();
    world.state.transport = rejectDelivery;
    await failureOf(world.release());
    world.state.transport = async () => {};

    const retry = await world.release();

    expect(retry).toEqual({ attemptId: 2, state: "sent" });
    expect(world.captured).toEqual([MESSAGE, MESSAGE]);
    expect(world.readRows()).toEqual([
      REJECTED,
      attempt({ id: 2, state: "sent" }),
    ]);
  });

  it.each([
    ["mailbox_full", "mailbox_full"],
    [`550 rejected ${EVENTS}`, "transport_rejected"],
    ["", "transport_rejected"],
  ])("records the rejection code %j as %s", async (code, recorded) => {
    const world = createWorld();
    world.state.transport = async () => {
      throw new TransportRejectedError(code);
    };

    const failure = await failureOf(world.release());

    expect(world.readRows()).toEqual([{ ...REJECTED, failureCode: recorded }]);
    expect(failure.message).not.toContain(EVENTS);
  });

  it("does not send when the attempt cannot be claimed", async () => {
    const world = createWorld();
    world.claim.mockRejectedValueOnce(new Error(`claim failed ${EVENTS}`));

    const failure = await failureOf(world.release());

    expect(failure.code).toBe("attempt_not_recorded");
    expect(failure.message).not.toContain(EVENTS);
    expect(world.captured).toEqual([]);
  });

  it.each([
    ["an accepted message", async () => {}, "sent_not_recorded"],
    ["a rejected message", rejectDelivery, "attempt_not_recorded"],
    [
      "an unknown acceptance",
      async () => {
        throw new Error("connection reset");
      },
      "attempt_not_recorded",
    ],
  ])(
    "does not send again when %s could not be recorded",
    async (_name, transport, code) => {
      const world = createWorld();
      world.state.transport = transport;
      world.settle.mockRejectedValueOnce(new Error("store unavailable"));

      const failure = await failureOf(world.release());
      const retry = await failureOf(world.release());

      expect([failure.code, retry.code]).toEqual([
        code,
        "reconciliation_required",
      ]);
      expect(world.captured).toHaveLength(1);
      expect(world.readRows()).toEqual([attempt({ state: "claimed" })]);
    },
  );

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
    "refuses a timeout of %d before claiming",
    async (timeoutMs) => {
      const world = createWorld();

      await expect(world.release(timeoutMs)).rejects.toThrow(RangeError);

      expect(world.captured).toEqual([]);
      expect(world.readRows()).toEqual([]);
    },
  );
});

describe("live outbox release", () => {
  const LIVE_ENV: Record<string, string | undefined> = {
    OUTREACH_DELIVERY_ENABLED: "true",
    GOOGLE_DELIVERY_MODE: "live",
  };
  const AUTHOR = { userId: "author-user", saleId: 5 };
  const ADDRESSES = ["ada@example.test", "bo@example.test", "cy@example.test"];
  const CONTACT_IDS = [3, 4, 8];

  const createLiveWorld = async (addresses = ADDRESSES) => {
    const { store, readRows } = createInMemoryStore();
    const draft: DeliverySnapshot = {
      ...APPROVED,
      senderAccountId: await toAccountId(SALES),
      authorSalesId: AUTHOR.saleId,
      recipients: CONTACT_IDS.map((contactId, index) => ({
        ...RECIPIENT,
        contactId,
        address: addresses[index],
        currentAddresses: [addresses[index]],
      })),
      approval: { ...APPROVED.approval!, recipientCount: 3 },
    };
    const state = {
      env: LIVE_ENV,
      draft,
      transport: async (_message: DeliveryMessage): Promise<void> => {},
    };
    const sentTo: string[] = [];
    const claim = vi.fn(store.claim);
    const release = (contactId: number) =>
      releaseRecipientThroughOutbox({ ...REQUEST, to: addresses }, contactId, {
        getEnv: (name) => state.env[name],
        loadSnapshot: async () => structuredClone(state.draft),
        transport: (message) => {
          sentTo.push(message.to);
          return state.transport(message);
        },
        store: { ...store, claim },
        actor: AUTHOR,
      });
    return { state, sentTo, claim, release, readRows };
  };

  type LiveState = Awaited<ReturnType<typeof createLiveWorld>>["state"];

  const changeDraft =
    (change: Partial<DeliverySnapshot>) => (state: LiveState) => {
      state.draft = { ...state.draft, ...change };
    };
  const changeSecondRecipient =
    (change: Partial<typeof RECIPIENT>) => (state: LiveState) => {
      const recipients = state.draft.recipients.map((recipient) =>
        recipient.contactId === 4 ? { ...recipient, ...change } : recipient,
      );
      state.draft = { ...state.draft, recipients };
    };

  const CHANGES: [string, (state: LiveState) => void, string][] = [
    [
      "the recipient is restricted",
      changeSecondRecipient({ isRestricted: true }),
      "recipient_suppressed",
    ],
    [
      "the address is no longer reachable on the contact",
      changeSecondRecipient({ currentAddresses: [EVENTS] }),
      "recipient_address_changed",
    ],
    [
      "the draft moves to a new revision",
      changeDraft({
        currentRevisionId: 22,
        currentContentHash: "b".repeat(64),
      }),
      "approval_stale",
    ],
    [
      "the recorded sender changes",
      changeDraft({ senderAccountId: "another-account" }),
      "sender_not_allowed",
    ],
    [
      "delivery is turned off",
      (state) => {
        state.env = { ...LIVE_ENV, OUTREACH_DELIVERY_ENABLED: undefined };
      },
      "delivery_disabled",
    ],
  ];

  it("retries only the rejected second recipient of three", async () => {
    const world = await createLiveWorld();
    world.state.transport = async ({ to }) => {
      if (to === ADDRESSES[1]) throw new TransportRejectedError();
    };

    const first = await world.release(3);
    const rejected = await failureOf(world.release(4));
    const third = await world.release(8);
    world.state.transport = async () => {};
    const firstAgain = await failureOf(world.release(3));
    const retry = await world.release(4);
    const thirdAgain = await failureOf(world.release(8));

    expect([first, third, retry]).toEqual([
      { attemptId: 1, contactId: 3, state: "sent" },
      { attemptId: 3, contactId: 8, state: "sent" },
      { attemptId: 4, contactId: 4, state: "sent" },
    ]);
    expect([rejected.code, firstAgain.code, thirdAgain.code]).toEqual([
      "transport_failed",
      "already_sent",
      "already_sent",
    ]);
    expect(world.sentTo).toEqual([...ADDRESSES, ADDRESSES[1]]);
    expect(world.readRows()).toEqual([
      attempt({ id: 1, contactId: 3 }),
      { ...REJECTED, id: 2, contactId: 4 },
      attempt({ id: 3, contactId: 8 }),
      attempt({ id: 4, contactId: 4 }),
    ]);
  });

  it("retries only the rejected contact when two contacts share an inbox", async () => {
    const shared = [ADDRESSES[0], ADDRESSES[0], ADDRESSES[2]];
    const world = await createLiveWorld(shared);
    world.state.transport = async () => {
      if (world.sentTo.length === 2) throw new TransportRejectedError();
    };

    await world.release(3);
    const rejected = await failureOf(world.release(4));
    await world.release(8);
    const firstAgain = await failureOf(world.release(3));
    await world.release(4);

    expect([rejected.code, firstAgain.code]).toEqual([
      "transport_failed",
      "already_sent",
    ]);
    expect(world.sentTo).toEqual([...shared, ADDRESSES[0]]);
    expect(world.readRows()).toEqual([
      attempt({ id: 1, contactId: 3 }),
      { ...REJECTED, id: 2, contactId: 4 },
      attempt({ id: 3, contactId: 8 }),
      attempt({ id: 4, contactId: 4 }),
    ]);
  });

  it("blocks a retry of only the recipient whose acceptance is unknown", async () => {
    const world = await createLiveWorld();
    world.state.transport = async () => {
      throw new Error("connection reset");
    };
    const unknown = await failureOf(world.release(4));
    world.state.transport = async () => {};

    const retry = await failureOf(world.release(4));
    await world.release(8);

    expect([unknown.code, retry.code]).toEqual([
      "delivery_unknown",
      "reconciliation_required",
    ]);
    expect(world.sentTo).toEqual([ADDRESSES[1], ADDRESSES[2]]);
  });

  it.each(CHANGES)(
    "refuses before the claim when %s",
    async (_name, change, code) => {
      const world = await createLiveWorld();
      change(world.state);

      const failure = await failureOf(world.release(4));

      expect(failure.code).toBe(code);
      expect(world.sentTo).toEqual([]);
      expect(world.readRows()).toEqual([]);
    },
  );

  it.each(CHANGES)(
    "refuses before transport when %s after the claim",
    async (_name, change, code) => {
      const world = await createLiveWorld();
      const claimNow = world.claim.getMockImplementation()!;
      world.claim.mockImplementationOnce(async (input) => {
        const claimed = await claimNow(input);
        change(world.state);
        return claimed;
      });

      const failure = await failureOf(world.release(4));

      expect(failure.code).toBe(code);
      expect(world.sentTo).toEqual([]);
      expect(world.readRows()).toEqual([
        attempt({ contactId: 4, state: "failed", failureCode: code }),
      ]);
    },
  );

  it("refuses a contact outside the revision", async () => {
    const world = await createLiveWorld();

    const failure = await failureOf(world.release(99));

    expect(failure.code).toBe("recipient_not_allowed");
    expect(world.readRows()).toEqual([]);
  });

  it.each([
    ["delivery is disabled", { GOOGLE_DELIVERY_MODE: "live" }],
    ["the mode is unset", { ...ENABLED_ENV, GOOGLE_DELIVERY_MODE: undefined }],
    ["the mode is test", ENABLED_ENV],
  ])("releases nothing live when %s", async (_name, env) => {
    const world = await createLiveWorld();
    world.state.env = env;

    const failure = await failureOf(world.release(3));

    expect(failure.code).toBe("delivery_disabled");
    expect(world.sentTo).toEqual([]);
    expect(world.readRows()).toEqual([]);
  });
});

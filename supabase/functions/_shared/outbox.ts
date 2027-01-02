import {
  decideDelivery,
  decideLiveDelivery,
  DeliveryPolicyError,
  type DeliveryActor,
  type DeliveryDenialCode,
  type DeliveryDeps,
  type DeliveryMessage,
  type DeliveryRequest,
  type LiveDeliveryMessage,
} from "./deliveryPolicy.ts";

export type DeliveryAttemptState =
  "claimed" | "sent" | "failed" | "reconciling";
export type LiveAttemptState = Exclude<DeliveryAttemptState, "failed">;

export type ClaimAttemptInput = {
  draftId: number;
  revisionId: number;
  contentHash: string;
  /** Set for live delivery, where each recipient has an attempt of their own. */
  contactId?: number;
};
export type ClaimAttemptResult =
  | { attemptId: number; state: "claimed"; isNew: true }
  | { attemptId: number; state: LiveAttemptState; isNew: false };

type AttemptOutcome =
  | { state: "sent"; failureCode: null }
  | { state: "failed" | "reconciling"; failureCode: string };
export type SettleAttemptInput = { attemptId: number } & AttemptOutcome;

export type OutboxStore = {
  /** Must be atomic, like the `claim_delivery_attempt` database function. */
  claim: (input: ClaimAttemptInput) => Promise<ClaimAttemptResult>;
  settle: (input: SettleAttemptInput) => Promise<void>;
};

export type OutboxDeps<Message extends DeliveryMessage = DeliveryMessage> =
  Pick<DeliveryDeps, "getEnv" | "loadSnapshot"> & {
    /**
     * Must not start a send once `signal` is aborted, because the attempt is
     * already settled by then. A transport that waits before it sends must also
     * check the policy again after that wait.
     */
    transport: (message: Message, signal: AbortSignal) => Promise<void>;
    store: OutboxStore;
    timeoutMs?: number;
  };

export type OutboxReleaseResult = { attemptId: number; state: "sent" };
export type RecipientReleaseResult = OutboxReleaseResult & {
  contactId: number;
};

type MessageDecision<Message extends DeliveryMessage> =
  | { allowed: true; request: DeliveryRequest; message: Message }
  | { allowed: false; reason: DeliveryDenialCode };

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_TIMEOUT_MS = 2 ** 31 - 1;
const DEFAULT_REJECTION_CODE = "transport_rejected";

const OUTBOX_ERRORS = {
  already_sent: [409, "This message was already sent"],
  reconciliation_required: [
    409,
    "An earlier delivery attempt must be reconciled first",
  ],
  delivery_unknown: [504, "It is unknown whether the message was accepted"],
} as const satisfies Record<string, readonly [number, string]>;

export type OutboxErrorCode = keyof typeof OUTBOX_ERRORS;

export class OutboxError extends Error {
  readonly code: OutboxErrorCode;
  readonly status: number;

  constructor(code: OutboxErrorCode) {
    const [status, message] = OUTBOX_ERRORS[code];
    super(message);
    this.code = code;
    this.status = status;
  }
}

/**
 * A transport throws this only when the message was definitely not accepted,
 * because it allows another send. Any other error counts as unknown acceptance.
 */
export class TransportRejectedError extends Error {
  readonly failureCode: string;

  constructor(failureCode: string = DEFAULT_REJECTION_CODE) {
    super("The transport rejected the message");
    this.failureCode = /^[a-z_]{1,40}$/.test(failureCode)
      ? failureCode
      : DEFAULT_REJECTION_CODE;
  }
}

const ACCEPTANCE_UNKNOWN: AttemptOutcome = {
  state: "reconciling",
  failureCode: "acceptance_unknown",
};

const send = async <Message extends DeliveryMessage>(
  message: Message,
  transport: OutboxDeps<Message>["transport"],
  signal: AbortSignal,
): Promise<AttemptOutcome> => {
  try {
    await transport(message, signal);
    return { state: "sent", failureCode: null };
  } catch (error) {
    return error instanceof TransportRejectedError
      ? { state: "failed", failureCode: error.failureCode }
      : ACCEPTANCE_UNKNOWN;
  }
};

const sendWithin = async <Message extends DeliveryMessage>(
  timeoutMs: number,
  message: Message,
  transport: OutboxDeps<Message>["transport"],
): Promise<AttemptOutcome> => {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<AttemptOutcome>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(ACCEPTANCE_UNKNOWN);
    }, timeoutMs);
  });
  try {
    return await Promise.race([
      send(message, transport, controller.signal),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
};

const claimAttempt = async (store: OutboxStore, input: ClaimAttemptInput) => {
  try {
    return await store.claim(input);
  } catch {
    throw new DeliveryPolicyError("attempt_not_recorded");
  }
};

const settleAttempt = async (store: OutboxStore, input: SettleAttemptInput) => {
  try {
    await store.settle(input);
  } catch {
    throw new DeliveryPolicyError(
      input.state === "sent" ? "sent_not_recorded" : "attempt_not_recorded",
    );
  }
};

const releaseDecided = async <Message extends DeliveryMessage>(
  rawRequest: unknown,
  decide: (request: unknown) => Promise<MessageDecision<Message>>,
  deps: OutboxDeps<Message>,
  recipient: Pick<ClaimAttemptInput, "contactId"> = {},
): Promise<OutboxReleaseResult> => {
  const { store, transport, timeoutMs = DEFAULT_TIMEOUT_MS } = deps;
  if (!(timeoutMs > 0 && timeoutMs <= MAX_TIMEOUT_MS)) {
    throw new RangeError("The delivery timeout is out of range");
  }

  const decision = await decide(rawRequest);
  if (!decision.allowed) throw new DeliveryPolicyError(decision.reason);

  const { draftId, revisionId, contentHash } = decision.request;
  const claim = await claimAttempt(store, {
    draftId,
    revisionId,
    contentHash,
    ...recipient,
  });
  if (!claim.isNew) {
    throw new OutboxError(
      claim.state === "sent" ? "already_sent" : "reconciliation_required",
    );
  }

  const { attemptId } = claim;
  const recheck = await decide(decision.request);
  if (!recheck.allowed) {
    const failureCode = recheck.reason;
    await settleAttempt(store, { attemptId, state: "failed", failureCode });
    throw new DeliveryPolicyError(failureCode);
  }

  const outcome = await sendWithin(timeoutMs, recheck.message, transport);
  await settleAttempt(store, { attemptId, ...outcome });
  if (outcome.state === "failed") {
    throw new DeliveryPolicyError("transport_failed");
  }
  if (outcome.state === "reconciling") {
    throw new OutboxError("delivery_unknown");
  }
  return { attemptId, state: "sent" };
};

/**
 * Sends an approved revision at most once unless the transport definitely
 * rejected it. Every call, including a retry, decides from a fresh read before
 * the claim and again after it, because restrictions can change while it waits.
 * An attempt that was never settled stays claimed and blocks another send.
 */
export const releaseThroughOutbox = (
  rawRequest: unknown,
  deps: OutboxDeps,
): Promise<OutboxReleaseResult> =>
  releaseDecided(rawRequest, (request) => decideDelivery(request, deps), deps);

type RecipientOutboxDeps = OutboxDeps<LiveDeliveryMessage> & {
  actor: DeliveryActor;
};

const decideRecipient = async (
  rawRequest: unknown,
  contactId: number,
  deps: RecipientOutboxDeps,
): Promise<MessageDecision<LiveDeliveryMessage>> => {
  const decision = await decideLiveDelivery(rawRequest, deps);
  if (!decision.allowed) return decision;
  const recipient = decision.recipients.find(
    (candidate) => candidate.contactId === contactId,
  );
  if (!recipient) return { allowed: false, reason: "recipient_not_allowed" };
  return recipient.allowed
    ? { ...recipient, request: decision.request }
    : recipient;
};

/**
 * Live counterpart of `releaseThroughOutbox`, with the same guarantees for one
 * recipient of the revision. `rawRequest.to` still names every approved
 * recipient, but only the message for `contactId` is claimed and sent. The
 * store must claim by revision and contact.
 */
export const releaseRecipientThroughOutbox = async (
  rawRequest: unknown,
  contactId: number,
  deps: RecipientOutboxDeps,
): Promise<RecipientReleaseResult> => {
  const released = await releaseDecided(
    rawRequest,
    (request) => decideRecipient(request, contactId, deps),
    deps,
    { contactId },
  );
  return { ...released, contactId };
};

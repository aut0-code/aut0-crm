import { z } from "../_vendor/esm/zod.js";
import {
  decideLiveDelivery,
  DeliveryPolicyError,
  parseDeliveryConfig,
  type DeliveryActor,
  type DeliveryDeps,
  type DeliveryErrorCode,
  type DeliveryRequest,
  type DeliverySnapshot,
  type LiveDeliveryMessage,
} from "../_shared/deliveryPolicy.ts";
import {
  toAccountId,
  type GoogleConsentDeps,
} from "../_shared/googleConsent.ts";
import { sha256Hex } from "../_shared/googleSync.ts";
import {
  OutboxError,
  releaseRecipientThroughOutbox,
  TransportRejectedError,
  type OutboxErrorCode,
  type OutboxStore,
} from "../_shared/outbox.ts";
import type { UnresolvedAttempt } from "./deliveryStore.ts";
import {
  createGmailSender,
  gmailSendAccess,
  type SendMessageResult,
} from "./gmailSender.ts";
import type { SentRecord } from "./sentActivity.ts";
import { loadLiveConsentConfig } from "./vaultConsentStore.ts";

export type LiveRecipientResult = {
  contactId: number;
  state:
    | "sent"
    | "already_sent"
    | "sent_unrecorded"
    | "reconciling"
    | "failed"
    | "denied";
  code?: DeliveryErrorCode | OutboxErrorCode | ReconcileCode;
  attemptId?: number;
  messageId?: string;
  /** Set when the message was sent but only Gmail capture will log it. */
  timeline?: "deferred";
};

type ReconcileCode = "sent_message_not_found" | "search_failed";

export type LiveSendState = {
  snapshot: DeliverySnapshot | null;
  senderName: string | null;
};

export type LiveDeliveryDeps = Pick<DeliveryDeps, "getEnv" | "loadSnapshot"> & {
  actor: DeliveryActor;
  store: OutboxStore;
  consent: Pick<GoogleConsentDeps, "store" | "provider" | "now">;
  fetch: typeof fetch;
  timeoutMs?: number;
  /**
   * Must read the policy snapshot and the sender's grant as one committed
   * state, and throw when the grant no longer allows sending.
   */
  readSendState: (
    request: DeliveryRequest,
    sender: { accountId: string; accountEmail: string },
  ) => Promise<LiveSendState>;
  logSent: (record: SentRecord) => Promise<void>;
  loadUnresolvedAttempts: (draftId: number) => Promise<UnresolvedAttempt[]>;
  /** Must log the message and settle the attempt in one transaction. */
  recordFound: (
    attemptId: number,
    record: SentRecord,
  ) => Promise<"sent" | "already_sent">;
  toErrorCode: (error: unknown) => string;
  onRequest: (
    request: Pick<DeliveryRequest, "draftId"> & Partial<DeliveryRequest>,
  ) => void;
  onResult: (result: LiveRecipientResult) => void;
};

// Covers a token refresh, a send and a read-back of up to 10 seconds each, plus
// one repeat after a refused token. A shorter limit would report an accepted
// message as unknown when only its read-back is slow.
const DEFAULT_TIMEOUT_MS = 60_000;

const reconcileBodySchema = z.strictObject({
  action: z.literal("reconcile"),
  draftId: z.number().int().positive(),
});

const sendBodySchema = z
  .looseObject({ action: z.literal("send").optional() })
  .transform(({ action: _action, ...request }) => request);

const toFailedOutcome = (
  error: unknown,
  isClaimed: boolean,
): Pick<LiveRecipientResult, "state" | "code"> => {
  if (error instanceof OutboxError) {
    return error.code === "already_sent"
      ? { state: "already_sent" }
      : { state: "reconciling", code: error.code };
  }
  if (!(error instanceof DeliveryPolicyError)) throw error;
  const { code } = error;
  if (code === "sent_not_recorded") return { state: "sent_unrecorded", code };
  if (code === "transport_failed") return { state: "failed", code };
  // An attempt that could not be settled stays claimed and blocks a retry.
  if (code === "attempt_not_recorded" && isClaimed) {
    return { state: "reconciling", code };
  }
  return { state: "denied", code };
};

type LiveDraft = {
  request: DeliveryRequest;
  sender: { accountId: string; accountEmail: string };
};

/** The hash keeps attempt numbers out of a header that the recipient can read. */
const toDeliveryKey = (
  attemptId: number,
  contentHash: string,
): Promise<string> => sha256Hex(`delivery:${attemptId}:${contentHash}`);

const openAccess = (
  { consent, getEnv }: LiveDeliveryDeps,
  accountId: string,
  rejectedAccessToken?: string,
): Promise<string> => {
  const config = loadLiveConsentConfig(getEnv);
  return gmailSendAccess({ ...consent, config })(
    accountId,
    rejectedAccessToken,
  );
};

const recheckRecipient = async (
  { request, sender }: LiveDraft,
  contactId: number,
  { getEnv, actor, readSendState }: LiveDeliveryDeps,
): Promise<Pick<LiveSendState, "senderName">> => {
  const { snapshot, senderName } = await readSendState(request, sender);
  const draft = await decideLiveDelivery(request, {
    getEnv,
    loadSnapshot: async () => snapshot,
    actor,
  });
  const decision = draft.allowed
    ? draft.recipients.find((recipient) => recipient.contactId === contactId)
    : draft;
  if (!decision?.allowed) {
    throw new DeliveryPolicyError(decision?.reason ?? "recipient_not_allowed");
  }
  return { senderName };
};

const sendRechecked = async (
  draft: LiveDraft,
  { contactId, contactName, ...email }: LiveDeliveryMessage,
  attemptId: number,
  signal: AbortSignal,
  deps: LiveDeliveryDeps,
) => {
  const { accountId } = draft.sender;
  let refusal: TransportRejectedError | undefined;
  // Runs before the first request and after Google refused a token, so nothing
  // was accepted when it throws. Opening access can wait, so the recheck is last.
  const authorize = async (rejectedAccessToken?: string) => {
    try {
      const accessToken = await openAccess(
        deps,
        accountId,
        rejectedAccessToken,
      );
      return {
        accessToken,
        ...(await recheckRecipient(draft, contactId, deps)),
      };
    } catch (error) {
      refusal = new TransportRejectedError(deps.toErrorCode(error));
      throw refusal;
    }
  };

  const { accessToken, senderName } = await authorize();
  const gmail = createGmailSender({
    getAccess: async (_accountId, rejectedAccessToken) =>
      rejectedAccessToken
        ? (await authorize(rejectedAccessToken)).accessToken
        : accessToken,
    fetch: deps.fetch,
    now: deps.consent.now,
  });
  const { from, to, subject, body } = email;
  const { contentHash } = draft.request;
  try {
    return await gmail.sendMessage(
      {
        accountId,
        from,
        to,
        fromName: senderName,
        toName: contactName,
        subject,
        body,
        deliveryKey: await toDeliveryKey(attemptId, contentHash),
      },
      signal,
    );
  } catch (error) {
    // `sendMessage` reports an error from `getAccess` as an unknown outcome.
    throw refusal ?? error;
  }
};

const tryLogSent = async (
  { messageId, metadata }: SendMessageResult,
  { sender }: LiveDraft,
  contactId: number,
  { actor, logSent }: LiveDeliveryDeps,
): Promise<Pick<LiveRecipientResult, "timeline">> => {
  if (!metadata) return { timeline: "deferred" };
  const { accountId } = sender;
  const { saleId } = actor;
  try {
    await logSent({ accountId, messageId, metadata, contactId, saleId });
    return {};
  } catch {
    return { timeline: "deferred" };
  }
};

const releaseRecipient = async (
  draft: LiveDraft,
  contactId: number,
  deps: LiveDeliveryDeps,
): Promise<LiveRecipientResult> => {
  const {
    getEnv,
    loadSnapshot,
    actor,
    store,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  } = deps;
  let attemptId: number | undefined;
  let sent: SendMessageResult | undefined;
  const release = () =>
    releaseRecipientThroughOutbox(draft.request, contactId, {
      getEnv,
      loadSnapshot,
      actor,
      timeoutMs,
      store: {
        ...store,
        claim: async (input) => {
          const claim = await store.claim(input);
          attemptId = claim.attemptId;
          return claim;
        },
      },
      transport: async (message, signal) => {
        sent = await sendRechecked(draft, message, attemptId!, signal, deps);
      },
    });
  const outcome = await release().then(
    () => ({ state: "sent" as const }),
    (error: unknown) => toFailedOutcome(error, attemptId !== undefined),
  );
  const timeline =
    outcome.state === "sent" && sent
      ? await tryLogSent(sent, draft, contactId, deps)
      : {};
  const { messageId } = sent ?? {};
  return { contactId, ...outcome, attemptId, messageId, ...timeline };
};

/**
 * Sends one email to each approved recipient. A draft that may not be sent at
 * all throws before any claim. After that each recipient has its own result.
 */
const sendLive = async (body: unknown, deps: LiveDeliveryDeps) => {
  const { getEnv, loadSnapshot, actor } = deps;
  const { data: rawRequest } = sendBodySchema.safeParse(body);
  const decision = await decideLiveDelivery(rawRequest, {
    getEnv,
    loadSnapshot,
    actor,
  });
  if (decision.request) deps.onRequest(decision.request);
  if (!decision.allowed) throw new DeliveryPolicyError(decision.reason);

  const { request } = decision;
  const accountEmail = request.from;
  const sender = { accountId: await toAccountId(accountEmail), accountEmail };
  // Refreshes an old token before any claim, outside the timeout of a send.
  await openAccess(deps, sender.accountId);

  const recipients: LiveRecipientResult[] = [];
  for (const { contactId } of decision.recipients) {
    const result = await releaseRecipient({ request, sender }, contactId, deps);
    deps.onResult(result);
    recipients.push(result);
  }
  const { draftId, revisionId } = request;
  return { draftId, revisionId, actorUserId: actor.userId, recipients };
};

const resolveAttempt = async (
  attempt: UnresolvedAttempt,
  deps: LiveDeliveryDeps,
): Promise<Pick<LiveRecipientResult, "state" | "code" | "messageId">> => {
  const { attemptId, contactId, accountId, to, subject, contentHash } = attempt;
  if (attempt.state === "sent") return { state: "already_sent" };
  const gmail = createGmailSender({
    getAccess: (id, rejectedAccessToken) =>
      openAccess(deps, id, rejectedAccessToken),
    fetch: deps.fetch,
    now: deps.consent.now,
  });
  let found: Awaited<ReturnType<typeof gmail.findSentMessage>>;
  try {
    found = await gmail.findSentMessage(
      {
        accountId,
        to,
        subject,
        deliveryKey: await toDeliveryKey(attemptId, contentHash),
        claimedAt: attempt.claimedAt,
        windowEnd: attempt.settledAt,
      },
      AbortSignal.timeout(deps.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    );
  } catch {
    return { state: "reconciling", code: "search_failed" };
  }
  if (!found) return { state: "reconciling", code: "sent_message_not_found" };

  const { messageId, metadata } = found;
  const { saleId } = deps.actor;
  const record = { accountId, messageId, metadata, contactId, saleId };
  try {
    return { state: await deps.recordFound(attemptId, record), messageId };
  } catch {
    return { state: "reconciling", code: "attempt_not_recorded", messageId };
  }
};

const reconcileLive = async (
  { draftId }: z.infer<typeof reconcileBodySchema>,
  deps: LiveDeliveryDeps,
) => {
  deps.onRequest({ draftId });
  const recipients: LiveRecipientResult[] = [];
  for (const attempt of await deps.loadUnresolvedAttempts(draftId)) {
    const { attemptId, contactId } = attempt;
    const outcome = await resolveAttempt(attempt, deps);
    const result = { contactId, ...outcome, attemptId };
    deps.onResult(result);
    recipients.push(result);
  }
  return { draftId, actorUserId: deps.actor.userId, recipients };
};

export const runLiveAction = async (body: unknown, deps: LiveDeliveryDeps) => {
  const parsed = parseDeliveryConfig(deps.getEnv);
  if (!parsed.allowed) throw new DeliveryPolicyError(parsed.reason);
  loadLiveConsentConfig(deps.getEnv);

  const { data: reconcileRequest } = reconcileBodySchema.safeParse(body);
  return reconcileRequest
    ? reconcileLive(reconcileRequest, deps)
    : sendLive(body, deps);
};

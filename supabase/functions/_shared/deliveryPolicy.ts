import { z } from "npm:zod@^4.3.6";
import { parseAccountEmail } from "./googleConsent.ts";

const DENIALS = {
  config_missing: [503, "Delivery is not configured"],
  config_invalid: [503, "Delivery is not configured correctly"],
  delivery_disabled: [403, "Delivery is turned off"],
  invalid_input: [400, "Invalid delivery request"],
  cc_not_allowed: [403, "CC recipients are not allowed"],
  bcc_not_allowed: [403, "BCC recipients are not allowed"],
  calendar_invite_not_allowed: [403, "Calendar invitations are not allowed"],
  snapshot_unavailable: [503, "The current approval could not be checked"],
  approval_missing: [403, "This draft is not approved"],
  approval_rejected: [403, "This draft was rejected"],
  approval_revoked: [403, "The approval is no longer valid"],
  approval_stale: [409, "The draft changed after it was approved"],
  extra_recipient: [403, "Only one approved recipient is allowed"],
  recipient_not_allowed: [403, "This sender or recipient is not allowed"],
  recipient_address_changed: [409, "The recipient's address changed"],
  recipient_suppressed: [403, "The recipient must not be contacted"],
} as const satisfies Record<string, readonly [number, string]>;

const DELIVERY_ERRORS = {
  ...DENIALS,
  transport_failed: [502, "The message could not be delivered"],
  attempt_not_recorded: [500, "The delivery attempt could not be recorded"],
  sent_not_recorded: [500, "The message was sent but could not be recorded"],
} as const satisfies Record<string, readonly [number, string]>;

export type DeliveryDenialCode = keyof typeof DENIALS;
export type DeliveryErrorCode = keyof typeof DELIVERY_ERRORS;

export class DeliveryPolicyError extends Error {
  readonly code: DeliveryErrorCode;
  readonly status: number;

  constructor(code: DeliveryErrorCode) {
    const [status, message] = DELIVERY_ERRORS[code];
    super(message);
    this.code = code;
    this.status = status;
  }
}

const idSchema = z.number().int().positive();
const hashSchema = z.string().min(1);
const addressSchema = z.string().transform(parseAccountEmail).pipe(z.string());

const requestSchema = z.strictObject({
  draftId: idSchema,
  revisionId: idSchema,
  contentHash: hashSchema,
  from: addressSchema,
  to: z.array(addressSchema).min(1),
  cc: z.array(z.string()).optional(),
  bcc: z.array(z.string()).optional(),
  calendarInvite: z.unknown().optional(),
});

const snapshotSchema = z.object({
  currentRevisionId: idSchema,
  currentContentHash: hashSchema,
  recipients: z.array(
    z.object({
      contactId: idSchema,
      address: z.string(),
      subject: z.string(),
      body: z.string(),
      currentAddresses: z.array(z.string()),
      isRestricted: z.boolean(),
    }),
  ),
  approval: z
    .object({
      revisionId: idSchema,
      contentHash: hashSchema,
      recipientCount: z.number().int(),
      decision: z.enum(["approved", "rejected"]),
      isRevoked: z.boolean(),
    })
    .nullable(),
});

export type DeliveryRequest = z.infer<typeof requestSchema>;
export type DeliverySnapshot = z.infer<typeof snapshotSchema>;
export type DeliveryConfig = { identities: readonly [string, string] };
export type DeliveryMessage = {
  from: string;
  to: string;
  subject: string;
  body: string;
};

type Denial = { allowed: false; reason: DeliveryDenialCode };
type Decision = { allowed: true; message: DeliveryMessage } | Denial;
export type DeliveryDecision =
  | { allowed: true; request: DeliveryRequest; message: DeliveryMessage }
  | (Denial & { request: DeliveryRequest | undefined });
type GetEnv = (name: string) => string | undefined;

export type DeliveryAttempt = {
  draftId: number | null;
  revisionId: number | null;
  at: string;
} & (
  | { outcome: "sent"; reason: null }
  | { outcome: "denied"; reason: DeliveryDenialCode }
  | { outcome: "transport_failed"; reason: "transport_failed" }
);

export type DeliveryDeps = {
  getEnv: GetEnv;
  /**
   * Must read committed state on every call. `recipients` are those of the
   * current revision. `isRevoked` is true once the decider is no longer an
   * active approver. Null when the draft does not exist.
   */
  loadSnapshot: (
    ids: Pick<DeliveryRequest, "draftId" | "revisionId">,
  ) => Promise<DeliverySnapshot | null>;
  transport: (message: DeliveryMessage) => Promise<void>;
  recordAttempt: (attempt: DeliveryAttempt) => Promise<void>;
  now: () => Date;
};

const deny = (reason: DeliveryDenialCode): Denial => ({
  allowed: false,
  reason,
});

export const parseDeliveryConfig = (
  getEnv: GetEnv,
): { allowed: true; config: DeliveryConfig } | Denial => {
  const rawIdentities = getEnv("OUTREACH_DELIVERY_TEST_IDENTITIES")?.trim();
  if (!rawIdentities) return deny("config_missing");
  if (getEnv("OUTREACH_DELIVERY_ENABLED") !== "true") {
    return deny("delivery_disabled");
  }
  const [first, second, ...others] = rawIdentities
    .split(",")
    .map(parseAccountEmail);
  if (!first || !second || first === second || others.length > 0) {
    return deny("config_invalid");
  }
  return { allowed: true, config: { identities: [first, second] } };
};

const findApprovalDenial = (
  request: DeliveryRequest,
  { approval, ...current }: DeliverySnapshot,
): DeliveryDenialCode | null => {
  if (!approval) return "approval_missing";
  if (approval.decision !== "approved") return "approval_rejected";
  if (approval.isRevoked) return "approval_revoked";
  const isCurrent =
    request.revisionId === current.currentRevisionId &&
    approval.revisionId === current.currentRevisionId &&
    request.contentHash === current.currentContentHash &&
    approval.contentHash === current.currentContentHash &&
    approval.recipientCount === current.recipients.length;
  return isCurrent ? null : "approval_stale";
};

export const evaluateDelivery = (
  { identities }: DeliveryConfig,
  request: DeliveryRequest,
  snapshot: DeliverySnapshot,
): Decision => {
  if (request.cc?.length) return deny("cc_not_allowed");
  if (request.bcc?.length) return deny("bcc_not_allowed");
  if (request.calendarInvite !== undefined) {
    return deny("calendar_invite_not_allowed");
  }
  const approvalDenial = findApprovalDenial(request, snapshot);
  if (approvalDenial) return deny(approvalDenial);

  const { from } = request;
  const [to, ...extraAddresses] = request.to;
  const [recipient, ...extraRecipients] = snapshot.recipients;
  if (!recipient || extraAddresses.length > 0 || extraRecipients.length > 0) {
    return deny("extra_recipient");
  }
  if (
    from === to ||
    !identities.includes(from) ||
    !identities.includes(to) ||
    parseAccountEmail(recipient.address) !== to
  ) {
    return deny("recipient_not_allowed");
  }
  if (!recipient.currentAddresses.map(parseAccountEmail).includes(to)) {
    return deny("recipient_address_changed");
  }
  if (recipient.isRestricted) return deny("recipient_suppressed");

  const { subject, body } = recipient;
  return { allowed: true, message: { from, to, subject, body } };
};

const loadFreshSnapshot = async (
  { draftId, revisionId }: DeliveryRequest,
  loadSnapshot: DeliveryDeps["loadSnapshot"],
): Promise<DeliverySnapshot | null> => {
  try {
    const loaded = await loadSnapshot({ draftId, revisionId });
    return snapshotSchema.nullable().parse(loaded);
  } catch {
    return null;
  }
};

export const decideDelivery = async (
  rawRequest: unknown,
  { getEnv, loadSnapshot }: Pick<DeliveryDeps, "getEnv" | "loadSnapshot">,
): Promise<DeliveryDecision> => {
  const { data: request } = requestSchema.safeParse(rawRequest);
  const parsed = parseDeliveryConfig(getEnv);
  if (!parsed.allowed) return { ...parsed, request };
  if (!request) return { ...deny("invalid_input"), request };
  const snapshot = await loadFreshSnapshot(request, loadSnapshot);
  if (!snapshot) return { ...deny("snapshot_unavailable"), request };
  return { ...evaluateDelivery(parsed.config, request, snapshot), request };
};

const send = async (
  message: DeliveryMessage,
  transport: DeliveryDeps["transport"],
) => {
  try {
    await transport(message);
    return { outcome: "sent", reason: null } as const;
  } catch {
    return {
      outcome: "transport_failed",
      reason: "transport_failed",
    } as const;
  }
};

/**
 * Transports must only be called through here or `releaseThroughOutbox`. Every
 * call, including a retry, decides again from a fresh read. This one does not
 * deduplicate: a retry of a sent message that is still allowed sends it again.
 */
export const deliverAtBoundary = async (
  rawRequest: unknown,
  deps: DeliveryDeps,
): Promise<void> => {
  const decision = await decideDelivery(rawRequest, deps);
  const { request } = decision;
  const result = decision.allowed
    ? await send(decision.message, deps.transport)
    : ({ outcome: "denied", reason: decision.reason } as const);

  try {
    await deps.recordAttempt({
      draftId: request?.draftId ?? null,
      revisionId: request?.revisionId ?? null,
      at: deps.now().toISOString(),
      ...result,
    });
  } catch {
    throw new DeliveryPolicyError(
      result.outcome === "sent" ? "sent_not_recorded" : "attempt_not_recorded",
    );
  }
  if (result.outcome !== "sent") throw new DeliveryPolicyError(result.reason);
};

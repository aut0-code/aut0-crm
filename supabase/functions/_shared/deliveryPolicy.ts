import { z } from "npm:zod@^4.3.6";
import { parseAccountEmail, toAccountId } from "./googleConsent.ts";
import type { HumanPrincipal } from "./principal.ts";

const DENIALS = {
  config_missing: [503, "Delivery is not configured"],
  config_invalid: [503, "Delivery is not configured correctly"],
  delivery_disabled: [403, "Delivery is turned off"],
  test_mode_required: [403, "Google delivery only runs in test mode"],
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
  sender_not_allowed: [403, "This inbox may not send this draft"],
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
const signedIdSchema = z.number().int();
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
  senderAccountId: z.string().nullish(),
  authorSalesId: signedIdSchema.nullish(),
  approverUserId: z.string().nullish(),
  recipients: z.array(
    z.object({
      contactId: signedIdSchema,
      contactName: z.string().nullish(),
      companyId: signedIdSchema.nullish(),
      dealId: signedIdSchema.nullish(),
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
export type DeliveryConfig =
  { mode: "test"; identities: readonly [string, string] } | { mode: "live" };
export type DeliveryMessage = {
  from: string;
  to: string;
  subject: string;
  body: string;
};

export type LiveDeliveryMessage = DeliveryMessage & {
  contactId: number;
  contactName: string | null;
  companyId: number | null;
  dealId: number | null;
};
export type DeliveryActor = Pick<HumanPrincipal, "userId" | "saleId">;

type Denial = { allowed: false; reason: DeliveryDenialCode };
type Decision = { allowed: true; message: DeliveryMessage } | Denial;
export type DeliveryDecision =
  | { allowed: true; request: DeliveryRequest; message: DeliveryMessage }
  | (Denial & { request: DeliveryRequest | undefined });
export type LiveRecipientDecision = { contactId: number } & (
  { allowed: true; message: LiveDeliveryMessage } | Denial
);
type LiveDecision =
  { allowed: true; recipients: LiveRecipientDecision[] } | Denial;
export type LiveDeliveryDecision =
  | {
      allowed: true;
      request: DeliveryRequest;
      recipients: LiveRecipientDecision[];
    }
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
  if (getEnv("GOOGLE_DELIVERY_MODE") === "live") {
    return getEnv("OUTREACH_DELIVERY_ENABLED") === "true"
      ? { allowed: true, config: { mode: "live" } }
      : deny("delivery_disabled");
  }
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
  if (getEnv("GOOGLE_DELIVERY_MODE") !== "test") {
    return deny("test_mode_required");
  }
  return {
    allowed: true,
    config: { mode: "test", identities: [first, second] },
  };
};

const findForbiddenField = ({
  cc,
  bcc,
  calendarInvite,
}: DeliveryRequest): DeliveryDenialCode | null => {
  if (cc?.length) return "cc_not_allowed";
  if (bcc?.length) return "bcc_not_allowed";
  return calendarInvite === undefined ? null : "calendar_invite_not_allowed";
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
  config: DeliveryConfig,
  request: DeliveryRequest,
  snapshot: DeliverySnapshot,
): Decision => {
  if (config.mode !== "test") return deny("config_invalid");
  const { identities } = config;
  const draftDenial =
    findForbiddenField(request) ?? findApprovalDenial(request, snapshot);
  if (draftDenial) return deny(draftDenial);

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

const findSenderDenial = (
  { authorSalesId, approverUserId, ...snapshot }: DeliverySnapshot,
  senderAccountId: string,
  actor: DeliveryActor,
): DeliveryDenialCode | null => {
  const isRecordedSender = snapshot.senderAccountId === senderAccountId;
  const isAuthorOrApprover =
    actor.saleId === authorSalesId || actor.userId === approverUserId;
  return isRecordedSender && isAuthorOrApprover ? null : "sender_not_allowed";
};

const findAddressListDenial = (
  { from, to }: DeliveryRequest,
  { recipients }: DeliverySnapshot,
): DeliveryDenialCode | null => {
  const approved = recipients.map(({ address }) => parseAccountEmail(address));
  if (
    approved.includes(from) ||
    !to.every((address) => approved.includes(address))
  ) {
    return "recipient_not_allowed";
  }
  const countIn = (list: readonly (string | null)[], address: string) =>
    list.filter((listed) => listed === address).length;
  if (to.some((address) => countIn(to, address) > countIn(approved, address))) {
    return "extra_recipient";
  }
  return to.length === approved.length ? null : "recipient_not_allowed";
};

const evaluateLiveRecipient = (
  from: string,
  recipient: DeliverySnapshot["recipients"][number],
): LiveRecipientDecision => {
  const { contactId, subject, body } = recipient;
  const to = parseAccountEmail(recipient.address);
  if (!to) return { contactId, ...deny("recipient_not_allowed") };
  if (!recipient.currentAddresses.map(parseAccountEmail).includes(to)) {
    return { contactId, ...deny("recipient_address_changed") };
  }
  if (recipient.isRestricted) {
    return { contactId, ...deny("recipient_suppressed") };
  }
  const { contactName = null, companyId = null, dealId = null } = recipient;
  return {
    contactId,
    allowed: true,
    message: {
      from,
      to,
      subject,
      body,
      contactId,
      contactName,
      companyId,
      dealId,
    },
  };
};

/**
 * A denial of the whole draft stops every recipient. Otherwise each recipient
 * is decided alone, so one restricted person does not hold back the others.
 */
export const evaluateLiveDelivery = (
  request: DeliveryRequest,
  snapshot: DeliverySnapshot,
  sender: { senderAccountId: string; actor: DeliveryActor },
): LiveDecision => {
  const draftDenial =
    findForbiddenField(request) ??
    findApprovalDenial(request, snapshot) ??
    findSenderDenial(snapshot, sender.senderAccountId, sender.actor) ??
    findAddressListDenial(request, snapshot);
  if (draftDenial) return deny(draftDenial);
  return {
    allowed: true,
    recipients: snapshot.recipients.map((recipient) =>
      evaluateLiveRecipient(request.from, recipient),
    ),
  };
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

export const decideLiveDelivery = async (
  rawRequest: unknown,
  {
    getEnv,
    loadSnapshot,
    actor,
  }: Pick<DeliveryDeps, "getEnv" | "loadSnapshot"> & { actor: DeliveryActor },
): Promise<LiveDeliveryDecision> => {
  const { data: request } = requestSchema.safeParse(rawRequest);
  const parsed = parseDeliveryConfig(getEnv);
  if (!parsed.allowed || parsed.config.mode !== "live") {
    return { ...deny("delivery_disabled"), request };
  }
  if (!request) return { ...deny("invalid_input"), request };
  const senderAccountId = await toAccountId(request.from);
  const snapshot = await loadFreshSnapshot(request, loadSnapshot);
  if (!snapshot) return { ...deny("snapshot_unavailable"), request };
  const decision = evaluateLiveDelivery(request, snapshot, {
    senderAccountId,
    actor,
  });
  return { ...decision, request };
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
 * Transports must only be called through here or an `outbox.ts` release. Every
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

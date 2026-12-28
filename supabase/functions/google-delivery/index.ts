import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { sql } from "https://esm.sh/kysely@0.27.2";
import { z } from "npm:zod@^4.3.6";
import {
  AuthMiddleware,
  PrincipalMiddleware,
  UserMiddleware,
} from "../_shared/authentication.ts";
import { corsHeaders, OptionsMiddleware } from "../_shared/cors.ts";
import { db } from "../_shared/db.ts";
import {
  decideDelivery,
  DeliveryPolicyError,
  parseDeliveryConfig,
  type DeliveryDeps,
  type DeliveryMessage,
  type DeliverySnapshot,
} from "../_shared/deliveryPolicy.ts";
import {
  GOOGLE_READ_SCOPES,
  parseAccountEmail,
  toAccountId,
} from "../_shared/googleConsent.ts";
import {
  OutboxError,
  releaseThroughOutbox,
  TransportRejectedError,
  type ClaimAttemptInput,
  type LiveAttemptState,
  type OutboxStore,
} from "../_shared/outbox.ts";
import type { HumanPrincipal } from "../_shared/principal.ts";
import { createErrorResponse } from "../_shared/utils.ts";

const MAX_BODY_LENGTH = 16_384;
const GMAIL_SEND_SCOPE = "https://www.googleapis.com/auth/gmail.send";
const ALLOWED_SCOPES: readonly string[] = [
  ...GOOGLE_READ_SCOPES,
  GMAIL_SEND_SCOPE,
];

const GOOGLE_DELIVERY_ERRORS = {
  test_mode_required: [403, "Google delivery only runs in test mode"],
  grant_missing: [403, "The sender's Google account is not connected"],
  grant_disconnected: [403, "The sender's Google account is disconnected"],
  grant_reconnect_required: [403, "Reconnect the sender's Google account"],
  grant_invalid: [403, "The sender's Google connection is not valid"],
  grant_scope_missing: [403, "The sender did not allow sending"],
  grant_scope_excessive: [403, "The sender's Google access is too broad"],
  grant_expired: [403, "The sender's Google access expired"],
  grant_unavailable: [503, "The sender's Google access could not be checked"],
  internal_error: [500, "The delivery request could not be processed"],
} as const satisfies Record<string, readonly [number, string]>;

type GoogleDeliveryErrorCode = keyof typeof GOOGLE_DELIVERY_ERRORS;

class GoogleDeliveryError extends Error {
  readonly code: GoogleDeliveryErrorCode;
  readonly status: number;

  constructor(code: GoogleDeliveryErrorCode) {
    const [status, message] = GOOGLE_DELIVERY_ERRORS[code];
    super(message);
    this.code = code;
    this.status = status;
  }
}

const toRedactedError = (error: unknown) =>
  error instanceof GoogleDeliveryError ||
  error instanceof DeliveryPolicyError ||
  error instanceof OutboxError
    ? error
    : new GoogleDeliveryError("internal_error");

type GetEnv = DeliveryDeps["getEnv"];

const assertTestMode = (getEnv: GetEnv) => {
  const parsed = parseDeliveryConfig(getEnv);
  if (!parsed.allowed) throw new DeliveryPolicyError(parsed.reason);
  if (getEnv("GOOGLE_DELIVERY_MODE") !== "test") {
    throw new GoogleDeliveryError("test_mode_required");
  }
  const designated = (getEnv("GOOGLE_DESIGNATED_ACCOUNTS") ?? "")
    .split(",")
    .map(parseAccountEmail);
  if (
    designated.includes(null) ||
    !parsed.config.identities.every((email) => designated.includes(email))
  ) {
    throw new DeliveryPolicyError("config_invalid");
  }
};

const connectionSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("connected"),
    accountId: z.string(),
    accountEmail: z.string(),
    credentialRef: z.string().min(1),
    scopes: z.array(z.string()),
  }),
  z.object({ status: z.literal("reconnect_needed") }),
  z.object({ status: z.literal("disconnected") }),
]);

const sendGrantSchema = z.object({
  accessToken: z.string().min(1),
  expiresAt: z.string(),
});

export type GoogleSendGrant = z.infer<typeof sendGrantSchema>;

const CONNECTION_SECRET = "crm_google_connection:";
const CREDENTIAL_SECRET = "crm_google_credential:";

const throwGrantUnavailable = () => {
  throw new GoogleDeliveryError("grant_unavailable");
};

const readSecret = async (name: string) => {
  const { rows } = await sql<{ value: string }>`
    select decrypted_secret as value from vault.decrypted_secrets
    where name = ${name}
  `
    .execute(db)
    .catch(throwGrantUnavailable);
  return rows[0]?.value;
};

const parseSecret = <T>(
  value: string | null | undefined,
  schema: z.ZodType<T>,
) => {
  if (!value) throw new GoogleDeliveryError("grant_missing");
  try {
    return schema.parse(JSON.parse(value));
  } catch {
    throw new GoogleDeliveryError("grant_invalid");
  }
};

type SenderAccount = { accountId: string; accountEmail: string };

const parseSendConnection = (
  value: string | undefined,
  { accountId, accountEmail }: SenderAccount,
) => {
  const connection = parseSecret(value, connectionSchema);
  if (connection.status === "disconnected") {
    throw new GoogleDeliveryError("grant_disconnected");
  }
  if (connection.status === "reconnect_needed") {
    throw new GoogleDeliveryError("grant_reconnect_required");
  }
  if (
    connection.accountId !== accountId ||
    connection.accountEmail !== accountEmail
  ) {
    throw new GoogleDeliveryError("grant_invalid");
  }
  if (!connection.scopes.includes(GMAIL_SEND_SCOPE)) {
    throw new GoogleDeliveryError("grant_scope_missing");
  }
  if (!connection.scopes.every((scope) => ALLOWED_SCOPES.includes(scope))) {
    throw new GoogleDeliveryError("grant_scope_excessive");
  }
  return connection;
};

const parseSendGrant = (
  value: string | null | undefined,
  now: Date,
): GoogleSendGrant => {
  const grant = parseSecret(value, sendGrantSchema);
  if (!(Date.parse(grant.expiresAt) > now.getTime())) {
    throw new GoogleDeliveryError("grant_expired");
  }
  return grant;
};

const assertSendGrant = async (sender: SenderAccount, now: () => Date) => {
  const { credentialRef } = parseSendConnection(
    await readSecret(`${CONNECTION_SECRET}${sender.accountId}`),
    sender,
  );
  parseSendGrant(
    await readSecret(`${CREDENTIAL_SECRET}${credentialRef}`),
    now(),
  );
};

type SnapshotIds = Parameters<DeliveryDeps["loadSnapshot"]>[0];

const actorScopedSnapshot = (
  actorUserId: string,
  { draftId, revisionId }: SnapshotIds,
) => sql<{ snapshot: DeliverySnapshot }>`
      select jsonb_build_object(
        'currentRevisionId', revision.id,
        'currentContentHash', revision.content_hash,
        'recipients', (
          select coalesce(jsonb_agg(jsonb_build_object(
            'contactId', recipient.contact_id,
            'address', recipient.recipient_address,
            'subject', recipient.subject,
            'body', recipient.body,
            'currentAddresses', (
              select coalesce(jsonb_agg(channel.value), '[]')
              from public.contact_reachable_channels as channel
              where channel.contact_id = recipient.contact_id
                and channel.kind = 'email'
                and channel.scope = recipient.channel_scope
                and channel.company_id is not distinct from recipient.company_id
            ),
            'isRestricted', crm_private.is_restricted_channel('email', recipient.recipient_address)
              or exists (
                select 1 from public.contact_restrictions as restriction
                where restriction.contact_id = recipient.contact_id
              )
          )), '[]')
          from public.crm_outreach_draft_recipients as recipient
          where recipient.revision_id = revision.id
        ),
        'approval', (
          select jsonb_build_object(
            'revisionId', requested_decision.revision_id,
            'contentHash', requested_decision.content_hash,
            'recipientCount', requested_decision.recipient_count,
            'decision', requested_decision.decision,
            'isRevoked', not exists (
              select 1
              from auth.users as account
              join public.sales as decider on decider.user_id = account.id
              where account.id = requested_decision.decider_user_id
                and not decider.disabled
                and account.raw_app_meta_data ->> 'crm_role' = 'approver'
                and account.raw_app_meta_data ->> 'actor_type' is distinct from 'agent'
                and account.deleted_at is null
                and (account.banned_until is null or account.banned_until <= now())
            )
          )
          from public.crm_outreach_approval_decisions as requested_decision
          where requested_decision.draft_id = draft.id and requested_decision.revision_id = ${revisionId}
        )
      ) as snapshot
      from public.crm_outreach_drafts as draft
      join public.crm_outreach_draft_revisions as revision on revision.id = draft.current_revision_id
      join public.sales as actor
        on actor.user_id = ${actorUserId}
        and actor.fixture_run_id is not distinct from draft.fixture_run_id
      where draft.id = ${draftId} and draft.channel = 'email'
    `;

type SendState = {
  snapshot: DeliverySnapshot | null;
  connection: string;
  credential: string | null;
};

/**
 * One statement sees one committed state, so a disconnect or a policy change
 * cannot land between the grant check and the policy check.
 */
const readSendState = async (
  actorUserId: string,
  ids: SnapshotIds,
  accountId: string,
): Promise<SendState | undefined> => {
  const { rows } = await sql<SendState>`
    select
      (${actorScopedSnapshot(actorUserId, ids)}) as snapshot,
      connection.decrypted_secret as connection,
      (
        select credential.decrypted_secret
        from vault.decrypted_secrets as credential
        where credential.name = ${CREDENTIAL_SECRET}::text
          || (connection.decrypted_secret::jsonb ->> 'credentialRef')
      ) as credential
    from vault.decrypted_secrets as connection
    where connection.name = ${`${CONNECTION_SECRET}${accountId}`}
  `
    .execute(db)
    .catch(throwGrantUnavailable);
  return rows[0];
};

type ClaimRow = {
  attempt_id: number | bigint;
  state: LiveAttemptState;
  is_new: boolean;
};

const outboxStore: OutboxStore = {
  async claim({ draftId, revisionId, contentHash }) {
    const { rows } = await sql<ClaimRow>`
      select attempt_id, state, is_new
      from public.claim_delivery_attempt(${draftId}, ${revisionId}, ${contentHash})
    `.execute(db);
    const [{ attempt_id, state, is_new }] = rows;
    const attemptId = Number(attempt_id);
    return is_new
      ? { attemptId, state: "claimed", isNew: true }
      : { attemptId, state, isNew: false };
  },
  async settle({ attemptId, state, failureCode }) {
    await sql`
      select id from public.settle_delivery_attempt(${attemptId}, ${state}, ${failureCode})
    `.execute(db);
  },
};

export type GoogleDeliveryProvider = {
  /**
   * Throws `TransportRejectedError` only when Google definitely did not accept
   * the message. Any other failure blocks a retry until it is reconciled.
   */
  sendTestMessage(
    input: ClaimAttemptInput & {
      message: DeliveryMessage;
      grant: GoogleSendGrant;
      actor: Pick<HumanPrincipal, "userId" | "saleId">;
    },
  ): Promise<{ messageId: string }>;
};

const unavailableProvider: GoogleDeliveryProvider = {
  async sendTestMessage() {
    throw new TransportRejectedError("external_delivery_disabled");
  },
};

const providerAnswerSchema = z.object({
  messageId: z.string().regex(/^[\w-]{1,256}$/),
});

type GoogleDeliveryDeps = Pick<DeliveryDeps, "getEnv" | "now"> & {
  provider: GoogleDeliveryProvider;
  timeoutMs?: number;
};

type DeliveryEvent = {
  draftId?: number;
  revisionId?: number;
  attemptId?: number;
  messageId?: string;
};

const parseBody = async (req: Request): Promise<unknown> => {
  const text = await req.text();
  if (text.length > MAX_BODY_LENGTH) {
    throw new DeliveryPolicyError("invalid_input");
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new DeliveryPolicyError("invalid_input");
  }
};

const deliver = async (
  req: Request,
  { userId, saleId }: HumanPrincipal,
  { getEnv, now, provider, timeoutMs }: GoogleDeliveryDeps,
  event: DeliveryEvent,
) => {
  const body = await parseBody(req);
  assertTestMode(getEnv);

  const loadSnapshot: DeliveryDeps["loadSnapshot"] = async (ids) => {
    const { rows } = await actorScopedSnapshot(userId, ids).execute(db);
    return rows[0]?.snapshot ?? null;
  };
  const decision = await decideDelivery(body, { getEnv, loadSnapshot });
  if (decision.request) {
    event.draftId = decision.request.draftId;
    event.revisionId = decision.request.revisionId;
  }
  if (!decision.allowed) throw new DeliveryPolicyError(decision.reason);
  const { draftId, revisionId, contentHash, from } = decision.request;
  const sender = { accountId: await toAccountId(from), accountEmail: from };
  await assertSendGrant(sender, now);

  const recheckBeforeSend = async () => {
    try {
      const current = await readSendState(
        userId,
        decision.request,
        sender.accountId,
      );
      parseSendConnection(current?.connection, sender);
      const grant = parseSendGrant(current?.credential, now());
      const recheck = await decideDelivery(decision.request, {
        getEnv,
        loadSnapshot: async () => current?.snapshot ?? null,
      });
      if (!recheck.allowed) throw new DeliveryPolicyError(recheck.reason);
      assertTestMode(getEnv);
      return grant;
    } catch (error) {
      throw new TransportRejectedError(toRedactedError(error).code);
    }
  };

  const { attemptId, state } = await releaseThroughOutbox(decision.request, {
    getEnv,
    loadSnapshot,
    store: outboxStore,
    timeoutMs,
    transport: async (message, signal) => {
      const grant = await recheckBeforeSend();
      signal.throwIfAborted();
      const answer = await provider.sendTestMessage({
        message,
        grant,
        actor: { userId, saleId },
        draftId,
        revisionId,
        contentHash,
      });
      event.messageId = providerAnswerSchema.parse(answer).messageId;
    },
  });
  event.attemptId = attemptId;
  return { ...event, state, actorUserId: userId };
};

const respond = async (
  req: Request,
  principal: HumanPrincipal,
  deps: GoogleDeliveryDeps,
): Promise<Response> => {
  const event: DeliveryEvent = {};
  const log = (outcome: object) =>
    JSON.stringify({
      actorUserId: principal.userId,
      occurredAt: deps.now().toISOString(),
      ...event,
      ...outcome,
    });
  try {
    const data = await deliver(req, principal, deps, event);
    console.warn("google-delivery", log({ outcome: "sent" }));
    return new Response(JSON.stringify({ data }), {
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        ...corsHeaders,
      },
    });
  } catch (error) {
    const { status, message, code } = toRedactedError(error);
    console.error("google-delivery", log({ outcome: "refused", code }));
    return createErrorResponse(status, message, { code });
  }
};

export const createGoogleDeliveryHandler =
  (deps: GoogleDeliveryDeps) =>
  async (req: Request): Promise<Response> =>
    OptionsMiddleware(req, (req) =>
      AuthMiddleware(req, (req) =>
        UserMiddleware(req, async (req, user) => {
          if (req.method !== "POST") {
            return createErrorResponse(405, "Method Not Allowed");
          }
          return PrincipalMiddleware("approve")(
            req,
            user,
            async (req, principal) =>
              principal.kind === "human"
                ? respond(req, principal, deps)
                : createErrorResponse(403, "Only people can send messages", {
                    code: "approval_forbidden",
                  }),
          );
        }),
      ),
    );

Deno.serve(
  createGoogleDeliveryHandler({
    getEnv: (name) => Deno.env.get(name),
    provider: unavailableProvider,
    now: () => new Date(),
  }),
);

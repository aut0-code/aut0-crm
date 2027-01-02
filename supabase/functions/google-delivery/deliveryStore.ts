import { sql } from "../_vendor/esm/kysely.js";
import { CompiledQuery, db } from "../_shared/db.ts";
import type { Query } from "../_shared/gmailCaptureStore.ts";
import { GOOGLE_CAPABILITIES } from "../_shared/googleConsent.ts";
import type {
  LiveAttemptState,
  OutboxStore,
  SettleAttemptInput,
} from "../_shared/outbox.ts";
import { DEFAULT_CLOCK_SKEW_MS } from "./gmailSender.ts";
import { logSentActivity, type SentRecord } from "./sentActivity.ts";

// Each of the two searches allows the clock skew on its own side.
const SEARCH_OVERLAP_MS = 2 * DEFAULT_CLOCK_SKEW_MS;

type Executor = Parameters<ReturnType<typeof sql>["execute"]>[0];

type ClaimRow = {
  attempt_id: number | bigint;
  state: LiveAttemptState;
  is_new: boolean;
};

const settle = async (
  { attemptId, state, failureCode }: SettleAttemptInput,
  executor: Executor,
) => {
  await sql`
    select id from public.settle_delivery_attempt(${attemptId}, ${state}, ${failureCode})
  `.execute(executor);
};

export const outboxStore: OutboxStore = {
  async claim({ draftId, revisionId, contentHash, contactId = null }) {
    const { rows } = await sql<ClaimRow>`
      select attempt_id, state, is_new
      from public.claim_delivery_attempt(${draftId}, ${revisionId}, ${contentHash}, ${contactId})
    `.execute(db);
    const [{ attempt_id, state, is_new }] = rows;
    const attemptId = Number(attempt_id);
    return is_new
      ? { attemptId, state: "claimed", isNew: true }
      : { attemptId, state, isNew: false };
  },
  settle: (input) => settle(input, db),
};

const queryOn =
  (executor: Pick<typeof db, "executeQuery">): Query =>
  (text, params) =>
    executor.executeQuery(CompiledQuery.raw(text, params));

export const logSent = (record: SentRecord): Promise<void> =>
  db
    .transaction()
    .execute((transaction) => logSentActivity(record, queryOn(transaction)));

export type UnresolvedAttempt = {
  attemptId: number;
  state: "sent" | "reconciling";
  contactId: number;
  accountId: string;
  to: string;
  subject: string;
  claimedAt: Date;
  settledAt: Date;
  isAmbiguous: boolean;
};

type AttemptRow = Omit<UnresolvedAttempt, "attemptId" | "contactId"> & {
  attemptId: number | bigint;
  contactId: number | bigint;
};

export const loadUnresolvedAttempts = async (
  draftId: number,
  actorUserId: string,
): Promise<UnresolvedAttempt[]> => {
  const { rows } = await sql<AttemptRow>`
    select
      attempt.id as "attemptId",
      attempt.state,
      attempt.contact_id as "contactId",
      account.account_id as "accountId",
      recipient.recipient_address as "to",
      recipient.subject,
      attempt.claimed_at as "claimedAt",
      attempt.settled_at as "settledAt",
      exists (
        select 1
        from public.crm_delivery_attempts as other
        join public.crm_outreach_draft_revisions as other_revision on other_revision.id = other.revision_id
        join public.crm_outreach_draft_recipients as other_recipient
          on other_recipient.revision_id = other.revision_id
          and other_recipient.contact_id = other.contact_id
        where other.id <> attempt.id
          and other.state <> 'failed'
          and other_revision.sender_account_id = revision.sender_account_id
          and lower(other_recipient.recipient_address) = lower(recipient.recipient_address)
          and other_recipient.subject = recipient.subject
          and other.claimed_at <= attempt.settled_at + ${SEARCH_OVERLAP_MS}::integer * interval '1 millisecond'
          and coalesce(other.settled_at, 'infinity') >= attempt.claimed_at - ${SEARCH_OVERLAP_MS}::integer * interval '1 millisecond'
      ) as "isAmbiguous"
    from public.crm_outreach_drafts as draft
    join public.sales as actor
      on actor.user_id = ${actorUserId}
      and actor.fixture_run_id is not distinct from draft.fixture_run_id
    join public.crm_delivery_attempts as attempt on attempt.draft_id = draft.id
    join public.crm_outreach_draft_revisions as revision on revision.id = attempt.revision_id
    join public.crm_outreach_draft_recipients as recipient
      on recipient.revision_id = attempt.revision_id
      and recipient.contact_id = attempt.contact_id
    join public.crm_google_accounts as account
      on account.account_id = revision.sender_account_id
      and account.owner_sales_id = actor.id
      and account.status = 'connected'
      and ${GOOGLE_CAPABILITIES.send_mail} = any(account.capabilities)
      and account.fixture_run_id is not distinct from draft.fixture_run_id
    where draft.id = ${draftId}
      and draft.channel = 'email'
      and attempt.state in ('sent', 'reconciling')
    order by attempt.id
  `.execute(db);
  return rows.map((row) => ({
    ...row,
    attemptId: Number(row.attemptId),
    contactId: Number(row.contactId),
  }));
};

export const recordFound = (
  attemptId: number,
  record: SentRecord,
): Promise<"sent" | "already_sent"> =>
  db.transaction().execute(async (transaction) => {
    const { rows } = await sql<{ state: string }>`
      select state from public.crm_delivery_attempts where id = ${attemptId} for update
    `.execute(transaction);
    if (rows[0]?.state !== "reconciling") return "already_sent";
    await logSentActivity(record, queryOn(transaction));
    await settle({ attemptId, state: "sent", failureCode: null }, transaction);
    return "sent";
  });

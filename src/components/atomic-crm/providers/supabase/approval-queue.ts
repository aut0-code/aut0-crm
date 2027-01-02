import type { PostgrestError } from "@supabase/supabase-js";
import type { QueryClient } from "@tanstack/react-query";
import uniqBy from "lodash/uniqBy";
import { HttpError, type Identifier } from "ra-core";

import type { Contact, Sale } from "../../types";
import type { ApprovalFilters } from "./approval-filters";
import type { ContactRestrictionCode } from "./compose-draft";
import { getCurrentSession } from "./currentSession";
import { getSupabaseClient } from "./supabase";

export type ApprovalDecision = {
  id: Identifier;
  decision: "approved" | "rejected";
  reason: string | null;
  decidedAt: string;
  approver: string;
  versionNumber: number;
  isSelfApproval: boolean;
  isByCurrentUser: boolean;
};

export type DecisionDenialReason =
  "not_approver" | "other_approver_inbox" | "other_approver_collaborator";

type ApprovalVersion = {
  versionNumber: number;
  recipientCount: number;
  preparedAt: string;
  preparer: string;
};

export type ApprovalQueueItem = ApprovalVersion & {
  draftId: Identifier;
  addressPreview: string[];
  subject: string | null;
  decision: ApprovalDecision | null;
};

export type ApprovalQueueData = {
  pending: ApprovalQueueItem[];
  decided: ApprovalQueueItem[];
};

export type ApprovalRecipient = {
  id: Identifier;
  contactName: string | null;
  address: string;
  channelScope: "direct" | "shared";
  subject: string | null;
  body: string;
  restrictionCodes: ContactRestrictionCode[];
};

export type ApprovalDraft = ApprovalVersion & {
  draftId: Identifier;
  revisionId: Identifier;
  contentHash: string;
  canDecide: boolean;
  isSelfApproval: boolean;
  denialReason: DecisionDenialReason | null;
  channel: "email" | "text";
  decision: ApprovalDecision | null;
  recipients: ApprovalRecipient[];
  history: ApprovalDecision[];
};

export type DecisionRequest = Pick<
  ApprovalDraft,
  "draftId" | "revisionId" | "contentHash"
> &
  Pick<ApprovalDecision, "decision" | "reason">;

export type DecisionErrorKey =
  | "stale"
  | "forbidden"
  | "recipient_restricted"
  | "conflict"
  | "invalid"
  | "not_found"
  | "unknown";

type DecisionRow = {
  id: Identifier;
  decision: ApprovalDecision["decision"];
  reason: string | null;
  decided_at: string;
  decider_user_id: string;
  decider_sales_id: Identifier;
  is_self_approval: boolean;
};

type DecisionAccessRow = {
  can_decide: boolean;
  is_self_approval: boolean;
  denial_reason: DecisionDenialReason | null;
  revision_id: Identifier;
};

type RevisionRow = {
  id: Identifier;
  draft_id: Identifier;
  revision_number: number;
  recipient_count: number;
  prepared_at: string;
  actor_id: string;
  actor_sales_id: Identifier | null;
  decisions: DecisionRow[];
};

type DetailRevisionRow = RevisionRow & { content_hash: string };

type RecipientRow = {
  id: Identifier;
  contact_id: Identifier;
  channel_scope: ApprovalRecipient["channelScope"];
  recipient_address: string;
  subject: string | null;
  body: string;
};

type RestrictionRow = {
  recipient_id: Identifier;
  reason_code: ContactRestrictionCode;
};

type QueueRevisionRow = RevisionRow & {
  recipients: Pick<RecipientRow, "recipient_address" | "subject">[];
};

type QueueStateRow = { current_revision_id: Identifier };

type Names = Map<Identifier, string>;

export const APPROVAL_QUEUE_QUERY_KEY = ["approval-queue"] as const;
export const PENDING_APPROVAL_COUNT_QUERY_KEY = [
  ...APPROVAL_QUEUE_QUERY_KEY,
  "pending-count",
] as const;
export const QUEUE_SECTION_LIMIT = 50;
const MAX_SHOWN_COUNT = 99;
const ADDRESS_PREVIEW_COUNT = 3;

const DECISION_ERROR_KEYS: Record<string, DecisionErrorKey> = {
  crm_draft_stale_revision: "stale",
  crm_decision_content_mismatch: "stale",
  crm_approval_forbidden: "forbidden",
  crm_approval_recipient_restricted: "recipient_restricted",
  crm_decision_conflict: "conflict",
  crm_decision_invalid: "invalid",
  crm_draft_not_found: "not_found",
};

const REVISION_COLUMNS =
  "id, draft_id, revision_number, recipient_count, prepared_at, actor_id, actor_sales_id, decisions:crm_outreach_approval_decisions(id, decision, reason, decided_at, decider_user_id, decider_sales_id, is_self_approval)";

export const readRows = async <Row>(
  query: PromiseLike<{
    data: unknown;
    error: PostgrestError | null;
    status: number;
  }>,
): Promise<Row[]> => {
  const { data, error, status } = await query;
  if (error) throw new HttpError(error.message, status, error);
  return data as Row[];
};

export const readNames = async (
  table: "sales" | "contacts",
  ids: (Identifier | null)[],
): Promise<Names> => {
  const uniqueIds = [...new Set(ids.filter((id) => id !== null))];
  if (uniqueIds.length === 0) return new Map();
  const people = await readRows<
    Pick<Sale | Contact, "id" | "first_name" | "last_name">
  >(
    getSupabaseClient()
      .from(table)
      .select("id, first_name, last_name")
      .in("id", uniqueIds),
  );
  return new Map(
    people.map(({ id, first_name, last_name }) => [
      id,
      [first_name, last_name].filter(Boolean).join(" "),
    ]),
  );
};

const readMemberNames = (revisions: RevisionRow[]) =>
  readNames(
    "sales",
    revisions.flatMap(({ actor_sales_id, decisions }) => [
      actor_sales_id,
      ...decisions.map(({ decider_sales_id }) => decider_sales_id),
    ]),
  );

const toVersion = (revision: RevisionRow, names: Names): ApprovalVersion => ({
  versionNumber: revision.revision_number,
  recipientCount: revision.recipient_count,
  preparedAt: revision.prepared_at,
  preparer:
    (revision.actor_sales_id !== null && names.get(revision.actor_sales_id)) ||
    revision.actor_id,
});

const toDecision = (
  { revision_number, decisions: [row] }: RevisionRow,
  names: Names,
  currentUserId: string | undefined,
): ApprovalDecision | null =>
  row
    ? {
        id: row.id,
        decision: row.decision,
        reason: row.reason,
        decidedAt: row.decided_at,
        approver: names.get(row.decider_sales_id) || row.decider_user_id,
        versionNumber: revision_number,
        isSelfApproval: row.is_self_approval,
        isByCurrentUser: row.decider_user_id === currentUserId,
      }
    : null;

const sortNewestFirst = (
  items: ApprovalQueueItem[],
  getDate: (item: ApprovalQueueItem) => string,
) =>
  [...items].sort(
    (a, b) =>
      Date.parse(getDate(b)) - Date.parse(getDate(a)) ||
      Number(b.draftId) - Number(a.draftId),
  );

export const fetchPendingApprovalCount = async (): Promise<number> => {
  const { count, error, status } = await getSupabaseClient()
    .from("crm_outreach_approval_state")
    .select("draft_id", { count: "exact", head: true })
    .is("decision_id", null);
  if (error) throw new HttpError(error.message, status, error);
  return count ?? 0;
};

export type DraftDecision = "pending" | "approved" | "rejected";

type VersionRow = {
  id: Identifier;
  draft_id: Identifier;
  decisions: { decision: ApprovalDecision["decision"] }[];
};

/**
 * Reads the decision on the version of each draft that contact_timeline shows: the first one
 * for the contact. A decision never covers another version, which can have other recipients.
 * A version that was replaced before a decision gets no row.
 */
export const fetchDraftDecisions = async (
  contactId: Identifier,
  draftIds: Identifier[],
): Promise<{ draft_id: Identifier; decision: DraftDecision }[]> => {
  const supabase = getSupabaseClient();
  const [versions, states] = await Promise.all([
    readRows<VersionRow>(
      supabase
        .from("crm_outreach_draft_revisions")
        .select(
          `id, draft_id, decisions:crm_outreach_approval_decisions(decision), ${RECIPIENTS}()`,
        )
        .eq("recipients.contact_id", contactId)
        .in("draft_id", draftIds)
        .order("revision_number"),
    ),
    readRows<QueueStateRow>(
      supabase
        .from("crm_outreach_approval_state")
        .select("current_revision_id")
        .in("draft_id", draftIds),
    ),
  ]);
  const currentIds = new Set(
    states.map(({ current_revision_id }) => current_revision_id),
  );
  return uniqBy(versions, "draft_id").flatMap(
    ({ id, draft_id, decisions: [decided] }) => {
      if (decided) return { draft_id, decision: decided.decision };
      return currentIds.has(id) ? { draft_id, decision: "pending" } : [];
    },
  );
};

/** The sidebar outlives route changes, so opening a page does not reload its count. */
export const refreshPendingApprovalCount = (client: QueryClient): void => {
  void client.invalidateQueries({ queryKey: PENDING_APPROVAL_COUNT_QUERY_KEY });
};

export const formatApprovalCount = (count = 0): string | null => {
  if (count === 0) return null;
  return count > MAX_SHOWN_COUNT ? `${MAX_SHOWN_COUNT}+` : String(count);
};

export const getQueueSections = ({ decision }: ApprovalFilters) => ({
  hasPending: !decision || decision === "pending",
  hasDecided: decision !== "pending",
});

const CURRENT_REVISION =
  "revision:crm_outreach_draft_revisions!crm_outreach_drafts_current_revision_fkey!inner";
const RECIPIENTS = "recipients:crm_outreach_draft_recipients!inner";

/** The inner joins keep only matching drafts, so the limit counts matches. */
const selectQueueStates = ({
  prepared_by,
  shared,
  multiple,
}: ApprovalFilters) => {
  const isJoined = prepared_by || shared || multiple;
  const revision = `${CURRENT_REVISION}(${shared ? `${RECIPIENTS}()` : ""})`;
  let query = getSupabaseClient()
    .from("crm_outreach_approval_state")
    .select(
      isJoined ? `current_revision_id, ${revision}` : "current_revision_id",
    );
  if (prepared_by) query = query.eq("revision.actor_sales_id", prepared_by);
  if (shared) query = query.eq("revision.recipients.channel_scope", "shared");
  if (multiple) query = query.gt("revision.recipient_count", 1);
  return query.limit(QUEUE_SECTION_LIMIT);
};

const readPendingStates = (filters: ApprovalFilters) =>
  readRows<QueueStateRow>(
    selectQueueStates(filters)
      .is("decision_id", null)
      .order("current_revision_id", { ascending: false }),
  );

const readDecidedStates = ({ decision, ...filters }: ApprovalFilters) => {
  const decided = selectQueueStates(filters)
    .not("decision_id", "is", null)
    .order("decided_at", { ascending: false });
  return readRows<QueueStateRow>(
    decision ? decided.eq("decision", decision) : decided,
  );
};

export const fetchApprovalQueue = async (
  filters: ApprovalFilters = {},
): Promise<ApprovalQueueData> => {
  const supabase = getSupabaseClient();
  const { hasPending, hasDecided } = getQueueSections(filters);
  const states = await Promise.all([
    hasPending ? readPendingStates(filters) : [],
    hasDecided ? readDecidedStates(filters) : [],
  ]);
  // A draft decided between the two reads is in both.
  const revisionIds = [
    ...new Set(states.flat().map((state) => state.current_revision_id)),
  ];
  if (revisionIds.length === 0) return { pending: [], decided: [] };

  const revisions = await readRows<QueueRevisionRow>(
    supabase
      .from("crm_outreach_draft_revisions")
      .select(
        `${REVISION_COLUMNS}, recipients:crm_outreach_draft_recipients(recipient_address, subject)`,
      )
      .in("id", revisionIds)
      .order("id", { referencedTable: "recipients" })
      .limit(ADDRESS_PREVIEW_COUNT, { referencedTable: "recipients" }),
  );
  const [names, session] = await Promise.all([
    readMemberNames(revisions),
    getCurrentSession(),
  ]);
  const items = revisions.map((revision): ApprovalQueueItem => ({
    ...toVersion(revision, names),
    draftId: revision.draft_id,
    addressPreview: revision.recipients.map(
      ({ recipient_address }) => recipient_address,
    ),
    subject: revision.recipients[0]?.subject ?? null,
    decision: toDecision(revision, names, session?.userId),
  }));
  return {
    pending: sortNewestFirst(
      items.filter(({ decision }) => !decision),
      ({ preparedAt }) => preparedAt,
    ),
    decided: sortNewestFirst(
      items.filter(({ decision }) => decision),
      ({ decision, preparedAt }) => decision?.decidedAt ?? preparedAt,
    ),
  };
};

/** Returns null when the draft does not exist or is outside the member's scope. */
export const fetchApprovalDraft = async (
  draftId: number,
  canRetry = true,
): Promise<ApprovalDraft | null> => {
  const supabase = getSupabaseClient();
  const [draft] = await readRows<{
    channel: ApprovalDraft["channel"];
    current_revision_id: Identifier;
  }>(
    supabase
      .from("crm_outreach_drafts")
      .select("channel, current_revision_id")
      .eq("id", draftId),
  );
  if (!draft) return null;

  const [[access], session, revisions, recipients] = await Promise.all([
    readRows<DecisionAccessRow>(
      supabase.rpc("get_outreach_decision_access", { p_draft_id: draftId }),
    ),
    getCurrentSession(),
    readRows<DetailRevisionRow>(
      supabase
        .from("crm_outreach_draft_revisions")
        .select(`${REVISION_COLUMNS}, content_hash`)
        .eq("draft_id", draftId)
        .order("revision_number", { ascending: false }),
    ),
    readRows<RecipientRow>(
      supabase
        .from("crm_outreach_draft_recipients")
        .select(
          "id, contact_id, channel_scope, recipient_address, subject, body",
        )
        .eq("revision_id", draft.current_revision_id)
        .order("id"),
    ),
  ]);
  // The draft was revised between the two reads.
  const isAccessCurrent = access.revision_id === draft.current_revision_id;
  if (!isAccessCurrent && canRetry) return fetchApprovalDraft(draftId, false);
  const current = revisions.find(({ id }) => id === draft.current_revision_id);
  if (!current) return null;

  const [memberNames, contactNames, restrictions] = await Promise.all([
    readMemberNames(revisions),
    readNames(
      "contacts",
      recipients.map(({ contact_id }) => contact_id),
    ),
    readRows<RestrictionRow>(
      supabase
        .from("crm_outreach_recipient_restrictions")
        .select("recipient_id, reason_code")
        .in(
          "recipient_id",
          recipients.map(({ id }) => id),
        )
        .order("reason_code"),
    ),
  ]);
  const decision = toDecision(current, memberNames, session?.userId);
  return {
    ...toVersion(current, memberNames),
    draftId,
    revisionId: current.id,
    contentHash: current.content_hash,
    canDecide: isAccessCurrent && access.can_decide && !decision,
    isSelfApproval: isAccessCurrent && access.is_self_approval,
    denialReason: access.denial_reason,
    channel: draft.channel,
    decision,
    recipients: recipients.map((recipient) => ({
      id: recipient.id,
      // A merged or deleted contact leaves its id in the draft's history.
      contactName: contactNames.get(recipient.contact_id) || null,
      address: recipient.recipient_address,
      channelScope: recipient.channel_scope,
      subject: recipient.subject,
      body: recipient.body,
      restrictionCodes: [
        ...new Set(
          restrictions
            .filter(({ recipient_id }) => recipient_id === recipient.id)
            .map(({ reason_code }) => reason_code),
        ),
      ],
    })),
    history: revisions
      .map((revision) => toDecision(revision, memberNames, session?.userId))
      .filter((decision) => decision !== null),
  };
};

export const decideOutreachDraft = async ({
  draftId,
  revisionId,
  contentHash,
  decision,
  reason,
}: DecisionRequest): Promise<void> => {
  const { error, status } = await getSupabaseClient().rpc(
    "decide_outreach_draft",
    {
      p_draft_id: draftId,
      p_revision_id: revisionId,
      p_content_hash: contentHash,
      p_decision: decision,
      p_reason: reason,
    },
  );
  if (error) throw new HttpError(error.message, status, error);
};

export const getDecisionErrorKey = (error: unknown): DecisionErrorKey => {
  const hint = error instanceof HttpError ? error.body?.hint : undefined;
  return DECISION_ERROR_KEYS[hint] ?? "unknown";
};

import type { PostgrestError } from "@supabase/supabase-js";
import { HttpError, type Identifier } from "ra-core";

import { getSupabaseClient } from "./supabase";

export type SessionActor = "human" | "agent";

export type ContactRestrictionCode =
  "requested" | "dispute" | "legal" | "source_flag" | "unsubscribe";

export type ChannelRestriction =
  | "contact_restricted"
  | "channel_restricted"
  | "channel_unreachable"
  | "unresolved_shared_address";

export type ChannelKind = "email" | "phone";
export type ChannelScope = "direct" | "shared";

export type OutreachChannel = {
  scope: ChannelScope;
  company_id: Identifier | null;
  kind: ChannelKind;
  value: string;
  restrictions: ChannelRestriction[];
};

export type ContactOutreach = {
  actor: SessionActor;
  restrictionCodes: ContactRestrictionCode[];
  channels: OutreachChannel[];
};

export type DraftRecipient = {
  contact_id: Identifier;
  channel_scope: ChannelScope;
  company_id: Identifier | null;
  recipient_address: string;
  subject: string | null;
  body: string;
  deal_id: Identifier | null;
};

export type DraftRecipientEdit = Pick<DraftRecipient, "contact_id"> &
  Partial<DraftRecipient>;

export type DraftDecision = {
  revision_id: Identifier;
  revision_number: number;
  decision: "approved" | "rejected";
};

export type DraftApproval = {
  state: "pending" | DraftDecision["decision"];
  /** The latest approved revision that a newer revision replaced. */
  invalidatedRevisionNumber: number | null;
};

export type OutreachDraft = {
  id: Identifier;
  channel: "email" | "text";
  current_revision_id: Identifier;
  current_revision_number: number;
  sender_account_id: string | null;
  recipients: DraftRecipient[];
  approval: DraftApproval;
};

export type SavedRevision = {
  draft_id: Identifier;
  revision_id: Identifier;
  revision_number: number;
  content_hash: string;
  recipient_count: number;
};

type EligibilityRow = Omit<OutreachChannel, "restrictions"> & {
  is_eligible: boolean;
  denial: "contact_restricted" | "channel_restricted" | null;
};

type ReplyMatchRow = { email: string; contact_id: Identifier | null };

const DRAFT_ERROR_KEYS: Record<string, string> = {
  crm_draft_invalid: "invalid",
  crm_draft_stale_revision: "stale_revision",
  crm_draft_unchanged: "unchanged",
  crm_draft_not_found: "not_found",
};

const readRows = async <Row>(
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

/** Mirrors crm_private.channel_key: null when the value cannot be used. */
const toChannelKey = (kind: ChannelKind, value: string): string | null => {
  if (kind === "email") {
    const email = value.replace(/^ +| +$/g, "").toLowerCase();
    return /^[^\s@]+@[^\s@]+$/.test(email) ? email : null;
  }
  const digits = value.replace(/\D/g, "").replace(/^1(\d{10})$/, "$1");
  return /^\d{7,20}$/.test(digits) ? digits : null;
};

export const isSameChannel = (
  a: Pick<OutreachChannel, "kind" | "value">,
  b: Pick<OutreachChannel, "kind" | "value">,
): boolean => {
  const key = toChannelKey(a.kind, a.value);
  return (
    key !== null && a.kind === b.kind && key === toChannelKey(b.kind, b.value)
  );
};

/** An address that is not among the usable channels is retired or not on file. */
export const getChannelRestrictions = (
  { channels }: ContactOutreach,
  channel: Pick<OutreachChannel, "kind" | "value">,
): ChannelRestriction[] =>
  channels.find((candidate) => isSameChannel(candidate, channel))
    ?.restrictions ?? ["channel_unreachable"];

/**
 * A suppression follows the address, but a draft can only reach its recipient
 * through the same scope and company.
 */
export const getRecipientRestrictions = (
  outreach: ContactOutreach,
  recipient: Omit<OutreachChannel, "restrictions">,
): ChannelRestriction[] => {
  const isReachable = outreach.channels.some(
    (channel) =>
      channel.scope === recipient.scope &&
      String(channel.company_id) === String(recipient.company_id) &&
      isSameChannel(channel, recipient),
  );
  const restrictions = getChannelRestrictions(outreach, recipient);
  return isReachable
    ? restrictions
    : [...new Set([...restrictions, "channel_unreachable" as const])];
};

export const getSessionActor = async (): Promise<SessionActor> => {
  const { data, error } = await getSupabaseClient().auth.getSession();
  if (error) throw error;
  const { actor_type, crm_role } = data.session?.user.app_metadata ?? {};
  return actor_type === "agent" || crm_role === "agent" ? "agent" : "human";
};

const readReplyOwners = async (
  channels: EligibilityRow[],
): Promise<Map<string, Identifier | null>> => {
  const emails = channels
    .filter(({ kind }) => kind === "email")
    .map(({ kind, value }) => toChannelKey(kind, value));
  if (emails.length === 0) return new Map();
  const matches = await readRows<ReplyMatchRow>(
    getSupabaseClient()
      .from("email_reply_matches")
      .select("email, contact_id")
      .in("email", [...new Set(emails)]),
  );
  return new Map(matches.map(({ email, contact_id }) => [email, contact_id]));
};

const toOutreachChannel = (
  { is_eligible, denial, ...channel }: EligibilityRow,
  contactId: Identifier,
  replyOwners: Map<string, Identifier | null>,
): OutreachChannel => {
  const key = toChannelKey(channel.kind, channel.value);
  const isUnresolved =
    channel.kind === "email" &&
    String(replyOwners.get(key ?? "")) !== String(contactId);
  return {
    ...channel,
    restrictions: [
      ...(is_eligible ? [] : [denial ?? ("channel_restricted" as const)]),
      ...(isUnresolved ? (["unresolved_shared_address"] as const) : []),
    ],
  };
};

export const fetchContactOutreach = async (
  contactId: Identifier,
): Promise<ContactOutreach> => {
  const supabase = getSupabaseClient();
  const [actor, restrictions, eligibility] = await Promise.all([
    getSessionActor(),
    readRows<{ reason_code: ContactRestrictionCode }>(
      supabase
        .from("contact_restrictions")
        .select("reason_code")
        .eq("contact_id", contactId)
        .order("id"),
    ),
    readRows<EligibilityRow>(
      supabase
        .from("contact_outreach_eligibility")
        .select("scope, company_id, kind, value, is_eligible, denial")
        .eq("contact_id", contactId)
        .order("scope")
        .order("company_id")
        .order("kind")
        .order("value"),
    ),
  ]);
  const replyOwners = await readReplyOwners(eligibility);
  return {
    actor,
    restrictionCodes: [
      ...new Set(restrictions.map(({ reason_code }) => reason_code)),
    ],
    channels: eligibility.map((row) =>
      toOutreachChannel(row, contactId, replyOwners),
    ),
  };
};

/** Decisions must be in the order they were made. */
export const getDraftApproval = (
  currentRevisionId: Identifier,
  decisions: DraftDecision[],
): DraftApproval => {
  const isCurrent = ({ revision_id }: DraftDecision) =>
    String(revision_id) === String(currentRevisionId);
  const state = decisions.find(isCurrent)?.decision ?? "pending";
  const lastApproved = decisions
    .filter((entry) => entry.decision === "approved" && !isCurrent(entry))
    .at(-1);
  return {
    state,
    invalidatedRevisionNumber:
      state === "approved" ? null : (lastApproved?.revision_number ?? null),
  };
};

export const fetchOutreachDraft = async (
  draftId: Identifier,
): Promise<OutreachDraft> => {
  const supabase = getSupabaseClient();
  const [draft] = await readRows<
    Omit<OutreachDraft, "sender_account_id" | "recipients" | "approval">
  >(
    supabase
      .from("crm_outreach_drafts")
      .select("id, channel, current_revision_id, current_revision_number")
      .eq("id", draftId),
  );
  if (!draft) {
    throw new HttpError("Outreach draft not found", 404, {
      hint: "crm_draft_not_found",
    });
  }
  const [recipients, decisions, revisions] = await Promise.all([
    readRows<DraftRecipient>(
      supabase
        .from("crm_outreach_draft_recipients")
        .select(
          "contact_id, channel_scope, company_id, recipient_address, subject, body, deal_id",
        )
        .eq("revision_id", draft.current_revision_id)
        .order("contact_id"),
    ),
    readRows<Omit<DraftDecision, "revision_number">>(
      supabase
        .from("crm_outreach_approval_decisions")
        .select("revision_id, decision")
        .eq("draft_id", draftId)
        .order("id"),
    ),
    readRows<{
      id: Identifier;
      revision_number: number;
      sender_account_id: string | null;
    }>(
      supabase
        .from("crm_outreach_draft_revisions")
        .select("id, revision_number, sender_account_id")
        .eq("draft_id", draftId),
    ),
  ]);
  const revisionNumbers = new Map(
    revisions.map(({ id, revision_number }) => [id, revision_number]),
  );
  return {
    ...draft,
    sender_account_id:
      revisions.find(({ id }) => id === draft.current_revision_id)
        ?.sender_account_id ?? null,
    recipients,
    approval: getDraftApproval(
      draft.current_revision_id,
      decisions.map((decision) => ({
        ...decision,
        revision_number: revisionNumbers.get(decision.revision_id)!,
      })),
    ),
  };
};

export const fetchContactDrafts = async (
  contactId: Identifier,
): Promise<OutreachDraft[]> => {
  const supabase = getSupabaseClient();
  const revisions = await readRows<{ revision_id: Identifier }>(
    supabase
      .from("crm_outreach_draft_recipients")
      .select("revision_id")
      .eq("contact_id", contactId),
  );
  if (revisions.length === 0) return [];
  const drafts = await readRows<{ id: Identifier }>(
    supabase
      .from("crm_outreach_drafts")
      .select("id")
      .in(
        "current_revision_id",
        revisions.map(({ revision_id }) => revision_id),
      )
      .order("id", { ascending: false }),
  );
  return Promise.all(drafts.map(({ id }) => fetchOutreachDraft(id)));
};

const toOptionalNumericId = (id: Identifier | null) =>
  id == null ? null : Number(id);

const toRecipientPayload = (recipient: DraftRecipient) => ({
  contact_id: Number(recipient.contact_id),
  channel_scope: recipient.channel_scope,
  company_id: toOptionalNumericId(recipient.company_id),
  recipient_address: recipient.recipient_address,
  subject: recipient.subject,
  body: recipient.body,
  deal_id: toOptionalNumericId(recipient.deal_id),
});

export const createOutreachDraft = async (
  channel: OutreachDraft["channel"],
  recipients: DraftRecipient[],
  senderAccountId: string | null = null,
): Promise<SavedRevision> => {
  const [revision] = await readRows<SavedRevision>(
    getSupabaseClient().rpc("create_outreach_draft", {
      p_draft: {
        channel,
        recipients: recipients.map(toRecipientPayload),
        ...(senderAccountId && { sender_account_id: senderAccountId }),
      },
    }),
  );
  return revision;
};

/**
 * Saves a new revision on top of the one that was read. A revision replaces the
 * whole batch, so recipients without an edit are sent again as they are. Without
 * a sender inbox, the server keeps the one of the current revision.
 */
export const reviseOutreachDraft = async (
  draft: Pick<OutreachDraft, "id" | "current_revision_id" | "recipients">,
  edits: DraftRecipientEdit[],
  senderAccountId: string | null = null,
): Promise<SavedRevision> => {
  const editsById = new Map(
    edits.map((edit) => [String(edit.contact_id), edit]),
  );
  const recipientIds = new Set(
    draft.recipients.map(({ contact_id }) => String(contact_id)),
  );
  if ([...editsById.keys()].some((id) => !recipientIds.has(id))) {
    throw new Error("An edit names a contact who is not on this draft");
  }
  const recipients = draft.recipients.map((recipient) => ({
    ...recipient,
    ...editsById.get(String(recipient.contact_id)),
  }));
  const [revision] = await readRows<SavedRevision>(
    getSupabaseClient().rpc("revise_outreach_draft", {
      p_draft_id: draft.id,
      p_expected_revision_id: draft.current_revision_id,
      p_recipients: recipients.map(toRecipientPayload),
      ...(senderAccountId && { p_sender_account_id: senderAccountId }),
    }),
  );
  return revision;
};

export const getDraftErrorKey = (error: unknown): string => {
  const hint = error instanceof HttpError ? error.body?.hint : undefined;
  return `resources.contacts.outreach.draft_errors.${DRAFT_ERROR_KEYS[hint] ?? "unknown"}`;
};

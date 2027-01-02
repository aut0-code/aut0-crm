import type { PostgrestError } from "@supabase/supabase-js";
import { subDays } from "date-fns";
import { HttpError, type Identifier } from "ra-core";

import type { Company } from "../../types";
import { readNames, readRows } from "./approval-queue";
import { getSupabaseClient } from "./supabase";

export type ReplyReviewErrorKey =
  "forbidden" | "invalid" | "not_found" | "conflict" | "unknown";

export type ReplySubject = {
  kind: "company" | "contact";
  id: Identifier;
  name: string | null;
};

export type ReplyChannel = "email" | "meeting";

export type Reply = {
  id: Identifier;
  channel: ReplyChannel;
  occurredAt: string;
  emailSubject: string | null;
  summary: string;
  sourceUrl: string | null;
};

export type MatchedReply = Reply & {
  subject: ReplySubject;
  hasEvent: boolean;
};

export type ReplyInterest = "expressed" | "meeting_accepted";

export type InboundReply = Reply & {
  subject: ReplySubject;
  interest: ReplyInterest | null;
  source: string;
  sourceEventId: string;
  direction: string;
  companyId: Identifier | null;
  dealId: Identifier | null;
};

export type ReplyReviewData = {
  held: Reply[];
  matched: MatchedReply[];
  replies: InboundReply[];
};

export type MatchRequest = {
  itemId: Identifier;
  subject: Pick<ReplySubject, "kind" | "id">;
  reason: string;
};

type ReplyRow = {
  id: Identifier;
  channel: ReplyChannel;
  occurred_at: string;
  subject: string | null;
  summary: string;
  source_url: string | null;
};

type MatchedRow = ReplyRow & {
  event_id: Identifier | null;
  resolved_contact_id: Identifier | null;
  resolved_company_id: Identifier | null;
};

type EventRow = ReplyRow & {
  contact_id: Identifier;
  interest: InboundReply["interest"];
  source: string;
  source_event_id: string;
  direction: string;
  company_id: Identifier | null;
  deal_id: Identifier | null;
};

export const REPLY_REVIEW_QUERY_KEY = ["reply-review"] as const;
export const REPLY_REVIEW_COUNT_QUERY_KEY = [
  ...REPLY_REVIEW_QUERY_KEY,
  "count",
] as const;
export const REPLY_SECTION_LIMIT = 50;
const SHOWN_DAYS = 30;

const ERROR_KEYS: Record<string, ReplyReviewErrorKey> = {
  crm_match_forbidden: "forbidden",
  crm_match_invalid: "invalid",
  crm_activity_invalid: "invalid",
  crm_match_not_found: "not_found",
  crm_match_conflict: "conflict",
  crm_activity_conflict: "conflict",
};

const REPLY_COLUMNS = "id, channel, occurred_at, subject, summary, source_url";
const EVENT_COLUMNS = `${REPLY_COLUMNS}, source, source_event_id, direction, contact_id, company_id, deal_id, interest`;

const getOldestShown = () => subDays(new Date(), SHOWN_DAYS).toISOString();

const readCompanyNames = async (ids: Identifier[]) => {
  if (ids.length === 0) return new Map<Identifier, string>();
  const companies = await readRows<Pick<Company, "id" | "name">>(
    getSupabaseClient().from("companies").select("id, name").in("id", ids),
  );
  return new Map(companies.map(({ id, name }) => [id, name]));
};

const toReply = ({
  id,
  channel,
  occurred_at,
  subject,
  summary,
  source_url,
}: ReplyRow): Reply => ({
  id,
  channel,
  occurredAt: occurred_at,
  emailSubject: subject,
  summary,
  sourceUrl: source_url,
});

const selectHeld = (
  columns: string,
  options?: { count: "exact"; head: true },
) =>
  getSupabaseClient()
    .from("crm_match_queue")
    .select(columns, options)
    .or("direction.eq.inbound,channel.eq.meeting");

const selectReplies = (
  columns: string,
  options?: { count: "exact"; head: true },
) =>
  getSupabaseClient()
    .from("crm_activity_events")
    .select(columns, options)
    .eq("channel", "email")
    .eq("direction", "inbound")
    .not("contact_id", "is", null)
    .gte("occurred_at", getOldestShown());

export const fetchReplyReview = async (): Promise<ReplyReviewData> => {
  const [held, matched, events] = await Promise.all([
    readRows<ReplyRow>(
      selectHeld(REPLY_COLUMNS)
        .is("resolved_at", null)
        .order("occurred_at", { ascending: false })
        .limit(REPLY_SECTION_LIMIT),
    ),
    readRows<MatchedRow>(
      selectHeld(
        `${REPLY_COLUMNS}, event_id, resolved_contact_id, resolved_company_id`,
      )
        .gte("resolved_at", getOldestShown())
        .order("resolved_at", { ascending: false })
        .limit(REPLY_SECTION_LIMIT),
    ),
    readRows<EventRow>(
      selectReplies(EVENT_COLUMNS)
        .order("occurred_at", { ascending: false })
        .limit(REPLY_SECTION_LIMIT),
    ),
  ]);
  const [companyNames, contactNames] = await Promise.all([
    readCompanyNames(
      matched.flatMap(({ resolved_company_id }) => resolved_company_id ?? []),
    ),
    readNames("contacts", [
      ...matched.map(({ resolved_contact_id }) => resolved_contact_id),
      ...events.map(({ contact_id }) => contact_id),
    ]),
  ]);
  const toContact = (id: Identifier): ReplySubject => ({
    kind: "contact",
    id,
    name: contactNames.get(id) ?? null,
  });
  const toCompany = (id: Identifier): ReplySubject => ({
    kind: "company",
    id,
    name: companyNames.get(id) ?? null,
  });
  return {
    held: held.map(toReply),
    matched: matched.map((row) => ({
      ...toReply(row),
      subject:
        row.resolved_contact_id === null
          ? toCompany(row.resolved_company_id!)
          : toContact(row.resolved_contact_id),
      hasEvent: row.event_id !== null,
    })),
    replies: events.map((row) => ({
      ...toReply(row),
      subject: toContact(row.contact_id),
      interest: row.interest,
      source: row.source,
      sourceEventId: row.source_event_id,
      direction: row.direction,
      companyId: row.company_id,
      dealId: row.deal_id,
    })),
  };
};

const readCount = async (
  query: PromiseLike<{
    count: number | null;
    error: PostgrestError | null;
    status: number;
  }>,
): Promise<number> => {
  const { count, error, status } = await query;
  if (error) throw new HttpError(error.message, status, error);
  return count ?? 0;
};

export const fetchReplyReviewCount = async (): Promise<number> => {
  const onlyCount = { count: "exact", head: true } as const;
  const [held, unmarked] = await Promise.all([
    readCount(selectHeld("id", onlyCount).is("resolved_at", null)),
    readCount(selectReplies("id", onlyCount).is("interest", null)),
  ]);
  return held + unmarked;
};

export const resolveHeldReply = async ({
  itemId,
  subject,
  reason,
}: MatchRequest): Promise<void> => {
  const { error, status } = await getSupabaseClient().rpc("resolve_crm_match", {
    p_item_id: itemId,
    p_contact_id: subject.kind === "contact" ? subject.id : null,
    p_company_id: subject.kind === "company" ? subject.id : null,
    p_reason: reason.trim(),
  });
  if (error) throw new HttpError(error.message, status, error);
};

export const markReplyInterest = async (
  reply: InboundReply,
  interest: ReplyInterest,
): Promise<void> => {
  const { error, status } = await getSupabaseClient().rpc("log_crm_interest", {
    p_event: {
      source: reply.source,
      source_event_id: reply.sourceEventId,
      channel: reply.channel,
      direction: reply.direction,
      occurred_at: reply.occurredAt,
      summary: reply.summary,
      source_url: reply.sourceUrl,
      contact_id: reply.subject.id,
      company_id: reply.companyId,
      interest,
    },
  });
  if (error) throw new HttpError(error.message, status, error);
};

export const getReplyReviewErrorKey = (error: unknown): ReplyReviewErrorKey => {
  const hint = error instanceof HttpError ? error.body?.hint : undefined;
  return ERROR_KEYS[hint] ?? "unknown";
};

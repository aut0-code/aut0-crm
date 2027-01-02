import { HttpError, type Identifier } from "ra-core";

import { readNames, readRows } from "./approval-queue";
import { getSupabaseClient } from "./supabase";

export type CampaignStatus =
  | "draft"
  | "needs_approval"
  | "approved"
  | "running"
  | "paused"
  | "finished"
  | "rejected";

type CampaignCore = {
  id: Identifier;
  name: string;
  goal: string | null;
  status: CampaignStatus;
  ownerSalesId: Identifier;
  preparedBy: string | null;
  updatedAt: string;
};

export type CampaignSummary = CampaignCore & {
  peopleCount: number;
  messageCount: number;
  /** Null until the server reports delivery results. */
  sentCount: number | null;
  repliesCount: number | null;
  meetingsCount: number | null;
};

export type CampaignStep = {
  id: Identifier;
  stepOrder: number;
  dayOffset: number;
  purpose: string;
};

export type CampaignPerson = {
  id: Identifier;
  contactId: Identifier;
  chosenAddress: string;
  assignedAccountId: string | null;
  state: "included" | "removed" | "stopped";
  stopReason: string | null;
};

export type CampaignMessage = {
  id: Identifier;
  personId: Identifier;
  stepId: Identifier;
  subject: string;
  body: string;
};

export type CampaignDetail = CampaignCore & {
  audienceFilter: Record<string, unknown>;
  startDate: string | null;
  dailyNewPeople: number | null;
  sendingStartHour: number | null;
  sendingEndHour: number | null;
  timeZone: string | null;
  sendingAccountIds: string[];
  postalAddress: string | null;
  unsubscribeLine: string | null;
  contentHash: string | null;
  approvedContentHash: string | null;
  approvalRound: number;
  version: string;
  createdAt: string;
  steps: CampaignStep[];
  people: CampaignPerson[];
  messages: CampaignMessage[];
};

type PreparerRow = { actor_id: string; sales_id: Identifier | null };

type CampaignRow = {
  id: Identifier;
  name: string;
  goal: string | null;
  status: CampaignStatus;
  owner_sales_id: Identifier;
  updated_at: string;
  preparers: PreparerRow[];
};

type CountRow = { count: number };

type CountedCampaignRow = CampaignRow & {
  people: CountRow[];
  steps: { messages: CountRow[] }[];
};

type DetailRow = CampaignRow & {
  audience_filter: Record<string, unknown>;
  start_date: string | null;
  daily_new_people: number | null;
  sending_start_hour: number | null;
  sending_end_hour: number | null;
  time_zone: string | null;
  sending_account_ids: string[];
  postal_address: string | null;
  unsubscribe_line: string | null;
  content_hash: string | null;
  approved_content_hash: string | null;
  approval_round: number;
  created_at: string;
};

type Counts = Pick<CampaignSummary, "peopleCount" | "messageCount">;

export const CAMPAIGN_LIST_LIMIT = 25;
const SERVER_MAX_ROWS = 1000;

const PREPARERS = "preparers:crm_campaign_preparers(actor_id, sales_id)";
const SUMMARY_COLUMNS = `id, name, goal, status, owner_sales_id, updated_at, ${PREPARERS}`;
// Messages reference a campaign only through its steps and people, so PostgREST
// cannot embed their count in the campaign itself.
const COUNTED_COLUMNS = `${SUMMARY_COLUMNS}, people:crm_campaign_people(count), steps:crm_campaign_steps(messages:crm_campaign_messages(count))`;
const DETAIL_COLUMNS = `${SUMMARY_COLUMNS}, audience_filter, start_date, daily_new_people, sending_start_hour, sending_end_hour, time_zone, sending_account_ids, postal_address, unsubscribe_line, content_hash, approved_content_hash, approval_round, created_at`;

type SummaryFilters = { limit?: number; statuses?: readonly CampaignStatus[] };

const selectSummaries = (
  columns: string,
  { limit = CAMPAIGN_LIST_LIMIT, statuses }: SummaryFilters,
) => {
  const query = getSupabaseClient()
    .from("crm_campaigns")
    .select(columns)
    .order("updated_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit)
    .order("id", { referencedTable: "preparers" })
    .limit(1, { referencedTable: "preparers" })
    // The client otherwise waits seven seconds before it reports a lost connection.
    .retry(false);
  return statuses ? query.in("status", statuses) : query;
};

const readCount = async (
  table: "crm_campaign_people" | "crm_campaign_messages",
  filters: Record<string, Identifier>,
): Promise<number> => {
  const { count, error, status } = await getSupabaseClient()
    .from(table)
    .select("id", { count: "exact", head: true })
    .match(filters)
    .retry(false);
  if (error) throw new HttpError(error.message, status, error);
  return count ?? 0;
};

const readCounts = async (campaignId: Identifier): Promise<Counts> => {
  const [peopleCount, messageCount] = await Promise.all([
    readCount("crm_campaign_people", {
      campaign_id: campaignId,
      state: "included",
    }),
    readCount("crm_campaign_messages", { campaign_id: campaignId }),
  ]);
  return { peopleCount, messageCount };
};

const sumCounts = (rows: CountRow[]) =>
  rows.reduce((total, { count }) => total + count, 0);

const readCountedCampaigns = async (
  filters: SummaryFilters,
): Promise<(CampaignRow & Counts)[]> => {
  try {
    const rows = await readRows<CountedCampaignRow>(
      selectSummaries(COUNTED_COLUMNS, filters).eq("people.state", "included"),
    );
    return rows.map(({ people, steps, ...row }) => ({
      ...row,
      peopleCount: sumCounts(people),
      messageCount: sumCounts(steps.flatMap(({ messages }) => messages)),
    }));
  } catch (error) {
    const isEmbedRefused = error instanceof HttpError && error.status === 400;
    if (!isEmbedRefused) throw error;
    const rows = await readRows<CampaignRow>(
      selectSummaries(SUMMARY_COLUMNS, filters),
    );
    return Promise.all(
      rows.map(async (row) => ({ ...row, ...(await readCounts(row.id)) })),
    );
  }
};

const readPreparers = async (campaigns: CampaignRow[]) => {
  const names = await readNames(
    "sales",
    campaigns.flatMap(({ preparers }) =>
      preparers.map(({ sales_id }) => sales_id),
    ),
  );
  return ({ preparers: [preparer] }: CampaignRow): string | null => {
    if (!preparer) return null;
    const { actor_id, sales_id } = preparer;
    return (sales_id !== null && names.get(sales_id)) || actor_id;
  };
};

const toCore = (row: CampaignRow, preparedBy: string | null): CampaignCore => ({
  id: row.id,
  name: row.name,
  goal: row.goal,
  status: row.status,
  ownerSalesId: row.owner_sales_id,
  preparedBy,
  updatedAt: row.updated_at,
});

export const fetchCampaignSummaries = async (
  filters: SummaryFilters = {},
): Promise<CampaignSummary[]> => {
  const rows = await readCountedCampaigns(filters);
  const getPreparer = await readPreparers(rows);
  return rows.map((row) => ({
    ...toCore(row, getPreparer(row)),
    peopleCount: row.peopleCount,
    messageCount: row.messageCount,
    sentCount: null,
    repliesCount: null,
    meetingsCount: null,
  }));
};

const readVersion = async (campaignId: Identifier): Promise<string | null> => {
  const { data, error, status } = await getSupabaseClient().rpc(
    "campaign_version",
    { p_campaign_id: campaignId },
  );
  if (error?.hint === "crm_campaign_not_found") return null;
  if (error) throw new HttpError(error.message, status, error);
  return data as string;
};

const readCampaignRows = async <Row>(
  table: "crm_campaign_steps" | "crm_campaign_people" | "crm_campaign_messages",
  campaignId: Identifier,
  columns: string,
  order = "id",
): Promise<Row[]> => {
  const readFrom = async (offset: number): Promise<Row[]> => {
    const rows = await readRows<Row>(
      getSupabaseClient()
        .from(table)
        .select(columns)
        .eq("campaign_id", campaignId)
        .order(order)
        .range(offset, offset + SERVER_MAX_ROWS - 1),
    );
    return rows.length < SERVER_MAX_ROWS
      ? rows
      : [...rows, ...(await readFrom(offset + SERVER_MAX_ROWS))];
  };
  return readFrom(0);
};

/**
 * Reads the version before the content. A change in between then makes the
 * version stale, so a later save is refused instead of overwriting that change.
 */
export const fetchCampaign = async (
  campaignId: Identifier,
): Promise<CampaignDetail | null> => {
  const version = await readVersion(campaignId);
  if (version === null) return null;
  const [[row], steps, people, messages] = await Promise.all([
    readRows<DetailRow>(
      getSupabaseClient()
        .from("crm_campaigns")
        .select(DETAIL_COLUMNS)
        .eq("id", campaignId)
        .order("id", { referencedTable: "preparers" })
        .limit(1, { referencedTable: "preparers" }),
    ),
    readCampaignRows<CampaignStep>(
      "crm_campaign_steps",
      campaignId,
      "id, stepOrder:step_order, dayOffset:day_offset, purpose",
      "step_order",
    ),
    readCampaignRows<CampaignPerson>(
      "crm_campaign_people",
      campaignId,
      "id, contactId:contact_id, chosenAddress:chosen_address, assignedAccountId:assigned_account_id, state, stopReason:stop_reason",
    ),
    readCampaignRows<CampaignMessage>(
      "crm_campaign_messages",
      campaignId,
      "id, personId:person_id, stepId:step_id, subject, body",
    ),
  ]);
  if (!row) return null;
  const getPreparer = await readPreparers([row]);
  return {
    ...toCore(row, getPreparer(row)),
    audienceFilter: row.audience_filter,
    startDate: row.start_date,
    dailyNewPeople: row.daily_new_people,
    sendingStartHour: row.sending_start_hour,
    sendingEndHour: row.sending_end_hour,
    timeZone: row.time_zone,
    sendingAccountIds: row.sending_account_ids,
    postalAddress: row.postal_address,
    unsubscribeLine: row.unsubscribe_line,
    contentHash: row.content_hash,
    approvedContentHash: row.approved_content_hash,
    approvalRound: row.approval_round,
    version,
    createdAt: row.created_at,
    steps,
    people,
    messages,
  };
};

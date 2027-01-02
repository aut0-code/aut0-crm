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

export const CAMPAIGN_MAX_PEOPLE = 1000;

export const CAMPAIGN_EXCLUSION_REASONS = [
  "do_not_contact",
  "no_direct_address",
  "shared_address",
  "contacted_recently",
  "in_running_campaign",
  "closed_deal",
  "duplicate_address",
] as const;

export type CampaignExclusionReason =
  (typeof CAMPAIGN_EXCLUSION_REASONS)[number];

export type CampaignExcludedCounts = Record<CampaignExclusionReason, number>;

export type CampaignAudiencePreview = {
  included: { contactId: Identifier; chosenAddress: string }[];
  excluded: { contactId: Identifier; reason: CampaignExclusionReason }[];
  excludedCounts: CampaignExcludedCounts;
};

export type BuiltCampaignPeople = {
  included: {
    personId: Identifier;
    contactId: Identifier;
    chosenAddress: string;
    assignedAccountId: string | null;
  }[];
  excludedCounts: CampaignExcludedCounts;
};

type CampaignChanges = {
  name?: string;
  audienceFilter?: Record<string, unknown>;
  /** Replaces the campaign's people, which also deletes the messages written for them. */
  contactIds?: Identifier[];
};

export type SaveCampaignInput = CampaignChanges &
  (
    | { id: Identifier; version: string; requestKey?: undefined }
    | { id?: undefined; version?: undefined; requestKey: string }
  );

export type SavedCampaignResult = {
  campaignId: Identifier;
  /** An earlier try with this request key already saved other content, which is kept. */
  isConflict: boolean;
};

export type CampaignAudienceState = {
  contacts: Record<string, unknown>;
  selectedContactIds: number[] | null;
  /** Envelope keys that this version of the app does not know. */
  extra: Record<string, unknown>;
};

const AUDIENCE_FILTER_VERSION = 1;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const readContactIds = (values: unknown[]): number[] => [
  ...new Set(
    values.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0),
  ),
];

/** Agents and seeds save a bare contact filter, without the envelope. */
export const readAudienceFilter = (raw: unknown): CampaignAudienceState => {
  const filter = isRecord(raw) ? raw : {};
  if (filter.v !== AUDIENCE_FILTER_VERSION) {
    return { contacts: filter, selectedContactIds: null, extra: {} };
  }
  const { v: _version, contacts, selectedContactIds, ...extra } = filter;
  return {
    contacts: isRecord(contacts) ? contacts : {},
    selectedContactIds: Array.isArray(selectedContactIds)
      ? readContactIds(selectedContactIds)
      : null,
    extra,
  };
};

export const writeAudienceFilter = ({
  contacts,
  selectedContactIds,
  extra,
}: CampaignAudienceState): Record<string, unknown> => ({
  ...extra,
  v: AUDIENCE_FILTER_VERSION,
  contacts,
  ...(selectedContactIds && { selectedContactIds }),
});

const callCampaignFunction = async <Result>(
  name: string,
  args: Record<string, unknown>,
): Promise<Result> => {
  const { data, error, status } = await getSupabaseClient().rpc(name, args);
  if (error) throw new HttpError(error.message, status, error);
  return data as Result;
};

export const previewCampaignPeople = async (
  contactIds: Identifier[],
  campaignId?: Identifier,
): Promise<CampaignAudiencePreview> => {
  const preview = await callCampaignFunction<{
    included: { contact_id: Identifier; chosen_address: string }[];
    excluded: { contact_id: Identifier; reason: CampaignExclusionReason }[];
    excluded_counts: CampaignExcludedCounts;
  }>("preview_campaign_people", {
    p_contact_ids: contactIds,
    p_campaign_id: campaignId,
  });
  return {
    included: preview.included.map(({ contact_id, chosen_address }) => ({
      contactId: contact_id,
      chosenAddress: chosen_address,
    })),
    excluded: preview.excluded.map(({ contact_id, reason }) => ({
      contactId: contact_id,
      reason,
    })),
    excludedCounts: preview.excluded_counts,
  };
};

/** Saves everything or nothing. A change needs the version it is based on. */
export const saveCampaign = async ({
  id,
  name,
  audienceFilter,
  contactIds,
  version,
  requestKey,
}: SaveCampaignInput): Promise<SavedCampaignResult> => {
  const saved = await callCampaignFunction<{
    campaign_id: Identifier;
    is_conflict: boolean;
  }>("save_campaign_draft", {
    p_campaign: { id, name, audience_filter: audienceFilter },
    p_contact_ids: contactIds,
    p_expected_version: version,
    p_request_key: requestKey,
  });
  return { campaignId: saved.campaign_id, isConflict: saved.is_conflict };
};

/** Replaces the campaign's people, which also deletes the messages written for them. */
export const buildCampaignPeople = async (
  campaignId: Identifier,
  contactIds: Identifier[],
): Promise<BuiltCampaignPeople> => {
  const built = await callCampaignFunction<{
    included: {
      person_id: Identifier;
      contact_id: Identifier;
      chosen_address: string;
      assigned_account_id: string | null;
    }[];
    excluded: CampaignExcludedCounts;
  }>("build_campaign_people", {
    p_campaign_id: campaignId,
    p_contact_ids: contactIds,
  });
  return {
    included: built.included.map((person) => ({
      personId: person.person_id,
      contactId: person.contact_id,
      chosenAddress: person.chosen_address,
      assignedAccountId: person.assigned_account_id,
    })),
    excludedCounts: built.excluded,
  };
};

const CAMPAIGN_ERROR_KEYS: Record<string, string> = {
  crm_campaign_not_found: "not_found",
  crm_campaign_version_stale: "stale",
  crm_campaign_limit_exceeded: "limit",
  crm_campaign_status_invalid: "status",
  crm_campaign_account_invalid: "account",
  crm_campaign_agent_forbidden: "agent",
  crm_campaign_owner_required: "owner",
  crm_campaign_invalid: "invalid",
};

export const getCampaignErrorKey = (error: unknown): string => {
  const hint = error instanceof HttpError ? error.body?.hint : undefined;
  return `crm.campaigns.errors.${CAMPAIGN_ERROR_KEYS[hint] ?? "save"}`;
};

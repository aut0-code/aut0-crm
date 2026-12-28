import type { PostgrestError } from "@supabase/supabase-js";
import {
  HttpError,
  type GetListParams,
  type GetListResult,
  type GetOneParams,
  type GetOneResult,
  type Identifier,
  type RaRecord,
} from "ra-core";

import type { Contact, ProspectOutreachChannel } from "../../types";
import { getSupabaseClient } from "./supabase";

type ProspectFilter = {
  prospect_cohort?: "priority";
  prospect_contactable?: boolean;
};

type ContactRow = { contact_id: Identifier };

type EligibilityRow = ContactRow &
  ProspectOutreachChannel & {
    scope: "direct" | "shared";
    is_eligible: boolean;
  };

export type DirectChannel = ContactRow & ProspectOutreachChannel;

type ProspectRead = {
  view: string;
  columns: string;
  /** Columns that identify a row, so that pages never overlap or skip one. */
  orderBy: string[];
  match?: Record<string, boolean | string>;
  contactIds?: Identifier[];
};

// Matches max_rows in supabase/config.toml: the API cuts longer responses.
const PAGE_SIZE = 1000;
// Keeps the id list of a request short enough for a URL.
const ID_CHUNK_SIZE = 200;

const readPage = async <Row>(
  { view, columns, orderBy, match = {}, contactIds }: ProspectRead,
  offset: number,
): Promise<Row[]> => {
  const query = getSupabaseClient().from(view).select(columns).match(match);
  const scoped = contactIds ? query.in("contact_id", contactIds) : query;
  const {
    data,
    error,
    status,
  }: { data: unknown; error: PostgrestError | null; status: number } =
    await orderBy
      .reduce((ordered, column) => ordered.order(column), scoped)
      .range(offset, offset + PAGE_SIZE - 1);
  if (error) {
    console.error(`${view}.error`, error);
    throw new HttpError("Failed to load prospects", status, error);
  }
  return data as Row[];
};

const readRows = async <Row>(
  read: ProspectRead,
  offset = 0,
): Promise<Row[]> => {
  const page = await readPage<Row>(read, offset);
  if (page.length < PAGE_SIZE) return page;
  return [...page, ...(await readRows<Row>(read, offset + PAGE_SIZE))];
};

const readRowsOf = async <Row>(
  contactIds: Identifier[],
  read: ProspectRead,
): Promise<Row[]> => {
  const chunks = Array.from(
    { length: Math.ceil(contactIds.length / ID_CHUNK_SIZE) },
    (_, index) =>
      contactIds.slice(index * ID_CHUNK_SIZE, (index + 1) * ID_CHUNK_SIZE),
  );
  // In turn, not in parallel: the views are slow enough that parallel chunks
  // push each other past the 8s statement timeout.
  let rows: Row[] = [];
  for (const ids of chunks) {
    rows = [...rows, ...(await readRows<Row>({ ...read, contactIds: ids }))];
  }
  return rows;
};

const ELIGIBILITY: ProspectRead = {
  view: "contact_outreach_eligibility",
  columns: "contact_id, scope, kind, value, is_eligible",
  orderBy: ["contact_id", "scope", "company_id", "kind", "value"],
};

const COHORT: ProspectRead = {
  view: "contact_research",
  columns: "contact_id",
  orderBy: ["contact_id", "source", "source_id"],
  match: { in_working_cohort: true },
};

const COHORT_SNAPSHOTS: ProspectRead = {
  view: "contact_research_snapshots",
  columns: "contact_sources(contact_id)",
  orderBy: ["id"],
  match: { in_working_cohort: true },
};

const COHORT_EDITS: ProspectRead = {
  view: "contact_research_edits",
  columns: "contact_id",
  orderBy: ["contact_id"],
  match: { in_working_cohort: true },
};

const ALL_CONTACTS: ProspectRead = {
  view: "contact_reachability",
  columns: "contact_id",
  orderBy: ["contact_id"],
};

const RESTRICTIONS: ProspectRead = {
  view: "contact_restrictions",
  columns: "contact_id",
  orderBy: ["contact_id", "id"],
};

const DIRECT_CHANNELS: ProspectRead = {
  view: "contact_reachable_channels",
  columns: "contact_id, kind, value",
  orderBy: ["contact_id", "kind", "value"],
  match: { scope: "direct" },
};

const toContactIds = (rows: ContactRow[]) => [
  ...new Set(rows.map(({ contact_id }) => contact_id)),
];

const toIdList = (ids: Identifier[]) => `(${ids.join(",")})`;

// contact_research decides who is in the cohort, but reading all of it takes seconds
// with 1,000 prospects. Only contacts flagged at least once can be members, so ask for those.
const readCohortIds = async (): Promise<Identifier[]> => {
  const [snapshots, edits] = await Promise.all([
    readRows<{ contact_sources: ContactRow }>(COHORT_SNAPSHOTS),
    readRows<ContactRow>(COHORT_EDITS),
  ]);
  const flaggedIds = toContactIds([
    ...snapshots.map(({ contact_sources }) => contact_sources),
    ...edits,
  ]);
  return toContactIds(await readRowsOf<ContactRow>(flaggedIds, COHORT));
};

const readEligibleIds = async (
  contactIds: Identifier[],
): Promise<Set<Identifier>> => {
  const readScope = async (ids: Identifier[], scope: EligibilityRow["scope"]) =>
    toContactIds(
      (
        await readRowsOf<EligibilityRow>(ids, {
          ...ELIGIBILITY,
          match: { scope },
        })
      ).filter(({ is_eligible }) => is_eligible),
    );
  const direct = new Set(await readScope(contactIds, "direct"));
  const undecided = contactIds.filter((id) => !direct.has(id));
  return new Set([...direct, ...(await readScope(undecided, "shared"))]);
};

/** Returns null when no contact can match. */
const getIdFilter = async ({
  prospect_cohort: cohort,
  prospect_contactable: isContactable,
}: ProspectFilter): Promise<Record<string, string> | null> => {
  const isPriority = cohort === "priority";
  if (!isPriority && isContactable === undefined) return {};

  const contactIds = isPriority
    ? await readCohortIds()
    : toContactIds(await readRows<ContactRow>(ALL_CONTACTS));
  const eligibleIds =
    isContactable === undefined ? null : await readEligibleIds(contactIds);
  const isIncluded = (id: Identifier) =>
    !eligibleIds || eligibleIds.has(id) === isContactable;
  const included = contactIds.filter(isIncluded);
  if (included.length === 0) return null;

  const excluded = contactIds.filter((id) => !isIncluded(id));
  if (isPriority || included.length <= excluded.length) {
    return { "id@in": toIdList(included) };
  }
  return excluded.length ? { "id@not.in": toIdList(excluded) } : {};
};

const getProspect = (
  isRestricted: boolean,
  channels: EligibilityRow[],
): NonNullable<Contact["prospect"]> => {
  const eligible = channels.filter(({ is_eligible }) => is_eligible);
  const channel =
    eligible.find(({ scope }) => scope === "direct") ?? eligible[0];
  if (isRestricted || (channels.length > 0 && !channel)) {
    return { channel_status: "blocked", outreach_channel: null };
  }
  if (!channel) return { channel_status: "none", outreach_channel: null };
  const { scope, kind, value } = channel;
  return { channel_status: scope, outreach_channel: { kind, value } };
};

const withProspect = async (contacts: RaRecord[]) => {
  const ids = contacts.map(({ id }) => id);
  const [restrictions, eligibility] = await Promise.all([
    readRowsOf<ContactRow>(ids, RESTRICTIONS),
    readRowsOf<EligibilityRow>(ids, ELIGIBILITY),
  ]);
  const restrictedIds = new Set(toContactIds(restrictions));
  return contacts.map((contact) => ({
    ...contact,
    prospect: getProspect(
      restrictedIds.has(contact.id),
      eligibility.filter(({ contact_id }) => contact_id === contact.id),
    ),
  }));
};

/** Reads the emails and numbers in use that are the contacts' own, not their practice's. */
export const fetchDirectChannels = (
  contactIds: Identifier[],
): Promise<DirectChannel[]> =>
  readRowsOf<DirectChannel>(contactIds, DIRECT_CHANNELS);

/** Lists contacts with the prospect filters, plus each row's outreach status when `meta.prospect` is set. */
export const getProspectList = async (
  getContacts: (params: GetListParams) => Promise<GetListResult>,
  params: GetListParams,
): Promise<GetListResult> => {
  const { prospect_cohort, prospect_contactable, ...filter } =
    params.filter ?? {};
  const { prospect: hasProspect, ...meta } = params.meta ?? {};
  const idFilter = await getIdFilter({ prospect_cohort, prospect_contactable });
  if (!idFilter) return { data: [], total: 0 };

  const result = await getContacts({
    ...params,
    filter: { ...filter, ...idFilter },
    meta,
  });
  return hasProspect
    ? { ...result, data: await withProspect(result.data) }
    : result;
};

/** Reads a contact, plus its outreach status when `meta.prospect` is set. */
export const getProspectOne = async (
  getContact: (params: GetOneParams) => Promise<GetOneResult>,
  params: GetOneParams,
): Promise<GetOneResult> => {
  const { prospect: hasProspect, ...meta } = params.meta ?? {};
  const result = await getContact({ ...params, meta });
  if (!hasProspect) return result;
  const [data] = await withProspect([result.data]);
  return { ...result, data };
};

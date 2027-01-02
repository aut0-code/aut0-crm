import type { DataProvider, Identifier } from "ra-core";

import type {
  Company,
  CompanyTimelineEntry,
  CompanyTimelineFilter,
  Contact,
  ContactNote,
  Deal,
  DealNote,
} from "../../types";
import { ALL_RECORDS, compareNewestFirst } from "./contactTimeline";
import { transformInFilter } from "./internal/transformInFilter";

const buildEntry = (
  entry: Pick<
    CompanyTimelineEntry,
    "id" | "company_id" | "occurred_at" | "entry_kind" | "entry_group"
  > &
    Partial<CompanyTimelineEntry>,
): CompanyTimelineEntry => ({
  contact_id: null,
  actor_kind: entry.actor_sales_id == null ? null : "person",
  direction: null,
  summary: null,
  interest: null,
  outcome: null,
  source_url: null,
  note_id: null,
  draft_id: null,
  deal_id: null,
  event_id: null,
  inbox_address: null,
  subject: null,
  ...entry,
  actor_sales_id: entry.actor_sales_id ?? null,
});

const listContactNotes = async (
  dataProvider: DataProvider,
  company_id: Identifier,
): Promise<ContactNote[]> => {
  const { data: contacts } = await dataProvider.getList<Contact>("contacts", {
    ...ALL_RECORDS,
    filter: { company_id },
  });
  const { data: notes } = await dataProvider.getList<ContactNote>(
    "contact_notes",
    {
      ...ALL_RECORDS,
      filter: {
        "contact_id@in": `(${contacts.map(({ id }) => id).join(",")})`,
      },
    },
  );
  return notes;
};

const listDealsAndNotes = async (
  dataProvider: DataProvider,
  company_id: Identifier,
): Promise<{ deals: Deal[]; dealNotes: DealNote[] }> => {
  const { data: deals } = await dataProvider.getList<Deal>("deals", {
    ...ALL_RECORDS,
    filter: { company_id },
  });
  const { data: dealNotes } = await dataProvider.getList<DealNote>(
    "deal_notes",
    {
      ...ALL_RECORDS,
      filter: { "deal_id@in": `(${deals.map(({ id }) => id).join(",")})` },
    },
  );
  return { deals, dealNotes };
};

export const getCompanyTimeline = async (
  dataProvider: DataProvider,
  {
    company_id,
    entry_group,
    "entry_kind@neq": excludedKind,
    "entry_kind@not.in": excludedKinds = "()",
  }: CompanyTimelineFilter,
): Promise<CompanyTimelineEntry[]> => {
  const [contactNotes, { deals, dealNotes }, { data: companies }] =
    await Promise.all([
      listContactNotes(dataProvider, company_id),
      listDealsAndNotes(dataProvider, company_id),
      dataProvider.getList<Company>("companies", {
        ...ALL_RECORDS,
        filter: { id: company_id },
      }),
    ]);

  const leftOut = [excludedKind, ...transformInFilter(excludedKinds)];
  return [
    ...contactNotes.map((note) =>
      buildEntry({
        id: `contact_note.${note.id}.${company_id}`,
        company_id,
        contact_id: note.contact_id,
        occurred_at: note.date,
        entry_kind: "note",
        entry_group: "note",
        actor_sales_id: note.sales_id,
        summary: note.text,
        note_id: note.id,
      }),
    ),
    ...deals.map((deal) =>
      buildEntry({
        id: `deal.${deal.id}.${company_id}`,
        company_id,
        occurred_at: deal.created_at,
        entry_kind: "deal_added",
        entry_group: "record",
        summary: deal.name,
        deal_id: deal.id,
      }),
    ),
    ...dealNotes.map((note) =>
      buildEntry({
        id: `deal_note.${note.id}.${company_id}`,
        company_id,
        occurred_at: note.date,
        entry_kind: "deal_note",
        entry_group: "note",
        actor_sales_id: note.sales_id,
        summary: note.text,
        note_id: note.id,
        deal_id: note.deal_id,
      }),
    ),
    ...companies.map((company) =>
      buildEntry({
        id: `company.${company.id}.${company.id}`,
        company_id: company.id,
        occurred_at: company.created_at,
        entry_kind: "company_added",
        entry_group: "record",
        actor_sales_id: company.sales_id,
      }),
    ),
  ]
    .filter(
      (entry) =>
        entry.occurred_at &&
        !leftOut.includes(entry.entry_kind) &&
        (!entry_group || entry.entry_group === entry_group),
    )
    .sort(compareNewestFirst);
};

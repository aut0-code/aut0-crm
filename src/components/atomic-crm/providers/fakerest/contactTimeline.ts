import type { DataProvider } from "ra-core";

import type {
  Contact,
  ContactNote,
  ContactTimelineEntry,
  ContactTimelineFilter,
  CrmActivityEvent,
  Deal,
} from "../../types";

export const ALL_RECORDS = {
  pagination: { page: 1, perPage: 10_000 },
  sort: { field: "id", order: "ASC" },
} as const;

const buildEntry = (
  entry: Pick<
    ContactTimelineEntry,
    "id" | "contact_id" | "occurred_at" | "entry_kind" | "entry_group"
  > &
    Partial<ContactTimelineEntry>,
): ContactTimelineEntry => ({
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
  subject: null,
  ...entry,
  actor_sales_id: entry.actor_sales_id ?? null,
});

export const compareNewestFirst = (
  a: Pick<ContactTimelineEntry, "id" | "occurred_at">,
  b: Pick<ContactTimelineEntry, "id" | "occurred_at">,
): number =>
  Date.parse(b.occurred_at) - Date.parse(a.occurred_at) ||
  (a.id < b.id ? 1 : -1);

export const getContactTimeline = async (
  dataProvider: DataProvider,
  {
    contact_id,
    entry_group,
    "entry_kind@neq": excludedKind,
  }: ContactTimelineFilter,
): Promise<ContactTimelineEntry[]> => {
  const [
    { data: notes },
    { data: events },
    { data: deals },
    { data: contacts },
  ] = await Promise.all([
    dataProvider.getList<ContactNote>("contact_notes", {
      ...ALL_RECORDS,
      filter: { contact_id },
    }),
    dataProvider.getList<CrmActivityEvent>("crm_activity_events", {
      ...ALL_RECORDS,
      filter: { contact_id },
    }),
    dataProvider.getList<Deal>("deals", {
      ...ALL_RECORDS,
      filter: { "contact_ids@cs": `{${contact_id}}` },
    }),
    dataProvider.getList<Contact>("contacts", {
      ...ALL_RECORDS,
      filter: { id: contact_id },
    }),
  ]);

  return [
    ...notes.map((note) =>
      buildEntry({
        id: `contact_note.${note.id}.${contact_id}`,
        contact_id: note.contact_id,
        occurred_at: note.date,
        entry_kind: "note",
        entry_group: "note",
        actor_sales_id: note.sales_id,
        summary: note.text,
        note_id: note.id,
      }),
    ),
    ...events.map((event) =>
      buildEntry({
        id: `event.${event.id}.${contact_id}`,
        contact_id: event.contact_id,
        occurred_at: event.occurred_at,
        entry_kind: event.channel,
        entry_group: "outreach",
        actor_sales_id: event.actor_sales_id,
        direction: event.direction,
        summary: event.summary,
        outcome: event.outcome,
        deal_id: event.deal_id,
        event_id: event.id,
      }),
    ),
    ...deals.map((deal) =>
      buildEntry({
        id: `deal.${deal.id}.${contact_id}`,
        contact_id,
        occurred_at: deal.created_at,
        entry_kind: "deal_added",
        entry_group: "record",
        summary: deal.name,
        deal_id: deal.id,
      }),
    ),
    ...contacts.map((contact) =>
      buildEntry({
        id: `contact.${contact.id}.${contact.id}`,
        contact_id: contact.id,
        occurred_at: contact.first_seen,
        entry_kind: "contact_added",
        entry_group: "record",
      }),
    ),
  ]
    .filter(
      (entry) =>
        entry.occurred_at &&
        entry.entry_kind !== excludedKind &&
        (!entry_group || entry.entry_group === entry_group),
    )
    .sort(compareNewestFirst);
};

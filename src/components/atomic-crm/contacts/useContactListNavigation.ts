import { useQuery } from "@tanstack/react-query";
import { uniqBy } from "lodash";
import {
  type DataProvider,
  type ListParams,
  useDataProvider,
  useShowContext,
  type RaRecord,
} from "ra-core";
import { useLocation, useParams } from "react-router";

import type { Contact } from "../types";

// Matches max_rows in supabase/config.toml: the API cuts longer responses.
const PAGE_SIZE = 1000;
const MAX_ROWS = 25;

export type ContactListQuery = Pick<
  ListParams,
  "filter" | "displayedFilters" | "sort" | "order" | "page" | "perPage"
>;
export type ContactListPlace = { query: ContactListQuery; index: number };
export type ContactListState = { contactList: ContactListPlace };

export const useContactListPlace = () => {
  const state = useLocation().state as Partial<ContactListState> | null;
  return state?.contactList;
};

export const toContactListPath = ({
  filter,
  displayedFilters,
  sort,
  order,
  page,
  perPage,
}: ContactListQuery) => {
  const search = new URLSearchParams({
    filter: JSON.stringify(filter),
    displayedFilters: JSON.stringify(displayedFilters),
    sort,
    order,
    page: String(page),
    perPage: String(perPage),
  });
  return `/contacts?${search}`;
};

type WholeListQuery = Pick<ContactListQuery, "filter" | "sort" | "order">;

const readWholeList = async (
  dataProvider: DataProvider,
  query: WholeListQuery,
  page = 1,
): Promise<Contact[]> => {
  const { data, total = 0 } = await dataProvider.getList<Contact>("contacts", {
    pagination: { page, perPage: PAGE_SIZE },
    sort: { field: query.sort, order: query.order },
    filter: query.filter,
  });
  if (page * PAGE_SIZE >= total) return data;
  return [...data, ...(await readWholeList(dataProvider, query, page + 1))];
};

const useWholeList = ({ filter, sort, order }: ContactListQuery) => {
  const dataProvider = useDataProvider();
  const query: WholeListQuery = { filter, sort, order };
  return useQuery({
    // Under "getList", with its result shape, so that saving a contact updates and reloads it.
    queryKey: ["contacts", "getList", { isWholeList: true, ...query }],
    queryFn: async () => {
      const contacts = await readWholeList(dataProvider, query);
      // A contact that moves down between two page reads comes back twice.
      const data = uniqBy(contacts, "id");
      return { data, total: data.length };
    },
  });
};

const getWindow = <T>(rows: T[], currentIndex: number) => {
  const centeredStart = currentIndex - Math.floor(MAX_ROWS / 2);
  const start = Math.max(0, Math.min(centeredStart, rows.length - MAX_ROWS));
  return rows.slice(start, start + MAX_ROWS);
};

export type NavigatorRow = { contact: Contact; state: ContactListState };

const toRow = (
  contact: Contact,
  index: number,
  query: ContactListQuery,
): NavigatorRow => ({ contact, state: { contactList: { query, index } } });

const insertUnmatchedContact = (
  rows: NavigatorRow[],
  contact: Contact,
  { query, index }: ContactListPlace,
) => [
  ...rows.slice(0, index),
  toRow(contact, index, query),
  ...rows.slice(index),
];

const hasId = (id: string | undefined) => (record?: RaRecord) =>
  record !== undefined && String(record.id) === id;

export const useContactListNavigation = (place: ContactListPlace) => {
  const { id } = useParams();
  const { record } = useShowContext<Contact>();
  const { data, isPending } = useWholeList(place.query);

  const isOpen = hasId(id);
  const listed = (data?.data ?? []).map((contact, index) =>
    toRow(contact, index, place.query),
  );
  const isListed = listed.some(({ contact }) => isOpen(contact));
  const rows =
    data && !isListed && record && isOpen(record)
      ? insertUnmatchedContact(listed, record, place)
      : listed;
  const currentIndex = rows.findIndex(({ contact }) => isOpen(contact));
  const hasPlace = currentIndex >= 0;

  return {
    rows: getWindow(rows, currentIndex),
    currentId: rows[currentIndex]?.contact.id,
    previous: hasPlace ? rows[currentIndex - 1] : undefined,
    next: hasPlace ? rows[currentIndex + 1] : undefined,
    isPending,
  };
};

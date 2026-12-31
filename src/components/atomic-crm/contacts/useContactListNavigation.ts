import {
  type ListParams,
  useGetList,
  useShowContext,
  useStore,
  type RaRecord,
} from "ra-core";
import { useLocation, useParams } from "react-router";

import type { Contact } from "../types";

const DEFAULT_LIST_PARAMS: Pick<ListParams, "filter" | "sort" | "order"> = {
  filter: {},
  sort: "last_seen",
  order: "DESC",
};
const WHOLE_LIST = { page: 1, perPage: 1000 };
const MAX_ROWS = 25;

/** Router state of a contact opened from the contacts list: its place in that list. */
export type ContactListState = { contactListIndex: number };

export const useContactListState = () => {
  const state = useLocation().state as Partial<ContactListState> | null;
  return state?.contactListIndex;
};

export const useStoredContactListParams = () => {
  const [params] = useStore("contacts.listParams", DEFAULT_LIST_PARAMS);
  return { ...DEFAULT_LIST_PARAMS, ...params };
};

const getWindow = <T>(rows: T[], currentIndex: number) => {
  const centeredStart = currentIndex - Math.floor(MAX_ROWS / 2);
  const start = Math.max(0, Math.min(centeredStart, rows.length - MAX_ROWS));
  return rows.slice(start, start + MAX_ROWS);
};

const hasId = (id: string | undefined) => (record?: RaRecord) =>
  record !== undefined && String(record.id) === id;

export const useContactListNavigation = (openedIndex: number) => {
  const { id } = useParams();
  const { record } = useShowContext<Contact>();
  const { filter, sort, order } = useStoredContactListParams();
  const { data, isPending } = useGetList<Contact>("contacts", {
    pagination: WHOLE_LIST,
    sort: { field: sort, order },
    filter,
  });

  const isOpen = hasId(id);
  const listed = (data ?? []).map((contact, contactListIndex) => ({
    contact,
    state: { contactListIndex } satisfies ContactListState,
  }));
  const isListed = listed.some(({ contact }) => isOpen(contact));
  // The open contact leaves the list when an edit makes it stop matching the filter.
  const rows =
    !data || isListed || !record || !isOpen(record)
      ? listed
      : [
          ...listed.slice(0, openedIndex),
          { contact: record, state: { contactListIndex: openedIndex } },
          ...listed.slice(openedIndex),
        ];
  const currentIndex = rows.findIndex(({ contact }) => isOpen(contact));

  return {
    rows: getWindow(rows, currentIndex),
    currentId: rows[currentIndex]?.contact.id,
    previous: rows[currentIndex - 1],
    next: rows[currentIndex + 1],
    isPending,
  };
};

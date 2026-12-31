import { useGetManyAggregate } from "ra-core";

import type { Contact, Deal } from "../types";

/** Deleting a contact leaves its id on the deal, so an id may match no contact. */
export const useDealParticipants = ({ contact_ids }: Deal) => {
  const ids = contact_ids ?? [];
  const { data, ...query } = useGetManyAggregate<Contact>("contacts_summary", {
    ids,
  });
  const participants =
    data &&
    ids.flatMap((id) => data.find((contact) => contact.id === id) ?? []);
  return { ...query, data: participants };
};

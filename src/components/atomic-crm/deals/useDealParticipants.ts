import { useGetManyAggregate } from "ra-core";

import type { Contact, Deal } from "../types";

/** Deleting a contact leaves its id on the deal, so count the contacts, not the ids. */
export const useDealParticipants = (deal: Deal) =>
  useGetManyAggregate<Contact>("contacts_summary", {
    ids: deal.contact_ids ?? [],
  });

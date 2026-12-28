import { useGetOne } from "ra-core";

import type { Contact } from "../types";

/**
 * Reads whether a contact may be contacted. Kept apart from the page's own
 * record: useUpdate only refreshes cached records read without `meta`.
 */
export const useContactProspect = (contact?: Contact) => {
  const { data } = useGetOne<Contact>(
    "contacts",
    { id: contact?.id, meta: { prospect: true } },
    { enabled: contact != null },
  );
  return {
    prospect: data?.prospect,
    canReachOut: data != null && data.prospect?.channel_status !== "blocked",
  };
};

import { useGetOne } from "ra-core";

import type { Contact } from "../types";

/**
 * Reads whether a contact may be contacted. Kept apart from the page's own
 * record: useUpdate only refreshes cached records read without `meta`.
 */
export const useContactProspect = (contact?: Contact) => {
  const { data, isError, isPending, failureCount, refetch } =
    useGetOne<Contact>(
      "contacts",
      { id: contact?.id, meta: { prospect: true } },
      { enabled: contact != null },
    );
  // A failed refresh keeps the cached status, which may be out of date. The query
  // only turns to an error after its retries, and never does while offline.
  const isTrusted = data != null && !isError && failureCount === 0;
  return {
    prospect: data?.prospect,
    isTrusted,
    canReachOut: isTrusted && data.prospect?.channel_status !== "blocked",
    isPending,
    isError,
    refetch,
  };
};

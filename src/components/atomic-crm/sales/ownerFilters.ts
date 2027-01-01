import type { Identifier } from "ra-core";

export const ownedBy = (salesId: Identifier | undefined) => ({
  sales_id: salesId,
  "sales_id@is": undefined,
});

/** ra-core drops a null filter value, and PostgREST reads the text "null" after "is" as null. */
export const UNASSIGNED = { sales_id: undefined, "sales_id@is": "null" };

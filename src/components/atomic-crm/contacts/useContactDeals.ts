import { type Identifier, useGetList } from "ra-core";

import { ACTIVE_DEALS_FILTER } from "../companies/useCompanyDeals";
import type { Deal } from "../types";

const MAX_LOADED_DEALS = 100;

export const useContactDeals = (contactId: Identifier) =>
  useGetList<Deal>("deals", {
    filter: { ...ACTIVE_DEALS_FILTER, "contact_ids@cs": `{${contactId}}` },
    pagination: { page: 1, perPage: MAX_LOADED_DEALS },
    sort: { field: "created_at", order: "DESC" },
  });

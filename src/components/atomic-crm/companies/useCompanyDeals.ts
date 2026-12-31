import { type Identifier, useGetManyReference } from "ra-core";

import type { Deal } from "../types";

const MAX_LOADED_DEALS = 100;

export const ACTIVE_DEALS_FILTER = { "archived_at@is": null };

export const useCompanyDeals = (companyId: Identifier | undefined) =>
  useGetManyReference<Deal>(
    "deals",
    {
      target: "company_id",
      id: companyId,
      filter: ACTIVE_DEALS_FILTER,
      pagination: { page: 1, perPage: MAX_LOADED_DEALS },
      sort: { field: "index", order: "ASC" },
    },
    { enabled: companyId != null },
  );

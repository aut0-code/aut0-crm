import { useCanAccess, useGetIdentity, useGetList } from "ra-core";

import type { Sale } from "../types";

const MAX_DISPLAYED_SALES = 10;

export const getSaleName = ({ first_name, last_name }: Sale) =>
  `${first_name} ${last_name}`;

export const useOtherAccountManagers = (): Sale[] => {
  const { identity } = useGetIdentity();
  const { canAccess } = useCanAccess({ resource: "sales", action: "list" });
  const { data: sales } = useGetList<Sale>(
    "sales",
    {
      pagination: { page: 1, perPage: MAX_DISPLAYED_SALES },
      sort: { field: "last_name", order: "ASC" },
      filter: { "disabled@neq": true, "id@neq": identity?.id },
    },
    { enabled: canAccess === true && identity?.id != null },
  );

  return canAccess && sales ? sales : [];
};

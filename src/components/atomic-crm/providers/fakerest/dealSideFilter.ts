import omit from "lodash/omit";
import type { DataProvider, GetListParams, Identifier } from "ra-core";

import {
  isAfterSigning,
  isExpectedClose,
  matchesAfterSigning,
  matchesExpectedClose,
} from "../../deals/dealBoard";
import type { Deal } from "../../types";

/** Matches the same deals as the filter of the Supabase provider. */
export const applyDealSideFilter = async (
  params: GetListParams,
  dataProvider: DataProvider,
): Promise<GetListParams> => {
  const { expected_close, after_signing, id_eq_any } = params.filter ?? {};
  const filter = omit(params.filter, ["expected_close", "after_signing"]);
  if (!expected_close && !after_signing) return { ...params, filter };

  const { data: deals } = await dataProvider.getList<Deal>("deals", {
    filter: id_eq_any ? { id_eq_any } : {},
    pagination: { page: 1, perPage: Number.MAX_SAFE_INTEGER },
    sort: { field: "id", order: "ASC" },
  });
  const matchesClose = (deal: Deal) =>
    !expected_close ||
    (isExpectedClose(expected_close) &&
      matchesExpectedClose(deal, expected_close));
  const matchesSigning = (deal: Deal) =>
    !after_signing ||
    (isAfterSigning(after_signing) && matchesAfterSigning(deal, after_signing));
  const ids: Identifier[] = deals
    .filter((deal) => matchesClose(deal) && matchesSigning(deal))
    .map(({ id }) => id);
  return { ...params, filter: { ...filter, id_eq_any: ids } };
};

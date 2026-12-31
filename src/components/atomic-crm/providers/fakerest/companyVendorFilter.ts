import type { DataProvider, GetListParams, Identifier } from "ra-core";

import type { Company } from "../../types";

const readPracticeIds = async (
  vendorName: string,
  dataProvider: DataProvider,
): Promise<Identifier[]> => {
  const { data: companies } = await dataProvider.getList<Company>("companies", {
    filter: {},
    pagination: { page: 1, perPage: Number.MAX_SAFE_INTEGER },
    sort: { field: "id", order: "ASC" },
  });
  const vendorIds = new Set(
    companies
      .filter(
        ({ company_type, name }) =>
          company_type === "rcm" && name === vendorName,
      )
      .map(({ id }) => id),
  );
  return companies
    .filter(
      ({ vendor_name, vendor_company_id }) =>
        vendor_name === vendorName ||
        (vendor_company_id != null && vendorIds.has(vendor_company_id)),
    )
    .map(({ id }) => id);
};

const applyNotKnown = (
  filter: Record<string, unknown>,
): Record<string, unknown> => {
  if (filter.vendor_arrangement !== "not_known") return filter;
  const { vendor_arrangement, ...others } = filter;
  return {
    ...others,
    company_type_neq: "rcm",
    vendor_arrangement_eq_any: [null, vendor_arrangement],
  };
};

/** Matches the same companies as the filter of the Supabase provider. */
export const applyCompanyVendorFilter = async (
  params: GetListParams,
  dataProvider: DataProvider,
): Promise<GetListParams> => {
  const filter = applyNotKnown(params.filter ?? {});
  if (!filter.vendor_name) return { ...params, filter };
  const { vendor_name, ...others } = filter;
  return {
    ...params,
    filter: {
      ...others,
      id_eq_any: await readPracticeIds(String(vendor_name), dataProvider),
    },
  };
};

import omit from "lodash/omit";
import type { DataProvider, GetListParams, Identifier } from "ra-core";

import type { Company } from "../../types";

const NOT_KNOWN_CONDITIONS = [
  "company_type.eq.provider",
  "or(vendor_arrangement.is.null,vendor_arrangement.eq.not_known)",
];

const quote = (value: string) => `"${value.replace(/["\\]/g, "\\$&")}"`;

const readVendorIds = async (
  name: string,
  dataProvider: DataProvider,
): Promise<Identifier[]> => {
  const { data } = await dataProvider.getList<Company>("companies", {
    filter: { name, company_type: "rcm" },
    pagination: { page: 1, perPage: 1000 },
    sort: { field: "id", order: "ASC" },
    meta: { columns: ["id"] },
  });
  return data.map(({ id }) => id);
};

/**
 * Not known also matches providers without an answer. A vendor name also
 * matches practices linked to an RCM company of that name.
 */
export const applyCompanyVendorFilter = async (
  params: GetListParams,
  dataProvider: DataProvider,
): Promise<GetListParams> => {
  const { vendor_arrangement, vendor_name } = params.filter ?? {};
  const isNotKnown = vendor_arrangement === "not_known";
  const vendorIds = vendor_name
    ? await readVendorIds(vendor_name, dataProvider)
    : [];
  const isLinked = vendorIds.length > 0;
  if (!isNotKnown && !isLinked) return params;

  const replacedKeys = [
    ...(isNotKnown ? ["vendor_arrangement"] : []),
    ...(isLinked ? ["vendor_name"] : []),
  ];
  const conditions = [
    ...(isNotKnown ? NOT_KNOWN_CONDITIONS : []),
    ...(isLinked
      ? [
          `or(vendor_name.eq.${quote(vendor_name)},vendor_company_id.in.(${vendorIds.join(",")}))`,
        ]
      : []),
  ];
  return {
    ...params,
    filter: {
      ...omit(params.filter, replacedKeys),
      // ra-data-postgrest turns an "@or" nested in an "@and" into invalid syntax,
      // and sends a value whose key has a blank operator as it is.
      "and@": `(${conditions.join(",")})`,
    },
  };
};

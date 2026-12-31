import type { CompanyTimelineFilter } from "../../types";

export const getCompanyTimelineFilter = ({
  company_id,
  entry_group,
  "entry_kind@neq": excludedKind,
  "entry_kind@not.in": excludedKinds,
}: Partial<CompanyTimelineFilter> = {}): CompanyTimelineFilter => {
  if (!company_id && company_id !== 0) {
    throw new Error("company_timeline requires a company_id filter");
  }
  return {
    company_id,
    ...(entry_group && { entry_group }),
    ...(excludedKind && { "entry_kind@neq": excludedKind }),
    ...(excludedKinds && { "entry_kind@not.in": excludedKinds }),
  };
};

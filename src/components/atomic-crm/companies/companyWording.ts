import { useGetOne, useTranslate } from "ra-core";

import { useConfigurationContext } from "../root/ConfigurationContext";
import type { Company } from "../types";

export const companyLocation = ({ city, state_abbr }: Company) =>
  [city, state_abbr].filter(Boolean).join(", ");

export const vendorWording = ({ company_type, vendor_arrangement }: Company) =>
  company_type === "rcm"
    ? "does_not_apply"
    : (vendor_arrangement ?? "not_known");

export const VENDOR_LABELS: Record<ReturnType<typeof vendorWording>, string> = {
  does_not_apply: "crm.companies.table.vendor_does_not_apply",
  not_known: "resources.companies.vendor_arrangements.not_known",
  in_house: "resources.companies.vendor_arrangements.in_house",
  outside_vendor: "resources.companies.vendor_arrangements.outside_vendor",
};

export const useRecordedVendorName = ({
  vendor_company_id,
  vendor_name,
}: Company): string => {
  const { data: vendorCompany } = useGetOne<Company>(
    "companies",
    { id: vendor_company_id ?? undefined },
    { enabled: vendor_company_id != null && !vendor_name },
  );
  return vendor_name || vendorCompany?.name || "";
};

export const useVendorName = (company: Company): string => {
  const translate = useTranslate();
  const recordedName = useRecordedVendorName(company);
  return (
    recordedName ||
    translate(
      `resources.companies.vendor_arrangements.${company.vendor_arrangement}`,
    )
  );
};

export const useSectorLabel = ({ sector }: Company) => {
  const { companySectors } = useConfigurationContext();
  return companySectors.find(({ value }) => value === sector)?.label ?? sector;
};

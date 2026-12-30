import { englishCrmMessages } from "../providers/commons/englishCrmMessages";
import type {
  Company,
  CompanyType,
  LabeledValue,
  VendorArrangement,
  VendorType,
} from "../types";

type OptionLabels = {
  company_types: Record<CompanyType, string>;
  vendor_arrangements: Record<VendorArrangement, string>;
  vendor_types: Record<VendorType, string>;
};
type OptionGroup = keyof OptionLabels;

const labels: OptionLabels = englishCrmMessages.resources.companies;

const toOptions = (group: OptionGroup): LabeledValue[] =>
  Object.entries(labels[group]).map(([value, label]) => ({ value, label }));

const toChoices = (group: OptionGroup) =>
  Object.keys(labels[group]).map((id) => ({
    id,
    name: `resources.companies.${group}.${id}`,
  }));

export const companyTypes = toOptions("company_types");
export const vendorArrangements = toOptions("vendor_arrangements");
export const vendorTypes = toOptions("vendor_types");

export const companyTypeChoices = toChoices("company_types");
export const vendorArrangementChoices = toChoices("vendor_arrangements");
export const vendorTypeChoices = toChoices("vendor_types");

const NO_OUTSIDE_VENDOR = {
  vendor_name: null,
  vendor_type: null,
  vendor_company_id: null,
};

export const NO_VENDOR_FACTS = {
  ...NO_OUTSIDE_VENDOR,
  vendor_arrangement: null,
  vendor_handles: null,
  vendor_known: null,
  vendor_source: null,
};

/** Every other vendor fact needs an arrangement. */
export const hasVendorFacts = ({ vendor_arrangement }: Partial<Company>) =>
  !!vendor_arrangement;

const clearedFacts = (company: Partial<Company>) => {
  if (!hasVendorFacts(company)) return NO_VENDOR_FACTS;
  return company.vendor_arrangement === "outside_vendor"
    ? {}
    : NO_OUTSIDE_VENDOR;
};

/**
 * Clears the vendor facts that the chosen arrangement hides in the form. The
 * database would refuse them, and it sets the date and the recorder itself.
 */
export const toVendorPayload = ({
  vendor_learned_on: _learnedOn,
  vendor_recorded_by: _recordedBy,
  ...company
}: Partial<Company>): Partial<Company> => ({
  ...company,
  ...clearedFacts(company),
});

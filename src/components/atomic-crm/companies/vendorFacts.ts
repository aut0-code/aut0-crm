import isEqual from "lodash/isEqual";
import { HttpError, type Identifier } from "ra-core";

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

// Keep in sync with crm_private.is_sales_summary in supabase/schemas/01_tables.sql
export const MAX_VENDOR_TEXT_LENGTH = 500;

export type VendorChoice =
  | { kind: "in_house" | "not_known" }
  | { kind: "outside_vendor"; name: string; companyId: Identifier | null };

export type VendorDialogDraft = {
  choice: VendorChoice;
  type: VendorType | "";
  handles: string;
  known: string;
  source: string;
};

const toVendorChoice = (company: Company): VendorChoice =>
  company.vendor_arrangement === "in_house"
    ? { kind: "in_house" }
    : {
        kind: "outside_vendor",
        name: company.vendor_name ?? "",
        companyId: company.vendor_company_id ?? null,
      };

export const toVendorDialogDraft = (company: Company): VendorDialogDraft => ({
  choice: toVendorChoice(company),
  type: company.vendor_type ?? "",
  handles: company.vendor_handles ?? "",
  known: company.vendor_known ?? "",
  source: company.vendor_source ?? "",
});

type VendorFacts = Pick<Company, keyof typeof NO_VENDOR_FACTS>;

const toText = (value: string) => value.trim() || null;

export const toVendorDialogPayload = (
  { choice, type, handles, known, source }: VendorDialogDraft,
  company: Company,
): VendorFacts => {
  if (choice.kind !== "outside_vendor") {
    return { ...NO_VENDOR_FACTS, vendor_arrangement: choice.kind };
  }

  const { name, companyId } = choice;
  const linkedName =
    companyId === company.vendor_company_id ? company.vendor_name : null;
  const facts = {
    vendor_name: companyId === null ? toText(name) : (linkedName ?? null),
    vendor_type: type || null,
    vendor_company_id: companyId,
    vendor_handles: toText(handles),
    vendor_known: toText(known),
    vendor_source: toText(source),
  };
  const isBlank = Object.values(facts).every((value) => value === null);
  return isBlank
    ? NO_VENDOR_FACTS
    : { ...facts, vendor_arrangement: "outside_vendor" };
};

/**
 * An untouched draft is never a change, even when its payload differs: the
 * company form can record facts that this dialog hides and would clear.
 */
export const hasVendorChanges = (
  draft: VendorDialogDraft,
  company: Company,
) => {
  if (isEqual(draft, toVendorDialogDraft(company))) return false;
  const facts = toVendorDialogPayload(draft, company);
  return (Object.keys(NO_VENDOR_FACTS) as (keyof VendorFacts)[]).some(
    (source) => facts[source] !== (company[source] ?? null),
  );
};

export const getCompanyVendorSaveErrorKey = (error: unknown): string => {
  const hint = error instanceof HttpError ? error.body?.hint : undefined;
  return `crm.companies.vendor.dialog.${hint === "crm_company_vendor_text" ? "text_refused" : "save_error"}`;
};

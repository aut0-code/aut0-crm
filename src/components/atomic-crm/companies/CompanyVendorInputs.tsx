import {
  maxLength,
  useLocaleState,
  useRecordContext,
  useTranslate,
} from "ra-core";
import { useFormContext, useWatch } from "react-hook-form";
import { AutocompleteInput } from "@/components/admin/autocomplete-input";
import { ReferenceInput } from "@/components/admin/reference-input";
import { SelectInput } from "@/components/admin/select-input";
import { TextInput } from "@/components/admin/text-input";
import { Button } from "@/components/ui/button";

import { formatLocalizedDate } from "../misc/RelativeDate";
import { useGetSalesName } from "../sales/useGetSalesName";
import type { Company } from "../types";
import {
  hasVendorFacts,
  NO_VENDOR_FACTS,
  vendorArrangementChoices,
  vendorTypeChoices,
} from "./vendorFacts";

// Keep in sync with crm_private.is_sales_summary in supabase/schemas/01_tables.sql
const validateVendorText = maxLength(500);

const RCM_COMPANIES = { "company_type@eq": "rcm" };

export const CompanyVendorInputs = () => {
  const translate = useTranslate();
  const { setValue, trigger } = useFormContext();
  const [companyType, vendor_arrangement] = useWatch({
    name: ["company_type", "vendor_arrangement"],
  });
  const hasFacts = hasVendorFacts({ vendor_arrangement });

  if (companyType === "rcm" && !hasFacts) return null;

  const clearVendorFacts = () => {
    for (const [source, value] of Object.entries(NO_VENDOR_FACTS)) {
      setValue(source, value, { shouldDirty: true });
    }
    void trigger("company_type");
  };

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h6 className="text-lg font-semibold">
          {translate("resources.companies.vendor.title")}
        </h6>
        <p className="text-sm text-muted-foreground">
          {translate("resources.companies.vendor.description")}
        </p>
      </div>
      <SelectInput
        source="vendor_arrangement"
        choices={vendorArrangementChoices}
        helperText={false}
      />
      {vendor_arrangement === "outside_vendor" && <OutsideVendorInputs />}
      {hasFacts && (
        <>
          <VendorTextInput source="vendor_handles" />
          <VendorTextInput source="vendor_known" multiline />
          <VendorTextInput source="vendor_source" />
          <VendorLearned />
          <Button
            type="button"
            variant="outline"
            className="self-start"
            onClick={clearVendorFacts}
          >
            {translate("resources.companies.vendor.clear")}
          </Button>
        </>
      )}
    </div>
  );
};

const OutsideVendorInputs = () => (
  <>
    <VendorTextInput source="vendor_name" />
    <SelectInput
      source="vendor_type"
      choices={vendorTypeChoices}
      helperText={false}
    />
    <ReferenceInput
      source="vendor_company_id"
      reference="companies"
      filter={RCM_COMPANIES}
    >
      <AutocompleteInput
        label="resources.companies.fields.vendor_company_id"
        optionText="name"
        helperText={false}
      />
    </ReferenceInput>
  </>
);

const VendorTextInput = (props: { source: string; multiline?: boolean }) => (
  <TextInput {...props} helperText={false} validate={validateVendorText} />
);

const VendorLearned = () => {
  const translate = useTranslate();
  const [locale = "en"] = useLocaleState();
  const record = useRecordContext<Company>();
  const recorderId = record?.vendor_recorded_by ?? undefined;
  const name = useGetSalesName(recorderId);
  if (!record?.vendor_learned_on) return null;

  // Without a time, the date would be read as UTC and could show the day before.
  const date = formatLocalizedDate(
    `${record.vendor_learned_on}T00:00:00`,
    locale,
  );
  return (
    <p className="text-sm text-muted-foreground">
      {translate(
        `resources.companies.vendor.${name ? "learned_on_by" : "learned_on"}`,
        { date, name },
      )}
    </p>
  );
};

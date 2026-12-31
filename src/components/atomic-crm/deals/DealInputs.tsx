import { ChevronDown } from "lucide-react";
import {
  maxValue,
  minValue,
  required,
  useRecordContext,
  useTranslate,
} from "ra-core";
import { AutocompleteArrayInput } from "@/components/admin/autocomplete-array-input";
import { ReferenceArrayInput } from "@/components/admin/reference-array-input";
import { ReferenceInput } from "@/components/admin/reference-input";
import { TextInput } from "@/components/admin/text-input";
import { NumberInput } from "@/components/admin/number-input";
import { DateInput } from "@/components/admin/date-input";
import { SelectInput } from "@/components/admin/select-input";

import { useConfigurationContext } from "../root/ConfigurationContext";
import { AutocompleteCompanyInput } from "../companies/AutocompleteCompanyInput.tsx";
import { AutocompleteContactInput } from "../contacts/AutocompleteContactInput.tsx";
import { validateRequired } from "../misc/validateRequired";
import { AccountManagerInput } from "../sales/AccountManagerInput";
import type { Deal } from "../types";
import {
  findDealLabel,
  MONTHS_PER_YEAR,
  validateClosingDate,
  validateTwoDecimals,
} from "./dealUtils";
import { CLOSED_STAGES } from "./stages";

const validateFee = [minValue(0), maxValue(100), validateTwoDecimals];
const validateCompany = required();
const TERM_MONTHS = [6, 12, 24, 36];

const dropdownIcon = <ChevronDown className="text-muted-foreground" />;

export const DealInputs = () => (
  <>
    <DealNameInput />
    <DealCompanyInput />
    <DealFeeTermInputs />
    <DealStageInputs />
    <DealCategoriesInput />
    <ReferenceArrayInput source="contact_ids" reference="contacts_summary">
      <AutocompleteContactInput label="resources.deals.fields.contact_ids" />
    </ReferenceArrayInput>
    <DateInput
      validate={validateClosingDate}
      source="expected_closing_date"
      helperText={false}
    />
    <AccountManagerInput
      label="resources.deals.fields.sales_id"
      icon={dropdownIcon}
      modal
    />
    <TextInput source="description" multiline rows={3} helperText={false} />
  </>
);

export const DealNameInput = () => (
  <TextInput source="name" validate={validateRequired} helperText={false} />
);

export const DealCompanyInput = () => {
  const translate = useTranslate();
  return (
    <ReferenceInput source="company_id" reference="companies">
      <AutocompleteCompanyInput
        // An element label gets no asterisk from required(), which the input needs to refuse a deselection.
        label={<>{translate("resources.deals.fields.company_id")}</>}
        placeholder={translate(
          "resources.companies.billing_links.select_company",
        )}
        icon={dropdownIcon}
        validate={validateCompany}
        modal
      />
    </ReferenceInput>
  );
};

export const DealFeeTermInputs = () => (
  <div className="flex flex-wrap items-start gap-4">
    <NumberInput
      source="fee_percent"
      className="min-w-0 flex-[1_1_110px]"
      step={0.01}
      validate={validateFee}
      helperText={false}
    />
    <DealTermInput />
  </div>
);

const DealTermInput = () => {
  const translate = useTranslate();
  const storedTerm = useRecordContext<Deal>()?.term_months;
  const terms =
    storedTerm == null || TERM_MONTHS.includes(storedTerm)
      ? TERM_MONTHS
      : [...TERM_MONTHS, storedTerm].sort((a, b) => a - b);
  const notSet = translate("crm.deals.sheet.details.term_not_set");

  return (
    <SelectInput
      source="term_months"
      className="min-w-max flex-[1_1_110px]"
      choices={[
        { id: "", name: notSet },
        ...terms.map((months) => ({
          id: months,
          name:
            months % MONTHS_PER_YEAR === 0
              ? translate("crm.deals.form.term_years", {
                  smart_count: months / MONTHS_PER_YEAR,
                })
              : translate("crm.deals.form.term_months", {
                  smart_count: months,
                }),
        })),
      ]}
      translateChoice={false}
      emptyText={notSet}
      clearable={false}
      helperText={false}
    />
  );
};

const DealCategoriesInput = () => {
  const { dealCategories } = useConfigurationContext();
  return (
    <AutocompleteArrayInput
      source="categories"
      choices={dealCategories}
      optionText="label"
      optionValue="value"
      helperText={false}
    />
  );
};

const DealStageInputs = () => {
  const { dealStages } = useConfigurationContext();
  const translate = useTranslate();
  const deal = useRecordContext<Deal>();

  if (deal?.id == null) {
    return (
      <SelectInput
        source="stage"
        choices={dealStages.filter(
          ({ value }) => !CLOSED_STAGES.includes(value),
        )}
        optionText="label"
        optionValue="value"
        defaultValue="initial"
        clearable={false}
        helperText={false}
        validate={validateRequired}
      />
    );
  }

  return (
    <>
      <div className="grid gap-2">
        <span className="text-sm font-medium">
          {translate("resources.deals.fields.stage")}
        </span>
        <span className="text-sm">
          {findDealLabel(dealStages, deal.stage) ?? deal.stage}
        </span>
        <span className="text-sm text-muted-foreground">
          {translate("resources.deals.stage_actions.edit_help")}
        </span>
      </div>
      {deal.stage === "won" && (
        <>
          <DateInput
            source="onboarded_on"
            validate={validateClosingDate}
            helperText={false}
          />
          <DateInput
            source="first_used_on"
            validate={validateClosingDate}
            helperText={false}
          />
        </>
      )}
    </>
  );
};

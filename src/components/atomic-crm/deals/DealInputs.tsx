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
import { Separator } from "@/components/ui/separator";
import { useIsMobile } from "@/hooks/use-mobile";

import { useConfigurationContext } from "../root/ConfigurationContext";
import { AutocompleteCompanyInput } from "../companies/AutocompleteCompanyInput.tsx";
import { AutocompleteContactInput } from "../contacts/AutocompleteContactInput.tsx";
import type { Deal } from "../types";
import {
  findDealLabel,
  getDealEstimate,
  validateClosingDate,
  validateTwoDecimals,
  validateWholeNumber,
} from "./dealUtils";
import { CLOSED_STAGES } from "./stages";

const validateFee = [minValue(0), maxValue(100), validateTwoDecimals];
const validateTerm = [minValue(1), validateWholeNumber];
const validateEstimate = [minValue(0), validateWholeNumber];

export const DealInputs = () => {
  const isMobile = useIsMobile();
  return (
    <div className="flex flex-col gap-10 p-1">
      <DealInfoInputs />

      <div className={`flex gap-6 ${isMobile ? "flex-col" : "flex-row"}`}>
        <DealLinkedToInputs />
        <Separator orientation={isMobile ? "horizontal" : "vertical"} />
        <DealMiscInputs />
      </div>
    </div>
  );
};

const DealInfoInputs = () => {
  return (
    <div className="flex flex-col gap-4 flex-1">
      <TextInput source="name" validate={required()} helperText={false} />
      <TextInput source="description" multiline rows={3} helperText={false} />
    </div>
  );
};

const DealLinkedToInputs = () => {
  const translate = useTranslate();
  return (
    <div className="flex flex-col gap-4 flex-1">
      <h6 className="text-lg font-semibold">
        {translate("resources.deals.inputs.linked_to")}
      </h6>
      <ReferenceInput source="company_id" reference="companies">
        <AutocompleteCompanyInput
          label="resources.deals.fields.company_id"
          validate={required()}
          modal
        />
      </ReferenceInput>

      <ReferenceArrayInput source="contact_ids" reference="contacts_summary">
        <AutocompleteContactInput label="resources.deals.fields.contact_ids" />
      </ReferenceArrayInput>
    </div>
  );
};

const DealMiscInputs = () => {
  const { dealCategories } = useConfigurationContext();
  const translate = useTranslate();
  const record = useRecordContext<Deal>();
  return (
    <div className="flex flex-col gap-4 flex-1">
      <h6 className="text-lg font-semibold">
        {translate("resources.deals.field_categories.misc")}
      </h6>

      <AutocompleteArrayInput
        source="categories"
        choices={dealCategories}
        optionText="label"
        optionValue="value"
        helperText={false}
      />
      <NumberInput
        source="fee_percent"
        step={0.01}
        validate={validateFee}
        helperText={false}
      />
      <NumberInput
        source="term_months"
        validate={validateTerm}
        helperText={false}
      />
      <NumberInput
        source="amount"
        format={(amount: number | null) =>
          getDealEstimate({ ...record, amount }) ?? ""
        }
        validate={validateEstimate}
        helperText={false}
      />
      <DateInput
        validate={validateClosingDate}
        source="expected_closing_date"
        helperText={false}
      />
      <DealStageInputs />
    </div>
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
        helperText={false}
        validate={required()}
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

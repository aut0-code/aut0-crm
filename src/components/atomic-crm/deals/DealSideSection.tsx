import { Building2, CalendarDays, Handshake, Tag } from "lucide-react";
import { useTranslate } from "ra-core";

import { useAllRecords } from "../companies/useAllRecords";
import {
  SideFilterGroup,
  SideFilterOption,
  SideFilterSelect,
  SideSection,
} from "../layout/side-section";
import { useConfigurationContext } from "../root/ConfigurationContext";
import type { Company } from "../types";
import { AFTER_SIGNING_OPTIONS, EXPECTED_CLOSE_OPTIONS } from "./dealBoard";

const useCompanyChoices = () =>
  useAllRecords<Company>("companies", { filter: {}, columns: ["id", "name"] })
    ?.map(({ id, name }) => ({ id, label: name }))
    .sort((a, b) => a.label.localeCompare(b.label));

const formatCategoryFilter = (category: string) =>
  `{"${category.replace(/["\\]/g, "\\$&")}"}`;

export const DealCompanyFilter = () => {
  const translate = useTranslate();
  const companyChoices = useCompanyChoices();

  return (
    <SideFilterGroup
      icon={Building2}
      label={translate("crm.deals.side.company")}
    >
      <SideFilterSelect
        source="company_id"
        placeholder={translate("crm.deals.side.any_company")}
        choices={companyChoices}
      />
    </SideFilterGroup>
  );
};

export const DealCategoryFilter = () => {
  const translate = useTranslate();
  const { dealCategories } = useConfigurationContext();

  return (
    <SideFilterGroup icon={Tag} label={translate("crm.deals.side.category")}>
      <SideFilterSelect
        source="categories@ov"
        placeholder={translate("crm.deals.side.any_category")}
        choices={dealCategories.map(({ value, label }) => ({
          id: formatCategoryFilter(value),
          label,
        }))}
      />
    </SideFilterGroup>
  );
};

const DealFilterGroups = () => {
  const translate = useTranslate();

  return (
    <>
      <DealCompanyFilter />
      <DealCategoryFilter />

      <SideFilterGroup
        icon={CalendarDays}
        label={translate("crm.deals.side.expected_close")}
      >
        {EXPECTED_CLOSE_OPTIONS.map((option) => (
          <SideFilterOption
            key={option}
            label={translate(`crm.deals.side.expected_close_options.${option}`)}
            value={{ expected_close: option }}
          />
        ))}
      </SideFilterGroup>

      <SideFilterGroup
        icon={Handshake}
        label={translate("crm.deals.side.after_signing")}
      >
        {AFTER_SIGNING_OPTIONS.map((option) => (
          <SideFilterOption
            key={option}
            label={translate(`crm.deals.side.after_signing_options.${option}`)}
            value={{ after_signing: option }}
          />
        ))}
      </SideFilterGroup>
    </>
  );
};

export const DealSideSection = () => {
  const translate = useTranslate();

  return (
    <SideSection
      title={translate("crm.deals.side.title")}
      label={translate("crm.deals.side.label")}
    >
      <DealFilterGroups />
    </SideSection>
  );
};

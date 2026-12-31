import { Building2, Link2, User, Users } from "lucide-react";
import {
  useCanAccess,
  useGetIdentity,
  useListContext,
  useTranslate,
} from "ra-core";

import {
  SideFilterGroup,
  SideFilterOption,
  SideFilterSelect,
  SideSection,
} from "../layout/side-section";
import { useConfigurationContext } from "../root/ConfigurationContext";
import type { Company, Sale } from "../types";
import { sizes } from "./sizes";
import { useAllRecords } from "./useAllRecords";

const useVendorChoices = () => {
  const practices = useAllRecords<Company>("companies", {
    filter: { vendor_arrangement: "outside_vendor" },
    columns: ["id", "vendor_name", "vendor_company_id"],
  });
  const vendors = useAllRecords<Company>("companies", {
    filter: { company_type: "rcm" },
    columns: ["id", "name"],
  });
  if (!practices || !vendors) return undefined;

  const linkedIds = new Set(
    practices.map(({ vendor_company_id }) => vendor_company_id),
  );
  const names = new Set([
    ...practices.flatMap(({ vendor_name }) => vendor_name || []),
    ...vendors.filter(({ id }) => linkedIds.has(id)).map(({ name }) => name),
  ]);
  return [...names]
    .sort((a, b) => a.localeCompare(b))
    .map((name) => ({ id: name, label: name }));
};

const useOtherCompanyManagers = () => {
  const { identity } = useGetIdentity();
  const { filterValues } = useListContext();
  const { canAccess } = useCanAccess({ resource: "sales", action: "list" });
  const enabled = canAccess === true && identity?.id != null;
  const people = useAllRecords<Sale>(
    "sales",
    { filter: { "disabled@neq": true, "id@neq": identity?.id } },
    { enabled },
  );
  const companies = useAllRecords<Company>(
    "companies",
    {
      filter: { "sales_id@neq": identity?.id },
      columns: ["id", "sales_id"],
    },
    { enabled },
  );

  if (!enabled || !people) return [];
  const managerIds = new Set([
    filterValues.sales_id,
    ...(companies ?? []).map(({ sales_id }) => sales_id),
  ]);
  return people
    .filter(({ id }) => managerIds.has(id))
    .sort((a, b) => a.last_name.localeCompare(b.last_name));
};

export const CompanyFilterGroups = () => {
  const translate = useTranslate();
  const { identity } = useGetIdentity();
  const { companySectors } = useConfigurationContext();
  const vendorChoices = useVendorChoices();
  const otherManagers = useOtherCompanyManagers();

  return (
    <>
      <SideFilterGroup
        icon={Link2}
        label={translate("resources.companies.vendor.title")}
      >
        <SideFilterSelect
          source="vendor_name"
          placeholder={translate("crm.companies.filters.any_vendor")}
          choices={vendorChoices}
          clearKeys={["vendor_arrangement"]}
        />
        <div className="mt-1 flex flex-col gap-[1px]">
          {["not_known", "in_house"].map((arrangement) => (
            <SideFilterOption
              key={arrangement}
              label={translate(
                `resources.companies.vendor_arrangements.${arrangement}`,
              )}
              value={{
                vendor_arrangement: arrangement,
                vendor_name: undefined,
              }}
            />
          ))}
        </div>
      </SideFilterGroup>

      <SideFilterGroup
        icon={Building2}
        label={translate("resources.companies.fields.sector")}
      >
        <SideFilterSelect
          source="sector"
          placeholder={translate("crm.companies.filters.any_sector")}
          choices={companySectors.map(({ value, label }) => ({
            id: value,
            label,
          }))}
        />
      </SideFilterGroup>

      <SideFilterGroup
        icon={User}
        label={translate("resources.companies.fields.size")}
      >
        {sizes.map(({ id }) => (
          <SideFilterOption
            key={id}
            label={translate(`crm.companies.filters.sizes.${id}`)}
            value={{ size: id }}
          />
        ))}
      </SideFilterGroup>

      <SideFilterGroup
        icon={Users}
        label={translate("resources.companies.fields.sales_id")}
      >
        <SideFilterOption
          label={translate("crm.common.me")}
          value={{ sales_id: identity?.id }}
        />
        {otherManagers.map(({ id, first_name, last_name }) => (
          <SideFilterOption
            key={id}
            label={`${first_name} ${last_name}`}
            value={{ sales_id: id }}
          />
        ))}
      </SideFilterGroup>
    </>
  );
};

export const CompanyListFilter = () => {
  const translate = useTranslate();

  return (
    <SideSection
      title={translate("crm.companies.filters.title")}
      label={translate("crm.companies.filters.label")}
    >
      <CompanyFilterGroups />
    </SideSection>
  );
};

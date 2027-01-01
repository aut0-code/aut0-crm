import { useTranslate } from "ra-core";
import type { ComponentProps } from "react";
import { AutocompleteInput } from "@/components/admin/autocomplete-input";
import { ReferenceInput } from "@/components/admin/reference-input";
import { ToggleFilterButton } from "@/components/admin/toggle-filter-button";
import { useIsMobile } from "@/hooks/use-mobile";

import { ownedBy } from "./ownerFilters";
import {
  getSaleName,
  useOtherAccountManagers,
} from "./useOtherAccountManagers";

export const AccountManagerInput = ({
  source = "sales_id",
  label = false,
  modal,
  icon,
}: {
  source?: string;
  alwaysOn?: boolean;
} & Pick<
  ComponentProps<typeof AutocompleteInput>,
  "label" | "modal" | "icon"
>) => {
  const translate = useTranslate();
  const isMobile = useIsMobile();
  return (
    <ReferenceInput
      source={source}
      reference="sales"
      filter={{ "disabled@neq": true }}
      sort={{ field: "last_name", order: "ASC" }}
    >
      <AutocompleteInput
        label={label}
        helperText={false}
        clearable
        modal={modal ?? isMobile}
        icon={icon}
        optionText={getSaleName}
        placeholder={translate("crm.common.account_manager")}
      />
    </ReferenceInput>
  );
};

export const AccountManagerFilter = ({
  className,
  size,
}: {
  className?: string;
  size?: "default" | "sm" | "lg" | "icon" | null;
}) => {
  const sales = useOtherAccountManagers();

  return (
    <>
      {sales.map((sale) => (
        <ToggleFilterButton
          key={sale.id}
          className={className}
          label={<span className="min-w-0 truncate">{getSaleName(sale)}</span>}
          size={size}
          value={ownedBy(sale.id)}
        />
      ))}
    </>
  );
};

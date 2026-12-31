import { Building2, ListFilter } from "lucide-react";
import { useListContext, useTranslate } from "ra-core";

import { CreateButton } from "@/components/admin/create-button";
import { Button } from "@/components/ui/button";

import { DataImportButton } from "../dataImport/DataImportButton";
import { EmptyState } from "../misc/redesign";

export const CompanyEmpty = () => {
  const translate = useTranslate();
  return (
    <EmptyState
      icon={Building2}
      title={translate("crm.companies.empty.title")}
      description={translate("crm.companies.empty.description")}
      actions={
        <>
          <DataImportButton
            resource="companies"
            variant="default"
            label={translate("resources.companies.import.title")}
          />
          <CreateButton label={translate("crm.companies.new")} />
        </>
      }
    />
  );
};

export const CompanyNoMatch = () => {
  const translate = useTranslate();
  const { setFilters } = useListContext();
  return (
    <EmptyState
      icon={ListFilter}
      title={translate("crm.companies.no_match.title")}
      description={translate("crm.companies.no_match.description")}
      actions={
        <Button variant="outline" onClick={() => setFilters({})}>
          {translate("crm.companies.no_match.clear")}
        </Button>
      }
    />
  );
};

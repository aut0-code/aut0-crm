import { ListFilter, RefreshCw, Stethoscope } from "lucide-react";
import { useListContext, useTranslate } from "ra-core";

import { CreateButton } from "@/components/admin/create-button";
import { Button } from "@/components/ui/button";

import { DataImportButton } from "../dataImport/DataImportButton";
import { AlertBanner, EmptyState } from "../misc/redesign";

export const ContactListEmpty = () => {
  const translate = useTranslate();
  return (
    <EmptyState
      data-region="no-contacts-yet"
      className="max-w-[432px]"
      icon={Stethoscope}
      title={translate("crm.contacts.empty.title")}
      description={translate("crm.contacts.empty.description")}
      actions={
        <>
          <DataImportButton
            resource="contacts"
            variant="default"
            label={translate("resources.contacts.import.title")}
          />
          <CreateButton label={translate("crm.contacts.new")} />
        </>
      }
    />
  );
};

export const ContactListNoMatch = ({ onClear }: { onClear: () => void }) => {
  const translate = useTranslate();
  return (
    <EmptyState
      data-region="filters-match-nothing"
      className="max-w-[432px]"
      icon={ListFilter}
      title={translate("crm.contacts.no_match.title")}
      description={translate("crm.contacts.no_match.description")}
      actions={
        <Button variant="outline" onClick={onClear}>
          {translate("crm.contacts.no_match.clear")}
        </Button>
      }
    />
  );
};

export const ContactListLoadError = () => {
  const translate = useTranslate();
  const { refetch } = useListContext();
  return (
    <AlertBanner
      tone="error"
      action={
        <Button variant="outline" onClick={() => refetch()}>
          <RefreshCw />
          {translate("crm.common.retry")}
        </Button>
      }
    >
      {translate("crm.contacts.load_error")}
    </AlertBanner>
  );
};

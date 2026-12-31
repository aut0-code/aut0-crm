import { Download } from "lucide-react";
import { useRecordContext, useTranslate } from "ra-core";
import { Button } from "@/components/ui/button";
import type { Contact } from "../types";
import { useExportVCard } from "./useExportVCard";

export const ExportVCardButton = () => {
  const contact = useRecordContext<Contact>();
  const translate = useTranslate();
  const handleExport = useExportVCard(contact);

  if (!contact) return null;

  return (
    <Button
      variant="outline"
      size="sm"
      onClick={handleExport}
      className="h-6 cursor-pointer"
    >
      <Download className="w-4 h-4" />
      {translate("resources.contacts.action.export_vcard", {
        _: "Export to vCard",
      })}
    </Button>
  );
};

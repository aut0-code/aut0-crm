import { Upload } from "lucide-react";
import { useTranslate } from "ra-core";
import type { ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { useDataImportContext } from "./DataImportProvider";
import type { ImportableResourceName } from "./useImportableResources";

/**
 * Imports a CSV file into the CRM. Given a `resource`, it imports into that one
 * and the dialog opens without a resource dropdown; otherwise the dialog offers
 * every importable resource.
 */
export const DataImportButton = ({
  resource,
  label,
  variant = "outline",
  className,
  onClick,
  ...props
}: {
  resource?: ImportableResourceName;
  label?: string;
} & Omit<
  ComponentProps<typeof Button>,
  "children" | "disabled" | "resource" | "title"
>) => {
  const translate = useTranslate();
  const { resources, isImporting, openDialog } = useDataImportContext();
  const available = resource
    ? resources.filter(({ name }) => name === resource)
    : resources;

  // The resource may not be registered in this Admin
  if (!available.length) return null;

  return (
    <Button
      {...props}
      variant={variant}
      onClick={(event) => {
        onClick?.(event);
        openDialog(resource);
      }}
      disabled={isImporting}
      title={isImporting ? translate("crm.data_import.in_progress") : undefined}
      className={cn("flex items-center gap-2 cursor-pointer", className)}
    >
      <Upload />{" "}
      {label ??
        translate(
          resource ? "crm.data_import.button" : "crm.data_import.title",
        )}
    </Button>
  );
};

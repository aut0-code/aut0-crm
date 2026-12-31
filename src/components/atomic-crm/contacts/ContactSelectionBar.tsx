import { Trash2, X } from "lucide-react";
import { useListContext, useTranslate } from "ra-core";

import { BulkDeleteButton } from "@/components/admin/bulk-delete-button";
import { BulkExportButton } from "@/components/admin/bulk-export-button";
import { SelectAllButton } from "@/components/admin/select-all-button";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import type { Contact } from "../types";
import { BulkTagButton } from "./BulkTagButton";

const SELECTION_BUTTON =
  "h-9 gap-[7px] border-white/35 bg-transparent px-3.5 text-white hover:bg-white/10 focus-visible:outline-white aria-expanded:bg-white/10";

export const ContactSelectionBar = () => {
  const translate = useTranslate();
  const {
    data = [],
    onUnselectItems,
    selectedIds,
    total = 0,
  } = useListContext<Contact>();

  if (!selectedIds.length) return null;

  const isPageSelected = data.every(({ id }) => selectedIds.includes(id));
  const canSelectMore = isPageSelected && selectedIds.length < total;

  return (
    <div
      role="toolbar"
      aria-label={translate("crm.contacts.selection.label", {
        smart_count: selectedIds.length,
      })}
      data-region="contacts-selected-floats-at-the-bottom-of-the-li"
      className="sticky bottom-6 z-10 mx-auto flex w-fit max-w-full min-w-[min(100%,552px)] flex-wrap items-center gap-2 rounded-xl bg-sidebar-gradient py-2.5 pr-3 pl-[18px] text-[15px] leading-[1.45] text-white shadow-lifted"
    >
      <span className="pr-2 font-medium">
        {translate("crm.contacts.selection.count", {
          smart_count: selectedIds.length,
        })}
      </span>
      {canSelectMore && <SelectAllButton className={SELECTION_BUTTON} />}
      <BulkTagButton className={SELECTION_BUTTON} />
      <BulkExportButton className={SELECTION_BUTTON} />
      <BulkDeleteButton className={SELECTION_BUTTON} icon={<Trash2 />} />
      <Button
        variant="outline"
        size="icon"
        className={cn(SELECTION_BUTTON, "px-0")}
        aria-label={translate("crm.contacts.selection.clear")}
        onClick={() => onUnselectItems()}
      >
        <X />
      </Button>
    </div>
  );
};

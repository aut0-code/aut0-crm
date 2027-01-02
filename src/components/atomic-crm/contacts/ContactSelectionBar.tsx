import { Send, Trash2, X } from "lucide-react";
import { useGetList, useListContext, useTranslate } from "ra-core";
import { Link } from "react-router";

import { BulkDeleteButton } from "@/components/admin/bulk-delete-button";
import { BulkExportButton } from "@/components/admin/bulk-export-button";
import { SelectAllButton } from "@/components/admin/select-all-button";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { isSupabaseBackend } from "../companies/useAccountLinks";
import type { Contact } from "../types";
import { BulkAssignButton, BulkAssignFailure } from "./BulkAssignButton";
import { BulkTagButton } from "./BulkTagButton";
import { type BulkAssign, useBulkAssign } from "./useBulkAssign";

const SELECTION_BUTTON =
  "h-9 gap-[7px] border-white/35 bg-transparent px-3.5 text-white hover:bg-white/10 focus-visible:outline-white aria-expanded:bg-white/10";

// A longer address can exceed what browsers and servers accept.
const MAX_IDS_IN_ADDRESS = 200;

const useCanSelectMore = () => {
  const {
    data = [],
    filterValues,
    isPlaceholderData,
    selectedIds,
    total = 0,
  } = useListContext<Contact>();
  const isSelected = ({ id }: Contact) => selectedIds.includes(id);
  const isPageSelected =
    !isPlaceholderData && data.length < total && data.every(isSelected);
  // The selection can include contacts that the filters hide, so a count this high does not prove that every match is selected.
  const isCountEnough = selectedIds.length >= total;
  const { data: matches, error } = useGetList<Contact>(
    "contacts",
    { filter: filterValues, pagination: { page: 1, perPage: total } },
    { enabled: isPageSelected && isCountEnough },
  );

  if (!isPageSelected) return false;
  if (!isCountEnough || error) return true;
  return matches !== undefined && !matches.every(isSelected);
};

export const ContactSelectionBar = () => {
  const { selectedIds } = useListContext<Contact>();
  // Kept here because the bar unmounts when the selection is cleared during an assignment.
  const bulkAssign = useBulkAssign();
  return selectedIds.length ? (
    <SelectedContactsBar bulkAssign={bulkAssign} />
  ) : null;
};

const SelectedContactsBar = ({ bulkAssign }: { bulkAssign: BulkAssign }) => {
  const translate = useTranslate();
  const { onUnselectItems, selectedIds } = useListContext<Contact>();
  const canSelectMore = useCanSelectMore();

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
      <BulkAssignButton
        className={SELECTION_BUTTON}
        assignSelection={bulkAssign.assignSelection}
        isAssigning={bulkAssign.isAssigning}
      />
      {isSupabaseBackend() && <StartCampaignLink />}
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
      <BulkAssignFailure
        className={SELECTION_BUTTON}
        retryFailed={bulkAssign.retryFailed}
        failure={bulkAssign.failure}
        isAssigning={bulkAssign.isAssigning}
      />
    </div>
  );
};

const StartCampaignLink = () => {
  const translate = useTranslate();
  const { selectedIds } = useListContext<Contact>();
  const isShort = selectedIds.length <= MAX_IDS_IN_ADDRESS;
  return (
    <Link
      to={{
        pathname: "/campaigns/create",
        search: isShort ? `?contacts=${selectedIds.join(",")}` : "",
      }}
      state={isShort ? undefined : { selectedContactIds: selectedIds }}
      className={cn(buttonVariants({ variant: "outline" }), SELECTION_BUTTON)}
    >
      <Send />
      {translate("crm.contacts.selection.start_campaign")}
    </Link>
  );
};

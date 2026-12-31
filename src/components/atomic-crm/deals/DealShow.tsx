import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArchiveRestore, SearchX } from "lucide-react";
import {
  HttpError,
  ShowBase,
  useDataProvider,
  useNotify,
  useRedirect,
  useRefresh,
  useShowContext,
  useTranslate,
} from "ra-core";
import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router";
import { DeleteButton } from "@/components/admin/delete-button";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent } from "@/components/ui/sheet";

import { AlertBanner, EmptyState, ListSkeleton } from "../misc/redesign";
import { useConfigurationContext } from "../root/ConfigurationContext";
import type { Deal } from "../types";
import { DealDetails } from "./DealDetails";
import { DealNotes } from "./DealNotes";
import { DealOutcome } from "./DealOutcome";
import { DealParticipants } from "./DealParticipants";
import { DealSheetHeader } from "./DealSheetHeader";
import { DealStageActions } from "./DealStageActions";
import { findDealLabel } from "./dealUtils";

const findDealCard = (id?: string) =>
  id &&
  document.querySelector<HTMLElement>(
    `[data-rfd-drag-handle-draggable-id="${CSS.escape(id)}"]`,
  );

export const DealShow = ({ open, id }: { open: boolean; id?: string }) => {
  const redirect = useRedirect();
  const { pathname } = useLocation();
  const sheetRef = useRef<HTMLDivElement>(null);
  const [lastOpenId, setLastOpenId] = useState(id);
  if (id && id !== lastOpenId) setLastOpenId(id);

  const handleClose = () => {
    redirect("/deals", undefined, undefined, undefined, {
      _scrollToTop: false,
    });
  };

  return (
    <Sheet open={open} onOpenChange={(open) => !open && handleClose()}>
      <SheetContent
        ref={sheetRef}
        data-region="sheet"
        showCloseButton={false}
        initialFocus={sheetRef}
        finalFocus={() =>
          pathname === "/deals" && (findDealCard(lastOpenId) || true)
        }
        overlayClassName="bg-scrim supports-backdrop-filter:backdrop-blur-none"
        className="gap-0 overflow-y-auto p-0 text-[14.5px] leading-[1.45] outline-none data-[side=right]:w-full data-[side=right]:rounded-none data-[side=right]:border-0 data-[side=right]:sm:max-w-none data-[side=right]:md:w-[600px]"
      >
        {lastOpenId ? (
          <ShowBase id={lastOpenId} queryOptions={{ onError: () => {} }}>
            <DealShowContent />
          </ShowBase>
        ) : null}
      </SheetContent>
    </Sheet>
  );
};

const DealShowContent = () => {
  const { record, error } = useShowContext<Deal>();
  // The board fills the cache, so a deal that no longer exists can still have a record here.
  const deal = isNotFoundError(error) ? undefined : record;

  return (
    <>
      <DealSheetHeader deal={deal} />
      <div className="min-h-1/2 flex-1 overflow-x-hidden overflow-y-auto px-4 py-6 wrap-break-word md:px-7">
        {deal ? <DealBody record={deal} /> : <DealUnavailable />}
      </div>
    </>
  );
};

const NOT_FOUND_STATUSES = [404, 406];

const isNotFoundError = (error: unknown) =>
  error instanceof HttpError && NOT_FOUND_STATUSES.includes(error.status);

const DealUnavailable = () => {
  const translate = useTranslate();
  const { error, refetch } = useShowContext<Deal>();

  if (!error)
    return <ListSkeleton aria-label={translate("crm.deals.sheet.loading")} />;
  if (isNotFoundError(error)) return <DealNotFound />;
  return (
    <AlertBanner
      tone="error"
      action={
        <Button variant="outline" onClick={() => refetch()}>
          {translate("crm.common.retry")}
        </Button>
      }
    >
      {translate("crm.deals.sheet.load_error")}
    </AlertBanner>
  );
};

const DealNotFound = () => {
  const translate = useTranslate();
  const queryClient = useQueryClient();

  // Refreshes the board on the way out, because it can still show the deal's card.
  useEffect(
    () => () => {
      queryClient.invalidateQueries({ queryKey: ["deals", "getList"] });
    },
    [queryClient],
  );

  return (
    <EmptyState
      icon={SearchX}
      title={translate("crm.deals.sheet.not_found_title")}
      description={translate("crm.deals.sheet.not_found_description")}
    />
  );
};

const DealBody = ({ record }: { record: Deal }) => {
  const translate = useTranslate();
  const { dealStages } = useConfigurationContext();

  return (
    <div className="flex flex-col gap-[26px]">
      {record.archived_at ? <ArchivedBanner record={record} /> : null}
      {/* The margin puts the regions below at the design's subpixel offset until later parts of #496 replace this block. */}
      <div className="-mb-[0.265625px] flex flex-col">
        <span className="text-xs text-muted-foreground tracking-wide">
          {translate("resources.deals.fields.stage")}
        </span>
        <DealStageActions
          deal={record}
          stageLabel={findDealLabel(dealStages, record.stage)}
        />
      </div>
      <DealOutcome deal={record} />
      <DealDetails deal={record} />
      <DealParticipants key={record.id} deal={record} />
      <DealNotes deal={record} />
    </div>
  );
};

const ArchivedBanner = ({ record }: { record: Deal }) => {
  const translate = useTranslate();
  return (
    <AlertBanner
      tone="warning"
      action={
        <div className="flex flex-wrap gap-2">
          <UnarchiveButton record={record} />
          <DeleteButton />
        </div>
      }
    >
      {translate("resources.deals.archived.title")}
    </AlertBanner>
  );
};

const UnarchiveButton = ({ record }: { record: Deal }) => {
  const translate = useTranslate();
  const dataProvider = useDataProvider();
  const redirect = useRedirect();
  const notify = useNotify();
  const refresh = useRefresh();

  const { mutate } = useMutation({
    mutationFn: () => dataProvider.unarchiveDeal(record),
    onSuccess: () => {
      redirect("list", "deals");
      notify("resources.deals.unarchived.success", {
        type: "info",
        undoable: false,
      });
      refresh();
    },
    onError: () => {
      notify("resources.deals.unarchived.error", {
        type: "error",
      });
    },
  });

  const handleClick = () => {
    mutate();
  };

  return (
    <Button onClick={handleClick} variant="outline">
      <ArchiveRestore />
      {translate("resources.deals.unarchived.action")}
    </Button>
  );
};

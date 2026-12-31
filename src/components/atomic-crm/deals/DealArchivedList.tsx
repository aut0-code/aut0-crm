import { Archive, RefreshCw } from "lucide-react";
import { useGetList, useLocaleState, useTranslate } from "ra-core";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";

import { AlertBanner, EmptyState, ListSkeleton } from "../misc/redesign";
import type { Deal } from "../types";
import { DealCardContent } from "./DealCard";
import { getRelativeTimeString } from "./dealUtils";

export const DealArchivedList = () => {
  const translate = useTranslate();
  const [isOpen, setIsOpen] = useState(false);

  return (
    <>
      <Button
        variant="ghost"
        onClick={() => setIsOpen(true)}
        className="ml-auto"
      >
        <Archive />
        {translate("crm.deals.list.archived.trigger")}
      </Button>
      <DealArchivedDialog open={isOpen} onOpenChange={setIsOpen} />
    </>
  );
};

export const DealArchivedDialog = ({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) => {
  const translate = useTranslate();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="lg:max-w-4xl overflow-y-auto max-h-9/10 top-1/20 translate-y-0">
        <DialogTitle>
          {translate("resources.deals.archived.list_title")}
        </DialogTitle>
        <ArchivedDeals />
      </DialogContent>
    </Dialog>
  );
};

const ArchivedDeals = () => {
  const translate = useTranslate();
  const [locale = "en"] = useLocaleState();
  const { data, error, refetch } = useGetList<Deal>("deals", {
    pagination: { page: 1, perPage: 1000 },
    sort: { field: "archived_at", order: "DESC" },
    filter: { "archived_at@not.is": null },
  });

  if (error && !data)
    return (
      <AlertBanner
        tone="error"
        action={
          <Button variant="secondary" onClick={() => refetch()}>
            <RefreshCw />
            {translate("crm.common.retry")}
          </Button>
        }
      >
        {translate("crm.deals.list.archived.load_error")}
      </AlertBanner>
    );
  if (!data)
    return <ListSkeleton aria-label={translate("crm.common.loading")} />;
  if (!data.length)
    return (
      <EmptyState
        icon={Archive}
        title={translate("crm.deals.list.archived.empty_title")}
        description={translate("crm.deals.list.archived.empty_description")}
      />
    );

  return (
    <div className="flex flex-col gap-8">
      {Object.entries(groupByArchiveDate(data)).map(([date, deals]) => (
        <div key={date} className="flex flex-col gap-4">
          <h4 className="font-bold">{getRelativeTimeString(date, locale)}</h4>
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-8">
            {deals.map((deal) => (
              <div key={deal.id}>
                <DealCardContent deal={deal} />
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
};

const groupByArchiveDate = (deals: Deal[]) =>
  deals.reduce<Record<string, Deal[]>>((groups, deal) => {
    const date = new Date(deal.archived_at!).toDateString();
    return { ...groups, [date]: [...(groups[date] ?? []), deal] };
  }, {});

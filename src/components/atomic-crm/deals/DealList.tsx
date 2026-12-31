import isEqual from "lodash/isEqual";
import omit from "lodash/omit";
import pick from "lodash/pick";
import { Plus, RefreshCw } from "lucide-react";
import {
  ListBase,
  useGetIdentity,
  useListContext,
  useListFilterContext,
  useTranslate,
  type Identifier,
} from "ra-core";
import { useRef } from "react";
import { Link, matchPath, useLocation } from "react-router";
import { ExportButton } from "@/components/admin/export-button";
import { Button, buttonVariants } from "@/components/ui/button";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";

import { MobileContent } from "../layout/MobileContent";
import MobileHeader from "../layout/MobileHeader";
import { DataImportButton } from "../dataImport/DataImportButton";
import { AlertBanner, ListSkeleton } from "../misc/redesign";
import { PageTitle } from "../misc/redesign/PageTitle";
import { SegmentedControl } from "../misc/redesign/SegmentedControl";
import type { Deal } from "../types";
import { countOpenDeals, DEAL_SIDE_FILTER_KEYS } from "./dealBoard";
import { DealArchivedList } from "./DealArchivedList";
import { DealCreate } from "./DealCreate";
import { DealEdit } from "./DealEdit";
import { DealEmpty } from "./DealEmpty";
import { DealListContent } from "./DealListContent";
import { DealShow } from "./DealShow";
import { DealSideSection } from "./DealSideSection";

const DealList = () => {
  const { identity } = useGetIdentity();
  const translate = useTranslate();
  const isMobile = useIsMobile();

  if (!identity) return null;

  const list = (
    // The store key leaves behind values saved by filters the page no longer shows
    <ListBase
      perPage={100}
      filter={{ "archived_at@is": null }}
      sort={{ field: "index", order: "DESC" }}
      storeKey="deals.board"
    >
      <DealSideSection />
      <div className="flex flex-col gap-6">
        {isMobile ? (
          <div className="flex flex-wrap gap-2">
            <DataImportButton resource="deals" />
            <DealActions />
          </div>
        ) : (
          <DealTitle />
        )}
        <DealFilters viewerId={identity.id} />
        <DealLayout />
      </div>
    </ListBase>
  );
  if (!isMobile) return list;
  return (
    <>
      <MobileHeader>
        <h1 className="text-xl font-semibold">
          {translate("resources.deals.name", { smart_count: 2 })}
        </h1>
      </MobileHeader>
      <MobileContent>{list}</MobileContent>
    </>
  );
};

const DealTitle = () => {
  const translate = useTranslate();
  const { data, total } = useListContext<Deal>();

  const getSubtitle = () => {
    if (!data || total == null) return null;
    const count = translate("resources.deals.deal_count", {
      smart_count: total,
    });
    if (total > data.length) return count;
    const open = translate("crm.deals.list.open", {
      smart_count: countOpenDeals(data),
    });
    return translate("crm.deals.list.summary", { count, open });
  };

  return (
    <PageTitle
      data-region="title"
      title={translate("crm.deals.title")}
      subtitle={getSubtitle()}
      actions={<DealActions />}
    />
  );
};

const DealActions = () => {
  const translate = useTranslate();
  return (
    <>
      <ExportButton />
      <Link to="/deals/create" className={cn(buttonVariants())}>
        <Plus />
        {translate("crm.deals.list.new")}
      </Link>
    </>
  );
};

const DealFilters = ({ viewerId }: { viewerId: Identifier }) => {
  const translate = useTranslate();
  const { filterValues, setFilters } = useListFilterContext();
  const isMobile = useIsMobile();
  const mine = { sales_id: viewerId };
  // Phones have no side menu, so none of its filters has a control there
  const sideFilterKeys = isMobile ? [] : DEAL_SIDE_FILTER_KEYS;
  const otherFilters = omit(filterValues, sideFilterKeys);

  // A link can carry a filter that has no control. Neither option is then
  // selected, and pressing one drops that filter.
  const getSelected = () => {
    if (isEqual(otherFilters, {})) return "all";
    if (isEqual(otherFilters, mine)) return "mine";
    return "other";
  };

  return (
    <div
      data-region="filters"
      className="flex flex-wrap items-center gap-[10px]"
    >
      <SegmentedControl
        options={[
          { value: "all", label: translate("crm.deals.list.all") },
          { value: "mine", label: translate("crm.deals.list.mine") },
        ]}
        value={getSelected()}
        onChange={(owner) =>
          setFilters({
            ...pick(filterValues, sideFilterKeys),
            ...(owner === "mine" && mine),
          })
        }
      />
      <DealArchivedList />
    </div>
  );
};

const DealLayout = () => {
  const containerRef = useRef<HTMLDivElement>(null);
  return (
    <div ref={containerRef} tabIndex={-1} className="w-full outline-none">
      <DealLayoutContent
        keepFocusOnPage={() => containerRef.current?.focus()}
      />
    </div>
  );
};

const DealLayoutContent = ({
  keepFocusOnPage,
}: {
  keepFocusOnPage: () => void;
}) => {
  const translate = useTranslate();
  const location = useLocation();
  const matchCreate = matchPath("/deals/create", location.pathname);
  const matchShow = matchPath("/deals/:id/show", location.pathname);
  const matchEdit = matchPath("/deals/:id", location.pathname);

  const { data, error, isPending, filterValues, refetch } = useListContext();
  const hasFilters = filterValues && Object.keys(filterValues).length > 0;

  if (isPending)
    return <ListSkeleton aria-label={translate("crm.common.loading")} />;
  if (error && !data)
    return (
      <AlertBanner
        tone="error"
        action={
          <Button
            variant="secondary"
            onClick={() => {
              keepFocusOnPage();
              refetch();
            }}
          >
            <RefreshCw />
            {translate("crm.common.retry")}
          </Button>
        }
      >
        {translate("resources.deals.load_error")}
      </AlertBanner>
    );
  if (!data?.length && !hasFilters)
    return (
      <DealEmpty>
        <DealShow open={!!matchShow} id={matchShow?.params.id} />
      </DealEmpty>
    );

  return (
    <>
      <DealListContent />
      <DealCreate open={!!matchCreate} />
      <DealEdit open={!!matchEdit && !matchCreate} id={matchEdit?.params.id} />
      <DealShow open={!!matchShow} id={matchShow?.params.id} />
    </>
  );
};

export default DealList;

import isPlainObject from "lodash/isPlainObject";
import {
  Archive,
  Handshake,
  ListFilter,
  Plus,
  RefreshCw,
  User,
} from "lucide-react";
import {
  ListBase,
  parseQueryFromLocation,
  useGetIdentity,
  useListContext,
  useLocaleState,
  useRedirect,
  useStoreContext,
  useTranslate,
  type Identifier,
} from "ra-core";
import { useEffect, useRef, useState } from "react";
import { matchPath, useLocation, useSearchParams } from "react-router";

import { ExportButton } from "@/components/admin/export-button";
import { Button } from "@/components/ui/button";
import { SheetClose } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";

import { DataImportButton } from "../dataImport/DataImportButton";
import { MobileContent } from "../layout/MobileContent";
import MobileHeader from "../layout/MobileHeader";
import {
  SideFilterGroup,
  SideFilterOption,
  SideFiltersInSheet,
} from "../layout/side-section";
import { AlertBanner, EmptyState, ListSkeleton } from "../misc/redesign";
import { ResponsiveFilters } from "../misc/ResponsiveFilters";
import { useConfigurationContext } from "../root/ConfigurationContext";
import type { Deal, DealStage } from "../types";
import { formatEstimate, summarizeEstimates } from "./dealBoard";
import { DealArchivedDialog } from "./DealArchivedList";
import { DealCardLink } from "./DealCard";
import { DealCreate } from "./DealCreate";
import { DealEdit } from "./DealEdit";
import { DealEmpty } from "./DealEmpty";
import { DealShow } from "./DealShow";
import { DealCategoryFilter, DealCompanyFilter } from "./DealSideSection";
import { getDealsByStage, getShownStages } from "./stages";

const LIST_PATH = "/deals";
const STAGE_PARAM = "stage";
const FILTER_PARAM = "filter";
const STORE_KEY = "deals.phone";
const DEALS_PER_PAGE = 100;
const DEALS_SORT = { field: "index", order: "DESC" } as const;
const FIRST_OPEN_STAGE = "in-discussion";
const NO_FILTERS_OUTSIDE_SHEET: string[] = [];

const errorShownInListOptions = { onError: () => {} };

const DealListMobile = () => {
  const { identity } = useGetIdentity();
  const isFilterReady = useFilterFromAddress();

  if (!identity || !isFilterReady) return null;

  return (
    // Filters kept in the URL would replace the stage there.
    <ListBase
      perPage={DEALS_PER_PAGE}
      filter={{ "archived_at@is": null }}
      sort={DEALS_SORT}
      storeKey={STORE_KEY}
      disableSyncWithLocation
      queryOptions={errorShownInListOptions}
    >
      <DealHeader viewerId={identity.id} />
      <DealScreen />
    </ListBase>
  );
};

// A saved link carries its filter in the address. Moves it to the store, where
// the list keeps its filters, before the list loads any deal.
const useFilterFromAddress = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const store = useStoreContext();
  const hasFilter = searchParams.has(FILTER_PARAM);

  useEffect(() => {
    if (!hasFilter) return;
    const { filter } = parseQueryFromLocation({
      search: searchParams.toString(),
    });
    if (isPlainObject(filter)) {
      store.setItem(STORE_KEY, {
        filter,
        displayedFilters: {},
        page: 1,
        perPage: DEALS_PER_PAGE,
        sort: DEALS_SORT.field,
        order: DEALS_SORT.order,
      });
    }
    const stage = searchParams.get(STAGE_PARAM);
    setSearchParams(stage ? { [STAGE_PARAM]: stage } : {}, { replace: true });
  }, [hasFilter, searchParams, setSearchParams, store]);

  return !hasFilter;
};

const DealHeader = ({ viewerId }: { viewerId: Identifier }) => {
  const translate = useTranslate();
  const [isArchiveOpen, setIsArchiveOpen] = useState(false);
  return (
    <MobileHeader hasSearch={false}>
      <h1 className="flex-1 text-[21px] font-semibold tracking-[-0.01em]">
        {translate("crm.deals.title")}
      </h1>
      <ResponsiveFilters
        outsideFilters={NO_FILTERS_OUTSIDE_SHEET}
        triggerAndSheetTitle={translate("crm.deals.side.title")}
        sheetActions={
          <DealSheetActions openArchive={() => setIsArchiveOpen(true)} />
        }
      >
        <SideFiltersInSheet>
          <DealCompanyFilter />
          <DealCategoryFilter />
          <SideFilterGroup
            icon={User}
            label={translate("crm.common.account_manager")}
          >
            <SideFilterOption
              label={translate("crm.deals.list.mine")}
              value={{ sales_id: viewerId }}
            />
          </SideFilterGroup>
        </SideFiltersInSheet>
      </ResponsiveFilters>
      <DealArchivedDialog
        open={isArchiveOpen}
        onOpenChange={setIsArchiveOpen}
      />
    </MobileHeader>
  );
};

// The approved phone screen has no toolbar, and phones have no user menu
const DealSheetActions = ({ openArchive }: { openArchive: () => void }) => {
  const translate = useTranslate();
  const redirect = useRedirect();
  return (
    <div className="flex flex-col gap-3 *:min-h-11">
      <SheetClose
        render={
          <Button
            variant="outline"
            onClick={() => redirect("create", "deals")}
          />
        }
      >
        <Plus />
        {translate("crm.deals.list.new")}
      </SheetClose>
      <SheetClose render={<DataImportButton resource="deals" />} />
      <ExportButton />
      <SheetClose render={<Button variant="outline" onClick={openArchive} />}>
        <Archive />
        {translate("crm.deals.list.archived.trigger")}
      </SheetClose>
    </div>
  );
};

const useStageBehindOpenDeal = () => {
  const { pathname } = useLocation();
  const [searchParams] = useSearchParams();
  const addressStage = searchParams.get(STAGE_PARAM);
  const [listedStage, setListedStage] = useState(addressStage);
  if (pathname === LIST_PATH && addressStage !== listedStage) {
    setListedStage(addressStage);
  }
  return listedStage;
};

const DealScreen = () => {
  const { pathname } = useLocation();
  const contentRef = useRef<HTMLDivElement>(null);
  const listedStage = useStageBehindOpenDeal();
  const { data, error, filterValues, isPending } = useListContext<Deal>();

  const closeTo = listedStage
    ? `${LIST_PATH}?${new URLSearchParams({ [STAGE_PARAM]: listedStage })}`
    : LIST_PATH;
  const matchCreate = matchPath("/deals/create", pathname);
  const matchShow = matchPath("/deals/:id/show", pathname);
  const matchEdit = matchPath("/deals/:id", pathname);
  const isEmpty =
    !isPending && !error && !data.length && !Object.keys(filterValues).length;
  const dealShow = (
    <DealShow open={!!matchShow} id={matchShow?.params.id} closeTo={closeTo} />
  );

  return (
    <MobileContent>
      <div
        ref={contentRef}
        tabIndex={-1}
        className="flex flex-col gap-4 text-[15px] leading-[1.45] outline-none"
      >
        {isEmpty ? (
          <DealEmpty>{dealShow}</DealEmpty>
        ) : (
          <>
            <DealStages
              listedStage={listedStage}
              keepFocusOnPage={() => contentRef.current?.focus()}
            />
            <DealCreate open={!!matchCreate} />
            <DealEdit
              open={!!matchEdit && !matchCreate}
              id={matchEdit?.params.id}
            />
            {dealShow}
          </>
        )}
      </div>
    </MobileContent>
  );
};

const DealStages = ({
  listedStage,
  keepFocusOnPage,
}: {
  listedStage: string | null;
  keepFocusOnPage: () => void;
}) => {
  const translate = useTranslate();
  const { dealStages } = useConfigurationContext();
  const { data, error, isPending, refetch, setFilters, total } =
    useListContext<Deal>();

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

  const stages = getShownStages(data, dealStages);
  const dealsByStage = getDealsByStage(data, dealStages);
  const selected =
    [listedStage, FIRST_OPEN_STAGE].find((value) =>
      stages.some((stage) => stage.value === value),
    ) ?? stages[0]?.value;
  const deals = selected ? dealsByStage[selected] : [];
  const isPartial = total != null && data.length < total;

  const getContent = () => {
    if (!data.length)
      return (
        <EmptyState
          icon={ListFilter}
          title={translate("crm.deals.phone.no_match")}
          description={translate("crm.deals.phone.no_match_description")}
          actions={
            <Button
              variant="secondary"
              onClick={() => {
                keepFocusOnPage();
                setFilters({}, []);
              }}
            >
              {translate("ra.navigation.clear_filters")}
            </Button>
          }
        />
      );
    if (!deals.length)
      return (
        <EmptyState
          icon={Handshake}
          title={translate("crm.deals.phone.empty_stage")}
          description={translate("crm.deals.phone.empty_stage_description")}
        />
      );
    return (
      <>
        <StageSummary stage={selected} deals={deals} isPartial={isPartial} />
        {deals.map((deal) => (
          <DealCardLink key={deal.id} deal={deal} />
        ))}
      </>
    );
  };

  return (
    <>
      {isPartial && (
        <p className="text-sm text-muted-foreground">
          {translate("resources.deals.truncated", {
            loaded: data.length,
            total,
          })}
        </p>
      )}
      <StageSwitch
        stages={stages}
        selected={selected}
        countOf={(stage) => dealsByStage[stage].length}
      />
      {getContent()}
    </>
  );
};

const StageSwitch = ({
  stages,
  selected,
  countOf,
}: {
  stages: DealStage[];
  selected: string;
  countOf: (stage: string) => number;
}) => {
  const translate = useTranslate();
  const [, setSearchParams] = useSearchParams();
  return (
    <div
      role="group"
      aria-label={translate("resources.deals.fields.stage")}
      data-region="stage-switch"
      className="flex flex-wrap gap-2"
    >
      {stages.map(({ value, label }) => (
        <button
          key={value}
          type="button"
          aria-pressed={value === selected}
          onClick={() => {
            if (value !== selected) setSearchParams({ [STAGE_PARAM]: value });
          }}
          className={cn(
            "min-h-11 max-w-full rounded-full border px-3.5 text-[14px] leading-[normal] font-medium outline-offset-2 outline-ring focus-visible:outline-2",
            value === selected
              ? "border-primary bg-primary text-primary-foreground"
              : "border-input bg-card text-foreground",
          )}
        >
          {`${label} ${countOf(value)}`}
        </button>
      ))}
    </div>
  );
};

const StageSummary = ({
  stage,
  deals,
  isPartial,
}: {
  stage: string;
  deals: Deal[];
  isPartial: boolean;
}) => {
  const translate = useTranslate();
  const [locale = "en"] = useLocaleState();
  const { currency } = useConfigurationContext();
  const { total, counted, size } = summarizeEstimates(deals);

  const getMessage = () => {
    if (stage === "lost") return "not_counted";
    if (counted === 0) return "no_estimate";
    return counted < size ? "estimate_from" : "estimate";
  };

  return (
    <p className="text-foreground-soft">
      {translate(`crm.deals.phone.${getMessage()}`, {
        deals: translate(
          isPartial
            ? "resources.deals.partial_deal_count"
            : "resources.deals.deal_count",
          { smart_count: size },
        ),
        amount: formatEstimate(total, currency, locale),
        counted,
      })}
    </p>
  );
};

export default DealListMobile;

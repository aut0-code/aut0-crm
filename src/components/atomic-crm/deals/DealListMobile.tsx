import { Handshake, ListFilter, RefreshCw, User } from "lucide-react";
import {
  ListBase,
  useGetIdentity,
  useListContext,
  useLocaleState,
  useTranslate,
  type Identifier,
} from "ra-core";
import { useRef, useState } from "react";
import { matchPath, useLocation, useSearchParams } from "react-router";

import { Button } from "@/components/ui/button";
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
import { DealCardLink } from "./DealCard";
import { DealCreate } from "./DealCreate";
import { DealEdit } from "./DealEdit";
import { DealEmpty } from "./DealEmpty";
import { DealShow } from "./DealShow";
import { DealCategoryFilter, DealCompanyFilter } from "./DealSideSection";
import { getDealsByStage, getShownStages } from "./stages";

const LIST_PATH = "/deals";
const STAGE_PARAM = "stage";
const FIRST_OPEN_STAGE = "in-discussion";
const NO_FILTERS_OUTSIDE_SHEET: string[] = [];

const errorShownInListOptions = { onError: () => {} };

const DealListMobile = () => {
  const { identity } = useGetIdentity();

  if (!identity) return null;

  return (
    // Filters kept in the URL would replace the stage there.
    <ListBase
      perPage={100}
      filter={{ "archived_at@is": null }}
      sort={{ field: "index", order: "DESC" }}
      storeKey="deals.phone"
      disableSyncWithLocation
      queryOptions={errorShownInListOptions}
    >
      <DealHeader viewerId={identity.id} />
      <DealScreen />
    </ListBase>
  );
};

const DealHeader = ({ viewerId }: { viewerId: Identifier }) => {
  const translate = useTranslate();
  return (
    <MobileHeader hasSearch={false}>
      <h1 className="flex-1 text-[21px] font-semibold tracking-[-0.01em]">
        {translate("crm.deals.title")}
      </h1>
      <ResponsiveFilters
        outsideFilters={NO_FILTERS_OUTSIDE_SHEET}
        triggerAndSheetTitle={translate("crm.deals.side.title")}
        // The approved phone screen has no toolbar, and phones have no user menu
        sheetAction={<DataImportButton resource="deals" />}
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
    </MobileHeader>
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
              closeTo={closeTo}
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

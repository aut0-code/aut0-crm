import { RefreshCw } from "lucide-react";
import { useGetList, useLocaleState, useTranslate } from "ra-core";
import { useRef } from "react";
import { Link } from "react-router";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { ACTIVE_DEALS_FILTER } from "../companies/useCompanyDeals";
import { formatEstimate, summarizeEstimates } from "../deals/dealBoard";
import { getDealsByStage, getShownStages } from "../deals/stages";
import { AlertBanner, ListSkeleton } from "../misc/redesign";
import { SectionCard } from "../misc/redesign/SectionCard";
import { useConfigurationContext } from "../root/ConfigurationContext";
import type { Deal, DealStage } from "../types";

const MAX_LOADED_DEALS = 1000;
const BAR_COLORS: Record<string, string> = {
  initial: "bg-selected-border",
  "in-discussion": "bg-brand",
  won: "bg-chip-green-fg",
  lost: "bg-input",
};
const CUSTOM_STAGE_BAR_COLOR = "bg-brand";
const LINK_CLASS = "font-medium text-link no-underline hover:text-brand";

type StageSummary = DealStage & {
  count: number;
  estimate: { total: number; isPartial: boolean; counted: number } | null;
  barPercent: number;
};

const summarizeStages = (
  deals: Deal[],
  dealStages: DealStage[],
): StageSummary[] => {
  const dealsByStage = getDealsByStage(deals, dealStages);
  const largestCount = Math.max(
    ...Object.values(dealsByStage).map(({ length }) => length),
  );
  return getShownStages(deals, dealStages).map((stage) => {
    const { total, counted, size } = summarizeEstimates(
      dealsByStage[stage.value],
    );
    return {
      ...stage,
      count: size,
      estimate:
        stage.value === "lost" || counted === 0
          ? null
          : { total, counted, isPartial: counted < size },
      barPercent: Math.round((size / largestCount) * 100),
    };
  });
};

export const PipelineSummary = () => {
  const translate = useTranslate();
  const { dealStages } = useConfigurationContext();
  const cardRef = useRef<HTMLDivElement>(null);
  const {
    data: deals,
    isPending,
    error,
    refetch,
  } = useGetList<Deal>("deals", {
    pagination: { page: 1, perPage: MAX_LOADED_DEALS },
    sort: { field: "index", order: "ASC" },
    filter: ACTIVE_DEALS_FILTER,
  });

  const retryKeepingFocus = () => {
    cardRef.current?.focus();
    void refetch();
  };

  return (
    <SectionCard
      ref={cardRef}
      tabIndex={-1}
      data-region="pipeline"
      title={translate("crm.today.pipeline.title")}
      action={
        <Link to="/deals" className={LINK_CLASS}>
          {translate("crm.today.pipeline.open_deals")}
        </Link>
      }
      className="outline-none"
    >
      {isPending && (
        <ListSkeleton
          rows={dealStages.length}
          aria-label={translate("crm.today.pipeline.loading")}
          className="border-0 p-0"
        />
      )}
      {error && (
        <AlertBanner
          tone="error"
          className="mt-3"
          action={
            <Button
              type="button"
              variant="secondary"
              onClick={retryKeepingFocus}
            >
              <RefreshCw aria-hidden />
              {translate("crm.common.retry")}
            </Button>
          }
        >
          {translate("crm.today.pipeline.load_error")}
        </AlertBanner>
      )}
      {deals?.length === 0 && (
        <p className="pt-2.5 text-[15px] text-muted-foreground">
          {translate("crm.today.pipeline.empty")}{" "}
          <Link to="/deals/create" className={LINK_CLASS}>
            {translate("crm.today.pipeline.add_deal")}
          </Link>
        </p>
      )}
      {deals && deals.length > 0 && (
        <ul className="flex flex-col gap-[15px] pt-3">
          {summarizeStages(deals, dealStages).map((stage) => (
            <StageRow key={stage.value} stage={stage} />
          ))}
        </ul>
      )}
    </SectionCard>
  );
};

const StageRow = ({ stage }: { stage: StageSummary }) => {
  const translate = useTranslate();
  const [locale = "en"] = useLocaleState();
  const { currency } = useConfigurationContext();
  const { value, label, count, estimate, barPercent } = stage;

  const getSummary = () => {
    const deals = translate("resources.deals.deal_count", {
      smart_count: count,
    });
    if (!estimate) return deals;
    const amount = formatEstimate(estimate.total, currency, locale);
    return estimate.isPartial
      ? translate("crm.today.pipeline.estimate_from", {
          deals,
          amount,
          counted: estimate.counted,
        })
      : translate("crm.today.pipeline.estimate", { deals, amount });
  };

  return (
    <li className="flex flex-col gap-[7px]">
      <div className="flex flex-wrap justify-between gap-x-2">
        <span className="min-w-0 font-medium wrap-anywhere">{label}</span>
        <span className="min-w-0 wrap-anywhere text-foreground-soft tabular-nums">
          {getSummary()}
        </span>
      </div>
      <div aria-hidden className="h-1.5 rounded-[3px] bg-track">
        <div
          className={cn(
            "h-1.5 rounded-[3px]",
            BAR_COLORS[value] ?? CUSTOM_STAGE_BAR_COLOR,
          )}
          style={{ width: `${barPercent}%` }}
        />
      </div>
    </li>
  );
};

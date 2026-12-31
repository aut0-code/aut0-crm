import { Droppable } from "@hello-pangea/dnd";
import { useLocaleState, useTranslate } from "ra-core";
import { useId } from "react";
import { cn } from "@/lib/utils";

import { useConfigurationContext } from "../root/ConfigurationContext";
import type { Deal, DealStage } from "../types";
import { formatEstimate, summarizeEstimates, type DropRule } from "./dealBoard";
import { DealCard } from "./DealCard";

export const ACCEPTING_DROP_TARGET =
  "border-dashed border-brand bg-chip-blue-bg";

interface DealColumnProps {
  stage: DealStage;
  deals: Deal[];
  isPartial: boolean;
  dropRule: DropRule | null;
}

export const DealColumn = ({
  stage,
  deals,
  isPartial,
  dropRule,
}: DealColumnProps) => {
  const translate = useTranslate();
  const headingId = useId();
  return (
    <Droppable
      droppableId={stage.value}
      isDropDisabled={dropRule === "refuses"}
    >
      {(droppableProvided, snapshot) => (
        <section
          aria-labelledby={headingId}
          data-region={`column-${stage.value}`}
          className={cn(
            "flex min-h-[560px] flex-[1_1_230px] flex-col gap-2.5 rounded-xl border-2 border-transparent bg-muted px-2.5 py-3 text-[13.5px] leading-[1.45] transition-opacity duration-150 max-md:min-w-64 md:min-w-0 motion-reduce:transition-none",
            dropRule === "refuses" && "opacity-50",
            dropRule === "accepts" &&
              snapshot.isDraggingOver &&
              ACCEPTING_DROP_TARGET,
          )}
        >
          <div className="flex flex-wrap items-baseline justify-between gap-x-2 px-1">
            <h2
              id={headingId}
              className="text-base leading-[1.45] font-semibold"
            >
              {stage.label}
            </h2>
            <span className="text-foreground-soft">
              {translate(
                isPartial
                  ? "resources.deals.partial_deal_count"
                  : "resources.deals.deal_count",
                { smart_count: deals.length },
              )}
            </span>
          </div>
          <ColumnEstimate stage={stage.value} deals={deals} />
          <div
            ref={droppableProvided.innerRef}
            {...droppableProvided.droppableProps}
            className="flex flex-1 flex-col gap-2.5"
          >
            {deals.map((deal, index) => (
              <DealCard key={deal.id} deal={deal} index={index} />
            ))}
            {droppableProvided.placeholder}
          </div>
        </section>
      )}
    </Droppable>
  );
};

const ColumnEstimate = ({ stage, deals }: { stage: string; deals: Deal[] }) => {
  const translate = useTranslate();
  const [locale = "en"] = useLocaleState();
  const { currency } = useConfigurationContext();

  const getLabel = () => {
    if (stage === "lost") return translate("crm.deals.column.not_counted");
    const { total, counted, size } = summarizeEstimates(deals);
    if (counted === 0) return translate("crm.deals.card.no_estimate");
    const amount = formatEstimate(total, currency, locale);
    return counted < size
      ? translate("crm.deals.column.estimate_from", { amount, counted })
      : translate("crm.deals.card.estimate", { amount });
  };

  return (
    <span className="-mt-1.5 px-1 pb-1 text-muted-foreground">
      {getLabel()}
    </span>
  );
};

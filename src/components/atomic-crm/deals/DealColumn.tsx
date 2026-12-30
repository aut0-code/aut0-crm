import { Droppable } from "@hello-pangea/dnd";
import { useTranslate } from "ra-core";
import { useId } from "react";

import { useConfigurationContext } from "../root/ConfigurationContext";
import type { Deal } from "../types";
import { findDealLabel, getDealEstimate } from "./dealUtils";
import { DealCard } from "./DealCard";

export const DealColumn = ({
  stage,
  deals,
  isPartial,
}: {
  stage: string;
  deals: Deal[];
  isPartial: boolean;
}) => {
  const totalAmount = deals.reduce(
    (sum, deal) => sum + (getDealEstimate(deal) ?? 0),
    0,
  );
  const { dealStages, currency } = useConfigurationContext();
  const translate = useTranslate();
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="flex-1 pb-8 max-md:min-w-64"
    >
      <div className="flex flex-col items-center">
        <h3 id={headingId} className="text-base font-medium">
          {findDealLabel(dealStages, stage)}
        </h3>
        <p className="text-sm text-muted-foreground">
          {translate(
            isPartial
              ? "resources.deals.partial_deal_count"
              : "resources.deals.deal_count",
            { smart_count: deals.length },
          )}
        </p>
        <p className="text-sm text-muted-foreground">
          {totalAmount.toLocaleString("en-US", {
            notation: "compact",
            style: "currency",
            currency,
            currencyDisplay: "narrowSymbol",
            minimumSignificantDigits: 3,
          })}
        </p>
      </div>
      <Droppable droppableId={stage}>
        {(droppableProvided, snapshot) => (
          <div
            // Inside a scroll container, dnd ignores a drop on a column without height
            ref={droppableProvided.innerRef}
            {...droppableProvided.droppableProps}
            className={`flex flex-col rounded-2xl mt-2 gap-2 max-md:min-h-32 ${
              snapshot.isDraggingOver ? "bg-muted" : ""
            }`}
          >
            {deals.map((deal, index) => (
              <DealCard key={deal.id} deal={deal} index={index} />
            ))}
            {droppableProvided.placeholder}
          </div>
        )}
      </Droppable>
    </section>
  );
};

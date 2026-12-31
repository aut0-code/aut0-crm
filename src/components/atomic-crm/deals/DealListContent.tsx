import {
  DragDropContext,
  type OnBeforeCaptureResponder,
  type OnDragEndResponder,
} from "@hello-pangea/dnd";
import isEqual from "lodash/isEqual";
import {
  useDataProvider,
  useListContext,
  useNotify,
  useTranslate,
  type DataProvider,
} from "ra-core";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";

import { useConfigurationContext } from "../root/ConfigurationContext";
import type { Deal } from "../types";
import { DealColumn } from "./DealColumn";
import { getDropRule } from "./dealBoard";
import type { DealsByStage, PositionedDeal } from "./stages";
import {
  getColumnPositions,
  getDealsByStage,
  getMoveRefusal,
  getShownStages,
} from "./stages";
import { useSingleRowKeyboardDrag } from "./useSingleRowKeyboardDrag";

export const DealListContent = () => {
  const { dealStages } = useConfigurationContext();
  const {
    data: unorderedDeals,
    total,
    isPending,
    refetch,
  } = useListContext<Deal>();
  const translate = useTranslate();
  const dataProvider = useDataProvider();
  const notify = useNotify();

  const [dealsByStage, setDealsByStage] = useState<DealsByStage>(() =>
    getDealsByStage(unorderedDeals ?? [], dealStages),
  );
  // Restores the board after a refused move, when a refetch returns the same deals
  const [refusedMoves, setRefusedMoves] = useState(0);
  const [draggedStage, setDraggedStage] = useState<string | null>(null);
  const { boardRef, isSingleRow, sensors, endSingleRow } =
    useSingleRowKeyboardDrag();

  useEffect(() => {
    if (unorderedDeals) {
      const newDealsByStage = getDealsByStage(unorderedDeals, dealStages);
      if (!isEqual(newDealsByStage, dealsByStage)) {
        setDealsByStage(newDealsByStage);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unorderedDeals, refusedMoves]);

  if (isPending) return null;

  const loadedCount = unorderedDeals?.length ?? 0;
  const shownStages = getShownStages(
    Object.values(dealsByStage).flat(),
    dealStages,
  );
  const isTruncated = total != null && loadedCount < total;

  const onBeforeCapture: OnBeforeCaptureResponder = ({ draggableId }) => {
    const deal = Object.values(dealsByStage)
      .flat()
      .find(({ id }) => String(id) === draggableId);
    setDraggedStage(deal?.stage ?? null);
  };

  const onDragEnd: OnDragEndResponder = (result) => {
    setDraggedStage(null);
    endSingleRow();
    const { destination, source } = result;

    if (!destination) {
      return;
    }

    if (
      destination.droppableId === source.droppableId &&
      destination.index === source.index
    ) {
      return;
    }

    const sourceStage = source.droppableId;
    const destinationStage = destination.droppableId;
    const sourceDeal = dealsByStage[sourceStage][source.index]!;
    const refusal = getMoveRefusal(sourceDeal.stage, destinationStage);
    if (refusal) {
      notify(refusal, { type: "warning" });
      return;
    }
    const destinationDeal = dealsByStage[destinationStage][destination.index]; // undefined if dropped after the last item

    // compute local state change synchronously
    setDealsByStage(
      updateDealStageLocal(
        sourceDeal,
        { stage: sourceStage, index: source.index },
        { stage: destinationStage, index: destination.index },
        dealsByStage,
      ),
    );

    // persist the changes
    updateDealStage(
      sourceDeal,
      { stage: destinationStage, deal: destinationDeal },
      dataProvider,
    ).then(
      () => {
        refetch();
      },
      () => {
        notify("resources.deals.moved.error", { type: "error" });
        setRefusedMoves((count) => count + 1);
        refetch();
      },
    );
  };

  return (
    <DragDropContext
      enableDefaultSensors={false}
      sensors={sensors}
      onBeforeCapture={onBeforeCapture}
      onDragEnd={onDragEnd}
    >
      {isTruncated && (
        <p className="mb-4 text-sm text-muted-foreground">
          {translate("resources.deals.truncated", {
            loaded: loadedCount,
            total,
          })}
        </p>
      )}
      <div
        ref={boardRef}
        className={cn(
          "flex gap-3.5 max-md:-mx-4 max-md:overflow-x-auto max-md:px-4",
          !isSingleRow && "md:flex-wrap",
        )}
      >
        {shownStages.map((stage) => (
          <DealColumn
            stage={stage}
            deals={dealsByStage[stage.value]}
            isPartial={isTruncated}
            dropRule={
              draggedStage === null
                ? null
                : getDropRule(draggedStage, stage.value)
            }
            key={stage.value}
          />
        ))}
      </div>
    </DragDropContext>
  );
};

const updateDealStageLocal = (
  sourceDeal: Deal,
  source: { stage: string; index: number },
  destination: {
    stage: string;
    index?: number; // undefined if dropped after the last item
  },
  dealsByStage: DealsByStage,
) => {
  if (source.stage === destination.stage) {
    // moving deal inside the same column
    const column = dealsByStage[source.stage];
    column.splice(source.index, 1);
    column.splice(destination.index ?? column.length + 1, 0, sourceDeal);
    return {
      ...dealsByStage,
      [destination.stage]: column,
    };
  } else {
    // moving deal across columns
    const sourceColumn = dealsByStage[source.stage];
    const destinationColumn = dealsByStage[destination.stage];
    sourceColumn.splice(source.index, 1);
    destinationColumn.splice(
      destination.index ?? destinationColumn.length + 1,
      0,
      sourceDeal,
    );
    return {
      ...dealsByStage,
      [source.stage]: sourceColumn,
      [destination.stage]: destinationColumn,
    };
  }
};

// Fetch all the deals of the stage (because the list may be filtered, but we need to update even non-filtered deals)
const getColumn = async (dataProvider: DataProvider, stage: string) => {
  const { data } = await dataProvider.getList<Deal>("deals", {
    sort: { field: "index", order: "ASC" },
    pagination: { page: 1, perPage: 100 },
    filter: { stage },
  });
  return getColumnPositions(data);
};

const getPosition = (column: PositionedDeal[], deal: Deal) =>
  column.find(({ deal: { id } }) => id === deal.id)?.position ?? deal.index;

const getDestinationPosition = (column: PositionedDeal[], deal?: Deal) =>
  deal ? getPosition(column, deal) : (column.at(-1)?.position ?? 0) + 1;

const savePositions = (dataProvider: DataProvider, column: PositionedDeal[]) =>
  Promise.all(
    column
      .filter(({ deal, position }) => position !== deal.index)
      .map(({ deal, position }) =>
        dataProvider.update("deals", {
          id: deal.id,
          data: { index: position },
          previousData: deal,
        }),
      ),
  );

const updateDealStage = async (
  source: Deal,
  destination: {
    stage: string;
    deal?: Deal; // undefined if dropped after the last item
  },
  dataProvider: DataProvider,
) => {
  if (source.stage === destination.stage) {
    // moving deal inside the same column
    const column = await getColumn(dataProvider, source.stage);
    const from = getPosition(column, source);
    const to = getDestinationPosition(column, destination.deal);

    // First the deal that was moved: if it is refused, no other deal changes
    await dataProvider.update("deals", {
      id: source.id,
      data: { index: to },
      previousData: source,
    });

    const shift = (position: number) => {
      if (position >= to && position < from) return position + 1; // deal moved up
      if (position <= to && position > from) return position - 1; // deal moved down
      return position;
    };
    await savePositions(
      dataProvider,
      column
        .filter(({ deal }) => deal.id !== source.id)
        .map(({ deal, position }) => ({ deal, position: shift(position) })),
    );
  } else {
    // moving deal across columns
    const [sourceColumn, destinationColumn] = await Promise.all([
      getColumn(dataProvider, source.stage),
      getColumn(dataProvider, destination.stage),
    ]);
    const from = getPosition(sourceColumn, source);
    const to = getDestinationPosition(destinationColumn, destination.deal);

    // First the dragged deal: if its move is refused, no other deal changes
    await dataProvider.update("deals", {
      id: source.id,
      data: { index: to, stage: destination.stage },
      previousData: source,
    });
    await savePositions(dataProvider, [
      // close the gap that the deal leaves in the source column
      ...sourceColumn
        .filter(({ deal }) => deal.id !== source.id)
        .map(({ deal, position }) => ({
          deal,
          position: position > from ? position - 1 : position,
        })),
      // make room for the deal in the destination column
      ...destinationColumn.map(({ deal, position }) => ({
        deal,
        position: position >= to ? position + 1 : position,
      })),
    ]);
  }
};

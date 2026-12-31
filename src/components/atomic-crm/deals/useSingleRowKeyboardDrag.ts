import {
  useKeyboardSensor,
  useMouseSensor,
  useTouchSensor,
  type Sensor,
  type SnapDragActions,
} from "@hello-pangea/dnd";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { getDropRule } from "./dealBoard";

/**
 * The left and right arrows only reach columns that sit side by side, so a
 * wrapped board has to become a single row while a card moves with the keyboard.
 */
export const useSingleRowKeyboardDrag = () => {
  const boardRef = useRef<HTMLDivElement>(null);
  const [isSingleRow, setIsSingleRow] = useState(false);

  const sensors = useMemo<Sensor[]>(() => {
    const useSingleRowKeyboardSensor: Sensor = (api) => {
      const singleRowApi = useMemo<typeof api>(
        () => ({
          ...api,
          tryGetLock: (draggableId, forceStop, options) => {
            let isDropping = false;
            const preDrag = api.tryGetLock(
              draggableId,
              // The keyboard sensor stops itself on drop, and throws if the
              // board unmounts and stops it again before the drop has run
              () => {
                if (!isDropping) forceStop?.();
              },
              options,
            );
            return (
              preDrag && {
                ...preDrag,
                // snapLift reads the card's position before onBeforeCapture runs,
                // so the row has to be in place earlier than that
                snapLift: () => {
                  const board = boardRef.current;
                  if (!board || !isWrapped(board)) return preDrag.snapLift();

                  flushSync(() => setIsSingleRow(true));
                  const columns = measureColumns(board, draggableId);
                  const actions = withReachableTargets(
                    preDrag.snapLift(),
                    columns,
                    () => scrollToTop(board),
                  );
                  return {
                    ...actions,
                    drop: (dropOptions) => {
                      isDropping = true;
                      actions.drop(dropOptions);
                    },
                  };
                },
              }
            );
          },
        }),
        [api],
      );
      useKeyboardSensor(singleRowApi);
    };
    return [useMouseSensor, useSingleRowKeyboardSensor, useTouchSensor];
  }, []);

  useLayoutEffect(() => {
    if (isSingleRow && boardRef.current) scrollToTop(boardRef.current);
    document.activeElement
      ?.closest("[data-rfd-draggable-id]")
      ?.scrollIntoView({ block: "nearest" });
  }, [isSingleRow]);

  return {
    boardRef,
    isSingleRow,
    sensors,
    endSingleRow: () => setIsSingleRow(false),
  };
};

const isWrapped = (board: HTMLElement) => {
  const columns = [...board.children].map(
    (column) => column.getBoundingClientRect().top,
  );
  return columns.some((top) => top !== columns[0]);
};

const scrollToTop = (board: HTMLElement) =>
  board.scrollIntoView({ block: "start" });

interface MeasuredColumn {
  stage: string;
  isHome: boolean;
  places: { top: number; bottom: number }[];
}

/**
 * The arrows skip a column unless one of its cards is fully in view or, when it
 * is empty, the place that the lifted card would take. These places are measured
 * on the page before the lift, like the drag library does.
 */
const measureColumns = (
  board: HTMLElement,
  liftedId: string,
): MeasuredColumn[] => {
  const lifted = board.querySelector(
    `[data-rfd-draggable-id="${CSS.escape(liftedId)}"]`,
  );
  const liftedHeight = lifted?.getBoundingClientRect().height ?? 0;
  const toPlace = (element: Element, height?: number) => {
    const rect = element.getBoundingClientRect();
    const top = rect.top + window.scrollY;
    return { top, bottom: top + (height ?? rect.height) };
  };

  return [...board.querySelectorAll("[data-rfd-droppable-id]")].map((list) => {
    const cards = [...list.querySelectorAll("[data-rfd-draggable-id]")];
    return {
      stage: list.getAttribute("data-rfd-droppable-id")!,
      isHome: list.contains(lifted),
      places:
        cards.length > 0
          ? cards.map((card) => toPlace(card))
          : [toPlace(list, liftedHeight)],
    };
  });
};

const isReachable = ({ places }: MeasuredColumn) => {
  const viewTop = window.scrollY;
  const viewBottom = viewTop + document.documentElement.clientHeight;
  return places.some(
    ({ top, bottom }) => top >= viewTop && bottom <= viewBottom,
  );
};

/**
 * Scrolls when the column that an arrow leads to is out of reach. The drag
 * library reads a new scroll position one frame late, so the move waits for it,
 * and the keys pressed meanwhile wait for the move.
 */
const withReachableTargets = (
  actions: SnapDragActions,
  columns: MeasuredColumn[],
  scrollToTargets: () => void,
): SnapDragActions => {
  const home = columns.find(({ isHome }) => isHome);
  const targets = columns.filter(
    ({ stage }) => home && getDropRule(home.stage, stage) !== "refuses",
  );
  let current = targets.findIndex(({ isHome }) => isHome);
  let queue = Promise.resolve();

  const enqueue = (action: () => void | Promise<void>) => {
    queue = queue.then(() => (actions.isActive() ? action() : undefined));
  };
  const moveSideways = (step: -1 | 1, move: () => void) =>
    enqueue(async () => {
      const target = targets[current + step];
      if (!target) return;
      current += step;
      if (!isReachable(target)) scrollToTargets();
      await nextFrame();
      await nextFrame();
      if (actions.isActive()) move();
    });

  return {
    ...actions,
    moveUp: () => enqueue(actions.moveUp),
    moveDown: () => enqueue(actions.moveDown),
    moveLeft: () => moveSideways(-1, actions.moveLeft),
    moveRight: () => moveSideways(1, actions.moveRight),
    drop: (options) => enqueue(() => actions.drop(options)),
  };
};

const nextFrame = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

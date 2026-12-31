import {
  useKeyboardSensor,
  useMouseSensor,
  useTouchSensor,
  type Sensor,
} from "@hello-pangea/dnd";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";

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
          tryGetLock: (...args) => {
            const preDrag = api.tryGetLock(...args);
            return (
              preDrag && {
                ...preDrag,
                // snapLift reads the card's position before onBeforeCapture runs,
                // so the row has to be in place earlier than that
                snapLift: () => {
                  if (isWrapped(boardRef.current)) {
                    flushSync(() => setIsSingleRow(true));
                  }
                  return preDrag.snapLift();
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
    // The arrows also skip a column when none of its cards is in view
    if (isSingleRow) boardRef.current?.scrollIntoView({ block: "start" });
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

const isWrapped = (board: HTMLElement | null) => {
  const columns = [...(board?.children ?? [])].map(
    (column) => column.getBoundingClientRect().top,
  );
  return columns.some((top) => top !== columns[0]);
};

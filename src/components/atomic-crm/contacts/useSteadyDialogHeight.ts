import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

import type { OutreachStatus } from "./OutreachDraftPreview";

/**
 * Keeps the height of a dialog when the contact check adds lines to it: the
 * content then scrolls, until the next step of the dialog.
 */
export const useSteadyDialogHeight = (
  dialogRef: RefObject<HTMLElement | null>,
  { outreach, isTrusted }: OutreachStatus,
  isReviewing: boolean,
) => {
  const heightRef = useRef(Infinity);

  // Runs before the observer reports the new height.
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && dialog.offsetHeight > Math.ceil(heightRef.current)) {
      dialog.style.setProperty("--steady-height", `${heightRef.current}px`);
    }
  }, [dialogRef, outreach, isTrusted]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    // Unlike a bounding box, leaves out the zoom of the opening animation.
    const observer = new ResizeObserver(([{ borderBoxSize }]) => {
      heightRef.current = borderBoxSize[0].blockSize;
    });
    observer.observe(dialog);
    return () => {
      observer.disconnect();
      heightRef.current = Infinity;
      dialog.style.removeProperty("--steady-height");
    };
  }, [dialogRef, isReviewing]);
};

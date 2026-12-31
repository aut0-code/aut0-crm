import { useStoreContext } from "ra-core";
import { useEffect, useState } from "react";

const OPENED_AT_KEY = "companies.phone.openedAt";

/**
 * Returns to the place the list was left at when a company was opened.
 *
 * ra-core restores the scroll of every list, but it saves it 250 ms after the
 * last scroll, even when the list is gone by then. A company opened sooner
 * leaves the scroll of its own page as the saved position.
 */
export const useReturnToPlace = (isReady: boolean) => {
  const store = useStoreContext();
  const [isMounted, setIsMounted] = useState(false);

  // ra-core scrolls in an effect of a parent, which runs after the effects of
  // this first render. Waiting for the next render makes this scroll the last.
  useEffect(() => setIsMounted(true), []);

  useEffect(() => {
    if (!isMounted || !isReady) return;
    const openedAt = store.getItem<number>(OPENED_AT_KEY);
    if (openedAt == null) return;
    store.removeItem(OPENED_AT_KEY);
    window.scrollTo(0, openedAt);
  }, [isMounted, isReady, store]);

  return () => store.setItem(OPENED_AT_KEY, window.scrollY);
};

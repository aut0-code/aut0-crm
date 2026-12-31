import { useEffect, useLayoutEffect, useRef, useState } from "react";

/** A shorter strip of a row cuts through its name. */
const READABLE_ROW_STRIP = 36;

const measureSpace = (firstRows: Element) => {
  const tabBar = document.querySelector('[data-region="tab-bar"]');
  if (!tabBar || window.scrollY > 0) return 0;
  const space =
    tabBar.getBoundingClientRect().top -
    firstRows.getBoundingClientRect().bottom;
  return space > 0 && space < READABLE_ROW_STRIP ? space : 0;
};

/**
 * Measures the space between the first rows of an unscrolled list and the tab bar,
 * when it is too short for a readable part of the next row. Otherwise returns 0.
 */
export const useSpaceAboveTabBar = () => {
  const firstRowsRef = useRef<HTMLDivElement>(null);
  const [space, setSpace] = useState(0);

  const update = () => {
    if (firstRowsRef.current) setSpace(measureSpace(firstRowsRef.current));
  };

  // Anything above the list can move it, such as the summary of the applied filters.
  useLayoutEffect(update);

  useEffect(() => {
    const observer = new ResizeObserver(update);
    if (firstRowsRef.current) observer.observe(firstRowsRef.current);
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, []);

  return { firstRowsRef, space };
};

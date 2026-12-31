import { useListContext } from "ra-core";
import { useState } from "react";
import { flushSync } from "react-dom";

/** Use `clearCount` as the key of the list's FilterLiveForm. */
export const useClearAllFilters = () => {
  const { setFilters } = useListContext();
  const [clearCount, setClearCount] = useState(0);

  const clearAllFilters = () => {
    // FilterLiveForm applies a pending edit when it unmounts. Remount the filters
    // first, so that the edit cannot land after the clear.
    flushSync(() => setClearCount((count) => count + 1));
    setFilters({}, []);
  };
  return { clearCount, clearAllFilters };
};

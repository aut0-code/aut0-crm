import { useInfinitePaginationContext, useListContext } from "ra-core";
import { useState } from "react";

/** Tells a failed next page from a failed refresh, which ra-core does not expose. */
export const useNextPage = () => {
  const { error } = useListContext();
  const { fetchNextPage } = useInfinitePaginationContext();
  const [nextPageError, setNextPageError] = useState<unknown>(null);
  return {
    loadNextPage: async () => {
      const result = await fetchNextPage();
      setNextPageError(result.error);
    },
    isNextPageError: error != null && error === nextPageError,
  };
};

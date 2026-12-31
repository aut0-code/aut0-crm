import { useQuery } from "@tanstack/react-query";

import {
  isSupabaseBackend,
  useRejectExpiredSession,
} from "../companies/useAccountLinks";
import type { ApprovalFilters } from "../providers/supabase/approval-filters";
import {
  APPROVAL_QUEUE_QUERY_KEY,
  fetchApprovalQueue,
  fetchPendingApprovalCount,
  PENDING_APPROVAL_COUNT_QUERY_KEY,
  refreshPendingApprovalCount,
  type ApprovalQueueData,
} from "../providers/supabase/approval-queue";

const EMPTY_QUEUE: ApprovalQueueData = { pending: [], decided: [] };

export const useApprovalQueue = (filters: ApprovalFilters = {}) => {
  const rejectExpiredSession = useRejectExpiredSession();
  const hasBackend = isSupabaseBackend();
  const isFiltered = Object.keys(filters).length > 0;
  const { data, error, isFetching, refetch } = useQuery({
    // Without filters, the Today page already has this queue in the cache.
    queryKey: isFiltered
      ? [...APPROVAL_QUEUE_QUERY_KEY, filters]
      : APPROVAL_QUEUE_QUERY_KEY,
    queryFn: async ({ client }) => {
      const loaded =
        await fetchApprovalQueue(filters).catch(rejectExpiredSession);
      refreshPendingApprovalCount(client);
      return loaded;
    },
    enabled: hasBackend,
    // The Supabase client already retries dropped requests.
    retry: false,
    meta: { persist: false },
  });
  return { queue: hasBackend ? data : EMPTY_QUEUE, error, isFetching, refetch };
};

export const usePendingApprovalCount = () => {
  const rejectExpiredSession = useRejectExpiredSession();
  return useQuery({
    queryKey: PENDING_APPROVAL_COUNT_QUERY_KEY,
    queryFn: () => fetchPendingApprovalCount().catch(rejectExpiredSession),
    enabled: isSupabaseBackend(),
    retry: false,
    meta: { persist: false },
  });
};

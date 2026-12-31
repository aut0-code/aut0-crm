import { useQuery } from "@tanstack/react-query";

import {
  isSupabaseBackend,
  useRejectExpiredSession,
} from "../companies/useAccountLinks";
import {
  APPROVAL_QUEUE_QUERY_KEY,
  fetchApprovalQueue,
  refreshPendingApprovalCount,
  type ApprovalQueueData,
} from "../providers/supabase/approval-queue";

const EMPTY_QUEUE: ApprovalQueueData = { pending: [], decided: [] };

export const useApprovalQueue = () => {
  const rejectExpiredSession = useRejectExpiredSession();
  const hasBackend = isSupabaseBackend();
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: APPROVAL_QUEUE_QUERY_KEY,
    queryFn: async ({ client }) => {
      const loaded = await fetchApprovalQueue().catch(rejectExpiredSession);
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

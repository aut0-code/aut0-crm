import { useQuery } from "@tanstack/react-query";

import {
  isSupabaseBackend,
  useRejectExpiredSession,
} from "../companies/useAccountLinks";
import {
  fetchPendingApprovalCount,
  formatApprovalCount,
  PENDING_APPROVAL_COUNT_QUERY_KEY,
} from "../providers/supabase/approval-queue";

export const useApprovalBadge = () => {
  const rejectExpiredSession = useRejectExpiredSession();
  const { data, isError } = useQuery({
    queryKey: PENDING_APPROVAL_COUNT_QUERY_KEY,
    queryFn: () => fetchPendingApprovalCount().catch(rejectExpiredSession),
    enabled: isSupabaseBackend(),
    retry: false,
    meta: { persist: false },
  });
  return isError ? null : formatApprovalCount(data);
};

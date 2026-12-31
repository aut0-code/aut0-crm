import { usePendingApprovalCount } from "../dashboard/useApprovalQueue";
import { formatApprovalCount } from "../providers/supabase/approval-queue";

export const useApprovalBadge = () => {
  const { data, isError } = usePendingApprovalCount();
  return isError ? null : formatApprovalCount(data);
};

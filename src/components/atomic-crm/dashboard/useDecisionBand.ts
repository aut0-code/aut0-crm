import { useQuery } from "@tanstack/react-query";
import { useGetIdentity } from "ra-core";

import {
  isSupabaseBackend,
  useRejectExpiredSession,
} from "../companies/useAccountLinks";
import {
  APPROVAL_QUEUE_QUERY_KEY,
  fetchApprovalQueue,
  fetchPendingApprovalCount,
  PENDING_APPROVAL_COUNT_QUERY_KEY,
  QUEUE_SECTION_LIMIT,
  refreshPendingApprovalCount,
  type ApprovalQueueItem,
} from "../providers/supabase/approval-queue";

export type LoadedDrafts = {
  drafts: ApprovalQueueItem[];
  total: number;
  canApprove: boolean;
};

export type DecisionBandState =
  | { status: "loading" }
  | { status: "error"; lastLoaded?: LoadedDrafts }
  | ({ status: "ready" } & LoadedDrafts);

const NOTHING_PENDING: DecisionBandState = {
  status: "ready",
  drafts: [],
  total: 0,
  canApprove: false,
};

export const useDecisionBand = (): {
  state: DecisionBandState;
  retry: () => void;
} => {
  const hasBackend = isSupabaseBackend();
  const rejectExpiredSession = useRejectExpiredSession();
  const { data: identity, isPending: isIdentityPending } = useGetIdentity();
  const queue = useQuery({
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
  const drafts = queue.data?.pending;
  const isTruncated = (drafts?.length ?? 0) >= QUEUE_SECTION_LIMIT;
  const count = useQuery({
    queryKey: PENDING_APPROVAL_COUNT_QUERY_KEY,
    queryFn: () => fetchPendingApprovalCount().catch(rejectExpiredSession),
    enabled: hasBackend && isTruncated,
    retry: false,
    meta: { persist: false },
  });
  const total = isTruncated ? count.data : drafts?.length;
  const hasFailed = queue.isError || (isTruncated && count.isError);

  const getLoadedDrafts = (): LoadedDrafts | undefined => {
    if (!drafts || total === undefined || isIdentityPending) return undefined;
    const canApprove =
      identity?.crmRole === "approver" && identity.actorType !== "agent";
    return { drafts, total, canApprove };
  };

  const getState = (): DecisionBandState => {
    if (!hasBackend) return NOTHING_PENDING;
    const loaded = getLoadedDrafts();
    if (hasFailed) return { status: "error", lastLoaded: loaded };
    return loaded ? { status: "ready", ...loaded } : { status: "loading" };
  };

  return {
    state: getState(),
    retry: () => void (queue.isError ? queue : count).refetch(),
  };
};

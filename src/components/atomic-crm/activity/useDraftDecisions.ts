import { keepPreviousData, useQuery } from "@tanstack/react-query";
import groupBy from "lodash/groupBy";
import type { Identifier } from "ra-core";

import {
  isSupabaseBackend,
  useRejectExpiredSession,
} from "../companies/useAccountLinks";
import {
  APPROVAL_QUEUE_QUERY_KEY,
  fetchDraftDecisions,
  type DraftDecision,
} from "../providers/supabase/approval-queue";
import type { TimelineEntryRecord } from "../types";

export const useDraftDecisions = (
  entries: TimelineEntryRecord[],
): Map<Identifier, DraftDecision> => {
  const rejectExpiredSession = useRejectExpiredSession();
  const drafts = entries.flatMap(({ contact_id, draft_id }) =>
    contact_id === null || draft_id === null ? [] : { contact_id, draft_id },
  );
  const { data = [] } = useQuery({
    queryKey: [...APPROVAL_QUEUE_QUERY_KEY, "decisions", drafts],
    queryFn: async () => {
      const decisions = await Promise.all(
        Object.values(groupBy(drafts, "contact_id")).map((addressed) =>
          fetchDraftDecisions(
            addressed[0].contact_id,
            addressed.map(({ draft_id }) => draft_id),
          ),
        ),
      ).catch(rejectExpiredSession);
      return decisions.flat();
    },
    enabled: isSupabaseBackend() && drafts.length > 0,
    placeholderData: keepPreviousData,
  });
  return new Map(data.map(({ draft_id, decision }) => [draft_id, decision]));
};

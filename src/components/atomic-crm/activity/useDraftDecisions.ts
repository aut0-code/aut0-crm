import { keepPreviousData, useQuery } from "@tanstack/react-query";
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
import type { ContactTimelineEntry } from "../types";

export const useDraftDecisions = (
  contactId: Identifier,
  entries: ContactTimelineEntry[],
): Map<Identifier, DraftDecision> => {
  const rejectExpiredSession = useRejectExpiredSession();
  const draftIds = entries.flatMap(({ draft_id }) => draft_id ?? []);
  const { data = [] } = useQuery({
    queryKey: [...APPROVAL_QUEUE_QUERY_KEY, "decisions", contactId, draftIds],
    queryFn: () =>
      fetchDraftDecisions(contactId, draftIds).catch(rejectExpiredSession),
    enabled: isSupabaseBackend() && draftIds.length > 0,
    placeholderData: keepPreviousData,
  });
  return new Map(data.map(({ draft_id, decision }) => [draft_id, decision]));
};

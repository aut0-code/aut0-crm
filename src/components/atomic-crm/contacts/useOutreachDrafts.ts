import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNotify, type Identifier } from "ra-core";

import { useRejectExpiredSession } from "../companies/useAccountLinks";
import { APPROVAL_QUEUE_QUERY_KEY } from "../providers/supabase/approval-queue";
import {
  createOutreachDraft,
  fetchContactDrafts,
  reviseOutreachDraft,
  type DraftRecipient,
  type OutreachDraft,
} from "../providers/supabase/compose-draft";

export type DraftContent = Pick<OutreachDraft, "channel"> &
  Omit<DraftRecipient, "contact_id" | "deal_id">;

const DRAFTS_KEY = "outreach-drafts";

export const useOutreachDrafts = (contactId: Identifier) => {
  const rejectExpiredSession = useRejectExpiredSession();
  return useQuery({
    queryKey: [DRAFTS_KEY, String(contactId)],
    queryFn: () => fetchContactDrafts(contactId).catch(rejectExpiredSession),
  });
};

export const useSaveDraft = (
  contactId: Identifier,
  draft: OutreachDraft | null,
) => {
  const queryClient = useQueryClient();
  const notify = useNotify();
  const rejectExpiredSession = useRejectExpiredSession();
  // A refused save refreshes the list too: another session may have saved a newer version.
  const refreshDrafts = () => {
    void queryClient.invalidateQueries({ queryKey: APPROVAL_QUEUE_QUERY_KEY });
    void queryClient.invalidateQueries({ queryKey: ["contact_timeline"] });
    return queryClient.invalidateQueries({ queryKey: [DRAFTS_KEY] });
  };
  return useMutation({
    mutationFn: ({ channel, ...content }: DraftContent) => {
      const recipient = { ...content, contact_id: contactId };
      return (
        draft
          ? reviseOutreachDraft(draft, [recipient])
          : createOutreachDraft(channel, [{ ...recipient, deal_id: null }])
      ).catch(rejectExpiredSession);
    },
    onSuccess: async ({ revision_number }) => {
      await refreshDrafts();
      notify("resources.contacts.outreach.drafts.saved", {
        type: "info",
        messageArgs: { version: revision_number },
      });
    },
    onError: refreshDrafts,
  });
};

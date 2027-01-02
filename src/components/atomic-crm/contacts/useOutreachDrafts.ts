import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { startOfToday } from "date-fns/startOfToday";
import { useNotify, type Identifier } from "ra-core";

import { useRejectExpiredSession } from "../companies/useAccountLinks";
import { APPROVAL_QUEUE_QUERY_KEY } from "../providers/supabase/approval-queue";
import { fetchCampaignSending } from "../providers/supabase/campaign-sending";
import {
  createOutreachDraft,
  fetchContactDrafts,
  reviseOutreachDraft,
  type DraftRecipient,
  type OutreachDraft,
} from "../providers/supabase/compose-draft";
import {
  CONNECTIONS_QUERY_KEY,
  PRIVATE_QUERY_OPTIONS,
} from "../settings/GoogleConnections";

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

export const useSendingInbox = () => {
  const rejectExpiredSession = useRejectExpiredSession();
  const { data, isError, isPending } = useQuery({
    ...PRIVATE_QUERY_OPTIONS,
    queryKey: [...CONNECTIONS_QUERY_KEY, "campaign-sending"],
    queryFn: () =>
      fetchCampaignSending(startOfToday()).catch(rejectExpiredSession),
  });
  // After a failed read, the last result may be out of date.
  const inbox = (!isError && data?.defaultInbox) || null;
  return { inbox, isError, isPending };
};

export const useSaveDraft = (
  contactId: Identifier,
  draft: OutreachDraft | null,
  senderAccountId: string | null,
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
          ? reviseOutreachDraft(draft, [recipient], senderAccountId)
          : createOutreachDraft(
              channel,
              [{ ...recipient, deal_id: null }],
              senderAccountId,
            )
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

import { useIsMutating, useQuery } from "@tanstack/react-query";

import {
  isSupabaseBackend,
  useRejectExpiredSession,
} from "../companies/useAccountLinks";
import { fetchContactOutreach } from "../providers/supabase/compose-draft";
import type { Contact } from "../types";
import { useContactProspect } from "./useContactProspect";

/**
 * Outreach needs both the contact's prospect status and its channel restrictions,
 * so the two reads fail, load and retry as one check.
 */
export const useContactOutreach = (contact?: Contact) => {
  const prospect = useContactProspect(contact);
  const rejectExpiredSession = useRejectExpiredSession();
  const hasUnsavedEdit =
    useIsMutating({ mutationKey: ["contacts", "update"] }) > 0;
  const isEnabled = contact != null && isSupabaseBackend();
  const { data, isError, failureCount, isPending, refetch } = useQuery({
    queryKey: [
      "contact-outreach",
      String(contact?.id),
      contact?.company_id,
      contact?.email_jsonb,
      contact?.phone_jsonb,
    ],
    queryFn: () =>
      fetchContactOutreach(contact!.id).catch(rejectExpiredSession),
    enabled: isEnabled && !hasUnsavedEdit,
  });
  // Between two retries a cached answer may be out of date.
  const isTrusted =
    prospect.isTrusted && data != null && !isError && failureCount === 0;
  return {
    prospect: prospect.prospect,
    outreach: data,
    isTrusted,
    isAllowed:
      prospect.canReachOut &&
      (!isEnabled || (isTrusted && data.actor === "human")),
    isChecking: isEnabled && (isPending || prospect.isPending),
    isError: isError || prospect.isError,
    retry: () => {
      prospect.refetch();
      if (isEnabled) refetch();
    },
  };
};

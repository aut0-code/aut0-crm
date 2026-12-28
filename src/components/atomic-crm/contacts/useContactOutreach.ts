import { useIsMutating, useQuery } from "@tanstack/react-query";

import {
  isSupabaseBackend,
  useRejectExpiredSession,
} from "../companies/useAccountLinks";
import { fetchContactOutreach } from "../providers/supabase/compose-draft";
import type { Contact } from "../types";

export const useContactOutreach = (contact?: Contact) => {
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
  return {
    outreach: data,
    isEnabled,
    isChecking: isEnabled && isPending,
    isError,
    // Between two retries a cached answer may be out of date.
    isTrusted: data != null && !isError && failureCount === 0,
    refetch,
  };
};

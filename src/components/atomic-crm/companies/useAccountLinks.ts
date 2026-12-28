import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import {
  HttpError,
  useLogoutIfAccessDenied,
  useTranslate,
  type Identifier,
} from "ra-core";

import {
  fetchAccountLinks,
  fetchLinkableCompanies,
  type AccountLinks,
  type linkRcmPractice,
} from "../providers/supabase/account-roster";
import { config } from "../root/config";

export type Direction = keyof AccountLinks;

// Route params are strings and record ids are numbers: both name one account.
const getAccountLinksKey = (companyId: Identifier): QueryKey => [
  "account-links",
  String(companyId),
];

export const isSupabaseBackend = () =>
  Boolean(config.supabaseUrl) && !config.isDemo;

export const useTranslateLinks = () => {
  const translate = useTranslate();
  return (key: string, options?: Record<string, unknown>) =>
    translate(`resources.companies.billing_links.${key}`, options);
};

/**
 * Signs out when the session has expired. A 403 only means that the server
 * refused this link, but authProvider.checkError would sign out on it too.
 */
export const useRejectExpiredSession = () => {
  const logoutIfAccessDenied = useLogoutIfAccessDenied();
  return async (error: unknown): Promise<never> => {
    if (error instanceof HttpError && error.status === 401) {
      await logoutIfAccessDenied(error);
    }
    throw error;
  };
};

export const useAccountLinks = (companyId: Identifier) => {
  const rejectExpiredSession = useRejectExpiredSession();
  return useQuery({
    queryKey: getAccountLinksKey(companyId),
    queryFn: () => fetchAccountLinks(companyId).catch(rejectExpiredSession),
  });
};

export const useLinkableCompanies = (
  companyId: Identifier,
  enabled: boolean,
) => {
  const rejectExpiredSession = useRejectExpiredSession();
  return useQuery({
    queryKey: ["linkable-companies", String(companyId)],
    queryFn: () =>
      fetchLinkableCompanies(companyId).catch(rejectExpiredSession),
    enabled,
  });
};

export const useChangeLink = (
  changeLink: typeof linkRcmPractice,
  companyId: Identifier,
  direction: Direction,
  onChanged: () => void,
) => {
  const queryClient = useQueryClient();
  const rejectExpiredSession = useRejectExpiredSession();
  return useMutation({
    mutationFn: (otherId: Identifier) =>
      (direction === "billingFirms"
        ? changeLink(otherId, companyId)
        : changeLink(companyId, otherId)
      ).catch(rejectExpiredSession),
    onSuccess: async (_, otherId) => {
      onChanged();
      await Promise.all(
        [companyId, otherId].map((id) =>
          queryClient.invalidateQueries({ queryKey: getAccountLinksKey(id) }),
        ),
      );
    },
  });
};

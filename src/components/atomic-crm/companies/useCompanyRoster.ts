import { useQuery } from "@tanstack/react-query";
import type { Identifier } from "ra-core";

import { fetchCompanyRoster } from "../providers/supabase/account-roster";
import type { Contact } from "../types";
import { isSupabaseBackend, useRejectExpiredSession } from "./useAccountLinks";

export type RosterContact = Contact & { membershipRole?: string | null };

const fetchRosterContacts = async (
  companyId: Identifier,
): Promise<RosterContact[]> =>
  (await fetchCompanyRoster(companyId)).map(({ contact, role }) => ({
    ...contact,
    membershipRole: role,
  }));

export const useCompanyRoster = (companyId: Identifier | undefined) => {
  const rejectExpiredSession = useRejectExpiredSession();
  return useQuery({
    queryKey: ["company-roster", String(companyId)],
    queryFn: () => fetchRosterContacts(companyId!).catch(rejectExpiredSession),
    enabled: companyId != null && isSupabaseBackend(),
  });
};

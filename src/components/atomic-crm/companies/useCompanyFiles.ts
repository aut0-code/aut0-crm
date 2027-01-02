import { useQuery } from "@tanstack/react-query";
import { useDataProvider, type Identifier } from "ra-core";

import { fetchCompanyFiles } from "../providers/supabase/files";
import type { CrmFile } from "../types";
import { isSupabaseBackend, useRejectExpiredSession } from "./useAccountLinks";

const MAX_DEMO_FILES = 1000;

export const useCompanyFiles = (companyId: Identifier) => {
  const dataProvider = useDataProvider();
  const rejectExpiredSession = useRejectExpiredSession();

  const fetchDemoFiles = async (): Promise<CrmFile[]> => {
    const { data } = await dataProvider.getList<CrmFile>("crm_files", {
      filter: { company_id: companyId },
      pagination: { page: 1, perPage: MAX_DEMO_FILES },
      sort: { field: "attached_at", order: "DESC" },
    });
    return data;
  };

  return useQuery({
    queryKey: ["company-files", String(companyId)],
    queryFn: () =>
      isSupabaseBackend()
        ? fetchCompanyFiles(companyId).catch(rejectExpiredSession)
        : fetchDemoFiles(),
  });
};

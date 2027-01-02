import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useDataProvider, useNotify, type Identifier } from "ra-core";

import {
  fetchCompanyFiles,
  getRemoveFileErrorKey,
  removeCrmFile,
} from "../providers/supabase/files";
import type { CrmFile } from "../types";
import { isSupabaseBackend, useRejectExpiredSession } from "./useAccountLinks";

const MAX_DEMO_FILES = 1000;

export const getCompanyFilesKey = (companyId: Identifier) => [
  "company-files",
  String(companyId),
];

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
    queryKey: getCompanyFilesKey(companyId),
    queryFn: () =>
      isSupabaseBackend()
        ? fetchCompanyFiles(companyId).catch(rejectExpiredSession)
        : fetchDemoFiles(),
  });
};

export const useRemoveCompanyFile = (
  companyId: Identifier,
  onRemoved: () => void,
) => {
  const dataProvider = useDataProvider();
  const notify = useNotify();
  const queryClient = useQueryClient();
  const rejectExpiredSession = useRejectExpiredSession();

  return useMutation({
    mutationFn: async (fileId: Identifier) => {
      if (isSupabaseBackend()) {
        await removeCrmFile(fileId).catch(rejectExpiredSession);
      } else {
        await dataProvider.delete("crm_files", { id: fileId });
      }
    },
    onSuccess: () => {
      onRemoved();
      notify("crm.companies.files.remove.success");
    },
    onError: (error) => {
      const key = getRemoveFileErrorKey(error);
      const isAlreadyRemoved = key === "already_removed";
      if (isAlreadyRemoved) onRemoved();
      notify(`crm.companies.files.remove.${key}`, {
        type: isAlreadyRemoved ? "info" : "error",
      });
    },
    onSettled: () =>
      queryClient.invalidateQueries({
        queryKey: getCompanyFilesKey(companyId),
      }),
  });
};

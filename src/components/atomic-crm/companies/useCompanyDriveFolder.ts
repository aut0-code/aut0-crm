import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useDataProvider, type Identifier } from "ra-core";

import {
  createCompanyFolder,
  fetchCompanyDriveFolder,
} from "../providers/supabase/files";
import type { CrmCompanyDriveFolder } from "../types";
import { isSupabaseBackend, useRejectExpiredSession } from "./useAccountLinks";

const getFolderKey = (companyId: Identifier) => [
  "company-drive-folder",
  String(companyId),
];

export const useCompanyDriveFolder = (companyId: Identifier) => {
  const dataProvider = useDataProvider();
  const rejectExpiredSession = useRejectExpiredSession();

  const fetchDemoFolder = async (): Promise<CrmCompanyDriveFolder | null> => {
    const { data } = await dataProvider.getList<CrmCompanyDriveFolder>(
      "crm_company_drive_folders",
      {
        filter: { company_id: companyId },
        pagination: { page: 1, perPage: 1 },
        sort: { field: "id", order: "ASC" },
      },
    );
    return data[0] ?? null;
  };

  return useQuery({
    queryKey: getFolderKey(companyId),
    queryFn: () =>
      isSupabaseBackend()
        ? fetchCompanyDriveFolder(companyId).catch(rejectExpiredSession)
        : fetchDemoFolder(),
  });
};

export const useCreateCompanyFolder = (
  companyId: Identifier,
  onCreated: () => void,
) => {
  const queryClient = useQueryClient();
  const rejectExpiredSession = useRejectExpiredSession();
  return useMutation({
    networkMode: "always",
    mutationFn: (accountEmail: string) =>
      createCompanyFolder(accountEmail, companyId).catch(rejectExpiredSession),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: getFolderKey(companyId),
      });
      onCreated();
    },
  });
};

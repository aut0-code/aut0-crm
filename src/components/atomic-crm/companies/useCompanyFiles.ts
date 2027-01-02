import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useDataProvider,
  useGetIdentity,
  useNotify,
  type Identifier,
} from "ra-core";

import {
  fetchCompanyFiles,
  getAgreementErrorKey,
  getRemoveFileErrorKey,
  removeCrmFile,
  setCrmFileAgreement,
} from "../providers/supabase/files";
import type { CrmFile, CrmFileAgreementState } from "../types";
import { isSupabaseBackend, useRejectExpiredSession } from "./useAccountLinks";

const MAX_DEMO_FILES = 1000;

const getCompanyFilesKey = (companyId: Identifier) => [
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

export const useSetFileAgreement = (file: CrmFile, onMissing: () => void) => {
  const dataProvider = useDataProvider();
  const { identity } = useGetIdentity();
  const notify = useNotify();
  const queryClient = useQueryClient();
  const rejectExpiredSession = useRejectExpiredSession();

  const setDemoAgreement = (state: CrmFileAgreementState) => {
    const isSet = state !== "none";
    return dataProvider.update<CrmFile>("crm_files", {
      id: file.id,
      data: {
        agreement_state: state,
        agreement_set_by_sales_id: isSet ? (identity?.id ?? null) : null,
        agreement_set_at: isSet ? new Date().toISOString() : null,
      },
      previousData: file,
    });
  };

  return useMutation({
    mutationFn: async (state: CrmFileAgreementState) => {
      if (isSupabaseBackend()) {
        await setCrmFileAgreement(file.id, state).catch(rejectExpiredSession);
      } else {
        await setDemoAgreement(state);
      }
    },
    onError: (error) => {
      const key = getAgreementErrorKey(error);
      if (key === "not_found") onMissing();
      notify(`crm.companies.files.agreement.${key}`, { type: "error" });
    },
    onSettled: () =>
      queryClient.invalidateQueries({
        queryKey: getCompanyFilesKey(file.company_id),
      }),
  });
};

import { useQueryClient } from "@tanstack/react-query";

import { isSupabaseBackend } from "../companies/useAccountLinks";

export const PROVIDER_META = { providerEdit: true };

export const useProviderSave = () => {
  const queryClient = useQueryClient();
  if (!isSupabaseBackend()) return {};

  return {
    mutationMode: "pessimistic" as const,
    mutationOptions: {
      meta: PROVIDER_META,
      onSettled: (_data: unknown, error: unknown) => {
        // A refetch after a refused save could reset the open form.
        if (error) return;
        // useCreate and useUpdate cache what was sent, which lacks the saved channels.
        queryClient.removeQueries({
          queryKey: ["contacts", "getOne", { meta: PROVIDER_META }],
          type: "inactive",
        });
        queryClient.invalidateQueries({ queryKey: ["contacts"] });
      },
    },
  };
};

export const useProviderEdit = () => {
  const save = useProviderSave();
  if (!isSupabaseBackend()) return save;

  return {
    ...save,
    queryOptions: {
      meta: PROVIDER_META,
      // Every edit has to start from the current revision, or its save is refused.
      gcTime: 0,
      // ContactLoadStatus shows the error, in place of ra-core's redirect to the list.
      onError: () => {},
    },
  };
};

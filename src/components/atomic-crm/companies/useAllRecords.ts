import { useQuery } from "@tanstack/react-query";
import {
  useDataProvider,
  type DataProvider,
  type GetListResult,
  type RaRecord,
} from "ra-core";

// Matches max_rows in supabase/config.toml: the API cuts longer responses.
const PAGE_SIZE = 1000;
// Pages never overlap or skip a record, because the id is unique.
const BY_ID = { field: "id", order: "ASC" } as const;

type ListParams = { filter: Record<string, unknown>; columns?: string[] };

const readAll = async <RecordType extends RaRecord>(
  dataProvider: DataProvider,
  resource: string,
  { filter, columns }: ListParams,
  signal: AbortSignal,
  page = 1,
): Promise<RecordType[]> => {
  signal.throwIfAborted();
  const { data } = await dataProvider.getList<RecordType>(resource, {
    filter,
    pagination: { page, perPage: PAGE_SIZE },
    sort: BY_ID,
    ...(columns && { meta: { columns } }),
  });
  if (data.length < PAGE_SIZE) return data;
  return [
    ...data,
    ...(await readAll<RecordType>(
      dataProvider,
      resource,
      { filter, columns },
      signal,
      page + 1,
    )),
  ];
};

/** Reads every page of a list. The data is undefined until all of them are in. */
export const useAllRecords = <RecordType extends RaRecord>(
  resource: string,
  params: ListParams,
  { enabled = true }: { enabled?: boolean } = {},
): RecordType[] | undefined => {
  const dataProvider = useDataProvider();
  const { data } = useQuery({
    // React Admin updates and invalidates the lists cached under this prefix.
    queryKey: [resource, "getList", "all", params],
    queryFn: async ({ signal }): Promise<GetListResult<RecordType>> => {
      const data = await readAll<RecordType>(
        dataProvider,
        resource,
        params,
        signal,
      );
      return { data, total: data.length };
    },
    enabled,
  });
  return data?.data;
};

import { QueryClient, type Query } from "@tanstack/react-query";
import type { PersistQueryClientProviderProps } from "@tanstack/react-query-persist-client";
import { createAsyncStoragePersister } from "@tanstack/query-async-storage-persister";

export interface OfflineCache {
  queryClient: QueryClient;
  persistOptions: PersistQueryClientProviderProps["persistOptions"];
  startSession: () => void;
  endSession: () => void;
}

// Change it to discard the caches that earlier versions of the app saved.
const CACHE_VERSION = "2";

const CACHE_OWNER_KEY = "aut0.crm.offline_owner";

const claimCache = (): string => {
  const owner = crypto.randomUUID();
  localStorage.setItem(CACHE_OWNER_KEY, owner);
  return owner;
};

// A restored auth check would show the saved records before the server answers.
const isAuthCheck = ({ queryKey }: Pick<Query, "queryKey">) =>
  queryKey[0] === "auth" && queryKey[1] === "checkAuth";

/**
 * Creates the query cache that the mobile app saves to localStorage, so that a
 * signed-in user can read loaded records offline. It holds private records, so
 * it must be told when a session starts and ends.
 */
export const createOfflineCache = (): OfflineCache => {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        gcTime: 1000 * 60 * 60 * 24, // 24 hours
        networkMode: "offlineFirst",
      },
      mutations: {
        networkMode: "offlineFirst",
      },
    },
  });

  let owner = localStorage.getItem(CACHE_OWNER_KEY) ?? claimCache();
  const persister = createAsyncStoragePersister({
    storage: {
      getItem: (key) => localStorage.getItem(key),
      // Saves are throttled, so one can be due after the session has ended, here or
      // in another tab.
      setItem: (key, value) => {
        if (localStorage.getItem(CACHE_OWNER_KEY) === owner) {
          localStorage.setItem(key, value);
        }
      },
      removeItem: (key) => localStorage.removeItem(key),
    },
  });

  const forgetRecords = () => {
    persister.removeClient();
    // Resetting the queries on screen is up to ra-core, once it has navigated.
    queryClient.removeQueries({ type: "inactive" });
  };

  return {
    queryClient,
    persistOptions: {
      persister,
      buster: CACHE_VERSION,
      dehydrateOptions: {
        // Successful queries (react-query's default rule, inlined because the
        // persister types its own copy of query-core), except auth checks, reads
        // that must not outlive their screen (`gcTime: 0`, like a provider edit) and
        // those flagged with `meta: { persist: false }`, like the global search,
        // which caches one query per typed term.
        shouldDehydrateQuery: (query) =>
          query.state.status === "success" &&
          query.meta?.persist !== false &&
          query.gcTime !== 0 &&
          !isAuthCheck(query),
      },
    },
    startSession: () => {
      forgetRecords();
      owner = claimCache();
    },
    endSession: () => {
      localStorage.removeItem(CACHE_OWNER_KEY);
      forgetRecords();
    },
  };
};

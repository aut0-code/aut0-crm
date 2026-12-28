import type { AuthProvider } from "ra-core";
import { supabaseAuthProvider } from "ra-supabase-core";

import { config } from "../../root/config";
import type { Sale } from "../../types";
import { canAccess } from "../commons/canAccess";
import { getSupabaseClient } from "./supabase";

const getBaseAuthProvider = () =>
  supabaseAuthProvider(getSupabaseClient(), {
    getIdentity: async () => {
      const sale = await getSale();

      if (sale == null) {
        throw new Error();
      }

      return {
        id: sale.id,
        fullName: `${sale.first_name} ${sale.last_name}`,
        avatar: sale.avatar?.src,
      };
    },
  });

// To speed up checks, we cache the initialization state
// and the current sale in the local storage. They are cleared on logout.
const IS_INITIALIZED_CACHE_KEY = "RaStore.auth.is_initialized";
const CURRENT_SALE_CACHE_KEY = "RaStore.auth.current_sale";

type CurrentSale = Pick<
  Sale,
  | "id"
  | "first_name"
  | "last_name"
  | "avatar"
  | "administrator"
  | "disabled"
  | "user_id"
>;

const LOOPBACK_HOST = /^(localhost|.+\.localhost|127(\.\d+){3}|\[::1\])$/;

export function isHostedSupabase(url: string | undefined): boolean {
  if (!url) return false;
  try {
    return !LOOPBACK_HOST.test(new URL(url).hostname);
  } catch {
    return true;
  }
}

function getLocalStorage(): Storage | null {
  if (typeof window !== "undefined" && window.localStorage) {
    return window.localStorage;
  }
  return null;
}

export async function getIsInitialized() {
  const storage = getLocalStorage();
  const cachedValue = storage?.getItem(IS_INITIALIZED_CACHE_KEY);
  if (cachedValue != null) {
    return cachedValue === "true";
  }

  const { data } = await getSupabaseClient()
    .from("init_state")
    .select("is_initialized");
  const isInitialized = data?.at(0)?.is_initialized > 0;

  if (isInitialized) {
    storage?.setItem(IS_INITIALIZED_CACHE_KEY, "true");
  }

  return isInitialized;
}

const getSessionUserId = async (): Promise<string | undefined> => {
  const { data, error } = await getSupabaseClient().auth.getSession();
  return error ? undefined : data.session?.user.id;
};

const readCachedSale = (userId: string): CurrentSale | undefined => {
  const cachedValue = getLocalStorage()?.getItem(CURRENT_SALE_CACHE_KEY);
  if (cachedValue == null) return undefined;
  const sale: CurrentSale = JSON.parse(cachedValue);
  return sale.user_id === userId ? sale : undefined;
};

const cacheSale = (sale: CurrentSale) =>
  getLocalStorage()?.setItem(CURRENT_SALE_CACHE_KEY, JSON.stringify(sale));

const fetchOwnSale = async (userId: string) =>
  getSupabaseClient()
    .from("sales")
    .select(
      "id, first_name, last_name, avatar, administrator, disabled, user_id",
    )
    .match({ user_id: userId })
    .maybeSingle<CurrentSale>();

const getSale = async (): Promise<CurrentSale | undefined> => {
  const userId = await getSessionUserId();
  if (userId == null) return undefined;

  const cachedSale = readCachedSale(userId);
  if (cachedSale) return cachedSale;

  const { data: sale, error } = await fetchOwnSale(userId);
  if (sale == null || error) return undefined;

  if (!sale.disabled) cacheSale(sale);
  return sale;
};

const endLocalSession = async () => {
  clearCache();
  await getSupabaseClient().auth.signOut({ scope: "local" });
};

const checkMembership = async () => {
  const userId = await getSessionUserId();
  if (userId == null) return Promise.reject();

  const { data: sale, error, status } = await fetchOwnSale(userId);

  if (error) {
    // postgrest-js reports status 0 when it gets no usable response.
    if (status === 0 && readCachedSale(userId)) return;
    await endLocalSession();
    throw { redirectTo: "/login" };
  }

  if (sale == null || sale.disabled) {
    await endLocalSession();
    throw { redirectTo: "/login", message: "crm.auth.access_removed" };
  }

  cacheSale(sale);
};

function clearCache() {
  const storage = getLocalStorage();
  storage?.removeItem(IS_INITIALIZED_CACHE_KEY);
  storage?.removeItem(CURRENT_SALE_CACHE_KEY);
}

export const getAuthProvider = (): AuthProvider => {
  const baseAuthProvider = getBaseAuthProvider();
  return {
    ...baseAuthProvider,
    login: async (params) => {
      if (params.ssoDomain) {
        const { error } = await getSupabaseClient().auth.signInWithSSO({
          domain: params.ssoDomain,
        });
        if (error) {
          throw error;
        }
        return;
      }
      return baseAuthProvider.login(params);
    },
    logout: async () => {
      clearCache();
      // Preserve independent MCP OAuth and other browser sessions.
      const { error } = await getSupabaseClient().auth.signOut({
        scope: "local",
      });
      if (error) {
        throw error;
      }
    },
    checkAuth: async (params) => {
      // Users are on the set-password page, nothing to do
      if (
        window.location.pathname === "/set-password" ||
        window.location.hash.includes("#/set-password")
      ) {
        return;
      }
      // Users are on the forgot-password page, nothing to do
      if (
        window.location.pathname === "/forgot-password" ||
        window.location.hash.includes("#/forgot-password")
      ) {
        return;
      }
      // Users are on the sign-up page, nothing to do
      if (
        window.location.pathname === "/sign-up" ||
        window.location.hash.includes("#/sign-up")
      ) {
        return;
      }

      const isInitialized = await getIsInitialized();

      if (!isInitialized) {
        await getSupabaseClient().auth.signOut({ scope: "local" });
        throw {
          redirectTo: isHostedSupabase(config.supabaseUrl)
            ? "/login"
            : "/sign-up",
          message: false,
        };
      }

      await baseAuthProvider.checkAuth(params);
      await checkMembership();
    },
    canAccess: async (params) => {
      const isInitialized = await getIsInitialized();
      if (!isInitialized) return false;

      // Get the current user
      const sale = await getSale();
      if (sale == null || sale.disabled) return false;

      // Compute access rights from the sale role
      const role = sale.administrator ? "admin" : "user";
      return canAccess(role, params);
    },
    getAuthorizationDetails(authorizationId: string) {
      return getSupabaseClient().auth.oauth.getAuthorizationDetails(
        authorizationId,
      );
    },
    approveAuthorization(authorizationId: string) {
      return getSupabaseClient().auth.oauth.approveAuthorization(
        authorizationId,
      );
    },
    denyAuthorization(authorizationId: string) {
      return getSupabaseClient().auth.oauth.denyAuthorization(authorizationId);
    },
  };
};

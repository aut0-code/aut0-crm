import type { AuthProvider } from "ra-core";
import { supabaseAuthProvider } from "ra-supabase-core";

import {
  abandonGoogleInvitation,
  startGoogleInvitation,
} from "../../login/googleInvitation";
import { startGoogleSignIn } from "../../login/googleSignIn";
import {
  getNoticeRedirect,
  getNoticeRefusal,
  setSignInNotice,
} from "../../login/signInNotice";
import { config, type RuntimeConfig } from "../../root/config";
import type { Sale } from "../../types";
import { canAccess } from "../commons/canAccess";
import { getSupabaseClient } from "./supabase";

const getBaseAuthProvider = (): AuthProvider => {
  const baseAuthProvider: AuthProvider = supabaseAuthProvider(
    getSupabaseClient(),
    {
      getIdentity: async ({ id: userId, app_metadata }) => {
        const sale = await getSale();

        if (sale == null) {
          throw new Error();
        }

        // Another account signed in since the user was read.
        if (sale.user_id !== userId) {
          return baseAuthProvider.getIdentity!();
        }

        return {
          id: sale.id,
          fullName: `${sale.first_name} ${sale.last_name}`,
          avatar: sale.avatar?.src,
          administrator: sale.administrator,
          crmRole: app_metadata.crm_role,
          actorType: app_metadata.actor_type,
        };
      },
    },
  );
  return baseAuthProvider;
};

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

// Matches hostnames as URL serializes them: a final dot stays on "localhost.", and
// [::ffff:127.0.0.1] becomes [::ffff:7f00:1].
const LOOPBACK_HOST =
  /^((.+\.)?localhost\.?|127(\.\d+){3}|\[::1\]|\[::ffff:7f[\da-f]{2}:[\da-f]+\])$/;

export function isHostedSupabase(url: string | undefined): boolean {
  if (!url) return false;
  try {
    return !LOOPBACK_HOST.test(new URL(url).hostname);
  } catch {
    return true;
  }
}

export function isSyntheticLane({
  syntheticLane,
  supabaseUrl,
}: RuntimeConfig): boolean {
  return (
    syntheticLane === true &&
    Boolean(supabaseUrl) &&
    !isHostedSupabase(supabaseUrl)
  );
}

function getLocalStorage(): Storage | null {
  if (typeof window !== "undefined" && window.localStorage) {
    return window.localStorage;
  }
  return null;
}

async function queryInitState() {
  const initState = getSupabaseClient().from("init_state");
  if (isSyntheticLane(config)) {
    const { data } = await initState.select(
      "is_initialized, has_fixture_sales",
    );
    const row = data?.at(0);
    return {
      hasRealSales: row?.is_initialized > 0,
      hasFixtureSales: row?.has_fixture_sales === true,
    };
  }

  const { data } = await initState.select("is_initialized");
  return {
    hasRealSales: data?.at(0)?.is_initialized > 0,
    hasFixtureSales: false,
  };
}

export async function getIsInitialized() {
  const storage = getLocalStorage();
  const cachedValue = storage?.getItem(IS_INITIALIZED_CACHE_KEY);
  if (cachedValue != null) {
    return cachedValue === "true";
  }

  const { hasRealSales, hasFixtureSales } = await queryInitState();

  // Fixture runs get cleaned up and the lane flag can be turned off, so an answer
  // that rests on fixtures alone is never cached.
  if (hasRealSales) {
    storage?.setItem(IS_INITIALIZED_CACHE_KEY, "true");
  }

  return hasRealSales || hasFixtureSales;
}

interface CurrentSession {
  userId: string;
  /** Differs between two sessions of the same user. */
  key: string;
}

// Unlike the token itself, its session_id claim survives a token refresh.
const getSessionId = (accessToken: string): string => {
  try {
    const payload = accessToken
      .split(".")[1]
      .replace(/-/g, "+")
      .replace(/_/g, "/");
    return JSON.parse(atob(payload)).session_id ?? accessToken;
  } catch {
    return accessToken;
  }
};

// Reads the stored session, which all tabs share.
const getCurrentSession = async (): Promise<CurrentSession | undefined> => {
  const { data, error } = await getSupabaseClient().auth.getSession();
  if (error || data.session == null) return undefined;

  const { user, access_token } = data.session;
  return { userId: user.id, key: `${user.id}/${getSessionId(access_token)}` };
};

const readCachedSale = (userId: string): CurrentSale | undefined => {
  const cachedValue = getLocalStorage()?.getItem(CURRENT_SALE_CACHE_KEY);
  if (cachedValue == null) return undefined;
  const sale: CurrentSale = JSON.parse(cachedValue);
  return sale.user_id === userId ? sale : undefined;
};

const cacheSale = (sale: CurrentSale) =>
  getLocalStorage()?.setItem(CURRENT_SALE_CACHE_KEY, JSON.stringify(sale));

const queryOwnSale = async (userId: string) =>
  getSupabaseClient()
    .from("sales")
    .select(
      "id, first_name, last_name, avatar, administrator, disabled, user_id",
    )
    .match({ user_id: userId })
    // Retries take 7 seconds, which an offline device would spend loading.
    .retry(navigator.onLine)
    .maybeSingle<CurrentSale>();

let pendingQuery:
  { sessionKey: string; reply: ReturnType<typeof queryOwnSale> } | undefined;

// A list checks permissions once per row, so simultaneous reads share a query.
const fetchOwnSale = ({ userId, key }: CurrentSession) => {
  if (pendingQuery?.sessionKey === key) return pendingQuery.reply;

  const reply = queryOwnSale(userId).finally(() => {
    if (pendingQuery?.reply === reply) pendingQuery = undefined;
  });
  pendingQuery = { sessionKey: key, reply };
  return reply;
};

// Changes as soon as this tab starts to end a session, which stays readable until
// sign-out completes. Sessions ended in other tabs are recognized by their key.
let sessionEpoch = 0;

let runningSignOut: Promise<unknown> = Promise.resolve();
let hasSignedOut = false;

interface OwnSale {
  sale: CurrentSale | null;
  isUnverified: boolean;
}

/**
 * Reads the session user's sale from the server and updates the cache.
 * Returns undefined without a session. Starts over if the session changed while
 * waiting, so that a late reply is never applied to another session.
 */
const readOwnSale = async (
  signal?: AbortSignal,
): Promise<OwnSale | undefined> => {
  const epoch = sessionEpoch;
  const session = await getCurrentSession();
  if (session == null) return undefined;

  const { data: sale, error, status } = await fetchOwnSale(session);
  const currentSession = await getCurrentSession();
  signal?.throwIfAborted();
  if (epoch !== sessionEpoch || currentSession?.key !== session.key) {
    return readOwnSale(signal);
  }
  hasSignedOut = false;

  if (error) {
    // postgrest-js reports status 0 when it gets no usable response.
    const cachedSale =
      status === 0 ? readCachedSale(session.userId) : undefined;
    return { sale: cachedSale ?? null, isUnverified: cachedSale == null };
  }

  if (sale == null || sale.disabled) {
    getLocalStorage()?.removeItem(CURRENT_SALE_CACHE_KEY);
  } else {
    cacheSale(sale);
    setSignInNotice(undefined);
  }
  return { sale, isUnverified: false };
};

const getSale = async (): Promise<CurrentSale | undefined> => {
  const session = await getCurrentSession();
  if (session == null) return undefined;

  const cachedSale = readCachedSale(session.userId);
  if (cachedSale) return cachedSale;

  return (await readOwnSale())?.sale ?? undefined;
};

const signOutLocally = async () => {
  hasSignedOut = false;
  clearCache();
  try {
    // Preserve independent MCP OAuth and other browser sessions.
    const reply = await getSupabaseClient().auth.signOut({ scope: "local" });
    hasSignedOut = reply.error == null;
    return reply;
  } finally {
    // The session stays readable until sign-out ends, so a read may have cached it.
    clearCache();
  }
};

const endLocalSession = () => {
  const reply = signOutLocally();
  runningSignOut = reply.catch(() => undefined);
  return reply;
};

// The page on screen refetches as the anon role once its session ends. The
// server refuses that, but there is no session left to log out of. After a failed
// sign-out the page is still open, so the refusal has to end the session.
const isLoggedOut = async () => {
  await runningSignOut;
  return hasSignedOut && (await getCurrentSession()) == null;
};

const checkInitialized = async (signal?: AbortSignal): Promise<void> => {
  const session = await getCurrentSession();
  const isInitialized = await getIsInitialized();
  const currentSession = await getCurrentSession();
  signal?.throwIfAborted();
  if (isInitialized) return;
  if (currentSession?.key !== session?.key) return checkInitialized(signal);

  await getSupabaseClient().auth.signOut({ scope: "local" });
  throw {
    redirectTo: isHostedSupabase(config.supabaseUrl) ? "/login" : "/sign-up",
    message: false,
  };
};

const checkMembership = async (signal?: AbortSignal) => {
  const ownSale = await readOwnSale(signal);
  if (ownSale == null) return Promise.reject();

  const { sale, isUnverified } = ownSale;
  if (isUnverified) {
    await endLocalSession();
    throw { redirectTo: "/login" };
  }

  if (sale == null || sale.disabled) {
    await endLocalSession();
    throw refuseRemovedMember();
  }
};

const refuseRemovedMember = () => {
  setSignInNotice("access_removed");
  return getNoticeRefusal();
};

/** Without an error, tells ra-core that nobody is signed in yet: the page is leaving. */
const rejectUntilReturn = (error: Error | null) =>
  Promise.reject(error ?? undefined);

function clearCache() {
  sessionEpoch += 1;
  pendingQuery = undefined;
  const storage = getLocalStorage();
  storage?.removeItem(IS_INITIALIZED_CACHE_KEY);
  storage?.removeItem(CURRENT_SALE_CACHE_KEY);
}

export const getAuthProvider = (): AuthProvider => {
  const baseAuthProvider = getBaseAuthProvider();
  return {
    ...baseAuthProvider,
    login: async (params) => {
      setSignInNotice(undefined);
      if (!params.isInvitation && !params.session) abandonGoogleInvitation();
      if (params.ssoDomain) {
        const { error } = await startGoogleSignIn().auth.signInWithSSO({
          domain: params.ssoDomain,
        });
        return rejectUntilReturn(error);
      }
      if (params.googleDomain) {
        const { origin, pathname } = window.location;
        const { auth } = params.isInvitation
          ? startGoogleInvitation()
          : startGoogleSignIn();
        const { error } = await auth.signInWithOAuth({
          provider: "google",
          options: {
            redirectTo: `${origin}${pathname}`,
            // Google does not enforce `hd`: the database refuses other domains.
            queryParams: { hd: params.googleDomain, prompt: "select_account" },
          },
        });
        return rejectUntilReturn(error);
      }
      if (params.session) {
        const { error } = await getSupabaseClient().auth.setSession(
          params.session,
        );
        if (error) {
          throw error;
        }
        return;
      }
      return baseAuthProvider.login(params);
    },
    logout: async () => {
      const { error } = await endLocalSession();
      if (error) {
        throw error;
      }
      return getNoticeRedirect();
    },
    checkError: async (error) => {
      if (await isLoggedOut()) return;
      if (error.status === 401 || error.status === 403) {
        const ownSale = await readOwnSale();
        if (ownSale && !ownSale.isUnverified) {
          const { sale } = ownSale;
          if (sale == null || sale.disabled) throw refuseRemovedMember();
          // The 401 answers a request that an earlier session sent.
          if (error.status === 401) return;
        }
      }
      return baseAuthProvider.checkError(error);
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

      await checkInitialized(params?.signal);
      await baseAuthProvider.checkAuth(params).catch((error) => {
        throw getNoticeRefusal() ?? error;
      });
      await checkMembership(params?.signal);
    },
    canAccess: async (params) => {
      const isInitialized = await getIsInitialized();
      if (!isInitialized) return false;

      const sale = (await readOwnSale())?.sale;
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

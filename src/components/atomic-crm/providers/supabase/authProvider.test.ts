import { createClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { setSignInNotice } from "../../login/signInNotice";
import {
  getAuthProvider,
  getIsInitialized,
  isHostedSupabase,
  isSyntheticLane,
} from "./authProvider";

const IS_INITIALIZED_KEY = "RaStore.auth.is_initialized";
const CURRENT_SALE_KEY = "RaStore.auth.current_sale";
const LOOPBACK_URL = "http://127.0.0.1:54341";
const HOSTED_URL = "https://abc.supabase.co";

const {
  signOut,
  signInWithOAuth,
  getSession,
  getUser,
  selectInitState,
  fetchSale,
  config,
} = vi.hoisted(() => ({
  signOut: vi.fn(),
  signInWithOAuth: vi.fn(),
  getSession: vi.fn(),
  getUser: vi.fn(),
  selectInitState: vi.fn(),
  fetchSale: vi.fn(),
  config: { supabaseUrl: "", syntheticLane: false },
}));

vi.mock("../../root/config", () => ({ config }));

vi.mock("../../login/googleSignIn", () => ({
  startGoogleSignIn: () => ({ auth: { signInWithOAuth } }),
}));

vi.mock("./supabase", () => ({
  getSupabaseClient: () => ({
    auth: { signOut, getSession, getUser },
    from: (table: string) => ({
      select: (columns: string) =>
        table === "init_state"
          ? selectInitState(columns)
          : {
              match: (filter: { user_id: string }) => ({
                retry: () => ({
                  maybeSingle: () => fetchSale(filter.user_id, columns),
                }),
              }),
            },
    }),
  }),
}));

const buildSale = (overrides = {}) => ({
  id: 1,
  first_name: "Avery",
  last_name: "Test",
  avatar: null,
  administrator: false,
  disabled: false,
  user_id: "user-a",
  ...overrides,
});

const buildAccessToken = (sessionId: string, issuedAt = 0) =>
  `header.${btoa(JSON.stringify({ session_id: sessionId, iat: issuedAt }))}.signature`;

const signInAs = (
  userId: string,
  accessToken = buildAccessToken(`session-of-${userId}`),
  appMetadata = {},
) => {
  const user = { id: userId, app_metadata: appMetadata };
  getSession.mockResolvedValue({
    data: { session: { user, access_token: accessToken } },
    error: null,
  });
  getUser.mockResolvedValue({ data: { user }, error: null });
};

const respondWithSale = (sale: object | null) =>
  fetchSale.mockResolvedValue({ data: sale, error: null, status: 200 });

const respondWithError = (status: number) =>
  fetchSale.mockResolvedValue({
    data: null,
    error: { message: "Request failed" },
    status,
  });

const cacheSale = (sale: object) =>
  localStorage.setItem(CURRENT_SALE_KEY, JSON.stringify(sale));

const readCachedSale = () =>
  JSON.parse(localStorage.getItem(CURRENT_SALE_KEY) ?? "null");

const activeMemberReply = { data: buildSale(), error: null, status: 200 };

const deferSaleReply = () => {
  let reply = (_response: object) => {};
  fetchSale.mockReturnValueOnce(
    new Promise<object>((resolve) => {
      reply = resolve;
    }),
  );
  return (response: object) => reply(response);
};

const signOutEndsSession = () =>
  signOut.mockImplementation(async () => {
    getSession.mockResolvedValue({ data: { session: null }, error: null });
    return { error: null };
  });

// The query string loads a second copy of the module, with its own state.
const openOtherTab = async () => {
  // @ts-expect-error TypeScript does not resolve query strings
  const otherTab = await import("./authProvider?other-tab");
  expect(otherTab.getAuthProvider).not.toBe(getAuthProvider);
  return otherTab.getAuthProvider() as ReturnType<typeof getAuthProvider>;
};

const listContacts = { action: "list", resource: "contacts" };

beforeEach(() => {
  vi.resetAllMocks();
  setSignInNotice(undefined);
  localStorage.removeItem(IS_INITIALIZED_KEY);
  localStorage.removeItem(CURRENT_SALE_KEY);
  config.supabaseUrl = LOOPBACK_URL;
  config.syntheticLane = false;
  signOut.mockResolvedValue({ error: null });
  selectInitState.mockResolvedValue({ data: [{ is_initialized: 1 }] });
  signInAs("user-a");
  respondWithSale(buildSale());
});

describe("Supabase session isolation", () => {
  it("logs out only the browser session and clears the identity cache", async () => {
    localStorage.setItem(IS_INITIALIZED_KEY, "true");
    cacheSale(buildSale());

    await getAuthProvider().logout({});

    expect(signOut).toHaveBeenCalledExactlyOnceWith({ scope: "local" });
    expect(localStorage.getItem(IS_INITIALIZED_KEY)).toBeNull();
    expect(readCachedSale()).toBeNull();
  });

  it("propagates logout errors", async () => {
    const error = new Error("Sign-out failed");
    signOut.mockResolvedValue({ error });

    await expect(getAuthProvider().logout({})).rejects.toBe(error);
    expect(signOut).toHaveBeenCalledExactlyOnceWith({ scope: "local" });
  });

  it.each([
    { name: "loopback", url: LOOPBACK_URL, redirectTo: "/sign-up" },
    {
      name: "absolute localhost",
      url: "http://localhost.:54341",
      redirectTo: "/sign-up",
    },
    { name: "hosted", url: HOSTED_URL, redirectTo: "/login" },
  ])(
    "preserves other sessions when redirecting an uninitialized $name CRM to $redirectTo",
    async ({ url, redirectTo }) => {
      config.supabaseUrl = url;
      selectInitState.mockResolvedValue({ data: [{ is_initialized: 0 }] });

      await expect(getAuthProvider().checkAuth({})).rejects.toEqual({
        redirectTo,
        message: false,
      });

      expect(signOut).toHaveBeenCalledExactlyOnceWith({ scope: "local" });
    },
  );
});

describe("Supabase session membership", () => {
  it("accepts an active member and refreshes the cached sale", async () => {
    cacheSale(buildSale({ administrator: true }));

    await expect(getAuthProvider().checkAuth({})).resolves.toBeUndefined();

    expect(signOut).not.toHaveBeenCalled();
    expect(readCachedSale()).toEqual(buildSale());
  });

  it.each([
    { name: "missing", sale: null },
    { name: "disabled", sale: buildSale({ disabled: true }) },
  ])("ends the local session when the sales row is $name", async ({ sale }) => {
    cacheSale(buildSale());
    respondWithSale(sale);

    await expect(getAuthProvider().checkAuth({})).rejects.toEqual({
      redirectTo: "/login?reason=access_removed",
      message: false,
    });

    expect(signOut).toHaveBeenCalledExactlyOnceWith({ scope: "local" });
    expect(readCachedSale()).toBeNull();
  });

  it("fails closed when the server rejects the membership query", async () => {
    cacheSale(buildSale());
    respondWithError(500);

    await expect(getAuthProvider().checkAuth({})).rejects.toEqual({
      redirectTo: "/login",
    });

    expect(signOut).toHaveBeenCalledExactlyOnceWith({ scope: "local" });
    expect(readCachedSale()).toBeNull();
  });

  it("keeps a verified member signed in while the server is unreachable", async () => {
    cacheSale(buildSale());
    respondWithError(0);

    await expect(getAuthProvider().checkAuth({})).resolves.toBeUndefined();

    expect(signOut).not.toHaveBeenCalled();
    expect(readCachedSale()).toEqual(buildSale());
  });

  it("fails closed when the server is unreachable and the cached sale belongs to another user", async () => {
    cacheSale(buildSale({ user_id: "user-b" }));
    respondWithError(0);

    await expect(getAuthProvider().checkAuth({})).rejects.toEqual({
      redirectTo: "/login",
    });

    expect(readCachedSale()).toBeNull();
  });

  it("rejects without a membership query when there is no session", async () => {
    getSession.mockResolvedValue({ data: { session: null }, error: null });

    await expect(getAuthProvider().checkAuth({})).rejects.toBeUndefined();

    expect(fetchSale).not.toHaveBeenCalled();
  });

  it("denies access to a disabled sale and allows an active one", async () => {
    respondWithSale(buildSale({ disabled: true }));
    await expect(getAuthProvider().canAccess!(listContacts)).resolves.toBe(
      false,
    );

    respondWithSale(buildSale());
    await expect(getAuthProvider().canAccess!(listContacts)).resolves.toBe(
      true,
    );
  });

  it.each([
    { name: "disabled", sale: buildSale({ disabled: true }) },
    { name: "missing", sale: null },
  ])(
    "denies access and drops the cached sale once a verified member is $name",
    async ({ sale }) => {
      const authProvider = getAuthProvider();
      await authProvider.checkAuth({});
      respondWithSale(sale);

      await expect(authProvider.canAccess!(listContacts)).resolves.toBe(false);

      expect(readCachedSale()).toBeNull();
    },
  );

  it("applies a role change to the next permission check", async () => {
    cacheSale(buildSale({ administrator: true }));

    await expect(
      getAuthProvider().canAccess!({ action: "list", resource: "sales" }),
    ).resolves.toBe(false);
  });

  it("denies access when the server rejects the membership query", async () => {
    cacheSale(buildSale());
    respondWithError(500);

    await expect(getAuthProvider().canAccess!(listContacts)).resolves.toBe(
      false,
    );
  });

  it("keeps the access of a verified member while the server is unreachable", async () => {
    cacheSale(buildSale());
    respondWithError(0);

    await expect(getAuthProvider().canAccess!(listContacts)).resolves.toBe(
      true,
    );
  });

  it("shares one membership query between simultaneous permission checks", async () => {
    const authProvider = getAuthProvider();

    const results = await Promise.all(
      Array.from({ length: 25 }, () => authProvider.canAccess!(listContacts)),
    );

    expect(results).toEqual(Array(25).fill(true));
    expect(fetchSale).toHaveBeenCalledOnce();
  });
});

describe("Supabase membership replies that arrive after the session changed", () => {
  const lateReplies = [
    {
      name: "active",
      response: {
        data: buildSale({ first_name: "Outdated" }),
        error: null,
        status: 200,
      },
    },
    { name: "missing", response: { data: null, error: null, status: 200 } },
    {
      name: "disabled",
      response: {
        data: buildSale({ disabled: true }),
        error: null,
        status: 200,
      },
    },
    {
      name: "failed",
      response: { data: null, error: { message: "Failed" }, status: 500 },
    },
  ];
  const nextSale = buildSale({ id: 2, first_name: "Blake", user_id: "user-b" });

  beforeEach(() => {
    localStorage.setItem(IS_INITIALIZED_KEY, "true");
    signOutEndsSession();
  });

  it.each([
    {
      name: "checkAuth",
      read: () => getAuthProvider().checkAuth({}),
    },
    {
      name: "canAccess",
      read: () => getAuthProvider().canAccess!(listContacts),
    },
    {
      name: "getIdentity",
      read: () => getAuthProvider().getIdentity!(),
    },
  ])("does not restore the identity after logout from $name", async (check) => {
    const reply = deferSaleReply();
    const pending = Promise.allSettled([check.read()]);
    await vi.waitFor(() => expect(fetchSale).toHaveBeenCalledOnce());

    await getAuthProvider().logout({});
    reply(activeMemberReply);
    await pending;

    expect(readCachedSale()).toBeNull();
  });

  it("does not keep an identity cached while logout is in progress", async () => {
    let finishSignOut = () => {};
    signOut.mockReturnValue(
      new Promise((resolve) => {
        finishSignOut = () => resolve({ error: null });
      }),
    );
    const authProvider = getAuthProvider();

    const logout = authProvider.logout({});
    await authProvider.getIdentity!();
    finishSignOut();
    await logout;

    expect(readCachedSale()).toBeNull();
  });

  it("does not sign out twice when a check fails while logout is in progress", async () => {
    let finishSignOut = () => {};
    signOut.mockReturnValueOnce(
      new Promise((resolve) => {
        finishSignOut = () => resolve({ error: null });
      }),
    );
    const authProvider = getAuthProvider();
    const reply = deferSaleReply();
    const pending = Promise.allSettled([authProvider.checkAuth({})]);
    await vi.waitFor(() => expect(fetchSale).toHaveBeenCalledOnce());

    const logout = authProvider.logout({});
    reply({ data: null, error: { message: "Failed" }, status: 500 });
    await pending;
    finishSignOut();
    await logout;

    expect(signOut).toHaveBeenCalledOnce();
    expect(readCachedSale()).toBeNull();
  });

  it.each(lateReplies)(
    "keeps the next user signed in when the previous check gets a late $name reply",
    async ({ response }) => {
      const reply = deferSaleReply();
      const abortController = new AbortController();
      const authProvider = getAuthProvider();
      const pending = Promise.allSettled([
        authProvider.checkAuth({ signal: abortController.signal }),
      ]);
      await vi.waitFor(() => expect(fetchSale).toHaveBeenCalledOnce());

      await authProvider.logout({});
      abortController.abort();
      signInAs("user-b");
      respondWithSale(nextSale);
      await authProvider.checkAuth({});
      reply(response);
      await pending;

      expect(signOut).toHaveBeenCalledOnce();
      expect(readCachedSale()).toEqual(nextSale);
    },
  );

  it.each(lateReplies)(
    "rechecks the current user when the session was replaced elsewhere before a late $name reply",
    async ({ response }) => {
      const reply = deferSaleReply();
      const pending = getAuthProvider().checkAuth({});
      await vi.waitFor(() => expect(fetchSale).toHaveBeenCalledOnce());

      signInAs("user-b");
      respondWithSale(nextSale);
      reply(response);

      await expect(pending).resolves.toBeUndefined();
      expect(signOut).not.toHaveBeenCalled();
      expect(readCachedSale()).toEqual(nextSale);
    },
  );

  it.each(lateReplies)(
    "keeps the new session of the same user from another tab after a late $name reply",
    async ({ response }) => {
      const tabA = getAuthProvider();
      const tabB = await openOtherTab();
      await tabA.checkAuth({});
      fetchSale.mockClear();
      const reply = deferSaleReply();
      const pending = tabA.checkAuth({});
      await vi.waitFor(() => expect(fetchSale).toHaveBeenCalledOnce());

      await tabB.logout({});
      signInAs("user-a", buildAccessToken("session-2"));
      await tabB.checkAuth({});
      reply(response);

      await expect(pending).resolves.toBeUndefined();
      expect(signOut).toHaveBeenCalledOnce();
      expect(readCachedSale()).toEqual(buildSale());
    },
  );

  it("tells the sessions of a user apart when the access token is opaque", async () => {
    signInAs("user-a", "opaque-1");
    const reply = deferSaleReply();
    const pending = getAuthProvider().checkAuth({});
    await vi.waitFor(() => expect(fetchSale).toHaveBeenCalledOnce());

    signInAs("user-a", "opaque-2");
    reply({ data: null, error: { message: "Failed" }, status: 500 });

    await expect(pending).resolves.toBeUndefined();
    expect(signOut).not.toHaveBeenCalled();
  });

  it("does not check a new session with the pending query of the previous one", async () => {
    const reply = deferSaleReply();
    const authProvider = getAuthProvider();
    const previousCheck = authProvider.checkAuth({});
    await vi.waitFor(() => expect(fetchSale).toHaveBeenCalledOnce());

    signInAs("user-a", buildAccessToken("session-2"));
    const nextCheck = authProvider.checkAuth({});
    await new Promise((resolve) => setTimeout(resolve));
    reply({ data: null, error: { message: "Failed" }, status: 500 });

    await expect(previousCheck).resolves.toBeUndefined();
    await expect(nextCheck).resolves.toBeUndefined();
    expect(signOut).not.toHaveBeenCalled();
  });

  it("accepts a reply that arrives after a token refresh of the same session", async () => {
    signInAs("user-a", buildAccessToken("session-1", 1));
    const reply = deferSaleReply();
    const pending = getAuthProvider().checkAuth({});
    await vi.waitFor(() => expect(fetchSale).toHaveBeenCalledOnce());

    signInAs("user-a", buildAccessToken("session-1", 2));
    reply(activeMemberReply);

    await expect(pending).resolves.toBeUndefined();
    expect(fetchSale).toHaveBeenCalledOnce();
    expect(signOut).not.toHaveBeenCalled();
    expect(readCachedSale()).toEqual(buildSale());
  });

  it("keeps a session opened in another tab when the CRM is late to report it was uninitialized", async () => {
    localStorage.removeItem(IS_INITIALIZED_KEY);
    getSession.mockResolvedValue({ data: { session: null }, error: null });
    let replyInitState = (_response: object) => {};
    selectInitState.mockReturnValueOnce(
      new Promise<object>((resolve) => {
        replyInitState = resolve;
      }),
    );
    const pending = getAuthProvider().checkAuth({});
    await vi.waitFor(() => expect(selectInitState).toHaveBeenCalledOnce());

    signInAs("user-a");
    replyInitState({ data: [{ is_initialized: 0 }] });

    await expect(pending).resolves.toBeUndefined();
    expect(signOut).not.toHaveBeenCalled();
  });

  it("does not sign out when a canceled check learns late that the CRM was uninitialized", async () => {
    localStorage.removeItem(IS_INITIALIZED_KEY);
    let replyInitState = (_response: object) => {};
    selectInitState.mockReturnValue(
      new Promise<object>((resolve) => {
        replyInitState = resolve;
      }),
    );
    const abortController = new AbortController();
    const pending = Promise.allSettled([
      getAuthProvider().checkAuth({ signal: abortController.signal }),
    ]);

    abortController.abort();
    replyInitState({ data: [{ is_initialized: 0 }] });
    await pending;

    expect(signOut).not.toHaveBeenCalled();
  });
});

describe("Supabase errors after a logout", () => {
  const unauthorized = { status: 401 };
  const signOutError = new Error("Sign-out failed");

  const signOutLater = () => {
    let finishSignOut = (_reply: { error: Error | null }) => {};
    signOut.mockReturnValueOnce(
      new Promise((resolve) => {
        finishSignOut = resolve;
      }),
    );
    return (error: Error | null = null) => {
      getSession.mockResolvedValue({ data: { session: null }, error: null });
      finishSignOut({ error });
    };
  };

  beforeEach(async () => {
    signOutEndsSession();
    await getAuthProvider().checkAuth({});
  });

  it.each([401, 403])(
    "ignores a late %i reply once the user has logged out",
    async (status) => {
      const authProvider = getAuthProvider();
      await authProvider.logout({});

      await expect(
        authProvider.checkError({ status }),
      ).resolves.toBeUndefined();
    },
  );

  it("ignores a refused request while logout is in progress", async () => {
    const finishSignOut = signOutLater();
    const authProvider = getAuthProvider();

    const logout = authProvider.logout({});
    await authProvider.getIdentity!();
    const refusal = authProvider.checkError(unauthorized);
    finishSignOut();

    await expect(refusal).resolves.toBeUndefined();
    await logout;
  });

  // The Supabase client drops the session even when the server fails to revoke it.
  it.each([
    { outcome: "returns an error", fail: () => ({ error: signOutError }) },
    { outcome: "throws", fail: () => Promise.reject(signOutError) },
  ])(
    "ends the session on a refused request after a sign-out that $outcome",
    async ({ fail }) => {
      signOut.mockImplementationOnce(async () => {
        getSession.mockResolvedValue({ data: { session: null }, error: null });
        return fail();
      });
      const authProvider = getAuthProvider();
      await expect(authProvider.logout({})).rejects.toBe(signOutError);

      await expect(
        authProvider.checkError(unauthorized),
      ).rejects.toBeUndefined();
    },
  );

  it("ends the session on a request refused during a sign-out that fails", async () => {
    const finishSignOut = signOutLater();
    const authProvider = getAuthProvider();

    const logout = authProvider.logout({});
    const refusal = authProvider.checkError(unauthorized);
    finishSignOut(signOutError);

    await expect(logout).rejects.toBe(signOutError);
    await expect(refusal).rejects.toBeUndefined();
  });

  it("ignores a refused request once a failed logout is retried", async () => {
    signOut.mockResolvedValueOnce({ error: signOutError });
    const authProvider = getAuthProvider();
    await expect(authProvider.logout({})).rejects.toBe(signOutError);
    await authProvider.logout({});

    await expect(
      authProvider.checkError(unauthorized),
    ).resolves.toBeUndefined();
  });

  it.each([401, 403])(
    "ends a session that the server refuses with %i",
    async (status) => {
      respondWithError(status);

      await expect(
        getAuthProvider().checkError({ status }),
      ).rejects.toBeUndefined();
    },
  );

  it("ends a session that expired without a logout", async () => {
    getSession.mockResolvedValue({ data: { session: null }, error: null });

    await expect(
      getAuthProvider().checkError(unauthorized),
    ).rejects.toBeUndefined();
  });

  it("ends a refused session that started after a logout", async () => {
    const authProvider = getAuthProvider();
    await authProvider.logout({});
    signInAs("user-b");
    respondWithError(401);

    await expect(authProvider.checkError(unauthorized)).rejects.toBeUndefined();
  });

  it("keeps the next person signed in when a late 401 of the previous one arrives", async () => {
    const authProvider = getAuthProvider();
    await authProvider.logout({});
    signInAs("user-b");
    const nextSale = buildSale({ id: 2, user_id: "user-b" });
    respondWithSale(nextSale);
    await authProvider.checkAuth({});

    await expect(
      authProvider.checkError(unauthorized),
    ).resolves.toBeUndefined();

    expect(signOut).toHaveBeenCalledOnce();
    expect(readCachedSale()).toEqual(nextSale);
  });

  // A server error or a lost connection says nothing about the next person.
  it.each([500, 0])(
    "keeps the next person signed in when a late 401 arrives and their own check gets a %i",
    async (status) => {
      const authProvider = getAuthProvider();
      await authProvider.logout({});
      signInAs("user-b");
      respondWithSale(buildSale({ id: 2, user_id: "user-b" }));
      await authProvider.checkAuth({});
      localStorage.removeItem(CURRENT_SALE_KEY);
      respondWithError(status);

      await expect(
        authProvider.checkError(unauthorized),
      ).resolves.toBeUndefined();

      expect(signOut).toHaveBeenCalledOnce();
    },
  );

  it("still ends the session of a verified member on a 403", async () => {
    await expect(
      getAuthProvider().checkError({ status: 403 }),
    ).rejects.toBeUndefined();
  });

  it.each([401, 403])(
    "gives the reason when a %i comes from removed access",
    async (status) => {
      respondWithSale(buildSale({ disabled: true }));

      await expect(getAuthProvider().checkError({ status })).rejects.toEqual({
        redirectTo: "/login?reason=access_removed",
        message: false,
      });
    },
  );

  it("ends the next session when it expires after a logout", async () => {
    const authProvider = getAuthProvider();
    await authProvider.logout({});
    signInAs("user-b");
    respondWithSale(buildSale({ user_id: "user-b" }));
    await authProvider.checkAuth({});
    getSession.mockResolvedValue({ data: { session: null }, error: null });

    await expect(authProvider.checkError(unauthorized)).rejects.toBeUndefined();
  });
});

describe("Supabase identity", () => {
  it("carries what the person card needs to name the role", async () => {
    signInAs("user-a", undefined, {
      crm_role: "approver",
      actor_type: "agent",
    });
    respondWithSale(buildSale({ administrator: true }));

    const identity = await getAuthProvider().getIdentity!();

    expect(identity).toMatchObject({
      fullName: "Avery Test",
      administrator: true,
      crmRole: "approver",
      actorType: "agent",
    });
  });

  describe("when another account signs in during the read", () => {
    const member = buildSale({ id: 2, first_name: "Blake", user_id: "user-b" });
    const memberIdentity = {
      id: 2,
      fullName: "Blake Test",
      avatar: undefined,
      administrator: false,
      crmRole: undefined,
      actorType: undefined,
    };

    beforeEach(() => {
      signInAs("user-a", undefined, { crm_role: "approver" });
    });

    it("names the new account and its own role after a late sale reply", async () => {
      const reply = deferSaleReply();
      const pending = getAuthProvider().getIdentity!();
      await vi.waitFor(() => expect(fetchSale).toHaveBeenCalledOnce());

      signInAs("user-b");
      respondWithSale(member);
      reply(activeMemberReply);

      await expect(pending).resolves.toEqual(memberIdentity);
    });

    it("names the new account and its own role after a late user reply", async () => {
      let replyUser = (_response: object) => {};
      getUser.mockReturnValueOnce(
        new Promise<object>((resolve) => {
          replyUser = resolve;
        }),
      );
      const pending = getAuthProvider().getIdentity!();

      signInAs("user-b");
      cacheSale(member);
      replyUser({
        data: {
          user: { id: "user-a", app_metadata: { crm_role: "approver" } },
        },
        error: null,
      });

      await expect(pending).resolves.toEqual(memberIdentity);
    });
  });
});

describe("Supabase current sale cache", () => {
  it("caches the current sale with its user_id", async () => {
    await getAuthProvider().getIdentity!();

    expect(readCachedSale()).toEqual(buildSale());
    expect(fetchSale).toHaveBeenCalledExactlyOnceWith(
      "user-a",
      "id, first_name, last_name, avatar, administrator, disabled, user_id",
    );
  });

  it("reuses the cached sale of the session user", async () => {
    cacheSale(buildSale({ first_name: "Cached" }));

    const identity = await getAuthProvider().getIdentity!();

    expect(identity.fullName).toBe("Cached Test");
    expect(fetchSale).not.toHaveBeenCalled();
  });

  it.each([
    { name: "belongs to another user", user_id: "user-b" },
    { name: "has no user_id", user_id: undefined },
  ])("refetches when the cached sale $name", async ({ user_id }) => {
    cacheSale(buildSale({ first_name: "Stale", user_id }));

    const identity = await getAuthProvider().getIdentity!();

    expect(identity.fullName).toBe("Avery Test");
    expect(readCachedSale()).toEqual(buildSale());
  });
});

describe("isHostedSupabase", () => {
  it.each([
    undefined,
    "",
    "http://127.0.0.1:54341",
    "http://127.1.2.3:54341",
    "http://localhost:54321",
    "http://localhost.:54321",
    "http://api.localhost",
    "http://api.localhost.",
    "http://[::1]:54321",
    "http://[::ffff:127.0.0.1]:54321",
  ])("treats %s as local", (url) => {
    expect(isHostedSupabase(url)).toBe(false);
  });

  it.each([
    "https://abc.supabase.co",
    "http://10.0.0.5:8000",
    "https://127.0.0.1.example.invalid",
    "https://localhost.example.invalid",
    "https://localhost.example.invalid.",
    "http://[::ffff:10.0.0.5]:8000",
    "not a url",
  ])("treats %s as hosted", (url) => {
    expect(isHostedSupabase(url)).toBe(true);
  });
});

describe("isSyntheticLane", () => {
  it("accepts a flagged loopback lane", () => {
    expect(
      isSyntheticLane({ syntheticLane: true, supabaseUrl: LOOPBACK_URL }),
    ).toBe(true);
  });

  it.each([
    { syntheticLane: true, supabaseUrl: HOSTED_URL },
    { syntheticLane: true, supabaseUrl: "http://10.0.0.5:8000" },
    { syntheticLane: true, supabaseUrl: "not a url" },
    { syntheticLane: true, supabaseUrl: "" },
    { syntheticLane: true },
    { syntheticLane: false, supabaseUrl: LOOPBACK_URL },
    { supabaseUrl: LOOPBACK_URL },
  ])("refuses %j", (runtimeConfig) => {
    expect(isSyntheticLane(runtimeConfig)).toBe(false);
  });
});

describe("Initialization by the kind of accounts a CRM holds", () => {
  const EMPTY = { is_initialized: 0, has_fixture_sales: false };
  const FIXTURES_ONLY = { is_initialized: 0, has_fixture_sales: true };
  const REAL_ADMINISTRATOR = { is_initialized: 1, has_fixture_sales: false };

  const respondWithSelectedInitState = (row: Record<string, unknown>) =>
    selectInitState.mockImplementation(async (columns: string) => ({
      data: [
        Object.fromEntries(
          columns
            .split(",")
            .map((column) => [column.trim(), row[column.trim()]]),
        ),
      ],
    }));

  it("signs a seeded account in on a synthetic lane that holds only fixtures", async () => {
    config.syntheticLane = true;
    respondWithSelectedInitState(FIXTURES_ONLY);
    const provider = getAuthProvider();

    await expect(provider.checkAuth({})).resolves.toBeUndefined();
    await expect(provider.canAccess!(listContacts)).resolves.toBe(true);
    expect(signOut).not.toHaveBeenCalled();
  });

  it("opens first-run sign-up on an empty synthetic lane", async () => {
    config.syntheticLane = true;
    respondWithSelectedInitState(EMPTY);

    await expect(getAuthProvider().checkAuth({})).rejects.toEqual({
      redirectTo: "/sign-up",
      message: false,
    });
  });

  it.each([
    {
      name: "an unflagged local stack",
      syntheticLane: false,
      url: LOOPBACK_URL,
      redirectTo: "/sign-up",
    },
    {
      name: "a hosted CRM",
      syntheticLane: false,
      url: HOSTED_URL,
      redirectTo: "/login",
    },
    {
      name: "a hosted CRM flagged by mistake",
      syntheticLane: true,
      url: HOSTED_URL,
      redirectTo: "/login",
    },
  ])(
    "does not count fixture accounts on $name",
    async ({ syntheticLane, url, redirectTo }) => {
      config.syntheticLane = syntheticLane;
      config.supabaseUrl = url;
      respondWithSelectedInitState(FIXTURES_ONLY);
      const provider = getAuthProvider();

      await expect(provider.checkAuth({})).rejects.toEqual({
        redirectTo,
        message: false,
      });
      await expect(provider.canAccess!(listContacts)).resolves.toBe(false);
    },
  );

  it.each([
    { syntheticLane: true, url: LOOPBACK_URL },
    { syntheticLane: false, url: LOOPBACK_URL },
    { syntheticLane: false, url: HOSTED_URL },
  ])(
    "signs a real administrator in with %j",
    async ({ syntheticLane, url }) => {
      config.syntheticLane = syntheticLane;
      config.supabaseUrl = url;
      respondWithSelectedInitState(REAL_ADMINISTRATOR);
      respondWithSale(buildSale({ administrator: true }));

      await expect(getIsInitialized()).resolves.toBe(true);
      await expect(getAuthProvider().checkAuth({})).resolves.toBeUndefined();
    },
  );

  it.each([
    {
      name: "the last run is cleaned up",
      leaveLane: () => respondWithSelectedInitState(EMPTY),
    },
    {
      name: "the lane flag is turned off",
      leaveLane: () => {
        config.syntheticLane = false;
      },
    },
    {
      name: "the app points at a hosted CRM",
      leaveLane: () => {
        config.supabaseUrl = HOSTED_URL;
      },
    },
  ])("stops counting fixture accounts once $name", async ({ leaveLane }) => {
    config.syntheticLane = true;
    respondWithSelectedInitState(FIXTURES_ONLY);
    await expect(getIsInitialized()).resolves.toBe(true);

    leaveLane();

    await expect(getIsInitialized()).resolves.toBe(false);
  });

  it("remembers a real administrator on a synthetic lane", async () => {
    config.syntheticLane = true;
    respondWithSelectedInitState(REAL_ADMINISTRATOR);
    await getIsInitialized();

    await expect(getIsInitialized()).resolves.toBe(true);

    expect(selectInitState).toHaveBeenCalledOnce();
  });
});

describe("Google sign-in", () => {
  it("sends the browser to Google with the hosted domain and back to the app", async () => {
    const { auth } = createClient(LOOPBACK_URL, "synthetic-key", {
      auth: { persistSession: false, storageKey: "google-sign-in-test" },
    });
    let destination = new URL("about:blank");
    signInWithOAuth.mockImplementation(async ({ provider, options }) => {
      const reply = await auth.signInWithOAuth({
        provider,
        options: { ...options, skipBrowserRedirect: true },
      });
      destination = new URL(reply.data.url!);
      return reply;
    });

    await expect(
      getAuthProvider().login({ googleDomain: "aut0.io" }),
    ).rejects.toBeUndefined();

    expect(destination.origin + destination.pathname).toBe(
      `${LOOPBACK_URL}/auth/v1/authorize`,
    );
    expect(Object.fromEntries(destination.searchParams)).toEqual({
      provider: "google",
      hd: "aut0.io",
      prompt: "select_account",
      redirect_to: window.location.origin + window.location.pathname,
    });
  });

  it("reports a Google sign-in that cannot start", async () => {
    const error = new Error("Unable to reach the server");
    signInWithOAuth.mockResolvedValue({ data: {}, error });

    await expect(
      getAuthProvider().login({ googleDomain: "aut0.io" }),
    ).rejects.toBe(error);
  });
});

import type { Sale } from "@/components/atomic-crm/types";

import { buildSale } from "./StoryWrapper";

export const FAKE_SUPABASE_URL = "http://127.0.0.1:54341";
export const FAKE_PASSWORD = "synthetic-password";

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      // Without this version, the client ignores the error codes.
      "X-Supabase-Api-Version": "2024-01-01",
    },
  });

const encode = (value: object) =>
  btoa(JSON.stringify(value)).replace(/=+$/, "");

const TOKEN_LIFETIME_SECONDS = 3600;

const createAccessToken = (userId: string, lifetime = TOKEN_LIFETIME_SECONDS) =>
  [
    { alg: "HS256" },
    {
      sub: userId,
      session_id: crypto.randomUUID(),
      exp: Math.floor(Date.now() / 1000) + lifetime,
    },
    { signature: "synthetic" },
  ]
    .map(encode)
    .join(".");

const LINK_REFRESH_TOKEN = "synthetic-refresh-token";

const createLink = (type: "invite" | "recovery", accessToken: string) =>
  `/set-password?access_token=${accessToken}&refresh_token=${LINK_REFRESH_TOKEN}&type=${type}`;

/**
 * Answers the Auth and membership requests of the real Supabase client. Replace
 * window.fetch with its `fetch`: other requests, like Vitest's own, pass through.
 */
export const createFakeSupabaseServer = (members: Partial<Sale>[]) => {
  const sales = members.map((member) => buildSale(member));
  const passThrough = window.fetch.bind(window);
  const revokedUserIds = new Set<string>();
  const refreshableUserIds = new Map<string, string>();
  let areTokensRevoked = false;
  let passwordRefusal: string | undefined;
  let isReachable = true;
  let logoutStatus = 204;
  let googleAccount: Sale | undefined;
  const signedOutUserIds: string[] = [];
  let initState = { is_initialized: 1, has_fixture_sales: false };
  let gate = Promise.resolve();

  const signIn = (
    sale: Sale | undefined,
    refreshToken = LINK_REFRESH_TOKEN,
  ) => {
    if (sale == null) return reply(400, { code: "invalid_credentials" });
    if (revokedUserIds.has(sale.user_id)) {
      return reply(400, { code: "user_banned" });
    }
    return reply(200, {
      access_token: createAccessToken(sale.user_id),
      refresh_token: refreshToken,
      token_type: "bearer",
      expires_in: 3600,
      user: { id: sale.user_id, email: sale.email, app_metadata: {} },
    });
  };

  /** Each refresh token works once, like in Supabase Auth. */
  const refreshSession = (init?: RequestInit) => {
    const { refresh_token } = JSON.parse(String(init?.body));
    const userId = refreshableUserIds.get(refresh_token);
    if (userId == null || areTokensRevoked) {
      return reply(400, { code: "refresh_token_not_found" });
    }
    refreshableUserIds.delete(refresh_token);
    const nextToken = crypto.randomUUID();
    refreshableUserIds.set(nextToken, userId);
    return signIn(
      sales.find((sale) => sale.user_id === userId),
      nextToken,
    );
  };

  const readClaims = (init?: RequestInit) => {
    const token = new Headers(init?.headers).get("Authorization") ?? "";
    return JSON.parse(atob(token.split(".")[1]));
  };

  const exchangeCode = (init?: RequestInit) => {
    const { auth_code, code_verifier } = JSON.parse(String(init?.body));
    if (!auth_code || !code_verifier || googleAccount == null) {
      return reply(400, { code: "bad_code_verifier" });
    }
    return signIn(googleAccount, crypto.randomUUID());
  };

  const signOut = (init?: RequestInit) => {
    if (logoutStatus !== 204) {
      return reply(logoutStatus, { message: "Sign-out failed" });
    }
    signedOutUserIds.push(readClaims(init).sub);
    return new Response(null, { status: logoutStatus });
  };

  const getUser = (init?: RequestInit) => {
    const { sub, exp } = readClaims(init);
    if (areTokensRevoked || exp * 1000 <= Date.now()) {
      return reply(403, { code: "bad_jwt" });
    }
    if (init?.method === "PUT" && passwordRefusal) {
      return reply(422, { code: "weak_password", message: passwordRefusal });
    }
    const email = sales.find((sale) => sale.user_id === sub)?.email;
    return reply(200, { id: sub, email, app_metadata: {} });
  };

  const respond = async (url: URL, init?: RequestInit) => {
    switch (url.pathname) {
      case "/auth/v1/token": {
        const grantType = url.searchParams.get("grant_type");
        if (grantType === "refresh_token") return refreshSession(init);
        if (grantType === "pkce") return exchangeCode(init);
        const { email } = JSON.parse(String(init?.body));
        return signIn(sales.find((sale) => sale.email === email));
      }
      case "/auth/v1/user":
        return getUser(init);
      case "/auth/v1/logout":
        return signOut(init);
      case "/rest/v1/init_state":
        return reply(200, [initState]);
      case "/rest/v1/sales": {
        const userId = url.searchParams.get("user_id")?.replace("eq.", "");
        return reply(
          200,
          sales
            .filter((sale) => sale.user_id === userId)
            .map((sale) => ({
              ...sale,
              disabled: revokedUserIds.has(sale.user_id),
            })),
        );
      }
      default:
        return reply(404, { message: `Unexpected ${url.pathname}` });
    }
  };

  return {
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(
        input instanceof Request ? input.url : input,
        window.location.href,
      );
      if (url.origin !== FAKE_SUPABASE_URL) return passThrough(input, init);
      await gate;
      if (!isReachable) throw new TypeError("Failed to fetch");
      return respond(url, init);
    },
    createInvitationLink: ({ user_id }: Pick<Sale, "user_id">) =>
      createLink("invite", createAccessToken(user_id)),
    createExpiredInvitationLink: ({ user_id }: Pick<Sale, "user_id">) =>
      createLink("invite", createAccessToken(user_id, -1)),
    createRecoveryLink: ({ user_id }: Pick<Sale, "user_id">) =>
      createLink("recovery", createAccessToken(user_id)),
    /** Lets the session behind this member's link be refreshed. */
    allowRefresh: ({ user_id }: Pick<Sale, "user_id">) => {
      refreshableUserIds.set(LINK_REFRESH_TOKEN, user_id);
    },
    revokeTokens: () => {
      areTokensRevoked = true;
    },
    refusePasswords: (reason?: string) => {
      passwordRefusal = reason;
    },
    revoke: ({ user_id }: Pick<Sale, "user_id">) => {
      revokedUserIds.add(user_id);
    },
    setInitState: (state: typeof initState) => {
      initState = state;
    },
    /** Google signs in this member when its code comes back. */
    pickGoogleAccount: ({ user_id }: Pick<Sale, "user_id">) => {
      googleAccount = sales.find((sale) => sale.user_id === user_id);
    },
    signedOutUserIds,
    failLogout: (status: number) => {
      logoutStatus = status;
    },
    goOffline: () => {
      isReachable = false;
    },
    goOnline: () => {
      isReachable = true;
    },
    /** Keeps every reply waiting until the returned function is called. */
    holdReplies: () => {
      let release = () => {};
      gate = new Promise((resolve) => {
        release = resolve;
      });
      return release;
    },
  };
};

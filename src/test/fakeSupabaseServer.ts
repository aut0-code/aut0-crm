import type { Sale } from "@/components/atomic-crm/types";

import { buildSale } from "./StoryWrapper";

export const FAKE_SUPABASE_URL = "http://127.0.0.1:54341";
export const FAKE_PASSWORD = "synthetic-password";

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const encode = (value: object) =>
  btoa(JSON.stringify(value)).replace(/=+$/, "");

const createAccessToken = (userId: string) =>
  [
    { alg: "HS256" },
    {
      sub: userId,
      session_id: crypto.randomUUID(),
      exp: Math.floor(Date.now() / 1000) + 3600,
    },
    { signature: "synthetic" },
  ]
    .map(encode)
    .join(".");

/**
 * Answers the Auth and membership requests of the real Supabase client. Replace
 * window.fetch with its `fetch`: other requests, like Vitest's own, pass through.
 */
export const createFakeSupabaseServer = (members: Partial<Sale>[]) => {
  const sales = members.map((member) => buildSale(member));
  const passThrough = window.fetch.bind(window);
  const revokedUserIds = new Set<string>();
  let isReachable = true;
  let logoutStatus = 204;
  let initState = { is_initialized: 1, has_fixture_sales: false };
  let gate = Promise.resolve();

  const signIn = (sale: Sale | undefined) => {
    if (sale == null) return reply(400, { code: "invalid_credentials" });
    if (revokedUserIds.has(sale.user_id)) {
      return reply(400, { code: "user_banned" });
    }
    return reply(200, {
      access_token: createAccessToken(sale.user_id),
      refresh_token: "synthetic-refresh-token",
      token_type: "bearer",
      expires_in: 3600,
      user: { id: sale.user_id, email: sale.email, app_metadata: {} },
    });
  };

  const getUser = (init?: RequestInit) => {
    const token = new Headers(init?.headers).get("Authorization") ?? "";
    const { sub } = JSON.parse(atob(token.split(".")[1]));
    return reply(200, { id: sub, app_metadata: {} });
  };

  const respond = async (url: URL, init?: RequestInit) => {
    switch (url.pathname) {
      case "/auth/v1/token": {
        if (url.searchParams.get("grant_type") === "refresh_token") {
          return reply(400, { code: "refresh_token_not_found" });
        }
        const { email } = JSON.parse(String(init?.body));
        return signIn(sales.find((sale) => sale.email === email));
      }
      case "/auth/v1/user":
        return getUser(init);
      case "/auth/v1/logout":
        return logoutStatus === 204
          ? new Response(null, { status: logoutStatus })
          : reply(logoutStatus, { message: "Sign-out failed" });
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
      `/set-password?access_token=${createAccessToken(user_id)}&refresh_token=synthetic-refresh-token&type=invite`,
    revoke: ({ user_id }: Pick<Sale, "user_id">) => {
      revokedUserIds.add(user_id);
    },
    setInitState: (state: typeof initState) => {
      initState = state;
    },
    failLogout: (status: number) => {
      logoutStatus = status;
    },
    goOffline: () => {
      isReachable = false;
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

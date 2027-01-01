// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GoogleConnectConfig } from "../_shared/googleConsent.ts";
import { createLiveGoogleProvider, isLiveConfig } from "./liveProvider.ts";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";
const PROFILE_URL = "https://gmail.googleapis.com/gmail/v1/users/me/profile";

const REDIRECT = "https://crm.example.test/google/callback";
const HINTED_EMAIL = "hinted@example.test";
const SIGNED_IN_EMAIL = "signed-in@example.test";
const GMAIL = "https://www.googleapis.com/auth/gmail.readonly";
const BODY_MARKER = "SYNTH-GOOGLE-BODY";
const PROVIDER_ERROR = { ok: false, reason: "provider_error" };
const REVOKED = { ok: false, reason: "revoked" };

const CONSENT = {
  code: `SYNTH-CODE-${HINTED_EMAIL}`,
  redirectUri: REDIRECT,
  codeVerifier: "SYNTH-VERIFIER",
};
const GRANT = {
  accessToken: "SYNTH-ACCESS-OLD",
  refreshToken: "SYNTH-REFRESH-OLD",
  expiresAt: "2026-12-28T10:00:00.000Z",
};
const TOKENS = {
  access_token: "SYNTH-ACCESS-NEW",
  expires_in: 3600,
  refresh_token: "SYNTH-REFRESH-NEW",
  scope: `openid ${GMAIL}`,
  token_type: "Bearer",
};
const USERINFO = {
  sub: "synthetic-subject",
  email: SIGNED_IN_EMAIL,
  email_verified: true,
};

type Reply = () => Response | Promise<Response>;

const json =
  (body: unknown, status = 200): Reply =>
  () =>
    Response.json(body, { status });
const text =
  (body: string, status = 200): Reply =>
  () =>
    new Response(body, { status });
const unreachable: Reply = () => {
  throw new TypeError(`connection refused ${BODY_MARKER}`);
};

let env: Record<string, string>;
let replies: Record<string, Reply>;
let requests: Request[];
let logs: unknown[][];

const fakeFetch: typeof fetch = async (input, init) => {
  const request = new Request(input, init);
  requests.push(request);
  const reply = replies[request.url];
  if (!reply) throw new Error(`unexpected request to ${request.url}`);
  return reply();
};

const provider = createLiveGoogleProvider({
  fetch: fakeFetch,
  getEnv: (name) => env[name],
  now: () => new Date("2026-12-28T10:00:00.000Z"),
});

const sentForm = async (request: Request) => ({
  method: request.method,
  url: request.url,
  form: Object.fromEntries(new URLSearchParams(await request.text())),
});

const callEveryMethod = () =>
  Promise.all([
    provider.exchangeCode(CONSENT),
    provider.refreshGrant(GRANT),
    provider.revokeGrant(GRANT),
    provider.readWithGrant({ accountEmail: SIGNED_IN_EMAIL, grant: GRANT }),
  ]);

beforeEach(() => {
  env = {
    GOOGLE_OAUTH_CLIENT_ID: "synthetic-client",
    GOOGLE_OAUTH_CLIENT_SECRET: "SYNTH-CLIENT-SECRET",
  };
  replies = {
    [TOKEN_URL]: json(TOKENS),
    [USERINFO_URL]: json(USERINFO),
    [REVOKE_URL]: json({}),
    [PROFILE_URL]: json({ emailAddress: SIGNED_IN_EMAIL }),
  };
  requests = [];
  logs = [];
  for (const level of ["debug", "error", "info", "log", "warn"] as const) {
    vi.spyOn(console, level).mockImplementation((...args) => {
      logs.push(args);
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  expect(logs).toEqual([]);
});

describe("live Google provider", () => {
  it("exchanges a code and refreshes a grant over the fake HTTP layer", async () => {
    const exchange = await provider.exchangeCode(CONSENT);

    expect(exchange).toEqual({
      ok: true,
      identity: {
        email: SIGNED_IN_EMAIL,
        emailVerified: true,
        subject: "synthetic-subject",
      },
      scopes: ["openid", GMAIL],
      grant: {
        accessToken: "SYNTH-ACCESS-NEW",
        refreshToken: "SYNTH-REFRESH-NEW",
        expiresAt: "2026-12-28T11:00:00.000Z",
      },
    });
    const [tokenRequest, userinfoRequest] = requests;
    expect(tokenRequest.headers.get("content-type")).toMatch(
      /^application\/x-www-form-urlencoded/,
    );
    expect(await sentForm(tokenRequest)).toEqual({
      method: "POST",
      url: TOKEN_URL,
      form: {
        grant_type: "authorization_code",
        code: CONSENT.code,
        redirect_uri: REDIRECT,
        code_verifier: CONSENT.codeVerifier,
        client_id: "synthetic-client",
        client_secret: "SYNTH-CLIENT-SECRET",
      },
    });
    expect(userinfoRequest.url).toBe(USERINFO_URL);
    expect(userinfoRequest.headers.get("authorization")).toBe(
      "Bearer SYNTH-ACCESS-NEW",
    );

    requests = [];
    replies[TOKEN_URL] = json({ ...TOKENS, refresh_token: undefined });
    const refreshed = await provider.refreshGrant(GRANT);

    expect(refreshed).toEqual({
      ok: true,
      grant: {
        accessToken: "SYNTH-ACCESS-NEW",
        refreshToken: "SYNTH-REFRESH-OLD",
        expiresAt: "2026-12-28T11:00:00.000Z",
      },
    });
    expect(await sentForm(requests[0])).toEqual({
      method: "POST",
      url: TOKEN_URL,
      form: {
        grant_type: "refresh_token",
        refresh_token: "SYNTH-REFRESH-OLD",
        client_id: "synthetic-client",
        client_secret: "SYNTH-CLIENT-SECRET",
      },
    });
  });

  it("stores the refresh token Google rotates in", async () => {
    expect(await provider.refreshGrant(GRANT)).toMatchObject({
      grant: { refreshToken: "SYNTH-REFRESH-NEW" },
    });
  });

  it("reports a missing refresh token and missing scopes on exchange", async () => {
    replies[TOKEN_URL] = json({ access_token: "SYNTH-ACCESS", expires_in: 60 });

    expect(await provider.exchangeCode(CONSENT)).toMatchObject({
      ok: true,
      scopes: [],
      grant: { refreshToken: null },
    });
  });

  it("maps invalid_grant to revoked and 503 to a temporary provider error", async () => {
    const refreshWith = (reply: Reply) => {
      replies[TOKEN_URL] = reply;
      return provider.refreshGrant(GRANT);
    };
    const invalidGrant = {
      error: "invalid_grant",
      error_description: BODY_MARKER,
    };

    expect(await refreshWith(json(invalidGrant, 400))).toEqual(REVOKED);
    expect(await refreshWith(text(BODY_MARKER, 503))).toEqual(PROVIDER_ERROR);
    expect(await refreshWith(json(invalidGrant, 503))).toEqual(PROVIDER_ERROR);
    expect(await refreshWith(unreachable)).toEqual(PROVIDER_ERROR);
    expect(await refreshWith(json({ error: "invalid_client" }, 400))).toEqual(
      PROVIDER_ERROR,
    );
    expect(await refreshWith(text(BODY_MARKER, 400))).toEqual(PROVIDER_ERROR);
  });

  it("treats a grant without a refresh token as revoked and calls nobody", async () => {
    expect(
      await provider.refreshGrant({ ...GRANT, refreshToken: null }),
    ).toEqual(REVOKED);
    expect(requests).toEqual([]);
  });

  it("reports the account Google signed in and revokes a grant", async () => {
    expect(await provider.exchangeCode(CONSENT)).toMatchObject({
      identity: { email: SIGNED_IN_EMAIL },
    });

    requests = [];
    expect(await provider.revokeGrant(GRANT)).toEqual({ ok: true });
    expect(
      await provider.revokeGrant({ ...GRANT, refreshToken: null }),
    ).toEqual({ ok: true });

    expect(await Promise.all(requests.map(sentForm))).toEqual([
      {
        method: "POST",
        url: REVOKE_URL,
        form: { token: "SYNTH-REFRESH-OLD" },
      },
      { method: "POST", url: REVOKE_URL, form: { token: "SYNTH-ACCESS-OLD" } },
    ]);
  });

  it("revocation reports failure when Google is unreachable", async () => {
    expect(await provider.revokeGrant(GRANT)).toEqual({ ok: true });

    replies[REVOKE_URL] = unreachable;
    expect(await provider.revokeGrant(GRANT)).toEqual(PROVIDER_ERROR);

    replies[REVOKE_URL] = json({ error: BODY_MARKER }, 400);
    expect(await provider.revokeGrant(GRANT)).toEqual(PROVIDER_ERROR);
  });

  it("checks a grant against the mailbox profile without returning it", async () => {
    const read = () =>
      provider.readWithGrant({ accountEmail: SIGNED_IN_EMAIL, grant: GRANT });

    expect(await read()).toEqual({ ok: true, data: {} });
    expect(requests[0].headers.get("authorization")).toBe(
      "Bearer SYNTH-ACCESS-OLD",
    );

    replies[PROFILE_URL] = json({ error: BODY_MARKER }, 401);
    expect(await read()).toEqual(REVOKED);

    replies[PROFILE_URL] = json({ error: BODY_MARKER }, 403);
    expect(await read()).toEqual(PROVIDER_ERROR);
  });

  it.each([
    ["a non-JSON body", text(BODY_MARKER)],
    ["an unexpected shape", json({ unexpected: BODY_MARKER })],
    ["a JSON null", json(null)],
    ["an expiry no date can hold", json({ ...TOKENS, expires_in: 1e300 })],
  ])("answers provider_error to %s", async (_name, reply) => {
    replies[TOKEN_URL] = reply;

    expect(await provider.exchangeCode(CONSENT)).toEqual(PROVIDER_ERROR);
    expect(await provider.refreshGrant(GRANT)).toEqual(PROVIDER_ERROR);
  });

  it.each([
    ["a non-JSON body", text(BODY_MARKER)],
    ["an unexpected shape", json({ unexpected: BODY_MARKER })],
    ["an outage", text(BODY_MARKER, 503)],
  ])("never falls back to another identity on %s", async (_name, reply) => {
    replies[USERINFO_URL] = reply;
    replies[PROFILE_URL] = reply;

    expect(await provider.exchangeCode(CONSENT)).toEqual(PROVIDER_ERROR);
    expect(
      await provider.readWithGrant({
        accountEmail: HINTED_EMAIL,
        grant: GRANT,
      }),
    ).toEqual(PROVIDER_ERROR);
  });

  it("gives every call ten seconds and never follows a redirect", async () => {
    const controllers: AbortController[] = [];
    const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => {
      const controller = new AbortController();
      controllers.push(controller);
      return controller.signal;
    });
    const hang: typeof fetch = (input, init) => {
      requests.push(new Request(input, init));
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException(BODY_MARKER, "TimeoutError")),
        );
      });
    };
    const slow = createLiveGoogleProvider({
      fetch: hang,
      getEnv: (name) => env[name],
    });

    const pending = Promise.all([
      slow.exchangeCode(CONSENT),
      slow.refreshGrant(GRANT),
      slow.revokeGrant(GRANT),
      slow.readWithGrant({ accountEmail: SIGNED_IN_EMAIL, grant: GRANT }),
    ]);
    controllers.forEach((controller) => controller.abort());

    expect(await pending).toEqual(Array(4).fill(PROVIDER_ERROR));
    expect(timeout.mock.calls).toEqual(Array(4).fill([10_000]));
    expect(requests.map(({ redirect }) => redirect)).toEqual(
      Array(4).fill("error"),
    );
  });

  it.each(["GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET"])(
    "calls nobody while %s is missing, and reads it on each call",
    async (name) => {
      const value = env[name];
      env[name] = " ";

      expect(await provider.exchangeCode(CONSENT)).toEqual(PROVIDER_ERROR);
      expect(await provider.refreshGrant(GRANT)).toEqual(PROVIDER_ERROR);
      expect(requests).toEqual([]);

      env[name] = value;
      expect(await provider.refreshGrant(GRANT)).toMatchObject({ ok: true });
    },
  );

  it("uses the global fetch of the moment when none is injected", async () => {
    const standalone = createLiveGoogleProvider({
      getEnv: (name) => env[name],
    });
    vi.stubGlobal("fetch", fakeFetch);

    expect(await standalone.revokeGrant(GRANT)).toEqual({ ok: true });
  });

  it("keeps secrets and Google text out of every failure", async () => {
    for (const url of Object.keys(replies)) {
      replies[url] = text(BODY_MARKER, 500);
    }

    expect(await callEveryMethod()).toEqual(Array(4).fill(PROVIDER_ERROR));
  });
});

describe("live config", () => {
  const config: GoogleConnectConfig = {
    designatedAccounts: [HINTED_EMAIL],
    allowedDomains: [],
    allowedRedirectUris: [REDIRECT],
    clientId: "synthetic-client",
    authorizationEndpoint: "https://accounts.example.test/authorize",
  };

  it("accepts public HTTPS addresses", () => {
    expect(isLiveConfig(config)).toBe(true);
  });

  it("refuses an empty redirect list", () => {
    expect(isLiveConfig({ ...config, allowedRedirectUris: [] })).toBe(false);
  });

  it.each([
    "not a url",
    "http://crm.example.test/callback",
    "https://localhost/callback",
    "https://localhost./callback",
    "https://crm.localhost/callback",
    "https://127.0.0.1/callback",
    "https://127.1/callback",
    "https://[::1]/callback",
    "https://[::ffff:127.0.0.1]/callback",
    "https://crm.example.test/callback#",
    "https://crm.example.test/callback#part",
    "https://user:pass@crm.example.test/callback",
  ])("refuses %s as a redirect or authorization endpoint", (url) => {
    expect(
      isLiveConfig({ ...config, allowedRedirectUris: [REDIRECT, url] }),
    ).toBe(false);
    expect(isLiveConfig({ ...config, authorizationEndpoint: url })).toBe(false);
  });
});

// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GoogleConnectConfig } from "../_shared/googleConsent.ts";
import { createLiveGoogleProvider, isLiveConfig } from "./liveProvider.ts";

const { vault, readVault, reset, kyselyModule, dbModule } = await vi.hoisted(
  async () => (await import("./fakeVault.ts")).createFakeVault(),
);

vi.mock("../_vendor/esm/kysely.js", () => kyselyModule);
vi.mock("../_shared/db.ts", () => dbModule);
vi.mock("../_shared/authentication.ts", async () => {
  const { respondWithPrincipal } = await import("../_shared/principal.ts");
  type Next = (req: Request, extra?: unknown) => Promise<Response>;
  return {
    AuthMiddleware: (req: Request, next: Next) => next(req),
    UserMiddleware: (req: Request, next: Next) => next(req, { id: "approver" }),
    PrincipalMiddleware:
      (action: "read" | "edit") =>
      (req: Request, user: { id: string }, next: Next) =>
        respondWithPrincipal(
          { userId: user.id, client: "web" },
          async (userId) => ({
            kind: "human",
            userId,
            saleId: 1,
            status: "active",
            isApprover: true,
            administrator: false,
          }),
          action,
          (principal) => next(req, principal),
        ),
  };
});

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";
const PROFILE_URL = "https://gmail.googleapis.com/gmail/v1/users/me/profile";

const REDIRECT = "https://crm.example.test/google/callback";
const HINTED_EMAIL = "hinted@example.test";
const SIGNED_IN_EMAIL = "signed-in@example.test";
const GMAIL = "https://www.googleapis.com/auth/gmail.readonly";
const DRIVE = "https://www.googleapis.com/auth/drive.file";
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
    provider.mintScopedAccessToken(GRANT, DRIVE),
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
});

describe("live Google provider", () => {
  afterEach(() => {
    expect(logs).toEqual([]);
  });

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

  it("mints a drive.file-only token from the refresh token", async () => {
    replies[TOKEN_URL] = json({ ...TOKENS, scope: DRIVE });

    expect(await provider.mintScopedAccessToken(GRANT, DRIVE)).toEqual({
      ok: true,
      accessToken: "SYNTH-ACCESS-NEW",
      expiresAt: "2026-12-28T11:00:00.000Z",
      scopes: [DRIVE],
    });
    expect(await Promise.all(requests.map(sentForm))).toEqual([
      {
        method: "POST",
        url: TOKEN_URL,
        form: {
          grant_type: "refresh_token",
          refresh_token: "SYNTH-REFRESH-OLD",
          scope: DRIVE,
          client_id: "synthetic-client",
          client_secret: "SYNTH-CLIENT-SECRET",
        },
      },
    ]);
  });

  it("mints nothing from a revoked grant or one without a refresh token", async () => {
    replies[TOKEN_URL] = json({ error: "invalid_grant" }, 400);
    expect(await provider.mintScopedAccessToken(GRANT, DRIVE)).toEqual(REVOKED);

    requests = [];
    expect(
      await provider.mintScopedAccessToken(
        { ...GRANT, refreshToken: null },
        DRIVE,
      ),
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
      slow.mintScopedAccessToken(GRANT, DRIVE),
    ]);
    controllers.forEach((controller) => controller.abort());

    expect(await pending).toEqual(Array(5).fill(PROVIDER_ERROR));
    expect(timeout.mock.calls).toEqual(Array(5).fill([10_000]));
    expect(requests.map(({ redirect }) => redirect)).toEqual(
      Array(5).fill("error"),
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

    expect(await callEveryMethod()).toEqual(Array(5).fill(PROVIDER_ERROR));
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

describe("google-connect in live mode", () => {
  const START_TIME = new Date("2026-12-28T10:00:00.000Z");
  const CALENDAR = "https://www.googleapis.com/auth/calendar.readonly";
  const FUNCTION_URL = "https://project.example.test/functions/v1";
  const EXCHANGED = {
    ...TOKENS,
    access_token: "SYNTH-ACCESS-1",
    refresh_token: "SYNTH-REFRESH-1",
    scope: `openid ${GMAIL} ${CALENDAR}`,
  };
  const REFRESHED = {
    access_token: "SYNTH-ACCESS-2",
    expires_in: 3600,
    scope: EXCHANGED.scope,
  };
  const INVALID_GRANT = {
    error: "invalid_grant",
    error_description: BODY_MARKER,
  };

  // Long enough for a second read to find the same expired token.
  const SLOW_REPLY_MS = 50;

  let deployed: (req: Request) => Promise<Response>;
  let answers: string[];

  const passMinutes = (minutes: number) =>
    vi.setSystemTime(Date.now() + minutes * 60_000);

  const send = async (body?: Record<string, unknown>) => {
    const response = await deployed(
      new Request(`${FUNCTION_URL}/google-connect`, {
        method: body ? "POST" : "GET",
        body: body && JSON.stringify(body),
      }),
    );
    const answer = await response.text();
    answers.push(answer);
    return { status: response.status, body: JSON.parse(answer) };
  };

  const start = () =>
    send({
      action: "start",
      accountEmail: HINTED_EMAIL,
      redirectUri: REDIRECT,
    });

  const connect = async () => {
    const { body } = await start();
    const { searchParams } = new URL(body.data.authorizationUrl);
    return send({
      action: "callback",
      state: searchParams.get("state"),
      code: CONSENT.code,
    });
  };

  const verifyRead = () =>
    send({ action: "verify_read", accountEmail: HINTED_EMAIL });

  const disconnect = () =>
    send({ action: "disconnect", accountEmail: HINTED_EMAIL });

  const openSimulatedConsent = () =>
    deployed(new Request(`${FUNCTION_URL}/google-connect/simulated-consent`));

  const readConnection = async () => {
    const { body } = await send();
    return body.data.connections.find(
      ({ accountEmail }: { accountEmail: string }) =>
        accountEmail === HINTED_EMAIL,
    );
  };

  const sentForms = async (url: string) => {
    const sent = requests.filter((request) => request.url === url);
    const forms = await Promise.all(
      sent.map((request) => sentForm(request.clone())),
    );
    return forms.map(({ form }) => form);
  };

  const refreshRequests = async () =>
    (await sentForms(TOKEN_URL)).filter(
      ({ grant_type }) => grant_type === "refresh_token",
    );

  beforeEach(async () => {
    vi.resetModules();
    reset();
    vi.useFakeTimers({ toFake: ["Date"], now: START_TIME });
    env = {
      ...env,
      GOOGLE_CONNECT_MODE: "live",
      GOOGLE_DESIGNATED_ACCOUNTS: `${HINTED_EMAIL},${SIGNED_IN_EMAIL}`,
      GOOGLE_ALLOWED_REDIRECT_URIS: REDIRECT,
      GOOGLE_OAUTH_AUTH_URL: "https://accounts.example.test/authorize",
    };
    replies[TOKEN_URL] = json(EXCHANGED);
    replies[USERINFO_URL] = json({ ...USERINFO, email: HINTED_EMAIL });
    answers = [];
    vi.stubGlobal("fetch", fakeFetch);
    vi.stubGlobal("Deno", {
      env: { get: (name: string) => env[name] },
      serve: (handler: typeof deployed) => {
        deployed = handler;
      },
    });
    await import("./index.ts");
  });

  afterEach(async () => {
    vi.useRealTimers();
    const verifiers = (await sentForms(TOKEN_URL)).flatMap(
      ({ code_verifier }) => code_verifier ?? [],
    );
    const emitted = [...answers, JSON.stringify(logs)].join("\n");
    for (const secret of ["SYNTH-", ...verifiers]) {
      expect(emitted).not.toContain(secret);
    }
  });

  it("connects, then refreshes once 61 minutes later and succeeds", async () => {
    const connected = await connect();

    expect(connected.status).toBe(200);
    expect(readVault("credential")).toEqual([
      {
        accessToken: "SYNTH-ACCESS-1",
        refreshToken: "SYNTH-REFRESH-1",
        expiresAt: "2026-12-28T11:00:00.000Z",
      },
    ]);

    passMinutes(61);
    replies[TOKEN_URL] = json(REFRESHED);
    const read = await verifyRead();
    const secondRead = await verifyRead();

    for (const { status, body } of [read, secondRead]) {
      expect(status).toBe(200);
      expect(body.data.connection.status).toBe("connected");
    }
    expect(await refreshRequests()).toEqual([
      {
        grant_type: "refresh_token",
        refresh_token: "SYNTH-REFRESH-1",
        client_id: "synthetic-client",
        client_secret: "SYNTH-CLIENT-SECRET",
      },
    ]);
    expect(
      requests
        .filter(({ url }) => url === PROFILE_URL)
        .map(({ headers }) => headers.get("authorization")),
    ).toEqual(["Bearer SYNTH-ACCESS-2", "Bearer SYNTH-ACCESS-2"]);
    expect(readVault("credential")).toEqual([
      {
        accessToken: "SYNTH-ACCESS-2",
        refreshToken: "SYNTH-REFRESH-1",
        expiresAt: "2026-12-28T12:01:00.000Z",
      },
    ]);
  });

  it("two concurrent refreshes make one token request", async () => {
    await connect();
    passMinutes(61);
    replies[TOKEN_URL] = async () => {
      await new Promise((resolve) => setTimeout(resolve, SLOW_REPLY_MS));
      return Response.json(REFRESHED);
    };

    const reads = await Promise.all([verifyRead(), verifyRead()]);

    expect(reads.map(({ status }) => status)).toEqual([200, 200]);
    expect(await refreshRequests()).toHaveLength(1);
    expect(readVault("credential")).toMatchObject([
      { accessToken: "SYNTH-ACCESS-2" },
    ]);
  });

  describe("a failed refresh", () => {
    let whileRefreshing: () => void;

    beforeEach(async () => {
      whileRefreshing = () => {};
      await connect();
      passMinutes(61);
      replies[TOKEN_URL] = async () => {
        whileRefreshing();
        await new Promise((resolve) => setTimeout(resolve, SLOW_REPLY_MS));
        vi.advanceTimersByTime(SLOW_REPLY_MS);
        return new Response(BODY_MARKER, { status: 503 });
      };
    });

    const expectOneSharedFailure = async (
      reads: Awaited<ReturnType<typeof verifyRead>>[],
    ) => {
      expect(reads.map(({ status, body }) => [status, body.code])).toEqual(
        reads.map(() => [503, "provider_unavailable"]),
      );
      expect(await refreshRequests()).toHaveLength(1);
      expect(await readConnection()).toMatchObject({ status: "connected" });
    };

    it("is shared by concurrent calls, and a later call tries again", async () => {
      await expectOneSharedFailure(
        await Promise.all([verifyRead(), verifyRead(), verifyRead()]),
      );

      replies[TOKEN_URL] = json(REFRESHED);
      expect((await verifyRead()).status).toBe(200);
      expect(await refreshRequests()).toHaveLength(2);
    });

    it("is shared by a call that waited for the only database connection", async () => {
      vault.hasOneConnection = true;
      let late: ReturnType<typeof verifyRead> | undefined;
      whileRefreshing = () => {
        late ??= verifyRead();
      };

      const first = await verifyRead();

      await expectOneSharedFailure([first, await late!]);
    });
  });

  it("invalid_grant marks reconnect_needed", async () => {
    await connect();
    passMinutes(61);
    replies[TOKEN_URL] = json(INVALID_GRANT, 400);

    const read = await verifyRead();

    expect(read).toMatchObject({
      status: 409,
      body: { code: "reconnect_required" },
    });
    expect(await readConnection()).toMatchObject({
      status: "reconnect_needed",
      reconnectReason: "provider_revoked",
    });
    expect(readVault("credential")).toEqual([]);
  });

  it.each([
    [
      "a 503 keeps the account connected and reports a temporary failure",
      text(BODY_MARKER, 503),
    ],
    [
      "a network error keeps the account connected and reports a temporary failure",
      unreachable,
    ],
  ])("%s", async (_name, reply) => {
    await connect();
    const before = readVault("credential");
    passMinutes(61);
    replies[TOKEN_URL] = reply;

    const read = await verifyRead();

    expect(read).toMatchObject({
      status: 503,
      body: { code: "provider_unavailable" },
    });
    expect(await readConnection()).toMatchObject({ status: "connected" });
    expect(readVault("credential")).toEqual(before);

    replies[TOKEN_URL] = json(REFRESHED);
    expect((await verifyRead()).status).toBe(200);
  });

  it("consent from another Google account is refused and revoked", async () => {
    replies[USERINFO_URL] = json(USERINFO);

    const refused = await connect();

    expect(refused).toMatchObject({
      status: 403,
      body: { code: "account_mismatch" },
    });
    expect(await sentForms(REVOKE_URL)).toEqual([{ token: "SYNTH-REFRESH-1" }]);
    expect(readVault("connection")).toEqual([]);
    expect(readVault("credential")).toEqual([]);
  });

  it("consent without a refresh token is refused and stores nothing", async () => {
    replies[TOKEN_URL] = json({ ...EXCHANGED, refresh_token: undefined });

    const refused = await connect();

    expect(refused).toMatchObject({
      status: 403,
      body: { code: "offline_access_missing" },
    });
    expect(readVault("connection")).toEqual([]);
    expect(readVault("credential")).toEqual([]);
  });

  it.each([
    [
      "disconnect revokes at Google and removes the secrets",
      json({}),
      "confirmed",
    ],
    [
      "disconnect while Google is unreachable still removes the secrets",
      unreachable,
      "unconfirmed",
    ],
  ])("%s", async (_name, reply, providerRevocation) => {
    await connect();
    replies[REVOKE_URL] = reply;

    const disconnected = await disconnect();

    expect(disconnected).toMatchObject({
      status: 200,
      body: {
        data: { connection: { status: "disconnected" }, providerRevocation },
      },
    });
    expect(await sentForms(REVOKE_URL)).toEqual([{ token: "SYNTH-REFRESH-1" }]);
    expect(readVault("credential")).toEqual([]);
  });

  it("with the mode unset no request leaves the function", async () => {
    await connect();
    passMinutes(61);
    requests = [];
    delete env.GOOGLE_CONNECT_MODE;

    const listed = await send();
    const refused = [await connect(), await verifyRead()];
    const disconnected = await disconnect();
    const simulated = await openSimulatedConsent();

    expect(listed.status).toBe(200);
    expect(refused.map(({ body }) => body.code)).toEqual([
      "provider_error",
      "provider_unavailable",
    ]);
    expect(disconnected.body.data.providerRevocation).toBe("unconfirmed");
    expect(simulated.status).toBe(404);
    expect(requests).toEqual([]);
  });

  it("has no simulated consent page", async () => {
    expect((await openSimulatedConsent()).status).toBe(404);
  });

  it.each([
    ["GOOGLE_OAUTH_CLIENT_SECRET", " "],
    ["GOOGLE_ALLOWED_REDIRECT_URIS", "http://crm.example.test/"],
    ["GOOGLE_ALLOWED_REDIRECT_URIS", `${REDIRECT},https://localhost/`],
    ["GOOGLE_ALLOWED_REDIRECT_URIS", "https://crm.example.test/#/settings"],
    ["GOOGLE_OAUTH_AUTH_URL", "http://accounts.example.test/authorize"],
  ])("is refused when %s is %j", async (name, value) => {
    env[name] = value;

    const replies = [await start(), await send()];

    for (const reply of replies) {
      expect(reply).toMatchObject({
        status: 503,
        body: { code: "config_invalid" },
      });
    }
    expect(requests).toEqual([]);
  });
});

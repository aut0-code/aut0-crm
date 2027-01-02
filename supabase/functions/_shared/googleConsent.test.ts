// @vitest-environment node
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as GoogleConnect from "../google-connect/index.ts";
import { createFakeGmail } from "./fakeGmail.ts";
import type * as GoogleConsent from "./googleConsent.ts";
import type { TrustedMembershipRecord } from "./principal.ts";

const { vault, readVault, reset, kyselyModule, dbModule } = await vi.hoisted(
  async () =>
    (await import("../google-connect/fakeVault.ts")).createFakeVault(),
);

vi.mock("../_vendor/esm/kysely.js", () => kyselyModule);
vi.mock("./db.ts", () => dbModule);
vi.mock("./authentication.ts", async () => {
  const { respondWithPrincipal } = await import("./principal.ts");
  type Next = (req: Request, extra?: unknown) => Promise<Response>;
  return {
    AuthMiddleware: (req: Request, next: Next) => next(req),
    UserMiddleware: (req: Request, next: Next) =>
      next(req, { id: req.headers.get("x-test-user") }),
    PrincipalMiddleware:
      (action: "read" | "edit") =>
      (req: Request, user: { id: string }, next: Next) =>
        respondWithPrincipal(
          { userId: user.id, client: "web" },
          async (userId) => MEMBERS[userId] ?? null,
          action,
          (principal) => next(req, principal),
        ),
  };
});

const human = (
  userId: string,
  saleId: number,
  flags: { isApprover: boolean; administrator: boolean },
): TrustedMembershipRecord => ({
  kind: "human",
  userId,
  saleId,
  status: "active",
  ...flags,
});

const MEMBERS: Record<string, TrustedMembershipRecord> = {
  approver: human("approver", 1, { isApprover: true, administrator: false }),
  approver2: human("approver2", 2, { isApprover: true, administrator: false }),
  admin: human("admin", 3, { isApprover: false, administrator: true }),
  agent: {
    kind: "agent",
    userId: "agent",
    agentId: "synthetic-agent",
    status: "active",
    scopes: ["crm:read", "crm:edit"],
  },
};

const SALES = "sales@example.test";
const EVENTS = "events@example.test";
const UNSELECTED = "personal@example.test";
const REDIRECT = "https://crm.example.test/google/callback";
const GMAIL = "https://www.googleapis.com/auth/gmail.readonly";
const CALENDAR = "https://www.googleapis.com/auth/calendar.readonly";
const SEND = "https://www.googleapis.com/auth/gmail.send";
const IDENTITY = ["openid", "https://www.googleapis.com/auth/userinfo.email"];
const MAILBOX_MARKER = "SYNTH-MAILBOX-BODY";
const START_TIME = new Date("2026-12-28T10:00:00.000Z");

const buildExchange = (overrides: Record<string, unknown> = {}) => ({
  ok: true as const,
  identity: { email: SALES, emailVerified: true, subject: "subject-sales" },
  scopes: [CALENDAR, GMAIL],
  grant: {
    accessToken: "SYNTH-ACCESS-1",
    refreshToken: "SYNTH-REFRESH-1",
    expiresAt: "2026-12-28T11:00:00.000Z",
  },
  ...overrides,
});

const REFRESHED_GRANT = {
  accessToken: "SYNTH-ACCESS-REFRESHED",
  refreshToken: "SYNTH-REFRESH-1",
  expiresAt: "2026-12-28T12:00:00.000Z",
};

const provider = {
  exchangeCode: vi.fn(),
  refreshGrant: vi.fn(),
  revokeGrant: vi.fn(),
  readWithGrant: vi.fn(),
  mintScopedAccessToken: vi.fn(),
};

const ENV = {
  GOOGLE_DESIGNATED_ACCOUNTS: ` Sales@Example.test, ${EVENTS}`,
  GOOGLE_ALLOWED_REDIRECT_URIS: REDIRECT,
  GOOGLE_OAUTH_CLIENT_ID: "synthetic-client",
  GOOGLE_OAUTH_AUTH_URL: "https://accounts.example.test/authorize",
};

let env: Record<string, string>;
let now: Date;
let logs: string[];
let deployed: (req: Request) => Promise<Response>;
let serve: (req: Request) => Promise<Response>;
let google: typeof GoogleConnect;
let consent: typeof GoogleConsent;
const fetchSpy = vi.fn();

const buildDeps = () => ({
  getEnv: (name: string) => env[name],
  store: google.createVaultConsentStore(),
  providers: { disabled: provider, test: provider, live: provider },
  now: () => now,
});

const send = async (user: string, body?: unknown, handler = serve) => {
  const response = await handler(
    new Request("http://localhost/functions/v1/google-connect", {
      method: body === undefined ? "GET" : "POST",
      headers: { "x-test-user": user },
      body:
        body === undefined || typeof body === "string"
          ? (body as string | undefined)
          : JSON.stringify(body),
    }),
  );
  const text = await response.text();
  return { status: response.status, text, body: JSON.parse(text) };
};

const start = async (
  accountEmail = SALES,
  user = "approver",
  capabilities?: string[],
) => {
  const { body } = await send(user, {
    action: "start",
    accountEmail,
    redirectUri: REDIRECT,
    capabilities,
  });
  const url = new URL(body.data.authorizationUrl);
  return { url, state: url.searchParams.get("state")! };
};

const callback = (state: string, user = "approver") =>
  send(user, { action: "callback", state, code: "SYNTH-CODE" });

const connect = async (accountEmail = SALES) =>
  callback((await start(accountEmail)).state);

const addSendMail = async () =>
  callback((await start(SALES, "approver", ["send_mail"])).state);

const verifyRead = (accountEmail = SALES) =>
  send("approver", { action: "verify_read", accountEmail });

const disconnect = (accountEmail = SALES) =>
  send("approver", { action: "disconnect", accountEmail });

const buildConsentDeps = () => ({
  ...buildDeps(),
  config: google.loadGoogleConsentConfig((name) => env[name]),
  provider,
});

const readGoogle = (capability?: GoogleConsent.GoogleCapability) =>
  consent.executeGoogleRead(SALES, buildConsentDeps(), capability);

const getAccess = async (
  capability: GoogleConsent.GoogleCapability = "read_mail",
  options?: Parameters<typeof consent.getGoogleAccess>[3],
) =>
  consent.getGoogleAccess(
    await consent.toAccountId(SALES),
    capability,
    buildConsentDeps(),
    options,
  );

const toChallenge = (verifier: string) =>
  createHash("sha256").update(verifier).digest("base64url");

const readStatus = async (accountEmail = SALES) => {
  const { body } = await send("approver");
  return body.data.connections.find(
    (connection: { accountEmail: string }) =>
      connection.accountEmail === accountEmail,
  );
};

const useEventsIdentity = (subject = "subject-events") =>
  provider.exchangeCode.mockResolvedValue(
    buildExchange({
      identity: { email: EVENTS, emailVerified: true, subject },
    }),
  );

beforeEach(async () => {
  vi.resetModules();
  reset();
  env = { ...ENV };
  now = START_TIME;
  // The deployed handler reads the system clock, not buildDeps().now.
  vi.useFakeTimers({ toFake: ["Date"], now: START_TIME });
  logs = [];
  provider.exchangeCode.mockReset().mockResolvedValue(buildExchange());
  provider.refreshGrant
    .mockReset()
    .mockResolvedValue({ ok: true, grant: REFRESHED_GRANT });
  provider.revokeGrant.mockReset().mockResolvedValue({ ok: true });
  provider.readWithGrant
    .mockReset()
    .mockResolvedValue({ ok: true, data: [MAILBOX_MARKER] });
  fetchSpy.mockReset();
  vi.stubGlobal("fetch", fetchSpy);
  for (const method of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((...args) => {
      logs.push(args.map((arg) => String(arg?.stack ?? arg)).join(" "));
    });
  }
  vi.stubGlobal("Deno", {
    env: { get: (name: string) => env[name] },
    serve: (handler: typeof serve) => {
      deployed = handler;
    },
  });
  google = await import("../google-connect/index.ts");
  consent = await import("./googleConsent.ts");
  serve = google.createGoogleConnectHandler(buildDeps());
});

afterEach(() => {
  vi.useRealTimers();
});

describe("selected and unselected identities", () => {
  it("connects a designated account and shows it on a separate read", async () => {
    const response = await connect();

    expect(response.status).toBe(200);
    expect(await readStatus()).toMatchObject({
      status: "connected",
      isDesignated: true,
      connectedAt: START_TIME.toISOString(),
    });
    expect(await readStatus(EVENTS)).toMatchObject({ status: "not_connected" });
    expect(readVault("credential")).toHaveLength(1);
  });

  it("refuses to start for an account outside the allowlist", async () => {
    const response = await send("approver", {
      action: "start",
      accountEmail: UNSELECTED,
      redirectUri: REDIRECT,
    });

    expect(response.status).toBe(403);
    expect(response.body.code).toBe("account_not_designated");
    expect(vault.secrets.size).toBe(0);
  });

  it("refuses the callback when the account left the allowlist after start", async () => {
    const { state } = await start();
    env.GOOGLE_DESIGNATED_ACCOUNTS = EVENTS;

    const response = await callback(state);

    expect(response.body.code).toBe("account_not_designated");
    expect(provider.exchangeCode).not.toHaveBeenCalled();
    expect(readVault("connection")).toEqual([]);
  });

  it("halts reads once the account leaves the allowlist but still allows disconnect", async () => {
    await connect();
    env.GOOGLE_DESIGNATED_ACCOUNTS = EVENTS;

    const read = await verifyRead();
    const status = await readStatus();
    const disconnected = await disconnect();

    expect(read.body.code).toBe("account_not_designated");
    expect(provider.readWithGrant).not.toHaveBeenCalled();
    expect(status.isDesignated).toBe(false);
    expect(disconnected.status).toBe(200);
    expect(readVault("credential")).toEqual([]);
  });

  it.each([
    ["GOOGLE_DESIGNATED_ACCOUNTS", ""],
    ["GOOGLE_DESIGNATED_ACCOUNTS", `${SALES},not-an-email`],
    ["GOOGLE_ALLOWED_REDIRECT_URIS", " "],
    ["GOOGLE_OAUTH_CLIENT_ID", ""],
    ["GOOGLE_OAUTH_AUTH_URL", "not a url"],
  ])("fails closed when %s is %j", async (name, value) => {
    env[name] = value;

    const response = await send("approver", {
      action: "start",
      accountEmail: SALES,
      redirectUri: REDIRECT,
    });

    expect(response.status).toBe(503);
    expect(response.body.code).toBe("config_invalid");
    expect(vault.secrets.size).toBe(0);
  });
});

describe("no designated account", () => {
  beforeEach(() => {
    env.GOOGLE_DESIGNATED_ACCOUNTS = "";
  });

  it.each(["", "test"])("lists no connection in mode %j", async (mode) => {
    env = {
      ...env,
      GOOGLE_CONNECT_MODE: mode,
      ...(mode === "test" && {
        GOOGLE_ALLOWED_REDIRECT_URIS: "http://127.0.0.1:5175/#/settings",
        GOOGLE_OAUTH_AUTH_URL: "http://127.0.0.1:54341/consent",
      }),
    };

    const response = await send("approver");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ data: { connections: [] } });
  });

  it("still lists a stored account as no longer designated", async () => {
    env.GOOGLE_DESIGNATED_ACCOUNTS = ENV.GOOGLE_DESIGNATED_ACCOUNTS;
    await connect();
    env.GOOGLE_DESIGNATED_ACCOUNTS = "";

    const { body } = await send("approver");

    expect(body.data.connections).toEqual([
      expect.objectContaining({ accountEmail: SALES, isDesignated: false }),
    ]);
  });

  it.each([
    ["GOOGLE_DESIGNATED_ACCOUNTS", "not-an-email"],
    ["GOOGLE_ALLOWED_REDIRECT_URIS", " "],
    ["GOOGLE_OAUTH_CLIENT_ID", ""],
    ["GOOGLE_OAUTH_AUTH_URL", "not a url"],
    ["GOOGLE_CONNECT_MODE", "live"],
    ["GOOGLE_CONNECT_MODE", "test"],
  ])("fails a read closed when %s is %j", async (name, value) => {
    env[name] = value;

    const response = await send("approver");

    expect(response.status).toBe(503);
    expect(response.body.code).toBe("config_invalid");
  });

  it("refuses a callback and a guarded read", async () => {
    env.GOOGLE_DESIGNATED_ACCOUNTS = ENV.GOOGLE_DESIGNATED_ACCOUNTS;
    const { state } = await start();
    env.GOOGLE_DESIGNATED_ACCOUNTS = "";

    const responses = [await callback(state), await verifyRead()];

    expect(responses.map(({ body }) => body.code)).toEqual([
      "config_invalid",
      "config_invalid",
    ]);
    expect(provider.exchangeCode).not.toHaveBeenCalled();
    expect(provider.readWithGrant).not.toHaveBeenCalled();
  });
});

describe("caller authorization", () => {
  it("refuses every change by agent", async () => {
    const { state } = await start();
    await connect();
    const before = new Map(vault.secrets);
    provider.exchangeCode.mockClear();

    const responses = [
      await send("agent", {
        action: "start",
        accountEmail: SALES,
        redirectUri: REDIRECT,
      }),
      await callback(state, "agent"),
      await send("agent", { action: "verify_read", accountEmail: SALES }),
      await send("agent", { action: "disconnect", accountEmail: SALES }),
    ];

    expect(responses.map(({ body }) => body.code)).toEqual(
      Array(4).fill("approval_forbidden"),
    );
    expect(vault.secrets).toEqual(before);
    expect(provider.exchangeCode).not.toHaveBeenCalled();
    expect(provider.readWithGrant).not.toHaveBeenCalled();
  });

  it("lets an administrator who is not an approver only disconnect", async () => {
    await connect();
    const { state } = await start();
    const before = readVault("credential");
    provider.exchangeCode.mockClear();

    const refused = [
      await send("admin", {
        action: "start",
        accountEmail: SALES,
        redirectUri: REDIRECT,
      }),
      await callback(state, "admin"),
      await send("admin", { action: "verify_read", accountEmail: SALES }),
    ];

    expect(refused.map(({ body }) => body.code)).toEqual([
      "approval_forbidden",
      "state_actor_mismatch",
      "approval_forbidden",
    ]);
    expect(provider.exchangeCode).not.toHaveBeenCalled();
    expect(provider.readWithGrant).not.toHaveBeenCalled();
    expect(readVault("credential")).toEqual(before);

    const disconnected = await send("admin", {
      action: "disconnect",
      accountEmail: SALES,
    });

    expect(disconnected.status).toBe(200);
    expect(readVault("credential")).toEqual([]);
  });

  it("keeps agents from listing connections", async () => {
    const response = await send("agent");

    expect(response.status).toBe(403);
    expect(response.body.code).toBe("human_required");
  });
});

describe("state validation", () => {
  it("rejects an unknown state", async () => {
    const response = await callback("0".repeat(64));

    expect(response.status).toBe(400);
    expect(response.body.code).toBe("invalid_state");
    expect(provider.exchangeCode).not.toHaveBeenCalled();
  });

  it("rejects a state after its lifetime", async () => {
    const { state } = await start();
    now = new Date(START_TIME.getTime() + 10 * 60 * 1000);

    const response = await callback(state);

    expect(response.body.code).toBe("state_expired");
    expect(provider.exchangeCode).not.toHaveBeenCalled();
  });

  it("exchanges a code once when the same callback arrives twice", async () => {
    const { state } = await start();

    const responses = await Promise.all([callback(state), callback(state)]);

    expect(responses.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect(responses.find(({ status }) => status === 409)?.body.code).toBe(
      "state_replayed",
    );
    expect(provider.exchangeCode).toHaveBeenCalledTimes(1);
  });

  it("rejects and burns a state presented by another approver", async () => {
    const { state } = await start();

    const stolen = await callback(state, "approver2");
    const original = await callback(state);

    expect(stolen.status).toBe(403);
    expect(stolen.body.code).toBe("state_actor_mismatch");
    expect(original.body.code).toBe("state_replayed");
    expect(provider.exchangeCode).not.toHaveBeenCalled();
  });

  it("stores only a hash of the state and drops expired states", async () => {
    const { state } = await start();
    expect(JSON.stringify([...vault.secrets])).not.toContain(state);
    now = new Date(START_TIME.getTime() + 10 * 60 * 1000);

    await start();

    expect(readVault("state")).toHaveLength(1);
  });

  it("refuses a redirect URI outside the allowlist", async () => {
    const response = await send("approver", {
      action: "start",
      accountEmail: SALES,
      redirectUri: `${REDIRECT}/other`,
    });

    expect(response.body.code).toBe("redirect_uri_not_allowed");
    expect(vault.secrets.size).toBe(0);
  });
});

describe("minimal scopes and account binding", () => {
  it("requests identity and the two read scopes by default for the chosen account", async () => {
    const { url } = await start();

    expect(url.origin + url.pathname).toBe(ENV.GOOGLE_OAUTH_AUTH_URL);
    expect(url.searchParams.get("scope")).toBe(
      `openid email ${GMAIL} ${CALENDAR}`,
    );
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(url.searchParams.get("include_granted_scopes")).toBe("true");
    expect(url.searchParams.get("login_hint")).toBe(SALES);
    expect(url.searchParams.get("redirect_uri")).toBe(REDIRECT);
  });

  const identity = buildExchange().identity;
  it.each([
    [
      "an extra write scope",
      { scopes: [GMAIL, CALENDAR, "https://mail.google.com/"] },
      "scope_excessive",
    ],
    ["identity scopes alone", { scopes: IDENTITY }, "scope_insufficient"],
    [
      "a callback without a refresh token",
      { grant: { ...buildExchange().grant, refreshToken: null } },
      "offline_access_missing",
    ],
    [
      "an unverified email",
      { identity: { ...identity, emailVerified: false } },
      "unverified_identity",
    ],
    [
      "an empty subject",
      { identity: { ...identity, subject: "" } },
      "unverified_identity",
    ],
    [
      "an unselected identity",
      { identity: { ...identity, email: UNSELECTED } },
      "account_not_designated",
    ],
    [
      "another designated identity",
      { identity: { ...identity, email: EVENTS } },
      "account_mismatch",
    ],
  ])("revokes and stores nothing for %s", async (_case, overrides, code) => {
    provider.exchangeCode.mockResolvedValue(buildExchange(overrides));

    const response = await connect();

    expect(response.status).toBe(403);
    expect(response.body.code).toBe(code);
    expect(provider.revokeGrant).toHaveBeenCalledTimes(1);
    expect(readVault("connection")).toEqual([]);
    expect(readVault("credential")).toEqual([]);
  });

  it("refuses to bind one Google subject to two accounts", async () => {
    await connect();
    useEventsIdentity("subject-sales");

    const response = await connect(EVENTS);

    expect(response.status).toBe(409);
    expect(response.body.code).toBe("subject_already_bound");
    expect(provider.revokeGrant).not.toHaveBeenCalled();
    expect(await readStatus(EVENTS)).toMatchObject({ status: "not_connected" });
    expect(readVault("credential")).toHaveLength(1);
  });

  describe("consent from an account that is already connected", () => {
    const wrongGrant = {
      ...buildExchange().grant,
      accessToken: "SYNTH-ACCESS-WRONG",
      refreshToken: "SYNTH-REFRESH-WRONG",
    };

    const consentAsSalesForEvents = async () => {
      const { state } = await start(EVENTS, "approver", ["send_mail"]);
      provider.exchangeCode.mockResolvedValue(
        buildExchange({ scopes: [GMAIL, CALENDAR, SEND], grant: wrongGrant }),
      );
      return callback(state);
    };

    it("is revoked, and the access that ended with it needs a reconnect", async () => {
      await connect();

      const refused = await consentAsSalesForEvents();

      expect(refused.status).toBe(403);
      expect(refused.body.code).toBe("account_mismatch");
      expect(provider.revokeGrant.mock.calls).toEqual([[wrongGrant]]);
      expect(await readStatus(EVENTS)).toMatchObject({
        status: "not_connected",
      });
      expect(await readStatus()).toMatchObject({
        status: "reconnect_needed",
        reconnectReason: "provider_revoked",
      });
      expect(readVault("credential")).toEqual([]);
    });

    it("leaves the earlier connection alone when Google does not confirm the revocation", async () => {
      await connect();
      provider.revokeGrant.mockRejectedValue(new Error("unreachable"));

      const refused = await consentAsSalesForEvents();

      expect(refused.body.code).toBe("account_mismatch");
      expect(provider.revokeGrant).toHaveBeenCalledTimes(1);
      expect(await readStatus()).toMatchObject({ status: "connected" });
      expect(readVault("credential")).toEqual([buildExchange().grant]);
    });

    it("keeps a connection made while Google was revoking", async () => {
      await connect();
      provider.revokeGrant.mockImplementationOnce(async () => {
        provider.exchangeCode.mockResolvedValue(buildExchange());
        expect((await connect()).status).toBe(200);
        return { ok: true };
      });

      await consentAsSalesForEvents();

      expect(await readStatus()).toMatchObject({ status: "connected" });
      expect(readVault("credential")).toHaveLength(1);
    });

    it("is revoked even when the store cannot say what is connected", async () => {
      const { state } = await start(EVENTS);
      provider.exchangeCode.mockImplementationOnce(async () => {
        vault.failOn = "vault.decrypted_secrets";
        return buildExchange({ grant: wrongGrant });
      });

      const refused = await callback(state);
      vault.failOn = null;

      expect(refused.body.code).toBe("account_mismatch");
      expect(provider.revokeGrant.mock.calls).toEqual([[wrongGrant]]);
    });
  });

  it("allows a different subject only after an explicit disconnect", async () => {
    await connect();
    provider.exchangeCode.mockResolvedValue(
      buildExchange({ identity: { ...identity, subject: "subject-other" } }),
    );

    const conflict = await connect();
    await disconnect();
    const rebound = await connect();

    expect(conflict.body.code).toBe("account_binding_conflict");
    expect(rebound.status).toBe(200);
    expect(readVault("connection")).toMatchObject([
      { providerSubject: "subject-other" },
    ]);
  });

  it("replaces the stored credential when the same account reconnects", async () => {
    await connect();
    const [first] = readVault("connection");

    await connect();

    const [second] = readVault("connection");
    expect(second.credentialRef).not.toBe(first.credentialRef);
    expect(readVault("credential")).toHaveLength(1);
  });
});

describe("incremental consent", () => {
  const withoutRefreshToken = {
    ...buildExchange().grant,
    accessToken: "SYNTH-ACCESS-2",
    refreshToken: null,
  };

  it("adding send_mail keeps read access", async () => {
    await connect();
    provider.exchangeCode.mockResolvedValue(
      buildExchange({
        scopes: [SEND, ...IDENTITY, CALENDAR, GMAIL],
        grant: withoutRefreshToken,
      }),
    );

    const { url, state } = await start(SALES, "approver", ["send_mail"]);
    const added = await callback(state);

    expect(url.searchParams.get("scope")).toBe(`openid email ${SEND}`);
    expect(url.searchParams.get("include_granted_scopes")).toBe("true");
    expect(url.searchParams.has("prompt")).toBe(false);
    expect(added.status).toBe(200);
    expect(readVault("credential")).toEqual([
      { ...withoutRefreshToken, refreshToken: "SYNTH-REFRESH-1" },
    ]);
    expect((await verifyRead()).status).toBe(200);
    await expect(readGoogle("send_mail")).resolves.toMatchObject({
      connection: { status: "connected" },
    });
    expect(await readStatus()).toMatchObject({
      status: "connected",
      scopes: [GMAIL, CALENDAR, SEND],
    });
    expect(provider.revokeGrant).not.toHaveBeenCalled();
  });

  it.each([
    ["Google returns the earlier scopes", [...IDENTITY, GMAIL, CALENDAR], null],
    ["Google returns no capability", IDENTITY, "scope_insufficient"],
    [
      "Google leaves out an earlier scope",
      [...IDENTITY, SEND],
      "scope_insufficient",
    ],
    ["the person never comes back", null, null],
  ])(
    "denying send_mail leaves the earlier access intact when %s",
    async (_case, scopes, code) => {
      await connect();
      const { state } = await start(SALES, "approver", ["send_mail"]);
      if (scopes) {
        provider.exchangeCode.mockResolvedValue(
          buildExchange({ scopes, grant: withoutRefreshToken }),
        );
        const denied = await callback(state);
        expect(denied.body.code ?? null).toBe(code);
      }

      const read = await verifyRead();

      expect(read.status).toBe(200);
      expect(read.body.data.connection.scopes).toEqual([GMAIL, CALENDAR]);
      await expect(readGoogle("send_mail")).rejects.toMatchObject({
        code: "capability_missing",
        status: 403,
      });
      expect(await readStatus()).toMatchObject({ status: "connected" });
      expect(readVault("credential")).toMatchObject([
        { refreshToken: "SYNTH-REFRESH-1" },
      ]);
      // Google revokes per person and app, so this would end the earlier access.
      expect(provider.revokeGrant).not.toHaveBeenCalled();
    },
  );

  it("keeps the earlier grant when the store fails during the callback", async () => {
    await connect();
    provider.exchangeCode.mockImplementationOnce(async () => {
      vault.failOn = "vault.decrypted_secrets";
      return buildExchange();
    });

    const failed = await addSendMail();
    vault.failOn = null;

    expect(failed.body.code).toBe("storage_error");
    expect(provider.revokeGrant).not.toHaveBeenCalled();
    expect((await verifyRead()).status).toBe(200);
  });

  it("proves the code exchange with the verifier behind the S256 challenge", async () => {
    const { url, state } = await start();
    await callback(state);

    const [{ codeVerifier }] = provider.exchangeCode.mock.calls[0];
    expect(codeVerifier).toMatch(/^[\w-]{43}$/);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).toBe(
      toChallenge(codeVerifier),
    );
    expect([url.toString(), ...logs].join("\n")).not.toContain(codeVerifier);
  });

  it.each([
    ["an empty list", []],
    ["an unknown name", ["read_mail", "toString"]],
    ["a scope instead of a name", [SEND]],
    ["text", "send_mail"],
    ["null", null],
  ])("rejects %s as capabilities", async (_case, capabilities) => {
    const response = await send("approver", {
      action: "start",
      accountEmail: SALES,
      redirectUri: REDIRECT,
      capabilities,
    });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe("invalid_input");
    expect(vault.secrets.size).toBe(0);
  });
});

describe("guarded reads, revocation and disconnect", () => {
  it("reads through the stored grant and returns data only to server callers", async () => {
    await connect();

    const result = await readGoogle();

    expect(result.data).toEqual([MAILBOX_MARKER]);
    expect(provider.readWithGrant).toHaveBeenCalledWith({
      accountEmail: SALES,
      grant: buildExchange().grant,
    });
  });

  it("marks reconnect needed on revocation and halts reads until fresh consent", async () => {
    await connect();
    provider.readWithGrant.mockResolvedValueOnce({
      ok: false,
      reason: "revoked",
    });

    const revoked = await verifyRead();
    const later = await verifyRead();

    expect([revoked, later].map(({ body }) => body.code)).toEqual([
      "reconnect_required",
      "reconnect_required",
    ]);
    expect(provider.readWithGrant).toHaveBeenCalledTimes(1);
    expect(await readStatus()).toMatchObject({
      status: "reconnect_needed",
      reconnectReason: "provider_revoked",
    });
    expect(readVault("credential")).toEqual([]);

    await connect();
    expect((await verifyRead()).status).toBe(200);
  });

  it.each([
    ["revoked", { ok: false, reason: "revoked" }, 2],
    ["ok", { ok: true, data: [MAILBOX_MARKER] }, 1],
  ])(
    "a read whose grant is replaced mid-call reports the current connection (%s)",
    async (_case, result, reads) => {
      await connect();
      provider.readWithGrant.mockImplementationOnce(async () => {
        provider.exchangeCode.mockResolvedValue(
          buildExchange({ scopes: [GMAIL, CALENDAR, SEND] }),
        );
        await addSendMail();
        return result;
      });

      const response = await verifyRead();

      const { status, scopes } = await readStatus();
      expect(response.status).toBe(200);
      expect(response.body.data.connection).toMatchObject({ status, scopes });
      expect(status).toBe("connected");
      expect(scopes).toEqual([GMAIL, CALENDAR, SEND]);
      expect(provider.readWithGrant).toHaveBeenCalledTimes(reads);
      expect(readVault("credential")).toHaveLength(1);
    },
  );

  it("stops after one retry when the grant is replaced during both reads", async () => {
    await connect();
    provider.readWithGrant.mockImplementation(async () => {
      await connect();
      return { ok: false, reason: "revoked" };
    });

    const response = await verifyRead();

    expect(response.body.code).toBe("provider_error");
    expect(provider.readWithGrant).toHaveBeenCalledTimes(2);
    expect(await readStatus()).toMatchObject({ status: "connected" });
  });

  it.each([
    ["ok", { ok: true, data: [MAILBOX_MARKER] }],
    ["revoked", { ok: false, reason: "revoked" }],
    ["provider_error", { ok: false, reason: "provider_error" }],
  ])(
    "a read whose account is disconnected mid-call reports disconnected (%s)",
    async (_case, result) => {
      await connect();
      provider.readWithGrant.mockImplementationOnce(async () => {
        await disconnect();
        return result;
      });

      const response = await verifyRead();

      expect(response.status).toBe(409);
      expect(response.body).toMatchObject({ code: "connection_disconnected" });
      expect(response.body.data).toBeUndefined();
      expect(await readStatus()).toMatchObject({ status: "disconnected" });
    },
  );

  it("keeps the connection on a temporary provider error", async () => {
    await connect();
    provider.readWithGrant.mockRejectedValueOnce(new Error(MAILBOX_MARKER));

    const response = await verifyRead();

    expect(response.status).toBe(502);
    expect(await readStatus()).toMatchObject({ status: "connected" });
  });

  it.each([
    [
      "the credential is missing",
      "credential_missing",
      () => {
        for (const name of vault.secrets.keys()) {
          if (name.startsWith("crm_google_credential:")) {
            vault.secrets.delete(name);
          }
        }
      },
    ],
    [
      "a stored scope is not a known capability",
      "scopes_changed",
      () => {
        for (const [name, value] of vault.secrets) {
          vault.secrets.set(
            name,
            value.replace(CALENDAR, "https://mail.google.com/"),
          );
        }
      },
    ],
  ])("marks reconnect needed when %s", async (_case, reason, corrupt) => {
    await connect();
    corrupt();

    const response = await verifyRead();

    expect(response.body.code).toBe("reconnect_required");
    expect(provider.readWithGrant).not.toHaveBeenCalled();
    expect(await readStatus()).toMatchObject({
      status: "reconnect_needed",
      reconnectReason: reason,
    });
    expect(readVault("credential")).toEqual([]);
  });

  it.each([
    ["confirmed", () => Promise.resolve({ ok: true })],
    ["unconfirmed", () => Promise.reject(new Error("SYNTH-REFRESH-1"))],
  ])(
    "disconnects and halts reads when provider revocation is %s",
    async (providerRevocation, revoke) => {
      await connect();
      provider.revokeGrant.mockImplementation(revoke);

      const response = await disconnect();
      const read = await verifyRead();

      expect(response.body.data).toMatchObject({
        providerRevocation,
        connection: {
          status: "disconnected",
          disconnectedAt: START_TIME.toISOString(),
        },
      });
      expect(read.body.code).toBe("connection_disconnected");
      expect(provider.readWithGrant).not.toHaveBeenCalled();
      expect(await readStatus()).toMatchObject({ status: "disconnected" });
      expect(readVault("credential")).toEqual([]);
    },
  );

  it("refuses a callback whose code exchange was running during a disconnect", async () => {
    await connect();
    const lateGrant = { ...buildExchange().grant, accessToken: "SYNTH-LATE" };
    provider.exchangeCode.mockImplementationOnce(async () => {
      await disconnect();
      return buildExchange({ grant: lateGrant });
    });

    const late = await connect();
    const read = await verifyRead();

    expect(late.body.code).toBe("invalid_state");
    expect(provider.revokeGrant).toHaveBeenLastCalledWith(lateGrant);
    expect(await readStatus()).toMatchObject({ status: "disconnected" });
    expect(readVault("credential")).toEqual([]);
    expect(read.body.code).toBe("connection_disconnected");
    expect(provider.readWithGrant).not.toHaveBeenCalled();
  });

  it("refuses an unused consent request started before a disconnect", async () => {
    await connect();
    const { state } = await start();
    await disconnect();
    provider.exchangeCode.mockClear();

    const response = await callback(state);

    expect(response.body.code).toBe("invalid_state");
    expect(provider.exchangeCode).not.toHaveBeenCalled();
    expect(await readStatus()).toMatchObject({ status: "disconnected" });
  });

  it("cancels a pending consent request when an account is disconnected again", async () => {
    await connect();
    await disconnect();
    const { state } = await start();
    await disconnect();

    const response = await callback(state);

    expect(response.body.code).toBe("invalid_state");
    expect(await readStatus()).toMatchObject({ status: "disconnected" });
  });

  it("keeps a fresh connection when a callback from before the disconnect finishes late", async () => {
    await connect();
    provider.exchangeCode.mockImplementationOnce(async () => {
      await disconnect();
      expect((await connect()).status).toBe(200);
      return buildExchange();
    });
    const { state } = await start();

    const late = await callback(state);

    expect(late.body.code).toBe("invalid_state");
    expect(await readStatus()).toMatchObject({ status: "connected" });
    expect(readVault("credential")).toHaveLength(1);
    expect((await verifyRead()).status).toBe(200);
  });

  it("keeps another account's pending consent request when one account disconnects", async () => {
    await connect();
    const { state } = await start(EVENTS);
    await disconnect();
    useEventsIdentity();

    const response = await callback(state);

    expect(response.status).toBe(200);
    expect(await readStatus(EVENTS)).toMatchObject({ status: "connected" });
    expect(await readStatus()).toMatchObject({ status: "disconnected" });
  });

  it("refuses to read or disconnect an account that never connected", async () => {
    const responses = [await verifyRead(), await disconnect()];

    expect(responses.map(({ body }) => body.code)).toEqual([
      "connection_missing",
      "connection_missing",
    ]);
  });
});

describe("access for server-side Google calls", () => {
  const FIVE_MINUTES_LEFT = new Date("2026-12-28T10:55:00.000Z");

  it("returns the stored token while five minutes remain, and a stored new one after that", async () => {
    await connect();

    now = FIVE_MINUTES_LEFT;
    const stored = await getAccess();
    now = new Date(FIVE_MINUTES_LEFT.getTime() + 1);
    const refreshed = await getAccess();
    const later = await getAccess("read_calendar");

    expect(stored).toMatchObject({
      accessToken: "SYNTH-ACCESS-1",
      connection: { accountEmail: SALES, status: "connected" },
    });
    expect(refreshed.accessToken).toBe("SYNTH-ACCESS-REFRESHED");
    expect(later.accessToken).toBe("SYNTH-ACCESS-REFRESHED");
    expect(provider.refreshGrant.mock.calls).toEqual([[buildExchange().grant]]);
    expect(readVault("credential")).toEqual([REFRESHED_GRANT]);
  });

  it("refuses a capability the account never allowed without refreshing", async () => {
    await connect();
    now = FIVE_MINUTES_LEFT;

    await expect(getAccess("send_mail")).rejects.toMatchObject({
      code: "capability_missing",
    });
    expect(provider.refreshGrant).not.toHaveBeenCalled();
  });

  describe("after Google rejects a token that has not expired", () => {
    const rejected = { rejectedAccessToken: buildExchange().grant.accessToken };

    it("refreshes it once and stores the new one", async () => {
      await connect();

      const refreshed = await getAccess("read_mail", rejected);

      expect(refreshed.accessToken).toBe("SYNTH-ACCESS-REFRESHED");
      expect(provider.refreshGrant.mock.calls).toEqual([
        [buildExchange().grant],
      ]);
      expect(readVault("credential")).toEqual([REFRESHED_GRANT]);
    });

    it("refreshes once for a second caller that waits for the first one's refresh", async () => {
      await connect();
      const readRefreshLocks = () =>
        vault.statements.filter(
          (text) =>
            text.includes("pg_advisory_xact_lock") &&
            !text.includes("crm_google_consent"),
        );
      provider.refreshGrant.mockImplementation(async () => {
        await vi.waitFor(() => expect(readRefreshLocks()).toHaveLength(2));
        return { ok: true, grant: REFRESHED_GRANT };
      });

      const both = await Promise.all([
        getAccess("read_mail", rejected),
        getAccess("read_calendar", rejected),
      ]);

      expect(both.map(({ accessToken }) => accessToken)).toEqual([
        "SYNTH-ACCESS-REFRESHED",
        "SYNTH-ACCESS-REFRESHED",
      ]);
      expect(provider.refreshGrant).toHaveBeenCalledTimes(1);
    });

    it("returns the stored token without a refresh when it was already replaced", async () => {
      await connect();
      await getAccess("read_mail", rejected);

      const later = await getAccess("read_mail", rejected);

      expect(later.accessToken).toBe("SYNTH-ACCESS-REFRESHED");
      expect(provider.refreshGrant).toHaveBeenCalledTimes(1);
    });
  });

  describe("through the Gmail reader", () => {
    const readFirstPage = async () => {
      const { createGmailReader, gmailAccess } =
        await import("./gmailReader.ts");
      const gmail = createFakeGmail();
      gmail.acceptOnly("SYNTH-ACCESS-REFRESHED");
      const accountId = await consent.toAccountId(SALES);
      return createGmailReader({
        getAccess: gmailAccess(buildConsentDeps()),
        fetch: gmail.fetch,
        now: () => now,
      }).readPage({
        stream: { accountEmail: SALES, accountId, source: "gmail" },
        selection: {
          gmail: { labelIds: ["INBOX"] },
          calendar: { calendarId: "synthetic-calendar" },
        },
        checkpoint: null,
        pageToken: null,
      });
    };

    it("reads on after one refresh of a rejected token", async () => {
      await connect();

      const page = await readFirstPage();

      expect(page).toMatchObject({ ok: true, items: [], nextPageToken: null });
      expect(provider.refreshGrant).toHaveBeenCalledTimes(1);
    });

    it("reports access_revoked when the grant is revoked", async () => {
      await connect();
      provider.refreshGrant.mockResolvedValue({ ok: false, reason: "revoked" });

      const page = await readFirstPage();

      expect(page).toEqual({ ok: false, reason: "access_revoked" });
      expect(await readStatus()).toMatchObject({ status: "reconnect_needed" });
    });

    it("reports provider_unavailable when the refresh fails for now", async () => {
      await connect();
      provider.refreshGrant.mockResolvedValue({
        ok: false,
        reason: "provider_error",
      });

      const page = await readFirstPage();

      expect(page).toEqual({ ok: false, reason: "provider_unavailable" });
      expect(await readStatus()).toMatchObject({ status: "connected" });
    });
  });

  describe("through the Calendar reader", () => {
    const readFirstPage = async () => {
      const { calendarAccess, createCalendarReader } =
        await import("./calendarReader.ts");
      const fetchEvents = async (_url: unknown, init?: RequestInit) =>
        new Headers(init?.headers).get("Authorization") ===
        "Bearer SYNTH-ACCESS-REFRESHED"
          ? Response.json({ items: [], nextSyncToken: "sync-1" })
          : new Response("{}", { status: 401 });
      const accountId = await consent.toAccountId(SALES);
      return createCalendarReader({
        getAccess: calendarAccess(buildConsentDeps()),
        fetch: fetchEvents,
        now: () => now,
      }).readPage({
        stream: { accountEmail: SALES, accountId, source: "calendar" },
        selection: {
          gmail: { labelIds: ["INBOX"] },
          calendar: { calendarId: "primary" },
        },
        checkpoint: null,
        pageToken: null,
      });
    };

    it.each([
      [
        "reads on after one refresh of a rejected token",
        { ok: true, grant: REFRESHED_GRANT },
        { ok: true, items: [], nextPageToken: null, checkpoint: "sync-1" },
        "connected",
      ],
      [
        "reports access_revoked when the grant is revoked",
        { ok: false, reason: "revoked" },
        { ok: false, reason: "access_revoked" },
        "reconnect_needed",
      ],
      [
        "reports provider_unavailable when the refresh fails for now",
        { ok: false, reason: "provider_error" },
        { ok: false, reason: "provider_unavailable" },
        "connected",
      ],
    ])("%s", async (_case, refreshed, expected, status) => {
      await connect();
      provider.refreshGrant.mockResolvedValue(refreshed);

      const page = await readFirstPage();

      expect(page).toEqual(expected);
      expect(provider.refreshGrant).toHaveBeenCalledTimes(1);
      expect(await readStatus()).toMatchObject({ status });
    });

    it("reports access_revoked without a refresh when the account never allowed Calendar", async () => {
      provider.exchangeCode.mockResolvedValue(
        buildExchange({ scopes: [GMAIL] }),
      );
      await connect();

      const page = await readFirstPage();

      expect(page).toEqual({ ok: false, reason: "access_revoked" });
      expect(provider.refreshGrant).not.toHaveBeenCalled();
    });
  });

  const REFRESH_RESULTS = [
    ["ok", { ok: true, grant: REFRESHED_GRANT }],
    ["revoked", { ok: false, reason: "revoked" }],
  ] as const;

  it.each(REFRESH_RESULTS)(
    "a disconnect during a refresh wins, and the result is dropped (%s)",
    async (_case, result) => {
      await connect();
      now = new Date("2026-12-28T11:01:00.000Z");
      provider.refreshGrant.mockImplementationOnce(async () => {
        expect((await disconnect()).status).toBe(200);
        return result;
      });

      await expect(getAccess()).rejects.toMatchObject({
        code: "connection_disconnected",
      });
      expect(await readStatus()).toMatchObject({ status: "disconnected" });
      expect(readVault("credential")).toEqual([]);
    },
  );

  it.each(REFRESH_RESULTS)(
    "a reconnect during a refresh keeps its own credential (%s)",
    async (_case, result) => {
      await connect();
      now = new Date("2026-12-28T11:01:00.000Z");
      const reconnected = {
        ...REFRESHED_GRANT,
        accessToken: "SYNTH-ACCESS-RECONNECTED",
      };
      provider.exchangeCode.mockResolvedValue(
        buildExchange({ grant: reconnected }),
      );
      provider.refreshGrant.mockImplementationOnce(async () => {
        expect((await connect()).status).toBe(200);
        return result;
      });

      await expect(getAccess()).rejects.toMatchObject({
        code: "reconnect_required",
      });
      expect(await readStatus()).toMatchObject({ status: "connected" });
      expect(readVault("credential")).toEqual([reconnected]);
      expect((await getAccess()).accessToken).toBe("SYNTH-ACCESS-RECONNECTED");
    },
  );

  it.each([
    [
      "takes over the rotated token when it inherited the old one",
      null,
      "SYNTH-REFRESH-ROTATED",
    ],
    [
      "keeps the refresh token Google issued with it",
      "SYNTH-REFRESH-OWN",
      "SYNTH-REFRESH-OWN",
    ],
  ])(
    "a capability added during a refresh %s",
    async (_case, issued, refreshToken) => {
      await connect();
      now = new Date("2026-12-28T11:01:00.000Z");
      const added = {
        accessToken: "SYNTH-ACCESS-ADDED",
        refreshToken: issued,
        expiresAt: "2026-12-28T12:01:00.000Z",
      };
      provider.exchangeCode.mockResolvedValue(
        buildExchange({ scopes: [GMAIL, CALENDAR, SEND], grant: added }),
      );
      provider.refreshGrant.mockImplementationOnce(async () => {
        expect((await addSendMail()).status).toBe(200);
        return {
          ok: true,
          grant: { ...REFRESHED_GRANT, refreshToken: "SYNTH-REFRESH-ROTATED" },
        };
      });
      await getAccess().catch(() => undefined);

      expect(readVault("credential")).toEqual([{ ...added, refreshToken }]);

      now = new Date("2026-12-28T12:02:00.000Z");
      await getAccess("send_mail");
      expect(provider.refreshGrant).toHaveBeenLastCalledWith({
        ...added,
        refreshToken,
      });
      expect(await readStatus()).toMatchObject({ status: "connected" });
    },
  );
});

describe("confidentiality boundary", () => {
  it("keeps grants, references, codes, states and mailbox content out of responses and logs", async () => {
    const { state } = await start();
    const connected = await callback(state);
    const [{ credentialRef }] = readVault("connection");
    const outputs = [connected, await send("admin"), await verifyRead()];
    provider.readWithGrant.mockRejectedValueOnce(
      new Error(`SYNTH-ACCESS-1 ${MAILBOX_MARKER}`),
    );
    outputs.push(await verifyRead());
    provider.readWithGrant.mockResolvedValueOnce({
      ok: false,
      reason: "revoked",
      detail: MAILBOX_MARKER,
    });
    outputs.push(await verifyRead(), await callback(state));
    provider.exchangeCode.mockRejectedValueOnce(new Error("SYNTH-CODE"));
    outputs.push(await connect(), await connect(), await disconnect());

    const emitted = [...outputs.map(({ text }) => text), ...logs].join("\n");

    expect(logs.length).toBeGreaterThanOrEqual(outputs.length);
    for (const secret of ["SYNTH-", credentialRef, state]) {
      expect(emitted).not.toContain(secret);
    }
    expect(emitted).not.toMatch(/credentialRef|accessToken|refreshToken/);
    expect(logs.join("\n")).not.toContain(SALES);
  });

  it("persists only in Vault, with the grant apart from the connection", async () => {
    await connect();
    await verifyRead();
    await disconnect();
    await connect();

    const [connection] = readVault("connection");
    expect(JSON.stringify(connection)).not.toContain("SYNTH-");
    expect(
      vault.secrets.get(`crm_google_credential:${connection.credentialRef}`),
    ).toContain("SYNTH-REFRESH-1");
    for (const statement of vault.statements) {
      expect(statement).toMatch(/vault\.|pg_advisory_xact_lock/);
      expect(statement).not.toContain("public.");
    }
  });

  it("revokes the grant and reports a safe error when Vault refuses the write", async () => {
    const { state } = await start();
    provider.exchangeCode.mockImplementation(async () => {
      vault.failOn = "vault.create_secret";
      return buildExchange();
    });

    const response = await callback(state);
    vault.failOn = null;

    expect(response.status).toBe(500);
    expect(response.body.code).toBe("storage_error");
    expect([response.text, ...logs].join("\n")).not.toContain("SYNTH-");
    expect(provider.revokeGrant).toHaveBeenCalledTimes(1);
    expect(await readStatus()).toMatchObject({ status: "not_connected" });
  });

  it("ships without a live provider and makes no network call", async () => {
    const { state } = await start();

    const response = await send(
      "approver",
      { action: "callback", state, code: "SYNTH-CODE" },
      deployed,
    );

    expect(response.status).toBe(502);
    expect(response.body.code).toBe("provider_error");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each([
    ["text that is not JSON", "not json"],
    ["a null body", "null"],
    ["an unknown action", { action: "delete_everything" }],
    [
      "a malformed email",
      { action: "start", accountEmail: "not-an-email", redirectUri: REDIRECT },
    ],
    ["an empty state", { action: "callback", state: "", code: "SYNTH-CODE" }],
    ["a nested code", { action: "callback", state: "a", code: { value: "b" } }],
    [
      "an oversized email",
      {
        action: "disconnect",
        accountEmail: `${"a".repeat(5000)}@example.test`,
      },
    ],
  ])("rejects %s", async (_case, body) => {
    const response = await send("approver", body);

    expect(response.status).toBe(400);
    expect(response.body.code).toBe("invalid_input");
    expect(vault.secrets.size).toBe(0);
  });
});

describe("simulated Google identity in test mode", () => {
  const TEST_SALES = "sales@example.invalid";
  const TEST_REDIRECT = "http://127.0.0.1:5175/#/settings";
  const CONSENT_URL =
    "http://127.0.0.1:54341/functions/v1/google-connect/simulated-consent";
  const TEST_ENV = {
    GOOGLE_CONNECT_MODE: "test",
    GOOGLE_DESIGNATED_ACCOUNTS: `${TEST_SALES},events@example.invalid`,
    GOOGLE_ALLOWED_REDIRECT_URIS: `${TEST_REDIRECT},http://localhost:5175/#/settings`,
    GOOGLE_OAUTH_CLIENT_ID: "synthetic-local-client",
    GOOGLE_OAUTH_AUTH_URL: CONSENT_URL,
  };

  const sendDeployed = (body?: unknown, user = "approver") =>
    send(user, body, deployed);

  const startTest = () =>
    sendDeployed({
      action: "start",
      accountEmail: TEST_SALES,
      redirectUri: TEST_REDIRECT,
    });

  const openConsent = (url: string | URL, method = "GET") =>
    deployed(new Request(url, { method }));

  const consentUrl = (overrides: Record<string, string> = {}) => {
    const url = new URL(CONSENT_URL);
    url.search = new URLSearchParams({
      client_id: TEST_ENV.GOOGLE_OAUTH_CLIENT_ID,
      redirect_uri: TEST_REDIRECT,
      response_type: "code",
      scope: `openid email ${GMAIL} ${CALENDAR}`,
      code_challenge: toChallenge("synthetic-verifier"),
      code_challenge_method: "S256",
      state: "synthetic-state",
      login_hint: TEST_SALES,
      ...overrides,
    }).toString();
    return url;
  };

  beforeEach(() => {
    env = { ...TEST_ENV };
  });

  it("stores a connected then a disconnected account without exposing the synthetic grant", async () => {
    const started = await startTest();
    const consented = await openConsent(started.body.data.authorizationUrl);
    const landing = new URL(consented.headers.get("location")!);
    const state = landing.searchParams.get("state")!;
    const code = landing.searchParams.get("code")!;

    expect(consented.status).toBe(302);
    expect(consented.headers.get("cache-control")).toBe("no-store");
    expect(landing.origin).toBe("http://127.0.0.1:5175");
    expect(landing.hash).toBe("#/settings");

    const connected = await sendDeployed({ action: "callback", state, code });
    const [grant] = readVault("credential");

    expect(connected.status).toBe(200);
    expect(readVault("connection")).toEqual([
      expect.objectContaining({
        accountEmail: TEST_SALES,
        status: "connected",
        scopes: [GMAIL, CALENDAR],
      }),
    ]);

    const read = await sendDeployed({
      action: "verify_read",
      accountEmail: TEST_SALES,
    });
    const listed = await sendDeployed(undefined, "admin");
    const disconnected = await sendDeployed({
      action: "disconnect",
      accountEmail: TEST_SALES,
    });

    expect(read.status).toBe(200);
    expect(disconnected.body.data.providerRevocation).toBe("confirmed");
    expect(readVault("connection")).toEqual([
      expect.objectContaining({
        accountEmail: TEST_SALES,
        status: "disconnected",
      }),
    ]);
    expect(readVault("credential")).toEqual([]);

    const afterConsent = [connected, read, listed, disconnected]
      .map(({ text }) => text)
      .join("\n");
    const logged = logs.join("\n");
    expect(grant.accessToken).toBeTruthy();
    for (const secret of [grant.accessToken, grant.refreshToken, code, state]) {
      expect(afterConsent).not.toContain(secret);
      expect(logged).not.toContain(secret);
    }
    expect(started.text).not.toContain(grant.accessToken);
    expect(logged).toContain("simulated_consent");
    expect(logged).not.toContain(TEST_SALES);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("keeps the provider and the simulated consent unavailable when the mode is unset", async () => {
    env.GOOGLE_CONNECT_MODE = "";
    const { body } = await startTest();
    const url = new URL(body.data.authorizationUrl);

    const consented = await openConsent(url);
    const response = await sendDeployed({
      action: "callback",
      state: url.searchParams.get("state"),
      code: `simulated:${TEST_SALES}`,
    });

    expect(consented.status).toBe(404);
    expect(consented.headers.get("location")).toBeNull();
    expect(response.status).toBe(502);
    expect(response.body.code).toBe("provider_error");
    expect(readVault("connection")).toEqual([]);
    expect(readVault("credential")).toEqual([]);
  });

  it.each([
    ["GOOGLE_CONNECT_MODE", "preview"],
    ["GOOGLE_DESIGNATED_ACCOUNTS", `${TEST_SALES},${SALES}`],
    ["GOOGLE_DESIGNATED_ACCOUNTS", "sales@sub.example.invalid"],
    ["GOOGLE_DESIGNATED_ACCOUNTS", "sales@example.invalid.example.test"],
    ["GOOGLE_ALLOWED_REDIRECT_URIS", `${TEST_REDIRECT},${REDIRECT}`],
    ["GOOGLE_ALLOWED_REDIRECT_URIS", "http://127.0.0.1.example.test/"],
    ["GOOGLE_ALLOWED_REDIRECT_URIS", "http://127.0.0.1@example.test/"],
    ["GOOGLE_ALLOWED_REDIRECT_URIS", "http://user:pass@127.0.0.1:5175/"],
    ["GOOGLE_ALLOWED_REDIRECT_URIS", "javascript://127.0.0.1/%0Aalert(1)"],
    ["GOOGLE_OAUTH_AUTH_URL", "https://accounts.example.test/authorize"],
  ])("refuses unguarded test mode when %s is %j", async (name, value) => {
    env[name] = value;

    const started = await startTest();
    const consented = await openConsent(consentUrl());

    expect(started.status).toBe(503);
    expect(started.body.code).toBe("config_invalid");
    expect(consented.status).toBe(503);
    expect(consented.headers.get("location")).toBeNull();
    expect(vault.secrets.size).toBe(0);
  });

  it.each([
    ["client_id", "another-client", 400],
    ["response_type", "token", 400],
    ["redirect_uri", "http://127.0.0.1:5175/#/elsewhere", 400],
    ["login_hint", "", 400],
    ["login_hint", "other@example.invalid", 403],
    ["state", "", 400],
    ["state", "a".repeat(5000), 400],
    ["scope", "openid email", 400],
    ["code_challenge", "", 400],
    ["code_challenge_method", "plain", 400],
    ["scope", `${GMAIL} ${CALENDAR} https://mail.google.com/`, 400],
  ])(
    "refuses a simulated consent request with %s %j",
    async (name, value, status) => {
      const response = await openConsent(consentUrl({ [name]: value }));

      expect(response.status).toBe(status);
      expect(response.headers.get("location")).toBeNull();
      expect(vault.secrets.size).toBe(0);
    },
  );

  const grantThroughConsent = async (
    capabilities?: string[],
    editConsentUrl: (url: URL) => void = () => {},
  ) => {
    const { body } = await sendDeployed({
      action: "start",
      accountEmail: TEST_SALES,
      redirectUri: TEST_REDIRECT,
      capabilities,
    });
    const url = new URL(body.data.authorizationUrl);
    editConsentUrl(url);
    const { headers } = await openConsent(url);
    const { searchParams } = new URL(headers.get("location")!);
    return sendDeployed({
      action: "callback",
      state: searchParams.get("state"),
      code: searchParams.get("code"),
    });
  };

  it.each([
    [
      "adds a capability through the simulated consent",
      undefined,
      ["send_mail"],
    ],
    [
      "adds a capability alongside the earlier ones through the simulated consent",
      undefined,
      ["read_mail", "read_calendar", "send_mail"],
    ],
    [
      "keeps an added capability on a default reconnect through the simulated consent",
      ["read_mail", "read_calendar", "send_mail"],
      undefined,
    ],
  ])("%s", async (_case, earlier, requested) => {
    await grantThroughConsent(earlier);

    const { status, body } = await grantThroughConsent(requested);

    expect({ status, code: body.code }).toEqual({ status: 200 });
    expect(body.data.connection).toMatchObject({
      status: "connected",
      scopes: [GMAIL, CALENDAR, SEND],
    });
    const read = await sendDeployed({
      action: "verify_read",
      accountEmail: TEST_SALES,
    });
    expect(read.status).toBe(200);
  });

  it("refreshes an expired simulated grant", async () => {
    await grantThroughConsent();
    const [earlier] = readVault("credential");
    vi.setSystemTime(START_TIME.getTime() + 61 * 60 * 1000);

    const read = await sendDeployed({
      action: "verify_read",
      accountEmail: TEST_SALES,
    });

    expect(read.status).toBe(200);
    const [refreshed] = readVault("credential");
    expect(refreshed.accessToken).not.toBe(earlier.accessToken);
    expect(refreshed).toMatchObject({
      refreshToken: earlier.refreshToken,
      expiresAt: "2026-12-28T12:01:00.000Z",
    });
  });

  it("does not restore earlier access through a simulated consent after a disconnect", async () => {
    await grantThroughConsent(["read_mail", "read_calendar", "send_mail"]);
    await sendDeployed({ action: "disconnect", accountEmail: TEST_SALES });

    const { body } = await grantThroughConsent();

    expect(body.data.connection).toMatchObject({
      status: "connected",
      scopes: [GMAIL, CALENDAR],
    });
  });

  it("refuses a simulated consent that leaves out the earlier access", async () => {
    await grantThroughConsent();

    const { status, body } = await grantThroughConsent(["send_mail"], (url) =>
      url.searchParams.delete("include_granted_scopes"),
    );

    expect(status).toBe(403);
    expect(body.code).toBe("scope_insufficient");
    expect(readVault("connection")).toEqual([
      expect.objectContaining({
        status: "connected",
        scopes: [GMAIL, CALENDAR],
      }),
    ]);
  });

  describe("consent page in a browser", () => {
    const APP_ROOT = "http://127.0.0.1:5175/";

    const navigate = (url: string | URL) =>
      deployed(
        new Request(url, {
          headers: { Accept: "text/html,application/xhtml+xml,*/*;q=0.8" },
        }),
      );

    const unescapeHtml = (text: string) =>
      text
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&quot;", '"')
        .replaceAll("&#39;", "'")
        .replaceAll("&amp;", "&");

    const readLinks = (html: string) =>
      Object.fromEntries(
        [...html.matchAll(/<a [^>]*href="([^"]*)"[^>]*>([^<]*)<\/a>/g)].map(
          ([, href, name]) => [name, new URL(unescapeHtml(href))],
        ),
      );

    const readText = (html: string) =>
      unescapeHtml(
        html.replace(/<style>.*?<\/style>/s, "").replace(/<[^>]*>/g, " "),
      );

    beforeEach(() => {
      env.GOOGLE_ALLOWED_REDIRECT_URIS = APP_ROOT;
    });

    it("serves a consent page with Allow and Cancel to a browser navigation", async () => {
      const response = await navigate(
        consentUrl({
          redirect_uri: APP_ROOT,
          scope: `openid email ${GMAIL} ${SEND}`,
        }),
      );
      const html = await response.text();
      const { Allow, Cancel, ...others } = readLinks(html);
      const text = readText(html);

      expect(response.status).toBe(200);
      expect(Object.fromEntries(response.headers)).toMatchObject({
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        vary: "Accept",
        "content-security-policy":
          "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        "x-frame-options": "DENY",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
      });
      expect(response.headers.get("location")).toBeNull();
      expect(others).toEqual({});
      expect(Allow.origin + Allow.pathname).toBe(APP_ROOT);
      expect(Object.fromEntries(Allow.searchParams)).toEqual({
        code: `simulated:${TEST_SALES} ${GMAIL} ${SEND}`,
        state: "synthetic-state",
      });
      expect(Cancel.origin + Cancel.pathname).toBe(APP_ROOT);
      expect(Object.fromEntries(Cancel.searchParams)).toEqual({
        error: "access_denied",
        state: "synthetic-state",
      });
      expect(text).toContain(TEST_SALES);
      expect(text).toContain("Read email");
      expect(text).toContain("Send email");
      expect(text).not.toContain("calendar");
      expect(text).not.toMatch(/simulated:|synthetic-state|googleapis/);
    });

    it("escapes a state that holds markup on the consent page", async () => {
      const state = `"><script>alert('x')</script>&amp;`;

      const response = await navigate(
        consentUrl({ redirect_uri: APP_ROOT, state }),
      );
      const html = await response.text();
      const { Allow, Cancel } = readLinks(html);

      expect(html).not.toMatch(/<script|alert\('/);
      expect(Allow.searchParams.get("state")).toBe(state);
      expect(Cancel.searchParams.get("state")).toBe(state);
    });

    it.each([undefined, "*/*", "application/json"])(
      "keeps the redirect for a request that accepts %s",
      async (accept) => {
        const response = await deployed(
          new Request(consentUrl({ redirect_uri: APP_ROOT }), {
            headers: accept ? { Accept: accept } : {},
          }),
        );
        const landing = new URL(response.headers.get("location")!);

        expect(response.status).toBe(302);
        expect(landing.searchParams.get("code")).toBe(
          `simulated:${TEST_SALES}`,
        );
      },
    );

    it("refuses a browser navigation with an address outside the allowlist", async () => {
      const response = await navigate(
        consentUrl({ redirect_uri: "http://127.0.0.1:5175/elsewhere" }),
      );

      expect(response.status).toBe(400);
      expect(response.headers.get("content-type")).not.toContain("text/html");
    });

    it("connects nothing on Cancel and connects on a later Allow", async () => {
      const openPage = async () => {
        const { body } = await sendDeployed({
          action: "start",
          accountEmail: TEST_SALES,
          redirectUri: APP_ROOT,
        });
        const page = await navigate(body.data.authorizationUrl);
        return readLinks(await page.text());
      };
      const readSalesStatus = async () => {
        const { body } = await sendDeployed();
        return body.data.connections.find(
          ({ accountEmail }: { accountEmail: string }) =>
            accountEmail === TEST_SALES,
        ).status;
      };

      const { Cancel } = await openPage();

      expect(Cancel.searchParams.has("code")).toBe(false);
      expect(await readSalesStatus()).toBe("not_connected");
      expect(readVault("connection")).toEqual([]);
      expect(readVault("credential")).toEqual([]);

      const { Allow } = await openPage();
      await sendDeployed({
        action: "callback",
        state: Allow.searchParams.get("state"),
        code: Allow.searchParams.get("code"),
      });

      expect(await readSalesStatus()).toBe("connected");
    });
  });

  it("only answers a simulated consent page load", async () => {
    const response = await openConsent(consentUrl(), "POST");

    expect(response.status).toBe(405);
  });

  it.each(["SYNTH-CODE", "simulated:", `simulated:${SALES}`])(
    "refuses the authorization code %j and stores no connection",
    async (code) => {
      const { body } = await startTest();
      const state = new URL(body.data.authorizationUrl).searchParams.get(
        "state",
      );

      const response = await sendDeployed({ action: "callback", state, code });

      expect(response.body.code).toBe("provider_error");
      expect(readVault("connection")).toEqual([]);
      expect(readVault("credential")).toEqual([]);
    },
  );

  it("still removes the stored grant on disconnect once the test guard fails", async () => {
    const { body } = await startTest();
    const { headers } = await openConsent(body.data.authorizationUrl);
    const landing = new URL(headers.get("location")!);
    await sendDeployed({
      action: "callback",
      state: landing.searchParams.get("state"),
      code: landing.searchParams.get("code"),
    });
    env.GOOGLE_DESIGNATED_ACCOUNTS = SALES;

    const response = await sendDeployed({
      action: "disconnect",
      accountEmail: TEST_SALES,
    });

    expect(response.body.data.providerRevocation).toBe("unconfirmed");
    expect(readVault("credential")).toEqual([]);
    expect(readVault("connection")).toEqual([
      expect.objectContaining({ status: "disconnected" }),
    ]);
  });

  it("does not report a grant it never issued as revoked", async () => {
    env = { ...ENV, GOOGLE_DESIGNATED_ACCOUNTS: TEST_SALES };
    provider.exchangeCode.mockResolvedValue(
      buildExchange({
        identity: { email: TEST_SALES, emailVerified: true, subject: "real" },
      }),
    );
    await connect(TEST_SALES);
    env = { ...TEST_ENV };

    const response = await sendDeployed({
      action: "disconnect",
      accountEmail: TEST_SALES,
    });

    expect(response.body.data.providerRevocation).toBe("unconfirmed");
    expect(readVault("credential")).toEqual([]);
  });
});

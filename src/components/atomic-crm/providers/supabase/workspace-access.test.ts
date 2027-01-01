import { HttpError } from "ra-core";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { GOOGLE_CAPABILITIES } from "../../../../../supabase/functions/_shared/googleCapabilities";
import { getSupabaseClient } from "./supabase";
import {
  completeGoogleConnection,
  disconnectGoogleConnection,
  fetchGoogleConnections,
  fetchIsApprover,
  fetchOwnGoogleConnections,
  fetchWorkspaceRoster,
  formatGoogleConnectError,
  formatWorkspaceAccessError,
  GOOGLE_CAPABILITY_SCOPES,
  parseGoogleConsentReturn,
  startGoogleConnection,
  stripGoogleConsentParams,
} from "./workspace-access";

vi.hoisted(() => {
  window._atomicCrmConfig = {
    supabaseUrl: "http://localhost:54321",
    supabasePublishableKey: "test-key",
  };
});

const admin = {
  saleId: 1,
  firstName: "Ada",
  lastName: "Admin",
  email: "admin@example.invalid",
  administrator: true,
  isApprover: false,
  status: "active",
};
const approver = {
  ...admin,
  saleId: 2,
  firstName: "Avery",
  lastName: "Approver",
  email: "approver@example.invalid",
  administrator: false,
  isApprover: true,
  status: "invited",
};
const former = { ...approver, saleId: 3, isApprover: false, status: "revoked" };

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const stubUsersFunction = (respond: () => Response) =>
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) =>
      new URL(String(input)).pathname === "/functions/v1/users" &&
      init?.method === "GET"
        ? respond()
        : reply(404, {}),
  );

beforeEach(() => () => vi.unstubAllGlobals());

describe("fetchWorkspaceRoster", () => {
  it("lists every member with their status, admin and approver flags", async () => {
    stubUsersFunction(() =>
      reply(200, { data: { members: [admin, approver, former] } }),
    );

    expect(await fetchWorkspaceRoster()).toEqual([admin, approver, former]);
  });

  it("returns an empty list for an empty roster", async () => {
    stubUsersFunction(() => reply(200, { data: { members: [] } }));

    expect(await fetchWorkspaceRoster()).toEqual([]);
  });

  it.each([
    { status: 403, code: "human_required" },
    { status: 401, code: undefined },
    { status: 500, code: undefined },
  ])("rejects a $status refusal with its status and code", async (refusal) => {
    stubUsersFunction(() =>
      reply(refusal.status, { ...refusal, message: "raw server text" }),
    );

    const error = await fetchWorkspaceRoster().catch((e) => e);

    expect(error).toBeInstanceOf(HttpError);
    expect(error.status).toBe(refusal.status);
    expect(error.body?.code).toBe(refusal.code);
  });

  it("rejects without a status when the server cannot be reached", async () => {
    stubUsersFunction(() => {
      throw new TypeError("Failed to fetch");
    });

    const error = await fetchWorkspaceRoster().catch((e) => e);

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(HttpError);
  });

  it.each([
    { name: "no member list", body: { data: {} } },
    { name: "a null body", body: null },
    {
      name: "an unknown status",
      body: { data: { members: [{ ...admin, status: "paused" }] } },
    },
    {
      name: "a missing approver flag",
      body: { data: { members: [{ ...admin, isApprover: undefined }] } },
    },
  ])("rejects a reply with $name", async ({ body }) => {
    stubUsersFunction(() => reply(200, body));

    await expect(fetchWorkspaceRoster()).rejects.toThrow(
      "The workspace roster could not be read",
    );
  });
});

describe("formatWorkspaceAccessError", () => {
  it.each([
    {
      error: new HttpError("raw", 403, { code: "human_required" }),
      message: "crm.settings.access.errors.human_required",
    },
    {
      error: Object.assign(new Error("raw"), {
        code: "invite_domain_not_allowed",
      }),
      message: "crm.settings.access.errors.invite_domain_not_allowed",
    },
    {
      error: Object.assign(new Error("raw"), {
        code: "email_taken",
        email: "taken@example.invalid",
      }),
      message: "crm.profile.email_taken",
    },
    { error: new Error("raw server text"), message: "fallback" },
    {
      error: Object.assign(new Error("raw"), { code: "unexpected" }),
      message: "fallback",
    },
  ])("maps $error.code to $message", ({ error, message }) => {
    expect(formatWorkspaceAccessError(error, "fallback").message).toBe(message);
  });

  it("names the address that is already used", () => {
    const error = Object.assign(new Error("raw"), {
      code: "email_taken",
      email: "taken@example.invalid",
    });

    expect(formatWorkspaceAccessError(error, "fallback").args).toEqual({
      email: "taken@example.invalid",
    });
  });
});

const GOOGLE_READ_SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/calendar.readonly",
];
const salesAccount = {
  accountId: "a".repeat(64),
  accountEmail: "sales@example.invalid",
  status: "connected",
  scopes: GOOGLE_READ_SCOPES,
  connectedAt: "2026-12-01T09:00:00.000Z",
  disconnectedAt: null,
  reconnectReason: null,
  isDesignated: true,
  isOwn: true,
  ownerName: "Avery Approver",
};
const eventsAccount = {
  ...salesAccount,
  accountId: "b".repeat(64),
  accountEmail: "events@example.invalid",
  status: "not_connected",
  scopes: [],
  connectedAt: null,
  isOwn: false,
  ownerName: null,
};
const gmailCursor = {
  account_id: salesAccount.accountId,
  source: "gmail",
  status: "backoff",
  last_synced_at: "2026-12-02T09:00:00.000Z",
  last_error_code: "rate_limited",
};
const NOT_SYNCED = {
  status: "not_synced",
  lastSyncedAt: null,
  lastErrorCode: null,
};

const readBody = (init?: RequestInit) => JSON.parse(String(init?.body));

const stubGoogle = ({
  connect,
  cursors = () => reply(200, []),
}: {
  connect: (init?: RequestInit) => Response;
  cursors?: (url: URL) => Response;
}) =>
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname === "/functions/v1/google-connect") return connect(init);
      if (url.pathname === "/rest/v1/crm_google_sync_cursors") {
        return cursors(url);
      }
      return reply(404, {});
    },
  );

const replyWithConnections = (connections: unknown) => () =>
  reply(200, { data: { connections } });

describe("fetchGoogleConnections", () => {
  it("joins each designated account with its Gmail and Calendar sync state", async () => {
    stubGoogle({
      connect: replyWithConnections([salesAccount, eventsAccount]),
      cursors: () => reply(200, [gmailCursor]),
    });

    expect(await fetchGoogleConnections()).toEqual([
      {
        ...salesAccount,
        sync: [
          {
            source: "gmail",
            status: "backoff",
            lastSyncedAt: "2026-12-02T09:00:00.000Z",
            lastErrorCode: "rate_limited",
          },
          { source: "calendar", ...NOT_SYNCED },
        ],
      },
      {
        ...eventsAccount,
        sync: [
          { source: "gmail", ...NOT_SYNCED },
          { source: "calendar", ...NOT_SYNCED },
        ],
      },
    ]);
  });

  it("reads only the cursor columns that members are granted", async () => {
    let query: URLSearchParams | undefined;
    stubGoogle({
      connect: replyWithConnections([salesAccount]),
      cursors: (url) => {
        query = url.searchParams;
        return reply(200, []);
      },
    });

    await fetchGoogleConnections();

    expect(query?.get("select")).toBe(
      "account_id,source,status,last_synced_at,last_error_code",
    );
    expect(query?.get("account_id")).toBe(`in.(${salesAccount.accountId})`);
  });

  it("leaves out accounts that are no longer designated", async () => {
    stubGoogle({
      connect: replyWithConnections([
        salesAccount,
        { ...eventsAccount, isDesignated: false },
      ]),
    });

    const connections = await fetchGoogleConnections();

    expect(connections.map(({ accountEmail }) => accountEmail)).toEqual([
      salesAccount.accountEmail,
    ]);
  });

  it("returns an empty list without reading cursors when no account is designated", async () => {
    stubGoogle({
      connect: replyWithConnections([]),
      cursors: () => reply(500, {}),
    });

    expect(await fetchGoogleConnections()).toEqual([]);
  });

  it("drops credential fields that a reply should never contain", async () => {
    stubGoogle({
      connect: replyWithConnections([
        {
          ...salesAccount,
          credentialRef: "synthetic-credential-ref",
          grant: { accessToken: "synthetic-access-token" },
        },
      ]),
    });

    expect(JSON.stringify(await fetchGoogleConnections())).not.toContain(
      "synthetic-",
    );
  });

  it.each([
    { name: "no connection list", connections: undefined },
    {
      name: "an unknown connection status",
      connections: [{ ...salesAccount, status: "paused" }],
    },
    {
      name: "malformed scopes",
      connections: [{ ...salesAccount, scopes: "gmail" }],
    },
    {
      name: "a missing ownership flag",
      connections: [{ ...salesAccount, isOwn: undefined }],
    },
    {
      name: "a malformed owner name",
      connections: [{ ...salesAccount, ownerName: 7 }],
    },
  ])("rejects a reply with $name", async ({ connections }) => {
    stubGoogle({ connect: replyWithConnections(connections) });

    await expect(fetchGoogleConnections()).rejects.toThrow(
      "The Google connections could not be read",
    );
  });

  it("rejects an unknown sync status", async () => {
    stubGoogle({
      connect: replyWithConnections([salesAccount]),
      cursors: () => reply(200, [{ ...gmailCursor, status: "paused" }]),
    });

    await expect(fetchGoogleConnections()).rejects.toThrow(
      "The Google sync state could not be read",
    );
  });

  it.each([
    {
      name: "connection read",
      connect: () => reply(403, { code: "human_required" }),
      status: 403,
    },
    {
      name: "cursor read",
      connect: replyWithConnections([salesAccount]),
      cursors: () => reply(401, { message: "JWT expired" }),
      status: 401,
    },
  ])("rejects a refused $name with its status", async ({ status, ...stub }) => {
    stubGoogle(stub);

    const error = await fetchGoogleConnections().catch((e) => e);

    expect(error).toBeInstanceOf(HttpError);
    expect(error.status).toBe(status);
  });
});

describe("fetchOwnGoogleConnections", () => {
  it("returns only the person's own connections with their sync state", async () => {
    const ownAccount = {
      ...salesAccount,
      accountId: "c".repeat(64),
      accountEmail: "avery@example.invalid",
      isDesignated: false,
    };
    stubGoogle({
      connect: replyWithConnections([
        ownAccount,
        { ...salesAccount, isOwn: false, ownerName: "Ada Admin" },
        eventsAccount,
      ]),
      cursors: () =>
        reply(200, [{ ...gmailCursor, account_id: ownAccount.accountId }]),
    });

    expect(await fetchOwnGoogleConnections()).toEqual([
      {
        ...ownAccount,
        sync: [
          {
            source: "gmail",
            status: "backoff",
            lastSyncedAt: "2026-12-02T09:00:00.000Z",
            lastErrorCode: "rate_limited",
          },
          { source: "calendar", ...NOT_SYNCED },
        ],
      },
    ]);
  });
});

describe("GOOGLE_CAPABILITY_SCOPES", () => {
  it("names the same capabilities and scopes as the server", () => {
    expect(GOOGLE_CAPABILITY_SCOPES).toEqual(GOOGLE_CAPABILITIES);
  });
});

describe("startGoogleConnection", () => {
  const REDIRECT_URI = "http://127.0.0.1:5175/";

  it.each([
    {
      name: "asks for the capabilities it was given",
      capabilities: ["read_mail", "send_mail"] as const,
      expected: { capabilities: ["read_mail", "send_mail"] },
    },
    {
      name: "leaves the capabilities to the server when none are given",
      capabilities: undefined,
      expected: {},
    },
  ])("$name", async ({ capabilities, expected }) => {
    let body: unknown;
    stubGoogle({
      connect: (init) => {
        body = readBody(init);
        return reply(200, {
          data: { authorizationUrl: "http://127.0.0.1/consent?state=s1" },
        });
      },
    });

    await startGoogleConnection(
      salesAccount.accountEmail,
      REDIRECT_URI,
      capabilities,
    );

    expect(body).toEqual({
      action: "start",
      accountEmail: salesAccount.accountEmail,
      redirectUri: REDIRECT_URI,
      ...expected,
    });
  });

  it("returns the consent page for the account and redirect it was given", async () => {
    stubGoogle({
      connect: (init) => {
        const { action, accountEmail, redirectUri } = readBody(init);
        return reply(200, {
          data: {
            authorizationUrl: `http://127.0.0.1/${action}?${new URLSearchParams({ accountEmail, redirectUri, state: "s1" })}`,
            expiresAt: "2026-12-01T09:10:00.000Z",
          },
        });
      },
    });

    const { authorizationUrl, state } = await startGoogleConnection(
      salesAccount.accountEmail,
      REDIRECT_URI,
    );

    const url = new URL(authorizationUrl);
    expect(state).toBe("s1");
    expect(url.pathname).toBe("/start");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      accountEmail: salesAccount.accountEmail,
      redirectUri: REDIRECT_URI,
      state: "s1",
    });
  });

  it.each([
    { status: 403, code: "approval_forbidden" },
    { status: 400, code: "redirect_uri_not_allowed" },
    { status: 503, code: "config_invalid" },
  ])("rejects a start refused with $code", async ({ status, code }) => {
    stubGoogle({ connect: () => reply(status, { status, code }) });

    const error = await startGoogleConnection(
      salesAccount.accountEmail,
      REDIRECT_URI,
    ).catch((e) => e);

    expect(error).toBeInstanceOf(HttpError);
    expect(error.status).toBe(status);
    expect(error.body.code).toBe(code);
  });

  it.each([
    undefined,
    "not a url",
    "javascript:alert(1)",
    "http://127.0.0.1/consent-without-state",
  ])("rejects the consent address %s", async (authorizationUrl) => {
    stubGoogle({ connect: () => reply(200, { data: { authorizationUrl } }) });

    await expect(
      startGoogleConnection(salesAccount.accountEmail, REDIRECT_URI),
    ).rejects.toThrow("The Google consent page could not be opened");
  });
});

describe("completeGoogleConnection", () => {
  it("returns the address of the account that was connected", async () => {
    stubGoogle({
      connect: (init) => {
        const { action, state, code } = readBody(init);
        return action === "callback" && state === "s1" && code === "c1"
          ? reply(200, { data: { connection: salesAccount } })
          : reply(400, { code: "invalid_input" });
      },
    });

    expect(await completeGoogleConnection({ state: "s1", code: "c1" })).toBe(
      salesAccount.accountEmail,
    );
  });
});

describe("disconnectGoogleConnection", () => {
  it.each([
    { providerRevocation: "confirmed", isRevocationUnconfirmed: false },
    { providerRevocation: "no_grant", isRevocationUnconfirmed: false },
    { providerRevocation: "unconfirmed", isRevocationUnconfirmed: true },
  ])(
    "reports whether Google may still list the access when it is $providerRevocation",
    async ({ providerRevocation, isRevocationUnconfirmed }) => {
      stubGoogle({
        connect: (init) => {
          const { action, accountEmail } = readBody(init);
          return action === "disconnect" &&
            accountEmail === salesAccount.accountEmail
            ? reply(200, { data: { providerRevocation } })
            : reply(400, { code: "invalid_input" });
        },
      });

      expect(
        await disconnectGoogleConnection(salesAccount.accountEmail),
      ).toEqual({ isRevocationUnconfirmed });
    },
  );
});

describe("fetchIsApprover", () => {
  const stubUser = (reply: { data: unknown; error: unknown }) => {
    const { auth } = getSupabaseClient();
    vi.spyOn(auth, "getUser").mockResolvedValue(
      reply as Awaited<ReturnType<typeof auth.getUser>>,
    );
  };

  beforeEach(() => () => vi.restoreAllMocks());

  it.each([
    { app_metadata: { crm_role: "approver" }, isApprover: true },
    { app_metadata: {}, isApprover: false },
    { app_metadata: { crm_role: "agent" }, isApprover: false },
    {
      app_metadata: { crm_role: "approver", actor_type: "agent" },
      isApprover: false,
    },
  ])(
    "is $isApprover for the current metadata $app_metadata",
    async ({ app_metadata, isApprover }) => {
      stubUser({ data: { user: { app_metadata } }, error: null });

      expect(await fetchIsApprover()).toBe(isApprover);
    },
  );

  it("rejects when the current role cannot be read", async () => {
    const error = new Error("Failed to fetch");
    stubUser({ data: { user: null }, error });

    await expect(fetchIsApprover()).rejects.toBe(error);
  });
});

describe("parseGoogleConsentReturn", () => {
  it.each([
    {
      search: "?code=simulated%3Asales%40example.invalid&state=s1",
      expected: {
        kind: "code",
        code: "simulated:sales@example.invalid",
        state: "s1",
      },
    },
    {
      search: "?error=access_denied&state=s1",
      expected: { kind: "error", error: "access_denied", state: "s1" },
    },
    { search: "", expected: null },
    { search: "?code=c1", expected: null },
    { search: "?error=access_denied", expected: null },
    { search: "?state=s1", expected: null },
  ])("reads $search", ({ search, expected }) => {
    expect(parseGoogleConsentReturn(search)).toEqual(expected);
  });
});

describe("stripGoogleConsentParams", () => {
  it.each([
    {
      url: "http://127.0.0.1:5175/?state=s1&iss=i1&code=c1&scope=openid&authuser=0&hd=example.invalid&prompt=consent#/settings",
      expected: "/#/settings",
    },
    {
      url: "http://127.0.0.1:5175/crm/?lang=fr&error=access_denied&error_description=No&state=s1#/settings",
      expected: "/crm/?lang=fr#/settings",
    },
  ])("turns $url into $expected", ({ url, expected }) => {
    expect(stripGoogleConsentParams(new URL(url))).toBe(expected);
  });
});

describe("formatGoogleConnectError", () => {
  it.each([
    { code: "approval_forbidden", key: "approval_forbidden" },
    { code: "redirect_uri_not_allowed", key: "config_invalid" },
    { code: "state_replayed", key: "consent_expired" },
    { code: "state_expired", key: "consent_expired" },
    { code: "scope_excessive", key: "scopes_unexpected" },
    { code: "capability_missing", key: "capability_missing" },
    { code: "offline_access_missing", key: "offline_access_missing" },
    { code: "account_owned_elsewhere", key: "account_owned_elsewhere" },
  ])("explains $code", ({ code, key }) => {
    expect(
      formatGoogleConnectError(
        new HttpError("raw server text", 400, { code }),
        "fallback",
      ),
    ).toBe(`crm.settings.google.errors.${key}`);
  });

  it.each([
    new HttpError("raw server text", 500, { code: "toString" }),
    new HttpError("raw server text", 500, null),
    new Error("raw server text"),
  ])("never shows raw server text", (error) => {
    expect(formatGoogleConnectError(error, "fallback")).toBe("fallback");
  });
});

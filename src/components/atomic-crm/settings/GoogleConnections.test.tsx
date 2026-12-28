import { StrictMode } from "react";
import { AuthRetryableFetchError } from "@supabase/supabase-js";
import type { AuthProvider } from "ra-core";
import { page } from "vitest/browser";
import { render, type RenderResult } from "vitest-browser-react";

import { StoryWrapper } from "@/test/StoryWrapper";
import { canAccess } from "../providers/commons/canAccess";
import { getSupabaseClient } from "../providers/supabase/supabase";

vi.hoisted(() => {
  window._atomicCrmConfig = {
    supabaseUrl: "http://localhost:54321",
    supabasePublishableKey: "test-key",
  };
});

const DESKTOP = { size: "desktop", width: 1280, height: 800 };
const MOBILE = { size: "mobile", width: 390, height: 844 };
const SIZES = [DESKTOP, MOBILE];

const GOOGLE_READ_SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/calendar.readonly",
];
const SALES = "sales@example.invalid";
const EVENTS = "events@example.invalid";
const CREDENTIAL = "synthetic-credential-ref";
const ACCOUNT_IDS: Record<string, string> = {
  [SALES]: "a".repeat(64),
  [EVENTS]: "b".repeat(64),
};

const buildConnection = (accountEmail: string, status = "not_connected") => ({
  accountId: ACCOUNT_IDS[accountEmail],
  accountEmail,
  status,
  scopes: status === "connected" ? GOOGLE_READ_SCOPES : [],
  connectedAt: status === "not_connected" ? null : "2026-12-01T09:00:00.000Z",
  disconnectedAt: status === "disconnected" ? "2026-12-02T09:00:00.000Z" : null,
  reconnectReason: status === "reconnect_needed" ? "provider_revoked" : null,
  isDesignated: true,
  credentialRef: CREDENTIAL,
});

type Refusal = { status: number; code?: string };
type ConsentParams = {
  state: string;
  code?: string;
  error?: string;
  keep?: string;
};
type Action = "list" | "start" | "callback" | "disconnect";

let connections: ReturnType<typeof buildConnection>[];
let cursors: Record<string, unknown>[];
let refusals: Partial<Record<Action, Refusal>>;
let usedStates: Set<string>;
let providerRevocation: string;
let gates: Partial<Record<Action, Promise<void>>>;
let requests: Action[];

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const holdRequest = (action: Action) => {
  let release = () => {};
  gates[action] = new Promise((resolve) => {
    release = resolve;
  });
  return () => release();
};

const setStatus = (accountEmail: string, status: string) => {
  connections = connections.map((connection) =>
    connection.accountEmail === accountEmail
      ? buildConnection(accountEmail, status)
      : connection,
  );
  return connections.find((item) => item.accountEmail === accountEmail);
};

const fakeGoogleConnect = async (init?: RequestInit) => {
  const body = init?.body ? JSON.parse(String(init.body)) : { action: "list" };
  requests.push(body.action);
  await gates[body.action as Action];
  const refusal = refusals[body.action as Action];
  if (refusal) {
    return reply(refusal.status, { ...refusal, message: "raw server text" });
  }
  switch (body.action) {
    case "list":
      return reply(200, { data: { connections } });
    case "start":
      return reply(200, {
        data: {
          // Only the hash differs, so opening it does not unload the test page.
          authorizationUrl: `${window.location.href.split("#")[0]}#consent=${encodeURIComponent(
            JSON.stringify([body.accountEmail, body.redirectUri]),
          )}`,
        },
      });
    case "callback": {
      if (usedStates.has(body.state)) {
        return reply(409, { code: "state_replayed" });
      }
      usedStates.add(body.state);
      const accountEmail = body.code.replace("simulated:", "");
      return reply(200, {
        data: { connection: setStatus(accountEmail, "connected") },
      });
    }
    default:
      setStatus(body.accountEmail, "disconnected");
      return reply(200, { data: { providerRevocation } });
  }
};

const passThrough = window.fetch.bind(window);

const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(
    input instanceof Request ? input.url : input,
    window.location.href,
  );
  switch (url.pathname) {
    case "/functions/v1/google-connect":
      return fakeGoogleConnect(init);
    case "/rest/v1/crm_google_sync_cursors":
      return reply(200, cursors);
    case "/functions/v1/users":
      return reply(200, { data: { members: [] } });
    default:
      return passThrough(input, init);
  }
};

/** The session keeps the role from sign-in. The server knows the current one. */
const signInAs = (
  sessionMetadata: Record<string, string>,
  currentMetadata = sessionMetadata,
) => {
  const { auth } = getSupabaseClient();
  vi.spyOn(auth, "getSession").mockResolvedValue({
    data: {
      session: {
        access_token: "test-token",
        user: { app_metadata: sessionMetadata },
      },
    },
    error: null,
  } as unknown as Awaited<ReturnType<typeof auth.getSession>>);
  return vi.spyOn(auth, "getUser").mockResolvedValue({
    data: { user: { app_metadata: currentMetadata } },
    error: null,
  } as unknown as Awaited<ReturnType<typeof auth.getUser>>);
};

const logout = vi.fn(async () => undefined);

const renderSettings = async (
  { width, height }: typeof DESKTOP,
  routing?: "hash",
) => {
  await page.viewport(width, height);
  return render(
    <StrictMode>
      <StoryWrapper
        initialEntries={["/settings"]}
        routing={routing}
        authProvider={{
          canAccess: async (params) => canAccess("user", params),
          checkError: (async ({ status }) => {
            if (status === 401 || status === 403) throw new Error();
          }) as AuthProvider["checkError"],
          logout,
        }}
      >
        {null}
      </StoryWrapper>
    </StrictMode>,
  );
};

const googleSection = (screen: RenderResult) =>
  screen.getByRole("region", { name: "Google connections" });

const accountRow = (screen: RenderResult, account: string) =>
  googleSection(screen).getByRole("listitem").filter({ hasText: account });

const button = (screen: RenderResult, name: string) =>
  googleSection(screen).getByRole("button", { name, exact: true });

const initialUrl = window.location.href;

const returnFromConsent = (params: Partial<ConsentParams>, hash = "") => {
  const url = new URL(initialUrl);
  url.hash = hash;
  Object.entries(params).forEach(([name, value]) =>
    url.searchParams.set(name, value),
  );
  window.history.replaceState(window.history.state, "", url);
};

const openContacts = async (screen: RenderResult) => {
  window.location.hash = "#/contacts";
  await expect.element(googleSection(screen)).not.toBeInTheDocument();
};

/** Gives a late reply time to act, so a test can assert that nothing happened. */
const settleRequests = () =>
  new Promise((resolve) => {
    setTimeout(resolve, 200);
  });

beforeEach(() => {
  connections = [buildConnection(SALES), buildConnection(EVENTS)];
  cursors = [];
  refusals = {};
  usedStates = new Set();
  providerRevocation = "confirmed";
  gates = {};
  requests = [];
  logout.mockClear();
  signInAs({ crm_role: "approver" });
  vi.stubGlobal("fetch", fakeFetch);
  vi.spyOn(console, "error").mockImplementation(() => {});
  return () => {
    window.history.replaceState(window.history.state, "", initialUrl);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  };
});

describe("as an approver", () => {
  it.each(SIZES)(
    "opens the consent page for the chosen account on $size",
    async (size) => {
      const screen = await renderSettings(size);
      await expect
        .element(accountRow(screen, EVENTS))
        .toMatchTextContent("Not connected");

      await button(screen, `Connect ${SALES}`).click();

      const readConsent = () =>
        decodeURIComponent(window.location.hash.replace("#consent=", ""));
      await expect
        .poll(readConsent)
        .toBe(JSON.stringify([SALES, `${window.location.origin}/#/settings`]));
    },
  );

  it.each(SIZES)(
    "completes the consent return once and clears it from the address on $size",
    async (size) => {
      returnFromConsent({
        code: `simulated:${SALES}`,
        state: crypto.randomUUID(),
        keep: "1",
      });

      const screen = await renderSettings(size);

      const sales = accountRow(screen, SALES);
      await expect
        .element(sales.getByText("Connected", { exact: true }))
        .toBeVisible();
      await expect.element(sales).toMatchTextContent("Gmail read-only");
      await expect.element(sales).toMatchTextContent("Calendar read-only");
      await expect
        .element(sales)
        .toMatchTextContent(/Gmail sync\s*Not synced yet/);
      await expect
        .element(sales)
        .toMatchTextContent(/Calendar sync\s*Not synced yet/);
      await expect.element(button(screen, `Reconnect ${SALES}`)).toBeVisible();
      await expect.element(button(screen, `Disconnect ${SALES}`)).toBeVisible();
      await expect
        .element(accountRow(screen, EVENTS))
        .toMatchTextContent("Not connected");
      expect(googleSection(screen).getByRole("alert").all()).toHaveLength(0);
      await expect
        .element(
          googleSection(screen).getByRole("heading", {
            name: "Google connections",
          }),
        )
        .toHaveFocus();
      const params = new URL(window.location.href).searchParams;
      expect(params.has("code") || params.has("state")).toBe(false);
      expect(params.get("keep")).toBe("1");
      expect(document.body.textContent).not.toContain(CREDENTIAL);
      expect(document.body.textContent).not.toContain("googleapis.com");
    },
  );

  it.each([
    {
      name: "an expired consent request",
      params: { code: `simulated:${SALES}`, state: crypto.randomUUID() },
      refusal: { status: 400, code: "state_expired" },
      message:
        "This consent request has expired or was already used. Start again.",
    },
    {
      name: "consent declined at Google",
      params: { error: "access_denied", state: crypto.randomUUID() },
      refusal: undefined,
      message: "Google access was not granted. Nothing was connected.",
    },
  ])("explains $name and clears it", async ({ params, refusal, message }) => {
    returnFromConsent(params);
    refusals = { callback: refusal };

    const screen = await renderSettings(DESKTOP);

    await expect
      .element(googleSection(screen).getByRole("alert"))
      .toHaveTextContent(message);
    await expect
      .element(accountRow(screen, SALES))
      .toMatchTextContent("Not connected");
    expect(new URL(window.location.href).searchParams.has("state")).toBe(false);
    expect(logout).not.toHaveBeenCalled();
  });

  it.each(SIZES)(
    "disconnects an account and offers to reconnect it on $size",
    async (size) => {
      setStatus(SALES, "connected");
      const screen = await renderSettings(size);

      await button(screen, `Disconnect ${SALES}`).click();

      await expect
        .element(accountRow(screen, SALES).getByText("Disconnected"))
        .toBeVisible();
      await expect.element(button(screen, `Reconnect ${SALES}`)).toBeVisible();
      expect(button(screen, `Disconnect ${SALES}`).all()).toHaveLength(0);
      await expect
        .element(
          googleSection(screen).getByRole("heading", {
            name: "Google connections",
          }),
        )
        .toHaveFocus();
    },
  );

  it("warns when Google did not confirm that the access was removed", async () => {
    providerRevocation = "unconfirmed";
    setStatus(SALES, "connected");
    const screen = await renderSettings(DESKTOP);

    await button(screen, `Disconnect ${SALES}`).click();

    await expect
      .element(screen.getByText(/Google did not confirm it/))
      .toBeVisible();
  });

  it("explains why an account must be reconnected", async () => {
    setStatus(SALES, "reconnect_needed");
    const screen = await renderSettings(DESKTOP);

    const sales = accountRow(screen, SALES);
    await expect.element(sales).toMatchTextContent("Reconnect needed");
    await expect
      .element(sales)
      .toMatchTextContent("Google revoked the access.");
    await expect.element(button(screen, `Reconnect ${SALES}`)).toBeVisible();
    await expect.element(button(screen, `Disconnect ${SALES}`)).toBeVisible();
  });

  it.each([
    {
      action: "start",
      name: `Reconnect ${SALES}`,
      refusal: { status: 403, code: "approval_forbidden" },
      message: "Only approvers can change Google connections.",
    },
    {
      action: "disconnect",
      name: `Disconnect ${SALES}`,
      refusal: { status: 500, code: "storage_error" },
      message: "The account was not disconnected. Try again.",
    },
  ])(
    "reports a refused $action next to the account and stays signed in",
    async ({ action, name, refusal, message }) => {
      refusals = { [action]: refusal };
      setStatus(SALES, "connected");
      const screen = await renderSettings(DESKTOP);

      await button(screen, name).click();

      const sales = accountRow(screen, SALES);
      await expect.element(sales.getByRole("alert")).toHaveTextContent(message);
      await expect
        .element(sales.getByText("Connected", { exact: true }))
        .toBeVisible();
      expect(logout).not.toHaveBeenCalled();
    },
  );
});

it.each(SIZES)(
  "shows an ordinary member the connections without any control on $size",
  async (size) => {
    signInAs({});
    setStatus(SALES, "connected");
    const screen = await renderSettings(size);

    await expect
      .element(accountRow(screen, SALES))
      .toMatchTextContent("Gmail read-only");
    expect(googleSection(screen).getByRole("button").all()).toHaveLength(0);
  },
);

it("shows when each source last synced and what stopped it", async () => {
  setStatus(SALES, "connected");
  const cursor = { account_id: ACCOUNT_IDS[SALES], last_error_code: null };
  cursors = [
    {
      ...cursor,
      source: "gmail",
      status: "idle",
      last_synced_at: "2020-01-02T12:00:00.000Z",
    },
    {
      ...cursor,
      source: "calendar",
      status: "backoff",
      last_synced_at: null,
      last_error_code: "rate_limited",
    },
  ];
  const screen = await renderSettings(DESKTOP);

  const sales = accountRow(screen, SALES);
  await expect
    .element(sales)
    .toMatchTextContent(/Gmail sync\s*Synced\s*Last synced 1\/2\/2020/);
  await expect
    .element(sales)
    .toMatchTextContent(
      /Calendar sync\s*Waiting to retry, Google limited the requests/,
    );
});

it("shows progress until the connections are loaded", async () => {
  const openGate = holdRequest("list");
  const screen = await renderSettings(DESKTOP);
  const status = screen.getByRole("status", {
    name: "Loading Google connections",
  });
  await expect.element(status).toBeInTheDocument();

  openGate();

  await expect.element(accountRow(screen, SALES)).toBeVisible();
  await expect.element(status).not.toBeInTheDocument();
});

it("says when no account is designated", async () => {
  connections = [];
  const screen = await renderSettings(DESKTOP);

  await expect
    .element(googleSection(screen))
    .toMatchTextContent(
      "No Google accounts are designated for this workspace.",
    );
});

it.each([
  {
    refusal: { status: 403, code: "human_required" },
    message: "Only people can view Google connections.",
  },
  {
    refusal: { status: 500 },
    message: "Google connections could not be loaded.",
  },
])(
  "explains a $refusal.status on load, stays signed in and recovers on retry",
  async ({ refusal, message }) => {
    refusals = { list: refusal };
    const screen = await renderSettings(DESKTOP);
    const alert = googleSection(screen).getByRole("alert");
    await expect.element(alert).toMatchTextContent(message);
    expect(logout).not.toHaveBeenCalled();

    refusals = {};
    await alert.getByRole("button", { name: "Retry" }).click();

    await expect.element(accountRow(screen, SALES)).toBeVisible();
    await expect.element(alert).not.toBeInTheDocument();
  },
);

it("signs out when the session has expired", async () => {
  refusals = { list: { status: 401 } };
  await renderSettings(DESKTOP);

  await expect.poll(() => logout.mock.calls.length).toBeGreaterThan(0);
});

it("is never saved for offline use on mobile", async () => {
  const screen = await renderSettings(MOBILE);
  await expect.element(accountRow(screen, SALES)).toBeVisible();

  const readCache = () =>
    localStorage.getItem("REACT_QUERY_OFFLINE_CACHE") ?? "";
  await expect.poll(readCache).toContain("janedoe@atomic.dev");

  expect(readCache()).not.toContain(SALES);
  expect(readCache()).not.toContain("google-connections");
});

describe("when the approver role changed after sign-in", () => {
  it("shows no control to a former approver", async () => {
    signInAs({ crm_role: "approver" }, {});
    const screen = await renderSettings(DESKTOP);

    await expect.element(accountRow(screen, SALES)).toBeVisible();
    expect(googleSection(screen).getByRole("button").all()).toHaveLength(0);
  });

  it("shows the controls to a new approver", async () => {
    signInAs({}, { crm_role: "approver" });
    const screen = await renderSettings(DESKTOP);

    await expect.element(button(screen, `Connect ${SALES}`)).toBeVisible();
  });

  it.each([
    { action: "start", name: `Reconnect ${SALES}` },
    { action: "disconnect", name: `Disconnect ${SALES}` },
  ])(
    "removes the controls and explains why once a $action is refused",
    async ({ action, name }) => {
      setStatus(SALES, "connected");
      const screen = await renderSettings(DESKTOP);
      await expect.element(button(screen, name)).toBeVisible();
      signInAs({ crm_role: "approver" }, {});
      refusals = { [action]: { status: 403, code: "approval_forbidden" } };

      await button(screen, name).click();

      await expect
        .element(accountRow(screen, SALES).getByRole("alert"))
        .toHaveTextContent("Only approvers can change Google connections.");
      await expect
        .poll(() => googleSection(screen).getByRole("button").all())
        .toHaveLength(0);
      await expect
        .element(
          googleSection(screen).getByRole("heading", {
            name: "Google connections",
          }),
        )
        .toHaveFocus();
    },
  );

  it("shows no control when the role cannot be read, and recovers on retry", async () => {
    signInAs({ crm_role: "approver" }).mockResolvedValue({
      data: { user: null },
      error: new AuthRetryableFetchError("Failed to fetch", 0),
    });
    const screen = await renderSettings(DESKTOP);
    const alert = googleSection(screen).getByRole("alert");
    await expect
      .element(alert)
      .toMatchTextContent("Google connections could not be loaded.");
    expect(button(screen, `Connect ${SALES}`).all()).toHaveLength(0);

    signInAs({ crm_role: "approver" });
    await alert.getByRole("button", { name: "Retry" }).click();

    await expect.element(button(screen, `Connect ${SALES}`)).toBeVisible();
  });
});

describe("when a read fails after the connections were shown", () => {
  it("does not show a disconnected account as connected", async () => {
    setStatus(SALES, "connected");
    const screen = await renderSettings(DESKTOP);
    await expect.element(button(screen, `Disconnect ${SALES}`)).toBeVisible();
    refusals = { list: { status: 500 } };

    await button(screen, `Disconnect ${SALES}`).click();

    const alert = googleSection(screen).getByRole("alert");
    await expect
      .element(alert)
      .toMatchTextContent("Google connections could not be loaded.");
    expect(googleSection(screen).getByRole("listitem").all()).toHaveLength(0);

    refusals = {};
    await alert.getByRole("button", { name: "Retry" }).click();

    await expect
      .element(accountRow(screen, SALES).getByText("Disconnected"))
      .toBeVisible();
  });

  it("does not bring back an earlier state on a later visit", async () => {
    setStatus(SALES, "connected");
    returnFromConsent({}, "#/settings");
    const screen = await renderSettings(DESKTOP, "hash");
    await expect.element(button(screen, `Disconnect ${SALES}`)).toBeVisible();
    await openContacts(screen);
    setStatus(SALES, "disconnected");
    const releaseList = holdRequest("list");

    window.history.back();

    await expect
      .element(
        screen.getByRole("status", { name: "Loading Google connections" }),
      )
      .toBeInTheDocument();
    expect(googleSection(screen).getByRole("listitem").all()).toHaveLength(0);

    releaseList();
    await expect
      .element(accountRow(screen, SALES).getByText("Disconnected"))
      .toBeVisible();
  });
});

describe("when the user leaves settings while a request is pending", () => {
  const readParams = () => new URL(window.location.href).searchParams;

  it("completes the consent return once and clears it on the way back", async () => {
    const releaseCallback = holdRequest("callback");
    returnFromConsent(
      { code: `simulated:${SALES}`, state: crypto.randomUUID() },
      "#/settings",
    );
    const screen = await renderSettings(DESKTOP, "hash");
    await expect.poll(() => requests).toContain("callback");
    await openContacts(screen);
    releaseCallback();
    await expect.poll(() => readParams().has("state")).toBe(false);

    window.history.back();

    await expect
      .element(
        accountRow(screen, SALES).getByText("Connected", { exact: true }),
      )
      .toBeVisible();
    expect(window.location.hash).toBe("#/settings");
    expect(readParams().has("code") || readParams().has("state")).toBe(false);
    expect(googleSection(screen).getByRole("alert").all()).toHaveLength(0);
    expect(requests.filter((action) => action === "callback")).toHaveLength(1);
  });

  it("ignores a completed return that a later page still carries", async () => {
    const releaseCallback = holdRequest("callback");
    returnFromConsent(
      { code: `simulated:${SALES}`, state: crypto.randomUUID() },
      "#/settings",
    );
    const screen = await renderSettings(DESKTOP, "hash");
    await expect.poll(() => requests).toContain("callback");
    await openContacts(screen);
    window.history.back();
    await expect.element(googleSection(screen)).toBeVisible();
    releaseCallback();
    await expect.element(button(screen, `Disconnect ${SALES}`)).toBeVisible();
    window.history.forward();
    await expect.element(googleSection(screen)).not.toBeInTheDocument();
    expect(readParams().has("state")).toBe(true);

    window.location.hash = "#/settings";

    await expect.element(button(screen, `Disconnect ${SALES}`)).toBeVisible();
    expect(readParams().has("state")).toBe(false);
    expect(googleSection(screen).getByRole("alert").all()).toHaveLength(0);
    expect(requests.filter((action) => action === "callback")).toHaveLength(1);
  });

  it("explains a consent return that was refused meanwhile", async () => {
    const releaseCallback = holdRequest("callback");
    refusals = { callback: { status: 403, code: "account_mismatch" } };
    returnFromConsent(
      { code: `simulated:${SALES}`, state: crypto.randomUUID() },
      "#/settings",
    );
    const screen = await renderSettings(DESKTOP, "hash");
    await expect.poll(() => requests).toContain("callback");
    await openContacts(screen);
    releaseCallback();
    await expect.poll(() => readParams().has("state")).toBe(false);

    window.history.back();

    await expect
      .element(googleSection(screen).getByRole("alert"))
      .toMatchTextContent(
        "Consent came from a different or unverified Google account.",
      );
    expect(readParams().has("state")).toBe(false);
    expect(requests.filter((action) => action === "callback")).toHaveLength(1);
  });

  it("stays on the page the user opened when the consent page is ready", async () => {
    const releaseStart = holdRequest("start");
    returnFromConsent({}, "#/settings");
    const screen = await renderSettings(DESKTOP, "hash");
    await button(screen, `Connect ${SALES}`).click();
    await expect.poll(() => requests).toContain("start");
    await openContacts(screen);

    releaseStart();

    await settleRequests();
    expect(window.location.hash).toBe("#/contacts");
  });

  it("does not leave while the next page is still opening", async () => {
    const releaseStart = holdRequest("start");
    returnFromConsent({}, "#/settings");
    const screen = await renderSettings(DESKTOP, "hash");
    await button(screen, `Connect ${SALES}`).click();
    await expect.poll(() => requests).toContain("start");
    // The address changes first. Settings stays mounted until the page loads.
    window.history.pushState(null, "", "#/deals");

    releaseStart();

    await expect.element(button(screen, `Connect ${SALES}`)).toBeEnabled();
    expect(window.location.hash).toBe("#/deals");
  });
});

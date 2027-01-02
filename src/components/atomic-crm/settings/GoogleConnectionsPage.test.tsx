import { StrictMode } from "react";
import type { AuthProvider } from "ra-core";
import { page } from "vitest/browser";
import { render, type RenderResult } from "vitest-browser-react";

import { FAKE_SUPABASE_URL } from "@/test/fakeSupabaseServer";
import { leaveForGoogle } from "@/test/leaveForGoogle";
import { StoryWrapper } from "@/test/StoryWrapper";
import { Layout } from "../layout/Layout";
import { canAccess } from "../providers/commons/canAccess";
import { getSupabaseClient } from "../providers/supabase/supabase";
import { config } from "../root/config";

vi.hoisted(() => {
  window._atomicCrmConfig = {
    supabaseUrl: "http://localhost:54321",
    supabasePublishableKey: "test-key",
  };
});

const DESKTOP = { size: "desktop", width: 1280, height: 800 };
const MOBILE = { size: "mobile", width: 390, height: 844 };
const SIZES = [DESKTOP, MOBILE];

const PAGE_HASH = "#/settings/google";
const OWN = "olive@example.invalid";
const FORMER = "olive.former@example.invalid";
const SHARED = "sales@example.invalid";
const SCOPES = {
  gmail: [
    "https://www.googleapis.com/auth/gmail.readonly",
    "https://www.googleapis.com/auth/gmail.send",
  ],
  calendar: [
    "https://www.googleapis.com/auth/calendar.readonly",
    "https://www.googleapis.com/auth/calendar.events",
  ],
};
const DENIED = "Google access was not granted. Nothing was connected.";
const TURNED_OFF = "Google connections are turned off on this server.";

const buildConnection = (overrides = {}) => ({
  accountId: "a".repeat(64),
  accountEmail: OWN,
  status: "connected",
  scopes: SCOPES.gmail,
  connectedAt: "2026-12-01T09:00:00.000Z",
  disconnectedAt: null,
  reconnectReason: null as string | null,
  isDesignated: false,
  isOwn: true,
  ownerName: "Olive Member",
  ...overrides,
});

type Action = "list" | "start" | "callback" | "disconnect";

let connections: ReturnType<typeof buildConnection>[];
let refusals: Partial<Record<Action, { status: number; code?: string }>>;
let starts: Record<string, unknown>[];
let disconnects: string[];
let listGate: Promise<void>;
let sendingReads: number;

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const fakeGoogleConnect = async (init?: RequestInit) => {
  const body = init?.body ? JSON.parse(String(init.body)) : { action: "list" };
  const refusal = refusals[body.action as Action];
  if (refusal) return reply(refusal.status, { ...refusal, message: "raw" });
  switch (body.action) {
    case "list":
      await listGate;
      return reply(200, { data: { connections } });
    case "start":
      starts.push(body);
      return reply(200, {
        data: {
          authorizationUrl: `${FAKE_SUPABASE_URL}/consent?state=${crypto.randomUUID()}`,
        },
      });
    case "callback":
      await vi.waitFor(() => expect(sendingReads).toBeGreaterThan(0));
      connections = [buildConnection()];
      return reply(200, { data: { connection: connections[0] } });
    default:
      disconnects.push(body.accountEmail);
      connections = connections.map((connection) =>
        connection.accountEmail === body.accountEmail
          ? { ...connection, status: "disconnected", scopes: [] }
          : connection,
      );
      return reply(200, { data: { providerRevocation: "confirmed" } });
  }
};

const passThrough = window.fetch.bind(window);

const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const { pathname } = new URL(
    input instanceof Request ? input.url : input,
    window.location.href,
  );
  if (pathname === "/functions/v1/google-connect") {
    return fakeGoogleConnect(init);
  }
  if (pathname === "/rest/v1/rpc/get_campaign_sending") {
    sendingReads += 1;
    return reply(200, {
      postal_address: null,
      sending_start_hour: 8,
      sending_end_hour: 17,
      weekdays_only: true,
      can_edit: false,
      default_inbox: connections.length
        ? {
            account_id: "a".repeat(64),
            account_email: OWN,
            daily_limit: 40,
            sent_today: 0,
          }
        : null,
    });
  }
  return pathname === "/rest/v1/crm_google_sync_cursors"
    ? reply(200, [])
    : passThrough(input, init);
};

const signInAsMember = () => {
  const { auth } = getSupabaseClient();
  const user = { email: OWN, app_metadata: {} };
  vi.spyOn(auth, "getSession").mockResolvedValue({
    data: { session: { access_token: "test-token", user } },
    error: null,
  } as unknown as Awaited<ReturnType<typeof auth.getSession>>);
  vi.spyOn(auth, "getUser").mockResolvedValue({
    data: { user },
    error: null,
  } as unknown as Awaited<ReturnType<typeof auth.getUser>>);
};

const logout = vi.fn(async () => undefined);
const initialUrl = window.location.href;

const openAddress = (hash: string, params: Record<string, string> = {}) => {
  const url = new URL(initialUrl);
  url.hash = hash;
  Object.entries(params).forEach(([name, value]) =>
    url.searchParams.set(name, value),
  );
  window.history.replaceState(window.history.state, "", url);
};

const renderPage = async ({ width, height } = DESKTOP) => {
  await page.viewport(width, height);
  return render(
    <StrictMode>
      <StoryWrapper
        routing="hash"
        layout={width === DESKTOP.width ? Layout : undefined}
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

const connectGmailAndReturn = async (
  size: typeof DESKTOP,
  decision: Record<string, string>,
) => {
  const screen = await renderPage(size);
  const consentUrl = await leaveForGoogle(screen, "Connect Gmail");
  await screen.unmount();
  openAddress("", {
    ...decision,
    state: consentUrl.searchParams.get("state")!,
  });
  sendingReads = 0;
  return renderPage(size);
};

const card = (screen: RenderResult, name: string) =>
  screen.getByRole("region", { name, exact: true });

const expectStatuses = async (
  screen: RenderResult,
  [gmail, calendar, drive]: string[],
) => {
  for (const [name, status] of [
    ["Gmail", gmail],
    ["Google Calendar", calendar],
    ["Google Drive", drive],
  ]) {
    await expect
      .element(card(screen, name).getByText(status, { exact: true }))
      .toBeVisible();
  }
};

const confirmDisconnect = async (
  screen: RenderResult,
  button: string,
  account: string,
) => {
  await screen.getByRole("button", { name: button }).click();
  await screen
    .getByRole("dialog", { name: `Disconnect ${account}?` })
    .getByRole("button", { name: "Disconnect" })
    .click();
};

const expectNoSidewaysScroll = () =>
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(
    window.innerWidth,
  );

beforeEach(() => {
  connections = [];
  refusals = {};
  starts = [];
  disconnects = [];
  sendingReads = 0;
  listGate = Promise.resolve();
  logout.mockClear();
  signInAsMember();
  openAddress(PAGE_HASH);
  vi.stubGlobal("fetch", fakeFetch);
  vi.spyOn(console, "error").mockImplementation(() => {});
  return () => {
    window.history.replaceState(window.history.state, "", initialUrl);
    sessionStorage.clear();
    config.isDemo = undefined;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  };
});

it.each(SIZES)(
  "lands an ordinary member back with Gmail connected and a clean address on $size",
  async (size) => {
    const screen = await connectGmailAndReturn(size, { code: "simulated" });

    await expectStatuses(screen, [
      "Connected",
      "Not connected",
      "Not connected",
    ]);
    await expect.element(card(screen, "Gmail")).toMatchTextContent(OWN);
    await expect
      .element(card(screen, "Campaign sending"))
      .toMatchTextContent(OWN);
    await expect
      .element(screen.getByRole("heading", { name: "Google connections" }))
      .toHaveFocus();
    const { searchParams, hash } = new URL(window.location.href);
    expect(hash).toBe(PAGE_HASH);
    expect(searchParams.has("code") || searchParams.has("state")).toBe(false);
    expectNoSidewaysScroll();
  },
);

it.each(SIZES)(
  "says nothing was connected after a cancel, and Connect works again on $size",
  async (size) => {
    const screen = await connectGmailAndReturn(size, {
      error: "access_denied",
    });

    await expect.element(screen.getByRole("alert")).toHaveTextContent(DENIED);
    await expectStatuses(screen, Array(3).fill("Not connected"));
    const { searchParams, hash } = new URL(window.location.href);
    expect(hash).toBe(PAGE_HASH);
    expect(searchParams.has("error") || searchParams.has("state")).toBe(false);
    expect(logout).not.toHaveBeenCalled();

    const { pathname } = await leaveForGoogle(screen, "Connect Gmail");
    expect(pathname).toBe("/consent");
  },
);

it.each([
  { name: "Gmail", capabilities: ["read_mail", "send_mail"] },
  {
    name: "Google Calendar",
    capabilities: ["read_calendar", "write_calendar"],
  },
  { name: "Google Drive", capabilities: ["files"] },
])(
  "asks for only $name access, with the app root as the return address",
  async ({ name, capabilities }) => {
    const screen = await renderPage();

    await leaveForGoogle(screen, `Connect ${name}`);

    expect(starts).toEqual([
      {
        action: "start",
        accountEmail: OWN,
        redirectUri: `${window.location.origin}/`,
        capabilities,
      },
    ]);
  },
);

it("shows Calendar as connected without Gmail", async () => {
  connections = [buildConnection({ scopes: SCOPES.calendar })];

  const screen = await renderPage();

  await expectStatuses(screen, ["Not connected", "Connected", "Not connected"]);
});

it.each([
  {
    access: "Gmail and Calendar read",
    scopes: [SCOPES.gmail[0], SCOPES.calendar[0]],
    statuses: ["Partly connected", "Partly connected", "Not connected"],
    limit: "Can read email, but not send it.",
  },
  {
    access: "Gmail read",
    scopes: [SCOPES.gmail[0]],
    statuses: ["Partly connected", "Not connected", "Not connected"],
    limit: "Can read email, but not send it.",
  },
  {
    access: "Gmail send",
    scopes: [SCOPES.gmail[1]],
    statuses: ["Partly connected", "Not connected", "Not connected"],
    limit: "Can send email, but not read it.",
  },
])(
  "shows $access access alone and disconnects it without asking Google for more",
  async ({ scopes, statuses, limit }) => {
    connections = [buildConnection({ scopes })];
    const screen = await renderPage(MOBILE);
    await expectStatuses(screen, statuses);
    await expect.element(card(screen, "Gmail")).toMatchTextContent(OWN);
    await expect.element(card(screen, "Gmail")).toMatchTextContent(limit);
    expectNoSidewaysScroll();

    await confirmDisconnect(screen, "Disconnect Gmail", OWN);

    await expectStatuses(screen, Array(3).fill("Not connected"));
    await expect
      .element(screen.getByRole("heading", { name: "Google connections" }))
      .toHaveFocus();
    expect(disconnects).toEqual([OWN]);
    expect(starts).toEqual([]);
  },
);

it("asks for the whole service when access is only partial", async () => {
  connections = [buildConnection({ scopes: [SCOPES.gmail[0]] })];
  const screen = await renderPage();

  await leaveForGoogle(screen, "Connect Gmail");

  expect(starts).toMatchObject([
    { accountEmail: OWN, capabilities: ["read_mail", "send_mail"] },
  ]);
});

it.each([
  { state: "disconnected", overrides: { status: "disconnected", scopes: [] } },
  { state: "still connected", overrides: {} },
  {
    state: "waiting for a reconnect",
    overrides: {
      status: "reconnect_needed",
      scopes: [],
      reconnectReason: "provider_revoked",
    },
  },
])(
  "connects the current address when a former one is $state",
  async ({ overrides }) => {
    connections = [buildConnection({ accountEmail: FORMER, ...overrides })];
    const screen = await renderPage();
    await expectStatuses(screen, Array(3).fill("Not connected"));

    await leaveForGoogle(screen, "Connect Gmail");

    expect(starts).toMatchObject([{ accountEmail: OWN }]);
  },
);

it("lets the owner disconnect a former address and keep the current one", async () => {
  connections = [
    buildConnection({ accountEmail: FORMER, scopes: SCOPES.calendar }),
    buildConnection(),
  ];
  const screen = await renderPage(MOBILE);
  await expectStatuses(screen, ["Connected", "Not connected", "Not connected"]);
  await expect
    .element(card(screen, FORMER))
    .toMatchTextContent(/Connected.*Google Calendar/);
  expectNoSidewaysScroll();

  await confirmDisconnect(screen, `Disconnect ${FORMER}`, FORMER);

  await expect.element(card(screen, FORMER)).not.toBeInTheDocument();
  await expectStatuses(screen, ["Connected", "Not connected", "Not connected"]);
  await expect
    .element(screen.getByRole("heading", { name: "Google connections" }))
    .toHaveFocus();
  expect(disconnects).toEqual([FORMER]);
});

it("explains a refused disconnect of a former address on its card", async () => {
  connections = [buildConnection({ accountEmail: FORMER })];
  refusals = { disconnect: { status: 500 } };
  const screen = await renderPage();

  await confirmDisconnect(screen, `Disconnect ${FORMER}`, FORMER);

  await expect
    .element(card(screen, FORMER).getByRole("alert"))
    .toHaveTextContent("The account was not disconnected. Try again.");
});

it("does not present a shared account that an approver connected as their own", async () => {
  connections = [buildConnection({ accountEmail: SHARED, isDesignated: true })];
  const screen = await renderPage();
  await expectStatuses(screen, Array(3).fill("Not connected"));

  await leaveForGoogle(screen, "Connect Gmail");

  expect(starts).toMatchObject([{ accountEmail: OWN }]);
});

it("offers to reconnect and explains why", async () => {
  connections = [
    buildConnection({
      status: "reconnect_needed",
      scopes: [],
      reconnectReason: "provider_revoked",
    }),
  ];
  const screen = await renderPage();

  await expect
    .element(card(screen, "Gmail"))
    .toMatchTextContent(/Reconnect needed.*Google revoked the access\./);
  await leaveForGoogle(screen, "Reconnect Gmail");

  expect(starts).toMatchObject([{ capabilities: ["read_mail", "send_mail"] }]);
});

it("disconnects the whole account only after a confirmation", async () => {
  connections = [
    buildConnection({ scopes: [...SCOPES.gmail, ...SCOPES.calendar] }),
  ];
  const screen = await renderPage();
  const press = screen.getByRole("button", { name: "Disconnect Gmail" });

  await press.click();
  const dialog = screen.getByRole("dialog", { name: `Disconnect ${OWN}?` });
  await expect
    .element(dialog)
    .toMatchTextContent("Gmail, Google Calendar and Google Drive all stop");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  await expectStatuses(screen, ["Connected", "Connected", "Not connected"]);

  await press.click();
  await dialog.getByRole("button", { name: "Disconnect" }).click();

  await expectStatuses(screen, Array(3).fill("Not connected"));
});

it("explains a refused start on its card and keeps the person signed in", async () => {
  refusals = { start: { status: 403, code: "account_not_designated" } };
  const screen = await renderPage();

  await screen.getByRole("button", { name: "Connect Google Drive" }).click();

  await expect
    .element(card(screen, "Google Drive").getByRole("alert"))
    .toHaveTextContent(
      "This Google account is not designated for this workspace.",
    );
  expect(logout).not.toHaveBeenCalled();
});

it("shows progress until the connections are loaded", async () => {
  let release = () => {};
  listGate = new Promise((resolve) => {
    release = resolve;
  });
  const screen = await renderPage();
  const progress = screen.getByRole("status", {
    name: "Loading Google connections",
  });
  await expect.element(progress).toBeInTheDocument();

  release();

  await expect.element(card(screen, "Gmail")).toBeVisible();
  await expect.element(progress).not.toBeInTheDocument();
});

it("explains a failed load and recovers on Retry", async () => {
  refusals = { list: { status: 500 } };
  const screen = await renderPage();
  const alert = screen.getByRole("alert");
  await expect
    .element(alert)
    .toMatchTextContent("Google connections could not be loaded.");

  refusals = {};
  await alert.getByRole("button", { name: "Retry" }).click();

  await expect.element(card(screen, "Gmail")).toBeVisible();
  await expect.element(alert).not.toBeInTheDocument();
});

it.each([
  {
    reason: "the server has no Google setup",
    turnOff: () => {
      refusals = { list: { status: 503, code: "config_invalid" } };
    },
  },
  {
    reason: "the app runs on sample data",
    turnOff: () => {
      config.isDemo = true;
    },
  },
])("says connections are turned off when $reason", async ({ turnOff }) => {
  turnOff();

  const screen = await renderPage();

  await expect.element(screen.getByText(TURNED_OFF)).toBeVisible();
  expect(screen.getByRole("button", { name: /^Connect/ }).all()).toEqual([]);
});

import { execFileSync } from "node:child_process";
import type { Locator, Page } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { adminSupabase, expect, test as base } from "./fixtures";

const SUPABASE_URL = process.env.VITE_SUPABASE_URL ?? "http://127.0.0.1:54341";
const LOOPBACK_HOSTS = ["127.0.0.1", "localhost"];
const { hostname: apiHost, port: apiPort } = new URL(SUPABASE_URL);
// The fixtures reset the database before each test, so refuse at load time.
if (!LOOPBACK_HOSTS.includes(apiHost)) {
  throw new Error("workspace-access only runs against a loopback Supabase");
}

// Same slots as scripts/factory-setup.sh
const laneSlot = (Number(apiPort) - 54341) / 20;
const DB_CONTAINER = `supabase_db_atomic-crm-e2e${laneSlot === 0 ? "" : `-lane-${laneSlot}`}`;
const MAIL_URL = `http://127.0.0.1:${Number(apiPort) + 3}/api/v1/messages`;

const PASSWORD = "synthetic-password";
const SALES_ACCOUNT = "sales@example.invalid";
const EVENTS_ACCOUNT = "events@example.invalid";
const CONSENT_RETURN_URL = "http://127.0.0.1:5175/";
const READ_SCOPES = [
  "https://www.googleapis.com/auth/calendar.readonly",
  "https://www.googleapis.com/auth/gmail.readonly",
];
const GMAIL_SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.send",
];
const TASK_TYPES = [
  { value: "none", label: "None" },
  { value: "call", label: "Call" },
  { value: "site-visit", label: "Site visit" },
];
const AGENT_METADATA = {
  crm_role: "agent",
  actor_type: "agent",
  crm_agent_id: "synthetic-agent",
  crm_scopes: ["crm:read", "crm:edit"],
};
const SECRET_TEXT = /SYNTH-TEST|simulated:|googleapis\.com\/auth/i;

interface Member {
  id: number;
  email: string;
  user_id: string;
}

interface Workspace {
  marker: string;
  admin: Member;
  approver: Member;
  ordinary: Member;
  agent: Member;
}

interface Connection {
  accountEmail: string;
  status: string;
  scopes: string[];
}

// resetDb does not clear Vault, so connections would leak into the next test.
const resetGoogleState = () =>
  execFileSync("docker", [
    "exec",
    DB_CONTAINER,
    "psql",
    "-U",
    "postgres",
    "-v",
    "ON_ERROR_STOP=1",
    "-c",
    "delete from vault.secrets where name like 'crm\\_google\\_%'; delete from public.crm_google_sync_cursors;",
  ]);

const test = base.extend<{ workspace: Workspace; localOnly: void }>({
  workspace: async ({ createSales }, cb) => {
    resetGoogleState();
    const marker = crypto.randomUUID().slice(0, 8);
    const createMember = (
      role: string,
      first_name: string,
      options: {
        administrator?: boolean;
        app_metadata?: { crm_role: string };
      } = {},
    ): Promise<Member> =>
      createSales({
        first_name,
        last_name: `Member-${marker}`,
        email: `${role}-${marker}@example.invalid`,
        password: PASSWORD,
        ...options,
      });
    const workspace = {
      marker,
      admin: await createMember("admin", "Ada", { administrator: true }),
      approver: await createMember("approver", "Avery", {
        app_metadata: { crm_role: "approver" },
      }),
      ordinary: await createMember("ordinary", "Olive"),
      agent: await createMember("agent", "Agent", {
        app_metadata: AGENT_METADATA,
      }),
    };
    const { error } = await adminSupabase
      .from("configuration")
      .upsert({ id: 1, config: { taskTypes: TASK_TYPES } });
    if (error) throw error;
    await cb(workspace);
  },
  localOnly: [
    async ({ page }, cb) => {
      const refused: string[] = [];
      page.on("request", (request) => {
        const { protocol, hostname, pathname } = new URL(request.url());
        if (!protocol.startsWith("http")) return;
        if (
          !LOOPBACK_HOSTS.includes(hostname) ||
          pathname.startsWith("/functions/v1/google-delivery")
        ) {
          refused.push(`${hostname}${pathname}`);
        }
      });
      await cb();
      expect(refused).toEqual([]);
    },
    { auto: true },
  ],
});

// The lane preview binds 127.0.0.1 only.
test.use({
  baseURL: process.env.PLAYWRIGHT_BASE_URL || "http://127.0.0.1:5175",
});

const signInClient = async ({ email }: Member): Promise<SupabaseClient> => {
  const client = createClient(
    SUPABASE_URL,
    process.env.VITE_SB_PUBLISHABLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );
  const { error } = await client.auth.signInWithPassword({
    email,
    password: PASSWORD,
  });
  if (error) throw error;
  return client;
};

const readAccounts = async (marker: string) => {
  const { data, error } = await adminSupabase
    .from("sales")
    .select("user_id, email, first_name, last_name, administrator, disabled")
    .like("email", `%${marker}%`)
    .order("id");
  if (error) throw error;
  return Promise.all(
    data.map(async ({ user_id, ...sale }) => {
      const reply = await adminSupabase.auth.admin.getUserById(user_id);
      if (reply.error) throw reply.error;
      const { banned_until, last_sign_in_at } = reply.data.user;
      return {
        ...sale,
        bannedUntil: banned_until ?? null,
        hasSignedIn: Boolean(last_sign_in_at),
      };
    }),
  );
};

const readConfiguration = async () => {
  const { data, error } = await adminSupabase
    .from("configuration")
    .select("config")
    .eq("id", 1)
    .single();
  if (error) throw error;
  return data.config;
};

const readMail = async (): Promise<{ total: number; messages: unknown[] }> => {
  const reply = await fetch(MAIL_URL);
  if (!reply.ok) throw new Error(`Mail catcher replied ${reply.status}`);
  return reply.json();
};

const readConnections = async (client: SupabaseClient) => {
  const { data, error } = await client.functions.invoke("google-connect", {
    method: "GET",
  });
  if (error) throw error;
  expect(JSON.stringify(data).replaceAll("credential_missing", "")).not.toMatch(
    /credential|token|SYNTH-TEST/i,
  );
  return Object.fromEntries(
    (data.data.connections as Connection[]).map(
      ({ accountEmail, status, scopes }) => [
        accountEmail,
        { status, scopes: [...scopes].sort() },
      ],
    ),
  );
};

const connectGoogle = async (approver: SupabaseClient) => {
  const invoke = async (body: Record<string, string>) => {
    const { data, error } = await approver.functions.invoke("google-connect", {
      body,
    });
    if (error) throw error;
    return data.data;
  };
  const { authorizationUrl } = await invoke({
    action: "start",
    accountEmail: SALES_ACCOUNT,
    redirectUri: CONSENT_RETURN_URL,
  });
  const consent = await fetch(authorizationUrl, { redirect: "manual" });
  const { searchParams } = new URL(consent.headers.get("location")!);
  await invoke({
    action: "callback",
    code: searchParams.get("code")!,
    state: searchParams.get("state")!,
  });
};

const readRefusal = async (
  client: SupabaseClient,
  name: "users" | "google-connect",
  method: "GET" | "POST" | "PATCH",
  body?: Record<string, unknown>,
) => {
  const { error } = await client.functions.invoke(name, { method, body });
  const reply: Response = error?.context;
  const { code, message } = await reply.json();
  return `${reply.status} ${code ?? message}`;
};

const openSettings = async (page: Page, { email }: Member) => {
  await page.goto("/#/settings");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(section(page, "Access")).toBeVisible();
};

const section = (page: Page, name: "Access" | "Google connections") =>
  page.getByRole("region", { name, exact: true });

const row = (page: Page, text: string) =>
  page.getByRole("listitem").filter({ hasText: text });

const badge = (item: Locator, label: string) =>
  item.getByText(label, { exact: true });

const focusWithKeyboard = async (page: Page, target: Locator) => {
  await expect(target).toBeVisible();
  await expect(async () => {
    await page.keyboard.press("Tab");
    await expect(target).toBeFocused({ timeout: 100 });
  }).toPass({ intervals: [0] });
};

test.beforeEach(async ({ page, isMobile }) => {
  await page.setViewportSize(
    isMobile ? { width: 390, height: 844 } : { width: 1280, height: 800 },
  );
});

test("an admin invites and revokes a member without sending mail", async ({
  page,
  workspace: { marker, admin, approver, ordinary, agent },
}) => {
  test.slow();
  const invitee = `invitee-${marker}@example.invalid`;
  const outsider = `outsider-${marker}@example.com`;
  const mailBefore = await readMail();
  await openSettings(page, admin);

  const access = section(page, "Access");
  const ada = row(page, admin.email);
  await expect(badge(ada, "Admin")).toBeVisible();
  await expect(badge(ada, "Active")).toBeVisible();
  await expect(ada.getByRole("button")).toHaveCount(0);
  await expect(badge(row(page, approver.email), "Approver")).toBeVisible();
  await expect(badge(row(page, approver.email), "Invited")).toBeVisible();
  await expect(badge(row(page, ordinary.email), "Invited")).toBeVisible();
  await expect(access.getByText(agent.email)).toHaveCount(0);
  const seeded = await readAccounts(marker);

  const firstName = access.getByLabel("First name");
  const email = access.getByLabel("Email");
  await focusWithKeyboard(page, firstName);
  await page.keyboard.type("Nora");
  await page.keyboard.press("Tab");
  await page.keyboard.type("Newcomer");
  await page.keyboard.press("Tab");
  await page.keyboard.type(invitee);
  await focusWithKeyboard(
    page,
    access.getByRole("button", { name: "Invite", exact: true }),
  );
  await page.keyboard.press("Enter");

  const nora = row(page, invitee);
  await expect(badge(nora, "Invited")).toBeVisible();
  await expect(firstName).toHaveValue("");
  await expect(email).toHaveValue("");
  await page.reload();
  await expect(badge(nora, "Invited")).toBeVisible();
  const invited = {
    email: invitee,
    first_name: "Nora",
    last_name: "Newcomer",
    administrator: false,
    disabled: false,
    bannedUntil: null,
    hasSignedIn: false,
  };
  expect(await readAccounts(marker)).toEqual([...seeded, invited]);

  await firstName.fill("Nora");
  await access.getByLabel("Last name").fill("Newcomer");
  await email.fill(invitee);
  await email.press("Enter");
  await expect(access.getByRole("alert")).toHaveText(
    `${invitee} is already used by another user`,
  );
  await email.fill(outsider);
  await email.press("Enter");
  await expect(access.getByRole("alert")).toHaveText(
    "Only example.invalid addresses can be invited while invitation delivery is off.",
  );
  expect(await readAccounts(marker)).toEqual([...seeded, invited]);

  await nora
    .getByRole("button", { name: "Revoke Nora Newcomer" })
    .press("Enter");
  await expect(badge(nora, "Revoked")).toBeVisible();
  await page.reload();
  await expect(badge(nora, "Revoked")).toBeVisible();
  await expect(nora.getByRole("button")).toHaveCount(0);
  const accounts = await readAccounts(marker);
  expect(accounts).toEqual([
    ...seeded,
    { ...invited, disabled: true, bannedUntil: expect.any(String) },
  ]);
  expect(Date.parse(accounts.at(-1)!.bannedUntil!)).toBeGreaterThan(Date.now());

  const mailAfter = await readMail();
  expect(mailAfter.total).toBe(mailBefore.total);
  expect(JSON.stringify(mailAfter.messages)).not.toContain(marker);
});

test("saving a company sector keeps the custom task types", async ({
  page,
  isMobile,
  workspace: { marker, admin },
}) => {
  test.skip(isMobile, "The mobile settings have no configuration form");
  const sector = `Synthetic sector ${marker}`;
  await openSettings(page, admin);
  const sectorInput = page.locator("#companies").getByRole("textbox").first();
  const taskInputs = page.locator("#tasks").getByRole("textbox");
  await expect(taskInputs).toHaveCount(TASK_TYPES.length);
  await expect(taskInputs.last()).toHaveValue("Site visit");

  await sectorInput.fill(sector);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    page.getByText("Configuration saved successfully"),
  ).toBeVisible();
  await page.reload();

  await expect(sectorInput).toHaveValue(sector);
  await expect(taskInputs.last()).toHaveValue("Site visit");
  const { companySectors, taskTypes } = await readConfiguration();
  expect(companySectors[0].label).toBe(sector);
  expect(taskTypes).toEqual(TASK_TYPES);
});

test("an approver connects and disconnects a simulated Google account", async ({
  page,
  workspace: { approver, ordinary },
}) => {
  test.slow();
  const reader = await signInClient(ordinary);
  const untouched = { status: "not_connected", scopes: [] };
  await openSettings(page, approver);

  const google = section(page, "Google connections");
  const sales = row(page, SALES_ACCOUNT);
  const events = row(page, EVENTS_ACCOUNT);
  for (const account of [sales, events]) {
    await expect(badge(account, "Not connected")).toBeVisible();
    await expect(badge(account, "Not synced yet")).toHaveCount(2);
  }

  const openConsentPage = async () => {
    await focusWithKeyboard(
      page,
      sales.getByRole("button", { name: `Connect ${SALES_ACCOUNT}` }),
    );
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("heading", { name: "Simulated Google consent" }),
    ).toBeVisible();
    await expect(page.getByText(SALES_ACCOUNT)).toBeVisible();
    await expect(page.getByRole("link")).toHaveText(["Allow", "Cancel"]);
  };
  await openConsentPage();
  await focusWithKeyboard(page, page.getByRole("link", { name: "Cancel" }));
  await page.keyboard.press("Enter");

  await expect(google.getByRole("alert")).toHaveText(
    "Google access was not granted. Nothing was connected.",
  );
  await expect(page).toHaveURL(/^[^?]+\/#\/settings$/);
  await expect(badge(sales, "Not connected")).toBeVisible();
  await expect(badge(row(page, approver.email), "Approver")).toBeVisible();
  expect(await readConnections(reader)).toEqual({
    [SALES_ACCOUNT]: untouched,
    [EVENTS_ACCOUNT]: untouched,
  });

  await openConsentPage();
  await focusWithKeyboard(page, page.getByRole("link", { name: "Allow" }));
  await page.keyboard.press("Enter");

  const reconnect = sales.getByRole("button", {
    name: `Reconnect ${SALES_ACCOUNT}`,
  });
  const disconnect = sales.getByRole("button", {
    name: `Disconnect ${SALES_ACCOUNT}`,
  });
  const expectConnected = async () => {
    for (const label of [
      "Connected",
      "Gmail read-only",
      "Calendar read-only",
      "Gmail sync",
      "Calendar sync",
    ]) {
      await expect(badge(sales, label)).toBeVisible();
    }
    await expect(badge(sales, "Not synced yet")).toHaveCount(2);
    await expect(reconnect).toBeVisible();
    await expect(disconnect).toBeVisible();
    await expect(badge(events, "Not connected")).toBeVisible();
    await expect(google.getByRole("alert")).toHaveCount(0);
    await expect(google).not.toContainText(/credential|token/i);
    expect(await page.content()).not.toMatch(SECRET_TEXT);
  };
  await expectConnected();
  await expect(page).toHaveURL(/^[^?]+\/#\/settings$/);
  await page.reload();
  await expectConnected();
  expect(await readConnections(reader)).toEqual({
    [SALES_ACCOUNT]: { status: "connected", scopes: READ_SCOPES },
    [EVENTS_ACCOUNT]: untouched,
  });

  await disconnect.press("Enter");
  await expect(badge(sales, "Disconnected")).toBeVisible();
  await page.reload();
  await expect(badge(sales, "Disconnected")).toBeVisible();
  await expect(reconnect).toBeVisible();
  await expect(disconnect).toHaveCount(0);
  expect(await readConnections(reader)).toEqual({
    [SALES_ACCOUNT]: { status: "disconnected", scopes: [] },
    [EVENTS_ACCOUNT]: untouched,
  });
});

test("an ordinary member connects their own Google account after a cancel", async ({
  page,
  isMobile,
  workspace: { ordinary },
}) => {
  test.slow();
  await openSettings(page, ordinary);
  if (isMobile) {
    await page.getByRole("link", { name: "More", exact: true }).click();
    await page.getByRole("link", { name: /^Google connections/ }).click();
  } else {
    await page.getByRole("button", { name: /^Olive/ }).click();
    await page.getByRole("menuitem", { name: "Google connections" }).click();
  }

  const service = (name: string) =>
    page.getByRole("region", { name, exact: true });
  const expectStatuses = async (gmail: string) => {
    await expect(badge(service("Gmail"), gmail)).toBeVisible();
    for (const name of ["Google Calendar", "Google Drive"]) {
      await expect(badge(service(name), "Not connected")).toBeVisible();
    }
    await expect(page).toHaveURL(/^[^?]+\/#\/settings\/google$/);
  };
  const decide = async (decision: "Allow" | "Cancel") => {
    const connect = page.getByRole("button", { name: "Connect Gmail" });
    await focusWithKeyboard(page, connect);
    await page.keyboard.press("Enter");
    await expect(page.getByText(ordinary.email)).toBeVisible();
    await expect(page.getByRole("listitem")).toHaveText([
      "Read email",
      "Send email",
    ]);
    await page.getByRole("link", { name: decision }).click();
  };
  await expectStatuses("Not connected");

  await decide("Cancel");
  const alert = page.getByRole("main").getByRole("alert");
  await expect(alert).toHaveText(
    "Google access was not granted. Nothing was connected.",
  );
  await expectStatuses("Not connected");

  await decide("Allow");
  await expectStatuses("Connected");
  await expect(alert).toHaveCount(0);
  await expect(service("Gmail")).toContainText(ordinary.email);
  await page.reload();
  await expectStatuses("Connected");
  const connections = await readConnections(await signInClient(ordinary));
  expect(connections[ordinary.email]).toEqual({
    status: "connected",
    scopes: GMAIL_SCOPES,
  });
});

test("an ordinary member sees access and connections without any control", async ({
  page,
  isMobile,
  workspace: { approver, ordinary },
}) => {
  await connectGoogle(await signInClient(approver));
  await openSettings(page, ordinary);

  const access = section(page, "Access");
  const google = section(page, "Google connections");
  await expect(badge(row(page, approver.email), "Approver")).toBeVisible();
  await expect(badge(row(page, ordinary.email), "Active")).toBeVisible();
  await expect(badge(row(page, SALES_ACCOUNT), "Connected")).toBeVisible();
  await expect(badge(row(page, EVENTS_ACCOUNT), "Not connected")).toBeVisible();
  await expect(page).toHaveURL(/\/#\/settings$/);
  await expect(access.getByRole("button")).toHaveCount(0);
  await expect(access.getByRole("textbox")).toHaveCount(0);
  await expect(google.getByRole("button")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Save", exact: true }),
  ).toHaveCount(0);

  if (!isMobile) return;
  // Coming back to the tab refetches both lists, which saves the cache again.
  const shownAt = await page.evaluate(() => {
    const now = Date.now();
    window.dispatchEvent(new Event("visibilitychange"));
    return now;
  });
  const readCache = () =>
    page.evaluate(() => localStorage.getItem("REACT_QUERY_OFFLINE_CACHE"));
  await expect
    .poll(async () => JSON.parse((await readCache()) ?? "{}").timestamp ?? 0)
    .toBeGreaterThan(shownAt);
  const cache = await readCache();
  expect(cache).not.toContain(approver.email);
  expect(cache).not.toContain(SALES_ACCOUNT);
});

test("the server refuses changes from ordinary members and agents", async ({
  workspace: { marker, approver, ordinary, agent },
}) => {
  await connectGoogle(await signInClient(approver));
  const member = await signInClient(ordinary);
  const bot = await signInClient(agent);
  const accounts = await readAccounts(marker);
  const connections = await readConnections(member);
  const configuration = await readConfiguration();
  expect(connections[SALES_ACCOUNT].status).toBe("connected");
  const invitation = {
    email: `denied-${marker}@example.invalid`,
    first_name: "Denied",
    last_name: "Invitee",
    administrator: false,
    disabled: false,
  };
  const revocation = { sales_id: approver.id, disabled: true };
  const start = {
    action: "start",
    accountEmail: EVENTS_ACCOUNT,
    redirectUri: CONSENT_RETURN_URL,
  };
  const disconnect = { action: "disconnect", accountEmail: SALES_ACCOUNT };

  expect([
    await readRefusal(member, "users", "POST", invitation),
    await readRefusal(member, "users", "PATCH", revocation),
    await readRefusal(member, "google-connect", "POST", start),
    await readRefusal(member, "google-connect", "POST", disconnect),
  ]).toEqual([
    "401 Not Authorized",
    "401 Not Authorized",
    "403 approval_forbidden",
    "403 approval_forbidden",
  ]);
  expect([
    await readRefusal(bot, "users", "GET"),
    await readRefusal(bot, "users", "POST", invitation),
    await readRefusal(bot, "users", "PATCH", revocation),
    await readRefusal(bot, "google-connect", "GET"),
    await readRefusal(bot, "google-connect", "POST", start),
    await readRefusal(bot, "google-connect", "POST", disconnect),
  ]).toEqual([
    "403 human_required",
    "403 human_required",
    "403 human_required",
    "403 human_required",
    "403 approval_forbidden",
    "403 approval_forbidden",
  ]);
  for (const client of [member, bot]) {
    const { data } = await client
      .from("configuration")
      .update({ config: { taskTypes: [] } })
      .eq("id", 1)
      .select();
    expect(data ?? []).toEqual([]);
  }

  expect(await readAccounts(marker)).toEqual(accounts);
  expect(await readConnections(member)).toEqual(connections);
  expect(await readConfiguration()).toEqual(configuration);
});

test("failed and empty reads are explained, and a retry recovers", async ({
  page,
  workspace: { approver, ordinary },
}) => {
  await openSettings(page, ordinary);
  const access = section(page, "Access");
  const google = section(page, "Google connections");
  await expect(row(page, approver.email)).toBeVisible();
  await expect(row(page, SALES_ACCOUNT)).toBeVisible();

  const reads = [
    {
      url: "**/functions/v1/users",
      region: access,
      item: row(page, approver.email),
      error: "Workspace members could not be loaded.",
    },
    {
      url: "**/functions/v1/google-connect",
      region: google,
      item: row(page, SALES_ACCOUNT),
      error: "Google connections could not be loaded.",
    },
  ];
  for (const { url } of reads) await page.route(url, (route) => route.abort());
  await page.reload();
  for (const { url, region, item, error } of reads) {
    await expect(region.getByRole("alert")).toContainText(error);
    await expect(item).toHaveCount(0);
    await page.unroute(url);
    await region.getByRole("button", { name: "Retry" }).click();
    await expect(item).toBeVisible();
    await expect(region.getByRole("alert")).toHaveCount(0);
  }

  const replyWith = (url: string, data: Record<string, unknown[]>) =>
    page.route(url, (route) =>
      route.fulfill({
        json: { data },
        headers: { "Access-Control-Allow-Origin": "*" },
      }),
    );
  await replyWith(reads[0].url, { members: [] });
  await replyWith(reads[1].url, { connections: [] });
  await page.reload();
  await expect(access).toContainText("No members yet.");
  await expect(google).toContainText(
    "No Google accounts are designated for this workspace.",
  );
});

import type { Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { expect, test as base } from "./fixtures";
import { personCard } from "./personCard";

const adminSupabase = createClient(
  process.env.VITE_SUPABASE_URL ?? "http://127.0.0.1:54341",
  process.env.SERVICE_ROLE_KEY!,
  { auth: { autoRefreshToken: false, persistSession: false } },
);

const PASSWORD = "synthetic-password";
const ACCESS_DENIED =
  "This account can't sign in. Check your email and password, or ask an administrator for an invitation.";
const ACCESS_REMOVED = "Your access to this CRM has been removed.";
const CURRENT_SALE_KEY = "RaStore.auth.current_sale";
const OFFLINE_CACHE_KEY = "REACT_QUERY_OFFLINE_CACHE";
const API_DELAY = 500;
const MAIL_ENDPOINTS =
  /\/auth\/v1\/(invite|recover|otp|magiclink|signup|resend)|\/functions\/v1\/users/;
const isRosterRead = (method: string, pathname: string) =>
  method === "GET" && pathname === "/functions/v1/users";

interface Member {
  id: number;
  first_name: string;
  last_name: string;
  email: string;
  user_id: string;
}

interface Scenario {
  invitedA: Member;
  invitedB: Member;
  revoked: Member;
  unknown: { email: string };
  contact: { id: number; name: string; note: string };
  privateTexts: string[];
}

const fullName = ({ first_name, last_name }: Member) =>
  `${first_name} ${last_name}`;

const revokeAccess = async ({ user_id }: Member) => {
  const { error: saleError } = await adminSupabase
    .from("sales")
    .update({ disabled: true })
    .eq("user_id", user_id);
  if (saleError) throw saleError;
  const { error: banError } = await adminSupabase.auth.admin.updateUserById(
    user_id,
    { ban_duration: "87600h" },
  );
  if (banError) throw banError;

  const { data: sale } = await adminSupabase
    .from("sales")
    .select("disabled")
    .eq("user_id", user_id)
    .single();
  const { data: account } = await adminSupabase.auth.admin.getUserById(user_id);
  expect(sale).toEqual({ disabled: true });
  expect(Date.parse(account.user?.banned_until ?? "")).toBeGreaterThan(
    Date.now(),
  );
};

const createInvitationLink = async (appUrl: string) => {
  const id = crypto.randomUUID();
  const email = `invitee-${id.slice(0, 8)}@example.invalid`;
  const invitation = await adminSupabase
    .from("user_invitations")
    .insert({ user_id: id });
  if (invitation.error) throw invitation.error;
  const account = await adminSupabase.auth.admin.createUser({
    id,
    email,
    user_metadata: { first_name: "Nia", last_name: "Newcomer" },
  });
  if (account.error) throw account.error;
  // Supabase Auth only returns to the host of its site URL.
  const callback = new URL("/auth-callback.html", appUrl);
  callback.hostname = "localhost";
  const { data, error } = await adminSupabase.auth.admin.generateLink({
    type: "invite",
    email,
    options: { redirectTo: callback.href },
  });
  if (error) throw error;
  return { email, link: data.properties.action_link };
};

const followLink = async (page: Page, link: string) => {
  const reply = await fetch(link, { redirect: "manual" });
  await page.goto(reply.headers.get("location")!);
};

const test = base.extend<{ scenario: Scenario; noMail: void }>({
  scenario: async ({ createSales, createCompany, createContact }, cb) => {
    const marker = crypto.randomUUID().slice(0, 8);
    const createMember = (
      role: string,
      first_name: string,
      last_name: string,
    ): Promise<Member> =>
      createSales({
        first_name,
        last_name,
        email: `${role}-${marker}@example.invalid`,
        password: PASSWORD,
      });
    const invitedA = await createMember("invited-a", "Iris", "Invited");
    const invitedB = await createMember("invited-b", "Bram", "Teammate");
    const revoked = await createMember("revoked", "Remy", "Revoked");
    await revokeAccess(revoked);

    const companyName = `Invite Access Clinic ${marker}`;
    const company = await createCompany({
      name: companyName,
      salesId: invitedA.id,
    });
    const last_name = `Prospect-${marker}`;
    const note = `Private invite-access note ${marker}`;
    const { id } = await createContact({
      first_name: "Jordan",
      last_name,
      company_id: company.id,
      sales_id: invitedA.id,
      notes: [{ text: note }],
    });
    const name = `Jordan ${last_name}`;
    await cb({
      invitedA,
      invitedB,
      revoked,
      unknown: { email: `unknown-${marker}@example.invalid` },
      contact: { id, name, note },
      privateTexts: [name, note, companyName, fullName(invitedA)],
    });
  },
  noMail: [
    async ({ page }, cb) => {
      const sent: string[] = [];
      page.on("request", (request) => {
        const { pathname } = new URL(request.url());
        if (isRosterRead(request.method(), pathname)) return;
        if (MAIL_ENDPOINTS.test(pathname)) sent.push(pathname);
      });
      await cb();
      expect(sent).toEqual([]);
    },
    { auto: true },
  ],
});

const recordPath = ({ contact }: Scenario) => `/#/contacts/${contact.id}/show`;

const submitCredentials = async (page: Page, email: string) => {
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
};

const expectRecord = async (page: Page, { contact }: Scenario) => {
  await expect(page).toHaveURL(new RegExp(`/#/contacts/${contact.id}/show$`));
  await expect(
    page.getByRole("heading", { name: contact.name }).first(),
  ).toBeVisible();
  await expect(page.getByText(contact.note)).toBeVisible();
};

const findSavedPrivateTexts = (page: Page, { privateTexts }: Scenario) =>
  page.evaluate(
    ({ key, texts }) => {
      const saved = localStorage.getItem(key) ?? "";
      return texts.filter((text) => saved.includes(text));
    },
    { key: OFFLINE_CACHE_KEY, texts: privateTexts },
  );

const expectSignedOut = async (page: Page, scenario: Scenario) => {
  await expect(page).toHaveURL(/\/#\/login(\?reason=access_removed)?$/);
  await expect(page.getByRole("button", { name: "Sign in" })).toBeEnabled();
  for (const text of scenario.privateTexts) {
    await expect(page.getByText(text)).toHaveCount(0);
  }
  await expect
    .poll(() =>
      page.evaluate(
        (saleKey) =>
          Object.keys(localStorage).filter(
            (key) => key === saleKey || /^sb-.*-auth-token$/.test(key),
          ),
        CURRENT_SALE_KEY,
      ),
    )
    .toEqual([]);
  expect(await findSavedPrivateTexts(page, scenario)).toEqual([]);
};

/** Reloads on a slow API and fails if private data shows, even for one frame. */
const expectSignedOutByReload = async (
  page: Page,
  scenario: Scenario,
  isMobile: boolean,
) => {
  if (isMobile) {
    await expect
      .poll(() => findSavedPrivateTexts(page, scenario))
      .toContain(scenario.contact.note);
  }
  await page.addInitScript((texts) => {
    const seen = new Set<string>();
    Object.assign(window, { seenPrivateTexts: seen });
    new MutationObserver(() => {
      const content = document.body?.innerText ?? "";
      texts
        .filter((text) => content.includes(text))
        .forEach((text) => seen.add(text));
    }).observe(document, {
      childList: true,
      characterData: true,
      subtree: true,
    });
  }, scenario.privateTexts);
  const api = /\/(auth|rest)\/v1\//;
  await page.route(api, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, API_DELAY));
    await route.continue();
  });

  await page.reload();
  await expectSignedOut(page, scenario);

  const seen = await page.evaluate(() => [
    ...(window as unknown as { seenPrivateTexts: Set<string> })
      .seenPrivateTexts,
  ]);
  expect(seen).toEqual([]);
  await page.unroute(api);
};

const expectAccessDenied = async (page: Page, scenario: Scenario) => {
  await expect(page.getByRole("alert")).toHaveText(ACCESS_DENIED);
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
  await expect(page.getByText(/banned|invalid login/i)).toHaveCount(0);
  await expect(page.getByLabel("Email")).toBeEnabled();
  await expect(page.getByLabel("Password")).toBeEnabled();
  await expectSignedOut(page, scenario);
};

const openRecordAs = async (
  page: Page,
  scenario: Scenario,
  { email }: Member,
) => {
  await page.goto(recordPath(scenario));
  await submitCredentials(page, email);
  await expectRecord(page, scenario);
};

const openIdentity = async (page: Page, isMobile: boolean, member: Member) => {
  if (isMobile) {
    await page.goto("/#/settings");
    const profile = page.getByRole("region", { name: "Profile" });
    await expect(profile.getByText(member.email)).toBeVisible();
    return profile;
  }
  await personCard(page, fullName(member)).click();
  return page.getByRole("menu");
};

const logOut = async (page: Page, isMobile: boolean, member: Member) => {
  await openIdentity(page, isMobile, member);
  await page
    .getByRole(isMobile ? "button" : "menuitem", { name: "Log out" })
    .click();
};

test.beforeEach(async ({ page, isMobile }) => {
  await page.setViewportSize(
    isMobile ? { width: 390, height: 844 } : { width: 1280, height: 800 },
  );
});

test("opens a deep-linked record only after an invited user signs in", async ({
  page,
  scenario,
}) => {
  await page.goto(recordPath(scenario));
  await expectSignedOut(page, scenario);

  await page.getByLabel("Email").focus();
  await page.keyboard.type(scenario.invitedA.email);
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Password")).toBeFocused();
  await page.keyboard.type(PASSWORD);
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Sign in" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expectRecord(page, scenario);

  await page.goto("/#/");
  await expect(page.getByText("Latest Activity")).toBeVisible();
  await page.goto(recordPath(scenario));
  await expectRecord(page, scenario);
});

test("joins from an invitation link, which then no longer works", async ({
  page,
  baseURL,
  scenario: _scenario,
}) => {
  const { email, link } = await createInvitationLink(baseURL!);

  await followLink(page, link);
  await expect(
    page.getByRole("heading", { name: "Join aut0 CRM" }),
  ).toBeVisible();
  await expect(page.getByText("Nia Newcomer")).toBeVisible();
  await expect(page.getByText(email)).toBeVisible();
  await expect(page).toHaveURL(/\/#\/set-password$/);
  await page.getByLabel("New password").fill(PASSWORD);
  await page.getByLabel("Confirm password").fill(PASSWORD);
  await page
    .getByRole("button", { name: "Save password and continue" })
    .click();
  await expect(page.getByText("Latest Activity")).toBeVisible();
  await expect(page).toHaveURL(/\/#\/$/);

  await followLink(page, link);
  await expect(
    page.getByRole("heading", { name: "This link no longer works" }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Go to sign in" })).toBeVisible();
});

test("denies revoked and unknown users, then lets an invited user retry", async ({
  page,
  scenario,
}) => {
  await page.goto(recordPath(scenario));

  for (const { email } of [scenario.revoked, scenario.unknown]) {
    const reply = page.waitForResponse(/\/auth\/v1\/token/);
    await submitCredentials(page, email);
    expect((await reply).status()).toBe(400);
    await expectAccessDenied(page, scenario);
  }

  await submitCredentials(page, scenario.invitedA.email);
  await expectRecord(page, scenario);
});

test("ends an open session once access is revoked", async ({
  page,
  isMobile,
  scenario,
}) => {
  await openRecordAs(page, scenario, scenario.invitedA);

  await revokeAccess(scenario.invitedA);
  await expectSignedOutByReload(page, scenario, isMobile);
  await expect(page.getByRole("alert")).toHaveText(ACCESS_REMOVED);
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);

  await submitCredentials(page, scenario.invitedA.email);
  await expectAccessDenied(page, scenario);
});

test("shows no private data after sign-out, reload and browser back", async ({
  page,
  isMobile,
  scenario,
}) => {
  await openRecordAs(page, scenario, scenario.invitedA);

  await logOut(page, isMobile, scenario.invitedA);
  await expectSignedOut(page, scenario);

  await page.reload();
  await expectSignedOut(page, scenario);
  await page.goto(recordPath(scenario));
  await expectSignedOut(page, scenario);
  await page.goBack();
  await expectSignedOut(page, scenario);
});

test("shows only the new identity after switching accounts", async ({
  page,
  isMobile,
  scenario,
}) => {
  const { invitedA, invitedB } = scenario;
  await openRecordAs(page, scenario, invitedA);
  await logOut(page, isMobile, invitedA);
  await expectSignedOut(page, scenario);

  await submitCredentials(page, invitedB.email);
  await expect(page).toHaveURL(/\/#\/$/);
  await expect(page.getByText("Latest Activity")).toBeVisible();

  const identity = await openIdentity(page, isMobile, invitedB);
  await expect(identity).toContainText(invitedB.first_name);
  await expect(identity).toContainText(invitedB.last_name);
  await expect(identity).not.toContainText(invitedA.first_name);
  await expect(identity).not.toContainText(invitedA.last_name);
  const cachedUserId = await page.evaluate(
    (key) => JSON.parse(localStorage.getItem(key) ?? "null")?.user_id,
    CURRENT_SALE_KEY,
  );
  expect(cachedUserId).toBe(invitedB.user_id);
});

test("returns to sign-in when the session has expired", async ({
  page,
  isMobile,
  scenario,
}) => {
  await openRecordAs(page, scenario, scenario.invitedA);

  await page.evaluate(() => {
    const key = Object.keys(localStorage).find((name) =>
      /^sb-.*-auth-token$/.test(name),
    )!;
    const session = JSON.parse(localStorage.getItem(key)!);
    localStorage.setItem(
      key,
      JSON.stringify({
        ...session,
        expires_at: Math.floor(Date.now() / 1000) - 60,
        refresh_token: "expired-synthetic-token",
      }),
    );
  });
  const refresh = page.waitForResponse(/grant_type=refresh_token/);
  await expectSignedOutByReload(page, scenario, isMobile);

  expect((await refresh).ok()).toBe(false);
});

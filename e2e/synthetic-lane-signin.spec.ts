import { execFileSync } from "node:child_process";
import type { Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { adminSupabase, expect, test as base } from "./fixtures";

const PASSWORD = "synthetic-password";
const FIXTURE_SCRIPTS_TIMEOUT_MS = 180_000;
const SEEDED_LEADS = [
  "Solo Doctor [TEST]",
  "Group Doctor A [TEST]",
  "Group Doctor B [TEST]",
  "RCM Manager [TEST]",
  "Unreachable Lead [TEST]",
  "Suppressed Lead [TEST]",
];

const runFixtureScript = (script: string, ...args: string[]) =>
  execFileSync("node", [`scripts/fixtures/${script}`, ...args], {
    encoding: "utf8",
  });

const approverOf = (runId: string) => `approver@${runId}.example.invalid`;

const seedRun = () => {
  const runId = `e2e-signin-${crypto.randomUUID().slice(0, 8)}`;
  runFixtureScript("seedCRM.ts", runId);
  return runId;
};

const setApproverPassword = async (runId: string) => {
  const { data, error } = await adminSupabase
    .from("sales")
    .select("user_id")
    .eq("email", approverOf(runId))
    .single();
  if (error) throw error;
  const reply = await adminSupabase.auth.admin.updateUserById(data.user_id, {
    password: PASSWORD,
  });
  if (reply.error) throw reply.error;
};

const endApproverSessions = async (runId: string) => {
  const client = createClient(
    process.env.VITE_SUPABASE_URL ?? "http://127.0.0.1:54341",
    process.env.VITE_SB_PUBLISHABLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );
  const { error } = await client.auth.signInWithPassword({
    email: approverOf(runId),
    password: PASSWORD,
  });
  if (error) throw error;
  const reply = await client.auth.signOut({ scope: "global" });
  if (reply.error) throw reply.error;
};

const cleanUpRun = (runId: string) => {
  const preview = runFixtureScript("cleanupCRM.ts", runId);
  const digest = /^cleanup_digest=(\w+)$/m.exec(preview)![1];
  runFixtureScript("cleanupCRM.ts", runId, "--confirm", digest);
};

// resetDb cannot delete a seeded run, because its restricted contact is kept. A
// run left behind would hide first-run sign-up from the specs that follow.
const test = base.extend<{ signInRun: string; otherRun: string }>({
  // eslint-disable-next-line no-empty-pattern
  signInRun: async ({}, cb) => {
    const runId = seedRun();
    await setApproverPassword(runId);
    await cb(runId);
    await endApproverSessions(runId);
    cleanUpRun(runId);
  },
  // eslint-disable-next-line no-empty-pattern
  otherRun: async ({}, cb) => {
    const runId = seedRun();
    await cb(runId);
    cleanUpRun(runId);
  },
});

const recordVisitedUrls = (page: Page) => {
  const urls: string[] = [];
  page.on("framenavigated", (frame) => urls.push(frame.url()));
  return urls;
};

const signIn = async (page: Page, email: string) => {
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(
    page.getByRole("link", { name: /^(Today|Dashboard)$/ }),
  ).toBeVisible();
};

const countUnmarkedAccounts = async (runIds: string[]) => {
  const sales = await adminSupabase
    .from("sales")
    .select("id", { count: "exact", head: true })
    .is("fixture_run_id", null);
  if (sales.error) throw sales.error;
  const users = await adminSupabase.auth.admin.listUsers();
  if (users.error) throw users.error;
  return {
    sales: sales.count,
    users: users.data.users.filter(
      ({ email }) =>
        !runIds.some((runId) => email?.endsWith(`@${runId}.example.invalid`)),
    ).length,
  };
};

test.describe.configure({ timeout: FIXTURE_SCRIPTS_TIMEOUT_MS });

test("a seeded approver signs in on a fixture-only lane and sees only their run", async ({
  page,
  signInRun,
  otherRun,
}) => {
  const visitedUrls = recordVisitedUrls(page);

  await page.goto("/#/login");
  await signIn(page, approverOf(signInRun));
  await page.goto("/#/contacts");

  // Both runs hold the same leads, so a leak would show each one twice.
  for (const lead of SEEDED_LEADS) {
    await expect(page.getByText(lead, { exact: true })).toHaveCount(1);
  }
  expect(page.url()).toContain("/#/contacts");
  expect(visitedUrls.filter((url) => url.includes("sign-up"))).toEqual([]);
  expect(await countUnmarkedAccounts([signInRun, otherRun])).toEqual({
    sales: 0,
    users: 0,
  });
});

for (const route of ["/#/login", "/#/contacts"]) {
  test(`an empty lane opens first-run sign-up from ${route}`, async ({
    page,
  }) => {
    await page.goto(route);

    await expect(page.getByText("Welcome to aut0 CRM")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Create account" }),
    ).toBeVisible();
    expect(page.url()).toContain("/#/sign-up");
  });
}

test("a real administrator signs in without visiting sign-up", async ({
  page,
  createSales,
}) => {
  await createSales({
    administrator: true,
    email: "john@doe.com",
    first_name: "John",
    last_name: "Doe",
    password: PASSWORD,
  });
  const visitedUrls = recordVisitedUrls(page);

  await page.goto("/#/login");
  await signIn(page, "john@doe.com");

  expect(visitedUrls.filter((url) => url.includes("sign-up"))).toEqual([]);
});

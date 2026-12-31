import { type Browser, expect, test, type TestInfo } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { adminSupabase } from "../fixtures";
import { compareRegion, openPage, seedParityData, type Theme } from "./parity";
import {
  expectNoSidewaysScroll,
  expectSpecimen,
  GOOGLE_DOMAIN,
  turnGoogleOn,
  WIDTHS,
} from "./signInStates";

const SEED_TIMEOUT_MS = 120_000;
const THEMES = ["light", "dark"] as const;
const INVITEE = { name: "Sam Rivera", email: "sam.rivera@example.com" };
const INVITEE_DOMAIN = "example.com";
const EXPIRED_LINK = "/set-password?error=otp_expired";
const JOIN = "Join aut0 CRM";
const GOOGLE = "Continue with Google";
const BRAND_PANEL = '[data-region="brand-panel"]';
const REFUSED_RETURN = "?error=server_error&error_code=unexpected_failure";

let inviteLink: string;

const redeemInvitation = async () => {
  const { data, error } = await adminSupabase.auth.admin.generateLink({
    // Unlike an invitation, this can be created again when a test is retried.
    type: "magiclink",
    email: INVITEE.email,
  });
  if (error) throw error;
  const visitor = createClient(
    process.env.VITE_SUPABASE_URL!,
    process.env.VITE_SB_PUBLISHABLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );
  const { data: verified, error: verifyError } = await visitor.auth.verifyOtp({
    type: "magiclink",
    token_hash: data.properties.hashed_token,
  });
  if (verifyError) throw verifyError;
  const { access_token, refresh_token } = verified.session!;
  return `/set-password?${new URLSearchParams({ access_token, refresh_token, type: "invite" })}`;
};

const openLink = async (
  browser: Browser,
  testInfo: TestInfo,
  {
    link,
    heading,
    theme,
    screen = "invite",
    googleDomain,
  }: {
    link: string;
    heading: string;
    theme: Theme;
    screen?: string;
    googleDomain?: string;
  },
) => {
  const page = await openPage({ browser, testInfo, screen, theme });
  if (googleDomain) await turnGoogleOn(page, googleDomain);
  const { origin } = new URL(testInfo.project.use.baseURL!);
  await page.goto(`${origin}/#${link}`);
  await expect(page.getByRole("heading", { name: heading })).toBeVisible();
  await expect(page).toHaveURL(`${origin}/#/set-password`);
  await page.waitForFunction(() =>
    [...document.images].every((image) => image.complete),
  );
  await page.evaluate(() => document.fonts.ready);
  return page;
};

test.beforeAll(async () => {
  test.setTimeout(SEED_TIMEOUT_MS);
  seedParityData();
  inviteLink = await redeemInvitation();
});

for (const theme of THEMES) {
  test(`the invitation form matches the ${theme} reference with Google on`, async ({
    browser,
  }, testInfo) => {
    const page = await openLink(browser, testInfo, {
      link: inviteLink,
      heading: JOIN,
      theme,
      googleDomain: INVITEE_DOMAIN,
    });

    await compareRegion({
      page,
      testInfo,
      screen: "invite",
      region: "form",
      theme,
    });
    await page.context().close();
  });

  test(`the invitation shows the empty brand panel of the ${theme} sign-in reference`, async ({
    browser,
  }, testInfo) => {
    const page = await openLink(browser, testInfo, {
      link: inviteLink,
      heading: JOIN,
      theme,
    });

    const panel = page.locator(BRAND_PANEL);
    await expect(panel).toBeVisible();
    await expect(panel).toBeEmpty();
    await compareRegion({
      page,
      testInfo,
      screen: "sign-in",
      region: "brand-panel",
      theme,
    });
    await page.context().close();
  });

  test(`the phone invitation matches the ${theme} reference with Google on`, async ({
    browser,
  }, testInfo) => {
    const page = await openLink(browser, testInfo, {
      link: inviteLink,
      heading: JOIN,
      theme,
      screen: "phone-invite",
      googleDomain: INVITEE_DOMAIN,
    });

    await compareRegion({ page, testInfo, screen: "phone-invite", theme });
    await page.context().close();
  });

  test(`shows the ${theme} invitation-a-different-google-account-was-picked state`, async ({
    browser,
  }, testInfo) => {
    const page = await openLink(browser, testInfo, {
      link: inviteLink,
      heading: JOIN,
      theme,
      googleDomain: INVITEE_DOMAIN,
    });
    await page.route("**/auth/v1/authorize?**", (route) =>
      route.abort("aborted"),
    );
    const request = page.waitForRequest("**/auth/v1/authorize?**");
    await page.getByRole("button", { name: GOOGLE }).click();
    await request;

    const { origin } = new URL(testInfo.project.use.baseURL!);
    await page.goto(`${origin}/${REFUSED_RETURN}`);
    await expect(page.getByRole("alert")).toContainText(INVITEE.email);
    await expect(page).toHaveURL(`${origin}/#/set-password`);
    await page.evaluate(() => document.fonts.ready);

    await expectSpecimen({
      page,
      testInfo,
      specimen: "invitation-a-different-google-account-was-picked",
      theme,
    });
    await page.context().close();
  });

  test(`shows the ${theme} invitation-link-expired-or-already-used state`, async ({
    browser,
  }, testInfo) => {
    const page = await openLink(browser, testInfo, {
      link: EXPIRED_LINK,
      heading: "This link no longer works",
      theme,
    });

    await expectSpecimen({
      page,
      testInfo,
      specimen: "invitation-link-expired-or-already-used",
      theme,
    });
    await page.context().close();
  });

  test(`shows the ${theme} invited-address-is-outside-aut0-io state`, async ({
    browser,
  }, testInfo) => {
    const page = await openLink(browser, testInfo, {
      link: inviteLink,
      heading: JOIN,
      theme,
      googleDomain: GOOGLE_DOMAIN,
    });

    await expectSpecimen({
      page,
      testInfo,
      specimen: "invited-address-is-outside-aut0-io",
      theme,
    });
    await page.context().close();
  });
}

test("the invitation offers only a password while Google is off", async ({
  browser,
}, testInfo) => {
  const page = await openLink(browser, testInfo, {
    link: inviteLink,
    heading: JOIN,
    theme: "light",
  });

  await expect(page.getByText(INVITEE.name)).toBeVisible();
  await expect(page.getByText(INVITEE.email)).toBeVisible();
  await expect(page.getByLabel("New password")).toBeVisible();
  await expect(page.getByText(/Google|or choose a password/)).toHaveCount(0);
  await page.context().close();
});

test("the invitation hides the brand panel on a phone and never scrolls sideways", async ({
  browser,
}, testInfo) => {
  const page = await openLink(browser, testInfo, {
    link: inviteLink,
    heading: JOIN,
    theme: "light",
    googleDomain: INVITEE_DOMAIN,
  });

  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: width < 768 ? 844 : 900 });
    await expect(page.locator(BRAND_PANEL)).toBeVisible({
      visible: width >= 768,
    });
    await expectNoSidewaysScroll(page, width);
  }
  await page.context().close();
});

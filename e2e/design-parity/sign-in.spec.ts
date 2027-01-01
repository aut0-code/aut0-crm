import {
  type Browser,
  expect,
  type Page,
  test,
  type TestInfo,
} from "@playwright/test";
import {
  compareRegion,
  openPage,
  openScreen,
  seedParityData,
  type Theme,
} from "./parity";
import {
  expectNoSidewaysScroll,
  expectSpecimen,
  GOOGLE_DOMAIN,
  turnGoogleOn,
  WIDTHS,
} from "./signInStates";
import { setUpStorybook } from "./storybook";

const SEED_TIMEOUT_MS = 120_000;
const ROUTES = ["/login", "/forgot-password"];
const THEMES = ["light", "dark"] as const;
const RECOVERY_TIMEOUT_MS = 15_000;
const REFUSED_STORY = "atomic-crm-login-login-page--wrong-email-or-password";
const UNKNOWN_EMAIL = "sam.rivera@example.com";
const TYPED_PASSWORD = "synthetic-password";

const openSignedOut = (
  browser: Browser,
  testInfo: TestInfo,
  { route, theme = "light" }: { route: string; theme?: Theme },
) =>
  openScreen({
    browser,
    testInfo,
    screen: "sign-in",
    theme,
    route,
    signedIn: false,
  });

const originOf = (testInfo: TestInfo) =>
  new URL(testInfo.project.use.baseURL!).origin;

const openWithGoogle = async (
  browser: Browser,
  testInfo: TestInfo,
  {
    screen,
    theme,
    search = "",
  }: { screen: string; theme: Theme; search?: string },
) => {
  const page = await openPage({ browser, testInfo, screen, theme });
  await turnGoogleOn(page);
  await page.goto(`${originOf(testInfo)}/${search}#/login`);
  await expect(googleButton(page)).toBeVisible();
  await page.waitForFunction(() =>
    [...document.images].every((image) => image.complete),
  );
  await page.evaluate(() => document.fonts.ready);
  return page;
};

const googleButton = (page: Page) =>
  page.getByRole("button", { name: "Sign in with Google" });

const clickGoogleWithoutLeaving = async (page: Page) => {
  await page.route("**/auth/v1/authorize?**", (route) =>
    route.abort("aborted"),
  );
  const request = page.waitForRequest("**/auth/v1/authorize?**");
  await googleButton(page).click();
  return new URL((await request).url()).searchParams;
};

const { openStory } = setUpStorybook();

test.beforeAll(() => {
  test.setTimeout(SEED_TIMEOUT_MS);
  seedParityData();
});

for (const theme of THEMES) {
  for (const route of ROUTES) {
    test(`${route} shows the brand panel of the ${theme} reference`, async ({
      browser,
    }, testInfo) => {
      const page = await openSignedOut(browser, testInfo, { route, theme });

      const panel = page.locator('[data-region="brand-panel"]');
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
  }
}

for (const route of ROUTES) {
  test(`${route} hides the brand panel on a phone and never scrolls sideways`, async ({
    browser,
  }, testInfo) => {
    const page = await openSignedOut(browser, testInfo, { route });
    await expect(page.getByLabel("Email")).toBeVisible();

    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: width < 768 ? 844 : 900 });

      await expect(page.locator('[data-region="brand-panel"]')).toBeVisible({
        visible: width >= 768,
      });
      await expectNoSidewaysScroll(page, width);
    }
    await page.context().close();
  });
}

for (const theme of THEMES) {
  test(`sign-in matches the ${theme} reference with Google on`, async ({
    browser,
  }, testInfo) => {
    const page = await openWithGoogle(browser, testInfo, {
      screen: "sign-in",
      theme,
    });

    for (const region of ["form", "brand-panel"]) {
      await compareRegion({ page, testInfo, screen: "sign-in", region, theme });
    }
    await page.context().close();
  });

  test(`the phone sign-in matches the ${theme} reference with Google on`, async ({
    browser,
  }, testInfo) => {
    const page = await openWithGoogle(browser, testInfo, {
      screen: "phone-sign-in",
      theme,
    });

    await compareRegion({ page, testInfo, screen: "phone-sign-in", theme });
    await page.context().close();
  });

  test(`shows the ${theme} opening-google state while the request leaves for Google`, async ({
    browser,
  }, testInfo) => {
    const page = await openWithGoogle(browser, testInfo, {
      screen: "sign-in",
      theme,
    });
    await page.emulateMedia({ reducedMotion: "reduce" });

    const searchParams = await clickGoogleWithoutLeaving(page);

    expect(Object.fromEntries(searchParams)).toEqual({
      provider: "google",
      hd: GOOGLE_DOMAIN,
      prompt: "select_account",
      redirect_to: `${originOf(testInfo)}/`,
      code_challenge: expect.any(String),
      code_challenge_method: "s256",
    });
    const busyButton = page.getByRole("button", { name: "Opening Google" });
    await expect(busyButton).toBeDisabled();
    await expect(busyButton).toHaveAttribute("aria-busy", "true");
    await expectSpecimen({
      page,
      testInfo,
      specimen: "opening-google",
      theme,
    });
    await page.context().close();
  });

  test(`shows the ${theme} google-account-not-invited state after a refused return`, async ({
    browser,
  }, testInfo) => {
    const page = await openWithGoogle(browser, testInfo, {
      screen: "sign-in",
      theme,
      search: "?error=server_error&error_code=unexpected_failure",
    });

    await expectSpecimen({
      page,
      testInfo,
      specimen: "google-account-not-invited",
      theme,
    });
    await page.context().close();
  });

  // The specimen has an empty password, and the live page keeps the typed one.
  // The story opens the same page already refused, with nothing typed.
  test(`shows the ${theme} wrong-email-or-password state`, async ({
    browser,
  }, testInfo) => {
    const page = await openStory(
      { browser, testInfo, screen: "sign-in", theme },
      REFUSED_STORY,
      "form",
    );

    await expect(page.getByRole("alert")).toBeVisible();
    await expectSpecimen({
      page,
      testInfo,
      specimen: "wrong-email-or-password",
      theme,
    });
    await page.context().close();
  });

  test(`refuses an unknown address in ${theme} and keeps the typed password for a retry`, async ({
    browser,
  }, testInfo) => {
    const page = await openWithGoogle(browser, testInfo, {
      screen: "sign-in",
      theme,
    });
    const alert = page.getByRole("alert");
    const password = page.getByLabel("Password");
    await page.getByLabel("Email").fill(UNKNOWN_EMAIL);
    await password.fill(TYPED_PASSWORD);
    await page.keyboard.press("Enter");
    await expect(alert).toBeVisible();
    await expect(password).toHaveValue(TYPED_PASSWORD);

    const retry = page.waitForRequest("**/auth/v1/token?**");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();

    expect((await retry).postDataJSON()).toMatchObject({
      email: UNKNOWN_EMAIL,
      password: TYPED_PASSWORD,
    });
    await expect(alert).toBeVisible();
    await page.context().close();
  });
}

test("the Google button recovers when the browser stays on the page", async ({
  browser,
}, testInfo) => {
  const page = await openWithGoogle(browser, testInfo, {
    screen: "sign-in",
    theme: "light",
  });

  await clickGoogleWithoutLeaving(page);

  await expect(
    page.getByRole("button", { name: "Opening Google" }),
  ).toBeDisabled();
  await expect(googleButton(page)).toBeEnabled({
    timeout: RECOVERY_TIMEOUT_MS,
  });
  await page.context().close();
});

test("the Google sign-in form never scrolls sideways", async ({
  browser,
}, testInfo) => {
  const page = await openWithGoogle(browser, testInfo, {
    screen: "phone-sign-in",
    theme: "light",
  });

  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: width < 768 ? 844 : 900 });
    await expectNoSidewaysScroll(page, width);
  }
  await page.context().close();
});

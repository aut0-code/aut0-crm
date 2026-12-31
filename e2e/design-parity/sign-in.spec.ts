import {
  type Browser,
  expect,
  type Locator,
  type Page,
  test,
  type TestInfo,
} from "@playwright/test";
import {
  compareRegion,
  openBoard,
  openPage,
  openScreen,
  seedParityData,
  type Theme,
} from "./parity";

const SEED_TIMEOUT_MS = 120_000;
const HEADLINE = "Every draft waits for a person to say yes.";
const ROUTES = ["/login", "/forgot-password"];
const WIDTHS = [320, 390, 768, 1024, 1440, 1920];
const THEMES = ["light", "dark"] as const;
const GOOGLE_DOMAIN = "aut0.io";
const RECOVERY_TIMEOUT_MS = 15_000;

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

/** The lane has no Google provider, so the button is turned on for this page only. */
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
  await page.route("**/config.js", async (route) => {
    const response = await route.fetch();
    const script = await response.text();
    await route.fulfill({
      response,
      body: `${script}\nwindow._atomicCrmConfig.googleSignInDomain = "${GOOGLE_DOMAIN}";`,
    });
  });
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

/** Presses the Google button and keeps the browser on the page. */
const startGoogle = async (page: Page) => {
  await page.route("**/auth/v1/authorize?**", (route) =>
    route.abort("aborted"),
  );
  const request = page.waitForRequest("**/auth/v1/authorize?**");
  await googleButton(page).click();
  return new URL((await request).url()).searchParams;
};

const expectNoSidewaysScroll = async (page: Page, width: number) => {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow, `overflow at ${width} px`).toBeLessThanOrEqual(0);
};

/**
 * Lists what a sign-in form shows below its heading. The specimens sit in a
 * card with a smaller heading, which the product does not have.
 */
const readForm = (form: Locator) =>
  form.evaluate((root) => {
    const elements = [
      ...root.querySelectorAll("p, [role=alert], svg, button, a, label, input"),
    ];
    const { top } = elements[0].getBoundingClientRect();
    return elements.map((element) => {
      const box = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      const isIcon = element instanceof SVGElement;
      return {
        text: isIcon ? "" : element.textContent,
        placeholder: element.getAttribute("placeholder") || null,
        icon: isIcon
          ? [...element.children].map((shape) => [
              shape.tagName,
              shape.getAttribute("d"),
              getComputedStyle(shape).fill,
            ])
          : null,
        top: Math.round(box.top - top),
        height: Math.round(box.height),
        color: style.color,
        background: style.backgroundColor,
        border:
          style.borderTopWidth === "0px"
            ? null
            : `${style.borderTopWidth} ${style.borderTopColor}`,
        radius: style.borderTopLeftRadius,
        padding: style.padding,
        gap: isIcon || element.matches("label, p") ? null : style.columnGap,
        font: `${style.fontWeight} ${style.fontSize}`,
        opacity: style.opacity,
        stroke: isIcon ? `${style.strokeWidth} ${style.stroke}` : null,
      };
    });
  });

const expectSpecimen = async ({
  browser,
  page,
  testInfo,
  specimen,
  theme,
}: {
  browser: Browser;
  page: Page;
  testInfo: TestInfo;
  specimen: string;
  theme: Theme;
}) => {
  const board = await openBoard({
    browser,
    testInfo,
    screen: "sign-in-states",
    theme,
  });
  const expected = await readForm(board.locator(`[data-region="${specimen}"]`));
  await board.context().close();
  const form = page.locator('[data-region="form"]');
  // A hovered or focused control has its own colors, which the specimens do not show.
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());

  await expect.poll(() => readForm(form)).toEqual(expected);
  await testInfo.attach(`${specimen}-${theme}`, {
    body: await form.screenshot({ animations: "disabled" }),
    contentType: "image/png",
  });
};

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

      await expect(page.getByText(HEADLINE)).toBeVisible();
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

    const searchParams = await startGoogle(page);

    expect(Object.fromEntries(searchParams)).toEqual({
      provider: "google",
      hd: GOOGLE_DOMAIN,
      prompt: "select_account",
      redirect_to: `${originOf(testInfo)}/`,
    });
    const busyButton = page.getByRole("button", { name: "Opening Google" });
    await expect(busyButton).toBeDisabled();
    await expect(busyButton).toHaveAttribute("aria-busy", "true");
    await expectSpecimen({
      browser,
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
      browser,
      page,
      testInfo,
      specimen: "google-account-not-invited",
      theme,
    });
    await page.context().close();
  });

  test(`shows the ${theme} wrong-email-or-password state for an unknown address`, async ({
    browser,
  }, testInfo) => {
    const page = await openWithGoogle(browser, testInfo, {
      screen: "sign-in",
      theme,
    });

    await page.getByLabel("Email").fill("unknown@example.invalid");
    await page.getByLabel("Password").fill("synthetic-password");
    await page.keyboard.press("Enter");

    await expect(page.getByRole("alert")).toBeVisible();
    await expectSpecimen({
      browser,
      page,
      testInfo,
      specimen: "wrong-email-or-password",
      theme,
    });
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

  await startGoogle(page);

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

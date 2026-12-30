import { type Browser, expect, test, type TestInfo } from "@playwright/test";
import {
  compareRegion,
  openScreen,
  seedParityData,
  type Theme,
} from "./parity";

const SEED_TIMEOUT_MS = 120_000;
const HEADLINE = "Every draft waits for a person to say yes.";
const ROUTES = ["/login", "/forgot-password"];
const WIDTHS = [320, 390, 768, 1024, 1440, 1920];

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

test.beforeAll(() => {
  test.setTimeout(SEED_TIMEOUT_MS);
  seedParityData();
});

for (const theme of ["light", "dark"] as const) {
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
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow, `overflow at ${width} px`).toBeLessThanOrEqual(0);
    }
    await page.context().close();
  });
}

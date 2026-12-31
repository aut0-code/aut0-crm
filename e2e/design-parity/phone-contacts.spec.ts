import { expect, type Page, test } from "@playwright/test";
import {
  compareRegion,
  openScreen,
  REGIONS,
  seedParityData,
  type Theme,
} from "./parity";

const SEED_TIMEOUT_MS = 120_000;
const THEMES: Theme[] = ["light", "dark"];
const SCREEN = "phone-contacts";
const ROUTE = "/contacts";
const PAGE_SIZE = 25;
const LAST_PHONE_WIDTH = 767;
const PHONE_WIDTHS = [320, 390, LAST_PHONE_WIDTH];

const rowsOf = (page: Page) => page.getByRole("main").getByRole("listitem");

test.beforeAll(() => {
  test.setTimeout(SEED_TIMEOUT_MS);
  seedParityData();
});

for (const theme of THEMES) {
  for (const region of [...Object.keys(REGIONS[SCREEN].regions), undefined]) {
    test(`the ${region ?? "whole screen"} matches the reference in ${theme}`, async ({
      browser,
    }, testInfo) => {
      const page = await openScreen({
        browser,
        testInfo,
        screen: SCREEN,
        theme,
        route: ROUTE,
      });
      try {
        await expect(rowsOf(page)).toHaveCount(PAGE_SIZE);
        await compareRegion({ page, testInfo, screen: SCREEN, region, theme });
      } finally {
        await page.context().close();
      }
    });
  }
}

test("loads the next contacts at the end of the list", async ({
  browser,
}, testInfo) => {
  const page = await openScreen({
    browser,
    testInfo,
    screen: SCREEN,
    theme: "light",
    route: ROUTE,
  });
  try {
    const rows = rowsOf(page);
    await expect(rows).toHaveCount(PAGE_SIZE);

    await page.evaluate(() =>
      window.scrollTo(0, document.documentElement.scrollHeight),
    );

    await expect(rows).toHaveCount(2 * PAGE_SIZE);
  } finally {
    await page.context().close();
  }
});

test("never scrolls sideways", async ({ browser }, testInfo) => {
  const page = await openScreen({
    browser,
    testInfo,
    screen: SCREEN,
    theme: "light",
    route: ROUTE,
  });
  try {
    for (const width of PHONE_WIDTHS) {
      await page.setViewportSize({ width, height: 844 });
      await expect(rowsOf(page).first()).toBeVisible();
      for (const selector of ["html", "main"]) {
        await expect
          .poll(
            () =>
              page
                .locator(selector)
                .evaluate(
                  ({ scrollWidth, clientWidth }) => scrollWidth - clientWidth,
                ),
            { message: `sideways overflow of ${selector} at ${width}px` },
          )
          .toBeLessThanOrEqual(0);
      }
    }
  } finally {
    await page.context().close();
  }
});

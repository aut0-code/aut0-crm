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
const BOARD_ROWS = 6;
const BOARD_ROUTE = `/contacts?perPage=${BOARD_ROWS}`;
const DEFAULT_PAGE_SIZE = 25;
const LAST_PHONE_WIDTH = 767;
const PHONE_WIDTHS = [320, 390, LAST_PHONE_WIDTH];

const rowsOf = (page: Page) =>
  page.locator('[data-region="list"]').getByRole("listitem");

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
        route: BOARD_ROUTE,
      });
      try {
        await expect(rowsOf(page)).toHaveCount(BOARD_ROWS);
        await compareRegion({ page, testInfo, screen: SCREEN, region, theme });
      } finally {
        await page.context().close();
      }
    });
  }
}

for (const { route, pageSize } of [
  { route: BOARD_ROUTE, pageSize: BOARD_ROWS },
  { route: "/contacts", pageSize: DEFAULT_PAGE_SIZE },
]) {
  test(`${route} loads the next ${pageSize} contacts at the end of the list`, async ({
    browser,
  }, testInfo) => {
    const page = await openScreen({
      browser,
      testInfo,
      screen: SCREEN,
      theme: "light",
      route,
    });
    try {
      const rows = rowsOf(page);
      await expect(rows).toHaveCount(pageSize);

      await page.evaluate(() =>
        window.scrollTo(0, document.documentElement.scrollHeight),
      );

      await expect(rows).toHaveCount(2 * pageSize);
    } finally {
      await page.context().close();
    }
  });
}

test("never scrolls sideways", async ({ browser }, testInfo) => {
  const page = await openScreen({
    browser,
    testInfo,
    screen: SCREEN,
    theme: "light",
    route: BOARD_ROUTE,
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

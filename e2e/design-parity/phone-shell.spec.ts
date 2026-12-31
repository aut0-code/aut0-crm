import { expect, test } from "@playwright/test";
import {
  compareRegion,
  expectRegionMatches,
  openScreen,
  seedParityData,
  type Theme,
} from "./parity";

const SEED_TIMEOUT_MS = 120_000;
const THEMES: Theme[] = ["light", "dark"];

test.beforeAll(() => {
  test.setTimeout(SEED_TIMEOUT_MS);
  seedParityData();
});

test.describe("phone-today", () => {
  for (const theme of THEMES) {
    for (const region of ["app-bar", "tab-bar"]) {
      test(`the ${region} matches the reference in ${theme}`, async ({
        browser,
      }, testInfo) => {
        await expectRegionMatches({
          browser,
          testInfo,
          screen: "phone-today",
          theme,
          region,
        });
      });
    }
  }
});

test("More opens from the tab bar with the board's app bar and rows", async ({
  browser,
}, testInfo) => {
  const page = await openScreen({
    browser,
    testInfo,
    screen: "phone-today",
    theme: "light",
  });
  const more = page
    .locator('[data-region="tab-bar"]')
    .getByRole("link", { name: "More" });

  await more.click();

  await expect(page).toHaveURL(/#\/more$/);
  await expect(more).toHaveAttribute("aria-current", "page");
  await expect(more).toHaveCSS("font-weight", "600");
  const appBar = page.locator('[data-region="app-bar"]');
  await expect(appBar.getByRole("heading", { name: "More" })).toBeVisible();
  await expect(appBar.getByRole("button")).toHaveCount(0);
  for (const subtitle of [
    "2 overdue, 2 today",
    "6 open",
    "Riley Chen",
    "Theme and preferences",
    "End this session",
  ]) {
    await expect(page.getByRole("main").getByText(subtitle)).toBeVisible();
  }
  await page.context().close();
});

test.describe("phone-more", () => {
  test.fixme(
    true,
    "Waits on #482 (company types, for the Companies count) and #503 (phone company list): More leaves the Companies row out until then",
  );

  for (const theme of THEMES) {
    test(`the More page matches the reference in ${theme}`, async ({
      browser,
    }, testInfo) => {
      const screen = "phone-more";
      const page = await openScreen({
        browser,
        testInfo,
        screen,
        theme,
        route: "/more",
      });
      try {
        await compareRegion({ page, testInfo, screen, theme });
      } finally {
        await page.context().close();
      }
    });
  }
});

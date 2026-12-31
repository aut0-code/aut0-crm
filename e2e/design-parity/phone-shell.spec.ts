import { test } from "@playwright/test";
import {
  compareRegion,
  openScreen,
  seedParityData,
  type Theme,
} from "./parity";

const SEED_TIMEOUT_MS = 120_000;
const THEMES: Theme[] = ["light", "dark"];

test.describe("phone-more", () => {
  test.fixme(
    true,
    "Waits on #482 (company types, for the Companies count) and #503 (phone company list): More leaves the Companies row out until then",
  );

  test.beforeAll(() => {
    test.setTimeout(SEED_TIMEOUT_MS);
    seedParityData();
  });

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

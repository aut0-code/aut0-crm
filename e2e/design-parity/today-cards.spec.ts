import { expect, test } from "@playwright/test";
import {
  expectRegionMatches,
  openScreen,
  seedParityData,
  type Theme,
} from "./parity";
import { regionOf } from "./storybook";

const REGIONS = ["pipeline", "hot-contacts", "latest-activity"];
const DESKTOP_ONLY_REGIONS = ["pipeline", "hot-contacts"];
const THEMES: Theme[] = ["light", "dark"];
const SEED_TIMEOUT_MS = 120_000;

test.beforeAll(() => {
  test.setTimeout(SEED_TIMEOUT_MS);
  seedParityData();
});

for (const theme of THEMES) {
  for (const region of REGIONS) {
    test(`${theme} today/${region} matches its reference`, async ({
      browser,
    }, testInfo) => {
      await expectRegionMatches({
        browser,
        testInfo,
        screen: "today",
        region,
        theme,
      });
    });
  }
}

test(`phone-today shows no ${DESKTOP_ONLY_REGIONS.join(" or ")}`, async ({
  browser,
}, testInfo) => {
  const page = await openScreen({
    browser,
    testInfo,
    screen: "phone-today",
    theme: "light",
  });

  await expect(regionOf(page, "decision-band")).toBeVisible();
  for (const region of DESKTOP_ONLY_REGIONS)
    await expect(regionOf(page, region)).toHaveCount(0);
  await page.context().close();
});

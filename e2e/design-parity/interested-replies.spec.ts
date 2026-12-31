import { expect, test } from "@playwright/test";
import {
  expectRegionMatches,
  openScreen,
  seedParityData,
  type Theme,
} from "./parity";
import { regionOf } from "./storybook";

const REGION = "interested-replies";
const THEMES: Theme[] = ["light", "dark"];
const SEED_TIMEOUT_MS = 120_000;

test.beforeAll(() => {
  test.setTimeout(SEED_TIMEOUT_MS);
  seedParityData();
});

for (const theme of THEMES) {
  test(`${theme} today/${REGION} matches its reference`, async ({
    browser,
  }, testInfo) => {
    await expectRegionMatches({
      browser,
      testInfo,
      screen: "today",
      region: REGION,
      theme,
    });
  });
}

test(`phone-today shows no ${REGION}`, async ({ browser }, testInfo) => {
  const page = await openScreen({
    browser,
    testInfo,
    screen: "phone-today",
    theme: "light",
  });

  await expect(regionOf(page, "decision-band")).toBeVisible();
  await expect(regionOf(page, REGION)).toHaveCount(0);
  await page.context().close();
});

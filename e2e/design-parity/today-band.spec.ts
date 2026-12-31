import { expect, test } from "@playwright/test";
import {
  compareRegion,
  expectRegionMatches,
  openScreen,
  seedParityData,
  type Theme,
} from "./parity";
import { regionOf, setUpStorybook } from "./storybook";

const SEED_TIMEOUT_MS = 120_000;
const RELOAD_TIMEOUT_MS = 30_000;
const STORY_ID = "atomic-crm-dashboard-decisionband--nothing-pending";
const NOTHING_PENDING = "decision-band-when-nothing-is-pending";
const THEMES: Theme[] = ["light", "dark"];
const LIVE_REGIONS = [
  { screen: "today", region: "title" },
  { screen: "today", region: "decision-band" },
  { screen: "phone-today", region: "decision-band" },
];

test.beforeAll(() => {
  test.setTimeout(SEED_TIMEOUT_MS);
  seedParityData();
});

const { openStory } = setUpStorybook();

for (const theme of THEMES) {
  for (const { screen, region } of LIVE_REGIONS) {
    test(`${theme} ${screen}/${region} matches its reference`, async ({
      browser,
    }, testInfo) => {
      await expectRegionMatches({ browser, testInfo, screen, region, theme });
    });
  }

  test(`${theme} states/${NOTHING_PENDING} matches its reference`, async ({
    browser,
  }, testInfo) => {
    const options = { browser, testInfo, screen: "states", theme };
    const page = await openStory(options, STORY_ID, NOTHING_PENDING);

    await compareRegion({ ...options, page, region: NOTHING_PENDING });

    await page.context().close();
  });
}

for (const screen of ["today", "phone-today"]) {
  test(`${screen} shows the slim row once every draft is decided`, async ({
    browser,
  }, testInfo) => {
    const page = await openScreen({
      browser,
      testInfo,
      screen,
      theme: "light",
    });
    await page.route("**/rest/v1/crm_outreach_approval_state?*", (route) =>
      route.fulfill({ json: [] }),
    );

    await page.reload();

    await expect(regionOf(page, NOTHING_PENDING)).toBeVisible({
      timeout: RELOAD_TIMEOUT_MS,
    });
    await expect(regionOf(page, "decision-band")).toHaveCount(0);
    await page.context().close();
  });
}

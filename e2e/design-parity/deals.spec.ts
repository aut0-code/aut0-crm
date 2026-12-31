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
const SCREEN = "deals";
const THEMES: Theme[] = ["light", "dark"];
const COLUMNS = [
  "column-initial",
  "column-in-discussion",
  "column-won",
  "column-lost",
];
const REGIONS = ["title", "filters", ...COLUMNS, "side-section"];
const SPECIMEN_SCREEN = "states";
const DRAG_REGION = "dragging-to-a-stage-that-accepts-the-deal";
const DRAG_STORY_ID =
  "atomic-crm-deals-deal-list--dragging-to-a-stage-that-accepts-the-deal";
const DRAG_COMPANY = "Bayline Surgical";

test.beforeAll(() => {
  test.setTimeout(SEED_TIMEOUT_MS);
  seedParityData();
});

const { openStory } = setUpStorybook();

for (const theme of THEMES) {
  test(`the ${theme} board opens with nothing under the pointer`, async ({
    browser,
  }, testInfo) => {
    const page = await openScreen({ browser, testInfo, screen: SCREEN, theme });

    await expect(page.locator('[data-region^="column-"]')).toHaveCount(
      COLUMNS.length,
    );
    await expect(page.locator(":hover")).toHaveCount(0);
    await page.context().close();
  });

  for (const region of REGIONS) {
    test(`${theme} ${SCREEN}/${region} matches its reference`, async ({
      browser,
    }, testInfo) => {
      await expectRegionMatches({
        browser,
        testInfo,
        screen: SCREEN,
        region,
        theme,
      });
    });
  }

  test(`${theme} ${SPECIMEN_SCREEN}/${DRAG_REGION} matches its reference`, async ({
    browser,
  }, testInfo) => {
    const options = { browser, testInfo, screen: SPECIMEN_SCREEN, theme };
    const page = await openStory(options, DRAG_STORY_ID, DRAG_REGION);
    // The card loads its company after the region is already visible.
    await expect(regionOf(page, DRAG_REGION)).toContainText(DRAG_COMPANY);

    await compareRegion({ ...options, page, region: DRAG_REGION });

    await page.context().close();
  });
}

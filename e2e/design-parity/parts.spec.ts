import { test } from "@playwright/test";
import { compareRegion, type Theme } from "./parity";
import { setUpStorybook } from "./storybook";

const SHEETS = [
  {
    screen: "components",
    storyId: "redesign-parts--components",
    regions: [
      "segmented-control",
      "filters-unset-and-applied",
      "tabs",
      "agreement-progress-on-a-deal",
      "agreement-progress-on-a-deal-2",
    ],
  },
  {
    screen: "states",
    storyId: "redesign-parts--states",
    regions: [
      "loading-a-list",
      "no-contacts-yet",
      "filters-match-nothing",
      "a-list-did-not-load",
      "the-draft-changed-while-open",
      "a-recipient-is-blocked",
      "saved-with-undo",
    ],
  },
];
const THEMES: Theme[] = ["light", "dark"];

const { openStory } = setUpStorybook();

for (const theme of THEMES) {
  for (const { screen, storyId, regions } of SHEETS) {
    for (const region of regions) {
      test(`${theme} ${screen}/${region} matches its reference`, async ({
        browser,
      }, testInfo) => {
        const options = { browser, testInfo, screen, theme };
        const page = await openStory(options, storyId, region);

        await compareRegion({ ...options, page, region });

        await page.context().close();
      });
    }
  }
}

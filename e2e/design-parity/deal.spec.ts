import { expect, test } from "@playwright/test";
import { openSheet, sheetOf } from "./dealSheet";
import { compareRegion, seedParityData, type Theme } from "./parity";
import { setUpStorybook } from "./storybook";

const SEED_TIMEOUT_MS = 120_000;
const SCREEN = "deal";
const THEMES: Theme[] = ["light", "dark"];
const OWNED_REGIONS = [
  "sheet-header",
  "agreement-progress",
  "details",
  "participants",
  "notes",
];
const SPECIMEN_SCREEN = "components";
const SPECIMEN_REGION = "not-enough-to-estimate-yet";
const SPECIMEN_STORY_ID = "atomic-crm-deals-deal-show--not-enough-to-estimate";
const WIDTHS = [320, 390, 768, 1024, 1440, 1920];
const PHONE_BREAKPOINT = 768;
const SHEET_WIDTH = 600;

test.beforeAll(() => {
  test.setTimeout(SEED_TIMEOUT_MS);
  seedParityData();
});

const { openStory } = setUpStorybook();

for (const theme of THEMES) {
  for (const region of OWNED_REGIONS) {
    test(`${theme} ${SCREEN}/${region} matches its reference`, async ({
      browser,
    }, testInfo) => {
      const options = { browser, testInfo, screen: SCREEN, theme };
      const page = await openSheet(options);

      await compareRegion({ ...options, page, region });

      await page.context().close();
    });
  }

  test(`${theme} ${SPECIMEN_SCREEN}/${SPECIMEN_REGION} matches its reference`, async ({
    browser,
  }, testInfo) => {
    const options = { browser, testInfo, screen: SPECIMEN_SCREEN, theme };
    const page = await openStory(options, SPECIMEN_STORY_ID, SPECIMEN_REGION);

    await compareRegion({ ...options, page, region: SPECIMEN_REGION });

    await page.context().close();
  });
}

test("the deal sheet scrolls nothing sideways at any width", async ({
  browser,
}, testInfo) => {
  const page = await openSheet({
    browser,
    testInfo,
    screen: SCREEN,
    theme: "light",
  });

  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 844 });
    await expect(sheetOf(page).getByText("Orthopedics")).toBeVisible();
    await expect
      .poll(async () => (await sheetOf(page).boundingBox())?.width)
      .toBe(width < PHONE_BREAKPOINT ? width : SHEET_WIDTH);
    const tooWide = await page.evaluate(() =>
      [
        document.documentElement,
        ...document.querySelectorAll(
          '[data-region="sheet"], [data-region="sheet"] > *',
        ),
      ]
        .filter(({ scrollWidth, clientWidth }) => scrollWidth > clientWidth)
        .map(({ tagName, className }) => `${tagName} ${className}`),
    );
    expect(tooWide, `at ${width}px`).toEqual([]);
  }

  await page.context().close();
});

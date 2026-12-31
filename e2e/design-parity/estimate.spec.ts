import { expect, test } from "@playwright/test";
import { openSheet, sheetOf } from "./dealSheet";
import { compareRegion, seedParityData, type Theme } from "./parity";
import { regionOf, setUpStorybook } from "./storybook";

const SEED_TIMEOUT_MS = 120_000;
const SCREEN = "deal";
const THEMES: Theme[] = ["light", "dark"];
const OWNED_REGIONS = ["estimated-fees", "sheet"];
const SPECIMEN_SCREEN = "components";
const DIALOG_REGION = "edit-estimate-on-a-deal";
const DIALOG_STORY_ID = "atomic-crm-deals-deal-show--edit-estimate";
const WIDTHS = [320, 390, 768, 1024, 1440, 1920];
const PHONE_HEIGHT = 568;
const DIALOG_MAX_WIDTH = 720;
const DIALOG_MARGIN = 16;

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

  test(`${theme} ${SPECIMEN_SCREEN}/${DIALOG_REGION} matches its reference`, async ({
    browser,
  }, testInfo) => {
    const options = { browser, testInfo, screen: SPECIMEN_SCREEN, theme };
    const page = await openStory(options, DIALOG_STORY_ID, DIALOG_REGION);

    await compareRegion({ ...options, page, region: DIALOG_REGION });

    await page.context().close();
  });
}

test("the open estimate dialog fits every width and scrolls nothing sideways", async ({
  browser,
}, testInfo) => {
  const page = await openSheet({
    browser,
    testInfo,
    screen: SCREEN,
    theme: "light",
  });
  const dialog = regionOf(page, DIALOG_REGION);

  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: PHONE_HEIGHT });
    await sheetOf(page).getByRole("button", { name: "Edit estimate" }).click();
    await expect
      .poll(async () => (await dialog.boundingBox())?.width)
      .toBe(Math.min(width - 2 * DIALOG_MARGIN, DIALOG_MAX_WIDTH));
    const { y, height } = (await dialog.boundingBox())!;
    expect(y, `at ${width}px`).toBeGreaterThanOrEqual(0);
    expect(y + height, `at ${width}px`).toBeLessThanOrEqual(PHONE_HEIGHT);
    const tooWide = await page.evaluate(
      (region) =>
        [
          document.documentElement,
          ...document.querySelectorAll(
            `[data-region="${region}"], [data-region="${region}"] *`,
          ),
        ]
          .filter(
            ({ scrollWidth, clientWidth }) =>
              clientWidth > 0 && scrollWidth > clientWidth,
          )
          .map(({ tagName, className }) => `${tagName} ${className}`),
      DIALOG_REGION,
    );
    expect(tooWide, `at ${width}px`).toEqual([]);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();
  }

  await page.context().close();
});

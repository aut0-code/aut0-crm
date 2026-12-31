import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  compareRegion,
  openScreen,
  seedParityData,
  type Theme,
} from "./parity";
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

const sheetOf = (page: Page) =>
  page.getByRole("dialog", { name: "Summit Ortho pilot" });

const waitForSlideIn = async (sheet: Locator) => {
  // Until this attribute goes, the sheet is transparent and has no animation to wait for.
  await expect(sheet).not.toHaveAttribute("data-starting-style");
  await sheet.evaluate((element) =>
    Promise.all(element.getAnimations().map(({ finished }) => finished)),
  );
};

const openSheet = async (options: Parameters<typeof openScreen>[0]) => {
  const page = await openScreen({ ...options, route: "/deals" });
  await page.getByRole("button", { name: /Summit Ortho pilot/ }).click();
  const sheet = sheetOf(page);
  await expect(sheet.getByText("Orthopedics")).toBeVisible();
  await expect(sheet.getByText("15% of wins")).toBeVisible();
  await expect(sheet.getByText("About $91K a year")).toBeVisible();
  await expect(sheet.locator('[data-region="details"]')).toContainText(
    "Meridian Claims Law, NSA disputes",
  );
  await expect(
    sheet.getByText("Wants the agreement to name both locations."),
  ).toBeVisible();
  await expect(
    sheet.getByText("Won needs a signature date and evidence."),
  ).toBeVisible();
  await expect(sheet.getByText("Lena Ortiz")).toBeVisible();
  await expect(sheet.getByText("Tomas Berg")).toBeVisible();
  await expect(sheet.locator('[data-slot="skeleton"]')).toHaveCount(0);
  await waitForSlideIn(sheet);
  return page;
};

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

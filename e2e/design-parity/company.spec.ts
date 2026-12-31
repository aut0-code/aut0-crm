import { expect, type Page, test } from "@playwright/test";
import {
  compareRegion,
  findSummitRoute,
  openScreen,
  seedParityData,
  type Theme,
} from "./parity";
import { regionOf, setUpStorybook } from "./storybook";

const SCREEN = "company";
const SPECIMEN_SCREEN = "components";
const SPECIMEN_REGION = "not-known-yet";
const SPECIMEN_STORY_ID =
  "atomic-crm-companies-current-vendor-card--not-known-yet";
const OWNED_REGIONS = [
  "header",
  "tabs",
  "contacts",
  "deals",
  "current-vendor",
  "details",
  "about",
];
const PHONE_REGIONS = [...OWNED_REGIONS, "activity"];
const PHONE_WIDTHS = [390, 320];
const THEMES: Theme[] = ["light", "dark"];
const SEED_TIMEOUT_MS = 120_000;

const sidewaysOverflowOf = (page: Page) =>
  page.evaluate(() => {
    const { scrollWidth, clientWidth } = document.documentElement;
    return scrollWidth - clientWidth;
  });

const expectOneColumn = async (page: Page, width: number) => {
  let previousBottom = 0;
  const lefts = new Set<number>();
  for (const region of PHONE_REGIONS) {
    const { x, y, height } = (await regionOf(page, region).boundingBox())!;
    expect(y, `${region} at ${width}px`).toBeGreaterThanOrEqual(previousBottom);
    previousBottom = y + height;
    lefts.add(x);
  }
  expect(lefts.size, `left edges at ${width}px`).toBe(1);
};

test.describe("the Overview of a provider", () => {
  test.beforeAll(() => {
    test.setTimeout(SEED_TIMEOUT_MS);
    seedParityData();
  });

  for (const theme of THEMES) {
    test(`matches the ${theme} reference in every owned region`, async ({
      browser,
    }, testInfo) => {
      const route = await findSummitRoute(browser, testInfo);
      const options = { browser, testInfo, screen: SCREEN, theme };
      const page = await openScreen({ ...options, route });

      const differences: string[] = [];
      for (const region of OWNED_REGIONS) {
        await compareRegion({ ...options, page, region }).catch(
          ({ message }: Error) => differences.push(message),
        );
      }

      expect(differences).toEqual([]);
      await page.context().close();
    });
  }

  test("stacks in one column on a phone without sideways scroll", async ({
    browser,
  }, testInfo) => {
    const route = await findSummitRoute(browser, testInfo);
    const page = await openScreen({
      browser,
      testInfo,
      screen: SCREEN,
      theme: "light",
      route,
    });

    for (const width of PHONE_WIDTHS) {
      await page.setViewportSize({ width, height: 844 });
      await expect(
        page.getByRole("button", { name: "Back to list" }),
      ).toBeVisible();
      for (const region of PHONE_REGIONS) {
        await expect(regionOf(page, region)).toBeVisible();
      }

      await expectOneColumn(page, width);
      expect(await sidewaysOverflowOf(page)).toBeLessThanOrEqual(0);
    }

    await page.context().close();
  });
});

test.describe("the vendor card without a vendor", () => {
  const { openStory } = setUpStorybook();

  for (const theme of THEMES) {
    test(`matches the ${theme} reference`, async ({ browser }, testInfo) => {
      const options = { browser, testInfo, screen: SPECIMEN_SCREEN, theme };
      const page = await openStory(options, SPECIMEN_STORY_ID, SPECIMEN_REGION);

      await compareRegion({ ...options, page, region: SPECIMEN_REGION });

      await page.context().close();
    });
  }
});

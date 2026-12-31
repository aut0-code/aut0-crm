import { expect, test } from "@playwright/test";
import {
  compareRegion,
  findCompanyRoute,
  openScreen,
  seedParityData,
  type Theme,
} from "./parity";
import { regionOf } from "./storybook";

const SCREEN = "rcm-company";
const COMPANY = /Clearpath RCM/;
const OWNED_REGIONS = [
  "header",
  "tabs",
  "contacts",
  "deals",
  "providers-using",
  "details",
];
const WIDTHS = [320, 390, 768, 1920];
const THEMES: Theme[] = ["light", "dark"];
const SEED_TIMEOUT_MS = 120_000;

test.beforeAll(() => {
  test.setTimeout(SEED_TIMEOUT_MS);
  seedParityData();
});

for (const theme of THEMES) {
  test(`the RCM company matches the ${theme} reference in every owned region`, async ({
    browser,
  }, testInfo) => {
    const route = await findCompanyRoute(browser, testInfo, COMPANY);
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

test("the RCM company does not scroll sideways at any width", async ({
  browser,
}, testInfo) => {
  const route = await findCompanyRoute(browser, testInfo, COMPANY);
  const page = await openScreen({
    browser,
    testInfo,
    screen: SCREEN,
    theme: "light",
    route,
  });

  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 844 });
    await expect(regionOf(page, "providers-using")).toBeVisible();

    const overflow = await page.evaluate(() => {
      const { scrollWidth, clientWidth } = document.documentElement;
      return scrollWidth - clientWidth;
    });
    expect(overflow, `sideways scroll at ${width}px`).toBeLessThanOrEqual(0);
  }

  await page.context().close();
});

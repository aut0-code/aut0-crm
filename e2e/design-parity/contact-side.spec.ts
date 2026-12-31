import { expect, test } from "@playwright/test";
import {
  compareRegion,
  openScreen,
  REGIONS,
  seedParityData,
  type Theme,
} from "./parity";
import { regionOf } from "./storybook";

const SCREEN = "contact";
const REGION = "side-section";
const THEMES: Theme[] = ["light", "dark"];
const SECTION_LINKS = [
  "Lena Ortiz",
  "Priya Nair",
  "Marcus Webb",
  "Back to the list",
];
const SEED_TIMEOUT_MS = 120_000;
const LOAD_TIMEOUT_MS = 30_000;

test.beforeAll(() => {
  test.setTimeout(SEED_TIMEOUT_MS);
  seedParityData();
});

for (const theme of THEMES) {
  test(`${theme} ${SCREEN}/${REGION} matches its reference`, async ({
    browser,
  }, testInfo) => {
    const options = { browser, testInfo, screen: SCREEN, theme };
    const page = await openScreen({
      ...options,
      route: "/contacts?perPage=9",
    });
    const section = regionOf(page, REGION);
    await section.getByRole("button", { name: "Hot", exact: true }).click();
    await expect(page).toHaveURL(/status/);
    await page
      .getByRole("main")
      .getByRole("link", { name: /Lena Ortiz/ })
      .first()
      .click();
    await expect(section.getByRole("link")).toContainText(SECTION_LINKS, {
      timeout: LOAD_TIMEOUT_MS,
    });
    await expect(section.locator('[data-slot="skeleton"]')).toHaveCount(0);
    // The pointer rests where the contact was in the list.
    await page.mouse.move(0, REGIONS[SCREEN].viewport[1] - 1);
    await page.evaluate(() => document.fonts.ready);

    await compareRegion({ ...options, page, region: REGION });

    await page.context().close();
  });
}

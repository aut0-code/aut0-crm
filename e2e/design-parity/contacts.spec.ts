import { expect, test } from "@playwright/test";
import {
  expectRegionMatches,
  openScreen,
  seedParityData,
  type Theme,
} from "./parity";

const SEED_TIMEOUT_MS = 120_000;
const SCREENS = ["contacts", "contacts-filtered"];
const REGIONS = ["side-section", "table"];
const THEMES: Theme[] = ["light", "dark"];

test.beforeAll(() => {
  test.setTimeout(SEED_TIMEOUT_MS);
  seedParityData();
});

test("contacts opens as Riley Chen with the records of the reference images", async ({
  browser,
}, testInfo) => {
  const page = await openScreen({
    browser,
    testInfo,
    screen: "contacts",
    theme: "light",
  });

  const contacts = page.locator('a[href*="/contacts/"][href$="/show"]');
  await expect(contacts.nth(0)).toContainText("Lena Ortiz");
  await expect(contacts.nth(1)).toContainText("Priya Nair");
  await expect(contacts.nth(2)).toContainText("Marcus Webb");
  await expect(page.getByText("1-9 of 214")).toBeVisible();
  // A row under the pointer is tinted, and the reference images show none.
  await expect(page.locator("#main-content :hover")).toHaveCount(0);

  await page.getByRole("button", { name: "Riley Chen" }).click();
  await expect(page.getByRole("menu").getByText("Riley Chen")).toBeVisible();
  await page.context().close();
});

for (const screen of SCREENS) {
  for (const region of REGIONS) {
    for (const theme of THEMES) {
      test(`${theme} ${screen}/${region} matches its reference`, async ({
        browser,
      }, testInfo) => {
        await expectRegionMatches({ browser, testInfo, screen, region, theme });
      });
    }
  }
}

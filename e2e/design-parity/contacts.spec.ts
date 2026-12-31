import { expect, test } from "@playwright/test";
import {
  expectRegionMatches,
  openScreen,
  seedParityData,
  type Theme,
} from "./parity";

const SEED_TIMEOUT_MS = 120_000;
const REGIONS = {
  contacts: ["side-section", "title", "filters", "table", "pager"],
  "contacts-filtered": ["side-section", "title", "table", "pager"],
};
const PHONE_WIDTHS = [320, 390];
const TABLE_WIDTHS = [768, 1024, 1440, 1920];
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
  await expect(page.getByText("1 to 9 of 214 contacts")).toBeVisible();
  // A row under the pointer is tinted, and the reference images show none.
  await expect(page.locator(":hover")).toHaveCount(0);

  await page.getByRole("button", { name: "Riley Chen" }).click();
  await expect(page.getByRole("menu").getByText("Riley Chen")).toBeVisible();
  await page.context().close();
});

test("contacts never scrolls sideways", async ({ browser }, testInfo) => {
  const page = await openScreen({
    browser,
    testInfo,
    screen: "contacts",
    theme: "light",
  });
  const table = page.getByRole("table", { name: "Contacts" });
  const firstContact = page
    .getByRole("main")
    .getByRole("link", { name: /Lena Ortiz/ });

  for (const width of [...TABLE_WIDTHS, ...PHONE_WIDTHS]) {
    await page.setViewportSize({ width, height: 960 });
    await expect(table).toHaveCount(TABLE_WIDTHS.includes(width) ? 1 : 0);
    await expect(firstContact).toBeVisible();
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const { scrollWidth, clientWidth } = document.documentElement;
            return scrollWidth - clientWidth;
          }),
        { message: `sideways overflow at ${width}px` },
      )
      .toBeLessThanOrEqual(0);
  }
  await page.context().close();
});

for (const [screen, regions] of Object.entries(REGIONS)) {
  for (const region of regions) {
    for (const theme of THEMES) {
      test(`${theme} ${screen}/${region} matches its reference`, async ({
        browser,
      }, testInfo) => {
        await expectRegionMatches({ browser, testInfo, screen, region, theme });
      });
    }
  }
}

import { expect, type Page, test } from "@playwright/test";
import {
  compareRegion,
  openScreen,
  seedParityData,
  type Theme,
} from "./parity";

const SCREEN = "today";
const REGION = "side-section";
const THEMES: Theme[] = ["light", "dark"];
const OPENED_IN_ORDER = [
  "Dana Ruiz",
  "Owen Blake",
  "Priya Nair",
  "Marcus Webb",
  "Lena Ortiz",
];
const SEED_TIMEOUT_MS = 120_000;
const LOAD_TIMEOUT_MS = 30_000;

test.beforeAll(() => {
  test.setTimeout(SEED_TIMEOUT_MS);
  seedParityData();
});

const contactLink = (page: Page, name: string) =>
  page
    .locator('main a[href*="/contacts/"][href$="/show"]')
    .filter({ hasText: name });

const goToRoute = (page: Page, route: string) =>
  page.goto(new URL(route, page.url()).href);

const openContacts = async (page: Page) => {
  const routes: string[] = [];
  for (const name of OPENED_IN_ORDER)
    routes.push((await contactLink(page, name).getAttribute("href"))!);

  for (const [index, name] of OPENED_IN_ORDER.entries()) {
    await goToRoute(page, routes[index]);
    await expect(page.getByRole("heading", { name, exact: true })).toBeVisible({
      timeout: LOAD_TIMEOUT_MS,
    });
  }
};

for (const theme of THEMES) {
  test(`${theme} ${SCREEN}/${REGION} matches its reference`, async ({
    browser,
  }, testInfo) => {
    const options = { browser, testInfo, screen: SCREEN, theme };
    const page = await openScreen({
      ...options,
      route: "/contacts?perPage=9",
    });
    await openContacts(page);
    await goToRoute(page, "#/");
    const section = page.locator(`[data-region="${REGION}"]`);
    await expect(section.getByRole("link")).toContainText(
      OPENED_IN_ORDER.toReversed(),
      { timeout: LOAD_TIMEOUT_MS },
    );
    await expect(section.locator('[data-slot="skeleton"]')).toHaveCount(0);
    await page.evaluate(() => document.fonts.ready);

    await compareRegion({ ...options, page, region: REGION });

    await page.context().close();
  });
}

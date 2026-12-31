import { expect, test } from "@playwright/test";
import {
  compareRegion,
  expectRegionMatches,
  openScreen,
  seedParityData,
  startClock,
  type Theme,
} from "./parity";
import { regionOf, setUpStorybook } from "./storybook";

const SEED_TIMEOUT_MS = 120_000;
const RELOAD_TIMEOUT_MS = 30_000;
const REGIONS = {
  contacts: ["side-section", "title", "filters", "table", "pager"],
  "contacts-filtered": ["side-section", "title", "table", "pager"],
};
const SPECIMEN_SCREEN = "states";
const SPECIMEN_STORY_ID =
  "atomic-crm-contacts-contact-list-states--on-the-states-board";
const NO_CONTACTS = "no-contacts-yet";
const NO_MATCH = "filters-match-nothing";
const SELECTION_BAR = "contacts-selected-floats-at-the-bottom-of-the-li";
const PHONE_WIDTHS = [320, 390];
const TABLE_WIDTHS = [768, 1024, 1440, 1920];
const THEMES: Theme[] = ["light", "dark"];

test.beforeAll(() => {
  test.setTimeout(SEED_TIMEOUT_MS);
  seedParityData();
});

const { openStory } = setUpStorybook();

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

for (const theme of THEMES) {
  for (const region of [NO_CONTACTS, NO_MATCH, SELECTION_BAR]) {
    test(`${theme} ${SPECIMEN_SCREEN}/${region} matches its reference`, async ({
      browser,
    }, testInfo) => {
      const options = { browser, testInfo, screen: SPECIMEN_SCREEN, theme };
      const page = await openStory(options, SPECIMEN_STORY_ID, region);

      await compareRegion({ ...options, page, region });

      await page.context().close();
    });
  }
}

test("the list shows each state in place of its rows", async ({
  browser,
}, testInfo) => {
  const page = await openScreen({
    browser,
    testInfo,
    screen: "contacts",
    theme: "light",
  });
  for (const name of [/Lena Ortiz/, /Priya Nair/, /Marcus Webb/]) {
    await page.getByRole("checkbox", { name }).press("Space");
  }
  await expect(regionOf(page, SELECTION_BAR)).toContainText("3 selected");
  await expect(regionOf(page, SELECTION_BAR)).toBeInViewport({ ratio: 1 });

  await startClock(page);
  await page.getByPlaceholder("Search contacts").fill("UnmatchedQuery");
  await expect(regionOf(page, NO_MATCH)).toBeVisible();

  await page.getByRole("button", { name: "Clear filters" }).press("Enter");
  await expect(page.getByText("1 to 9 of 214 contacts")).toBeVisible();

  await page.route("**/rest/v1/contacts_summary?*", (route) =>
    route.fulfill({
      json: [],
      headers: {
        "content-range": "*/0",
        "access-control-allow-origin": "*",
        "access-control-expose-headers": "content-range",
      },
    }),
  );
  await page.reload();
  await expect(regionOf(page, NO_CONTACTS)).toBeVisible({
    timeout: RELOAD_TIMEOUT_MS,
  });
  await page.context().close();
});

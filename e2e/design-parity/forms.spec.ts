import { type Browser, expect, test, type TestInfo } from "@playwright/test";
import { compareRegion, openScreen, seedParityData } from "./parity";
import { regionOf, setUpStorybook } from "./storybook";

const SEED_TIMEOUT_MS = 120_000;
const SCREEN = "contact-form";
const STORY_ID = "redesign-contact-form--drawn";

const { openStory } = setUpStorybook();

const openContacts = (browser: Browser, testInfo: TestInfo) =>
  openScreen({ browser, testInfo, screen: "contacts", theme: "light" });

const findLenaRoute = async (browser: Browser, testInfo: TestInfo) => {
  const page = await openContacts(browser, testInfo);
  const href = await page
    .locator('a[href*="/contacts/"][href$="/show"]', { hasText: "Lena Ortiz" })
    .getAttribute("href");
  await page.context().close();
  return href!.replace(/^#/, "").replace(/\/show$/, "");
};

for (const theme of ["light", "dark"] as const) {
  test(`the drawn contact form matches the ${theme} reference`, async ({
    browser,
  }, testInfo) => {
    const options = { browser, testInfo, screen: SCREEN, theme };

    const page = await openStory(options, STORY_ID, "form");

    await compareRegion({ ...options, page, region: "form" });
    await page.context().close();
  });
}

test.describe("on the running app", () => {
  test.beforeAll(() => {
    test.setTimeout(SEED_TIMEOUT_MS);
    seedParityData();
  });

  for (const theme of ["light", "dark"] as const) {
    test(`the title of the contact form matches the ${theme} reference`, async ({
      browser,
    }, testInfo) => {
      const route = await findLenaRoute(browser, testInfo);
      const options = { browser, testInfo, screen: SCREEN, theme };

      const page = await openScreen({ ...options, route });

      await expect(regionOf(page, "title").getByRole("heading")).toHaveText(
        "Edit contact",
      );
      await compareRegion({ ...options, page, region: "title" });
      await page.context().close();
    });
  }

  test("a new contact opens under a title of the same style", async ({
    browser,
  }, testInfo) => {
    const page = await openContacts(browser, testInfo);

    await page.locator('a[href="#/contacts/create"]').click();

    const heading = regionOf(page, "title").getByRole("heading", { level: 1 });
    await expect(heading).toHaveText("New contact");
    await expect(heading).toHaveCSS("font-size", "30px");
    await expect(heading).toHaveCSS("font-weight", "600");
    await expect(heading).toHaveCSS("line-height", "34.5px");
    await page.context().close();
  });
});

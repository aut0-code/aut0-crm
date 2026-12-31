import { type Browser, expect, test, type TestInfo } from "@playwright/test";
import {
  compareRegion,
  openScreen,
  REGIONS,
  seedParityData,
  type Theme,
} from "./parity";
import { regionOf } from "./storybook";

const SCREEN = "phone-contact";
const THEMES: Theme[] = ["light", "dark"];
const SEED_TIMEOUT_MS = 120_000;
const PHONE_WIDTHS = [320, 390, 767];
const TABS = ["Timeline", "Follow-ups 2", "Details"];

test.beforeAll(() => {
  test.setTimeout(SEED_TIMEOUT_MS);
  seedParityData();
});

const openLena = async (browser: Browser, testInfo: TestInfo, theme: Theme) => {
  const page = await openScreen({
    browser,
    testInfo,
    screen: SCREEN,
    theme,
    route: "/contacts?perPage=9",
  });
  // A click would leave the pointer there, and the record would show a hover style.
  await page
    .getByRole("main")
    .getByRole("link", { name: /Lena Ortiz/ })
    .press("Enter");
  await expect(page.getByRole("main")).toContainText(
    "Orthopedic surgery, Summit Ortho",
  );
  // Both wait for the restriction check, and look different until it is done.
  await expect(
    page.getByRole("button", { name: "Compose draft" }),
  ).toBeEnabled();
  await expect(page.getByRole("link", { name: "Call" })).toBeVisible();
  await expect(regionOf(page, "timeline").getByRole("listitem")).toHaveText([
    /^Lena Ortiz replied by email.*Meeting accepted$/,
    /^Sam Patel added a note/,
    /^Sam Patel prepared a draft.*Pending approval$/,
    /^Riley Chen called/,
    /^Riley Chen added the deal Summit Ortho pilot/,
  ]);
  return page;
};

for (const theme of THEMES) {
  test(`${theme} ${SCREEN} matches its reference`, async ({
    browser,
  }, testInfo) => {
    const page = await openLena(browser, testInfo, theme);
    const options = { page, testInfo, screen: SCREEN, theme };

    for (const region of Object.keys(REGIONS[SCREEN].regions)) {
      await compareRegion({ ...options, region });
    }
    await compareRegion(options);
    await page.context().close();
  });
}

test("no tab of a contact scrolls sideways on a phone", async ({
  browser,
}, testInfo) => {
  const page = await openLena(browser, testInfo, "light");

  for (const width of PHONE_WIDTHS) {
    await page.setViewportSize({ width, height: 844 });
    for (const name of TABS) {
      await page.getByRole("tab", { name }).click();
      for (const selector of ["html", "main"]) {
        await expect
          .poll(() =>
            page
              .locator(selector)
              .evaluate(
                ({ scrollWidth, clientWidth }) => scrollWidth - clientWidth,
              ),
          )
          .toBeLessThanOrEqual(0);
      }
    }
  }
  await page.context().close();
});

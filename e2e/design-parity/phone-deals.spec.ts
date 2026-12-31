import { type Browser, expect, type TestInfo, test } from "@playwright/test";
import {
  compareRegion,
  openScreen,
  REGIONS,
  seedParityData,
  type Theme,
} from "./parity";

const SEED_TIMEOUT_MS = 120_000;
const THEMES: Theme[] = ["light", "dark"];
const SCREEN = "phone-deals";
const PHONE_WIDTHS = [320, 390, 767];
const WIDTHS = [...PHONE_WIDTHS, 768, 1024, 1440, 1920];
const HEIGHT = 844;

test.beforeAll(() => {
  test.setTimeout(SEED_TIMEOUT_MS);
  seedParityData();
});

const open = (
  browser: Browser,
  testInfo: TestInfo,
  { theme = "light", route }: { theme?: Theme; route?: string } = {},
) => openScreen({ browser, testInfo, screen: SCREEN, theme, route });

for (const theme of THEMES) {
  for (const region of Object.keys(REGIONS[SCREEN].regions)) {
    test(`the ${region} matches the reference in ${theme}`, async ({
      browser,
    }, testInfo) => {
      const page = await open(browser, testInfo, { theme });
      await compareRegion({ page, testInfo, screen: SCREEN, region, theme });
      await page.context().close();
    });
  }

  test(`the whole screen matches the reference in ${theme}`, async ({
    browser,
  }, testInfo) => {
    const page = await open(browser, testInfo, { theme });
    await compareRegion({ page, testInfo, screen: SCREEN, theme });
    await page.context().close();
  });
}

test("shows one stage at a time and returns to it from a deal", async ({
  browser,
}, testInfo) => {
  const page = await open(browser, testInfo, { route: "/more" });
  const main = page.getByRole("main");
  await main.getByRole("link", { name: /^Deals/ }).click();
  await expect(main.getByText("3 deals, est. $306K a year")).toBeVisible();

  await main.getByRole("button", { name: "Lost 2" }).click();
  await expect(main.getByText("2 deals, no longer counted")).toBeVisible();
  await expect(main.getByRole("link")).toHaveCount(2);
  await main.getByRole("button", { name: "Won 3" }).click();
  await expect(main.getByText("3 deals, est. $207K a year")).toBeVisible();
  await main.getByRole("link").first().click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.goBack();

  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page).toHaveURL(/#\/deals\?stage=won$/);
  await expect(main.getByRole("button", { name: "Won 3" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.context().close();
});

test("filters by company, category and my deals in the bottom sheet", async ({
  browser,
}, testInfo) => {
  const page = await open(browser, testInfo);
  const main = page.getByRole("main");
  await page.getByRole("button", { name: "Filter deals" }).click();
  const sheet = page.getByRole("dialog", { name: "Filter deals" });
  await expect(sheet.getByRole("button", { name: "Category" })).toBeVisible();
  await expect(sheet.getByRole("button", { name: "My deals" })).toBeVisible();

  await sheet.getByRole("button", { name: "Company" }).click();
  await page.getByRole("option", { name: "Bayline Surgical" }).click();
  await sheet.getByRole("button", { name: "Confirm" }).click();

  await expect(
    main.getByRole("heading", { name: "No deals in this stage" }),
  ).toBeVisible();
  await main.getByRole("button", { name: "Initial 1" }).click();
  await expect(
    main.getByRole("link", { name: /^Bayline group rollout/ }),
  ).toBeVisible();
  await page.context().close();
});

test("scrolls nothing sideways at any width", async ({ browser }, testInfo) => {
  const page = await open(browser, testInfo);

  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: HEIGHT });
    const isPhone = PHONE_WIDTHS.includes(width);
    await expect(page.locator('[data-region="stage-switch"]')).toHaveCount(
      isPhone ? 1 : 0,
    );
    await expect(page.getByText("Summit Ortho pilot")).toBeVisible();
    const tooWide = await page.evaluate(() =>
      [document.documentElement, ...document.querySelectorAll("main")]
        .filter(({ scrollWidth, clientWidth }) => scrollWidth > clientWidth)
        .map(({ tagName }) => tagName),
    );
    expect(tooWide, `at ${width} px`).toEqual([]);
  }
  await page.context().close();
});

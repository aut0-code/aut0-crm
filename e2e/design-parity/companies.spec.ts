import { expect, test } from "@playwright/test";
import {
  expectRegionMatches,
  openScreen,
  seedParityData,
  type Theme,
} from "./parity";

const SEED_TIMEOUT_MS = 120_000;
const THEMES: Theme[] = ["light", "dark"];
const REGIONS = ["title", "filters", "table", "pager", "side-section"];
const PHONE_WIDTHS = [320, 390];
const TABLE_WIDTHS = [768, 1024, 1440, 1920];

test.beforeAll(() => {
  test.setTimeout(SEED_TIMEOUT_MS);
  seedParityData();
});

test("companies says what each company is and who bills for it", async ({
  browser,
}, testInfo) => {
  const page = await openScreen({
    browser,
    testInfo,
    screen: "companies",
    theme: "light",
  });

  await expect(
    page.getByText("54 providers and 7 RCM companies"),
  ).toBeVisible();
  const table = page.getByRole("table", { name: "Companies" });
  const names = table.getByRole("rowheader");
  await expect(names).toHaveCount(9);
  await expect(names.first()).toContainText("Alder Spine Center");
  await expect(names.last()).toContainText("Summit Ortho");
  await expect(page.getByText("1 to 9 of 61 companies")).toBeVisible();
  await expect(table.getByRole("cell").getByRole("link")).toHaveCount(0);
  await page.context().close();
});

test("companies keeps its side menu filters off the page", async ({
  browser,
}, testInfo) => {
  const page = await openScreen({
    browser,
    testInfo,
    screen: "companies",
    theme: "light",
  });
  const me = { name: "Me", exact: true };

  await expect(
    page.locator('[data-region="side-section"]').getByRole("button", me),
  ).toBeVisible();
  await expect(page.getByRole("main").getByRole("button", me)).toHaveCount(0);
  await page.context().close();
});

test("companies never scrolls sideways", async ({ browser }, testInfo) => {
  const page = await openScreen({
    browser,
    testInfo,
    screen: "companies",
    theme: "light",
  });
  const table = page.getByRole("table", { name: "Companies" });
  const firstCompany = page
    .getByRole("main")
    .getByRole("link", { name: /Alder Spine Center/ });
  const expectNoSidewaysScroll = (width: number) =>
    expect
      .poll(
        () =>
          page.evaluate(() => {
            const { scrollWidth, clientWidth } = document.documentElement;
            return scrollWidth - clientWidth;
          }),
        { message: `sideways overflow at ${width}px` },
      )
      .toBeLessThanOrEqual(0);

  for (const width of TABLE_WIDTHS) {
    await page.setViewportSize({ width, height: 960 });
    await expect(table).toBeVisible();
    await expect(firstCompany).toBeVisible();
    await expectNoSidewaysScroll(width);
  }
  for (const width of PHONE_WIDTHS) {
    await page.setViewportSize({ width, height: 960 });
    await expect(table).toHaveCount(0);
    await expect(firstCompany).toBeVisible();
    await expectNoSidewaysScroll(width);
  }
  await page.context().close();
});

for (const theme of THEMES) {
  test(`the ${theme} screen opens with nothing under the pointer`, async ({
    browser,
  }, testInfo) => {
    const page = await openScreen({
      browser,
      testInfo,
      screen: "companies",
      theme,
    });

    await expect(page.getByRole("table", { name: "Companies" })).toBeVisible();
    await expect(page.locator(":hover")).toHaveCount(0);
    await page.context().close();
  });

  for (const region of REGIONS) {
    test(`${theme} companies/${region} matches its reference`, async ({
      browser,
    }, testInfo) => {
      await expectRegionMatches({
        browser,
        testInfo,
        screen: "companies",
        region,
        theme,
      });
    });
  }
}

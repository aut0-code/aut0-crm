import { expect, test } from "@playwright/test";
import {
  compareRegion,
  expectRegionMatches,
  openScreen,
  seedParityData,
  type Theme,
} from "./parity";

const SEED_TIMEOUT_MS = 120_000;
const THEMES: Theme[] = ["light", "dark"];
const REGIONS = ["title", "filters", "table", "pager"];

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

  test(`companies shows its filters in the side menu of the ${theme} reference`, async ({
    browser,
  }, testInfo) => {
    const screen = { screen: "companies", theme } as const;
    const page = await openScreen({ browser, testInfo, ...screen });

    await compareRegion({
      page,
      testInfo,
      region: "side-section",
      ...screen,
    });
    await expect(
      page.getByRole("main").getByRole("button", { name: "Me", exact: true }),
    ).toHaveCount(0);
    await page.context().close();
  });
}

import { expect, test } from "@playwright/test";
import {
  compareRegion,
  openScreen,
  seedParityData,
  type Theme,
} from "./parity";

const SEED_TIMEOUT_MS = 120_000;
const THEMES: Theme[] = ["light", "dark"];

test.beforeAll(() => {
  test.setTimeout(SEED_TIMEOUT_MS);
  seedParityData();
});

for (const theme of THEMES) {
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

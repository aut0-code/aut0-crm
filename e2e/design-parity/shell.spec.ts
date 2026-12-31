import { type Browser, expect, test, type TestInfo } from "@playwright/test";
import { compareRegion, openScreen, seedParityData } from "./parity";

const SEED_TIMEOUT_MS = 120_000;

const findSummitRoute = async (browser: Browser, testInfo: TestInfo) => {
  const page = await openScreen({
    browser,
    testInfo,
    screen: "companies",
    theme: "light",
  });
  const href = await page
    .getByRole("link", { name: /Summit Ortho/ })
    .getAttribute("href");
  await page.context().close();
  return href!.replace(/^#/, "");
};

test.beforeAll(() => {
  test.setTimeout(SEED_TIMEOUT_MS);
  seedParityData();
});

for (const theme of ["light", "dark"] as const) {
  test(`the top bar of Today matches the ${theme} reference`, async ({
    browser,
  }, testInfo) => {
    const screen = "today";
    const page = await openScreen({ browser, testInfo, screen, theme });

    await compareRegion({ page, testInfo, screen, region: "topbar", theme });
    await page.context().close();
  });

  test(`the shell of a company record matches the ${theme} reference`, async ({
    browser,
  }, testInfo) => {
    const screen = "company";
    const route = await findSummitRoute(browser, testInfo);

    const page = await openScreen({ browser, testInfo, screen, theme, route });

    await expect(
      page.locator('[data-region="topbar"] [aria-current="page"]'),
    ).toHaveText("Summit Ortho");
    for (const region of ["sidebar", "topbar"]) {
      await compareRegion({ page, testInfo, screen, region, theme });
    }
    await page.context().close();
  });
}

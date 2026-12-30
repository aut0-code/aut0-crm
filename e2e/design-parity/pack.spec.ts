import { existsSync } from "node:fs";
import path from "node:path";
import { expect, type Locator, test } from "@playwright/test";
import { compareRegion, openBoard, PACK, REGIONS, type Theme } from "./parity";

const THEMES: Theme[] = ["light", "dark"];
const BOARDS = THEMES.flatMap((theme) =>
  Object.keys(REGIONS)
    .filter((screen) =>
      existsSync(path.join(PACK, `boards/${theme}/${screen}.html`)),
    )
    .map((screen) => ({ theme, screen })),
);

test.afterEach(async ({ browser }) => {
  await Promise.all(browser.contexts().map((context) => context.close()));
});

for (const { theme, screen } of BOARDS) {
  test(`${theme}/${screen} board matches its reference`, async ({
    browser,
  }, testInfo) => {
    const page = await openBoard({ browser, testInfo, screen, theme });

    await compareRegion({ page, testInfo, screen, theme });
    for (const region of Object.keys(REGIONS[screen].regions))
      await compareRegion({ page, testInfo, screen, region, theme });
  });
}

const CHANGES: Record<string, (name: Locator) => Promise<void>> = {
  "one changed color": (name) =>
    name.evaluate((element) => {
      element.style.color = "#c0392b";
    }),
  "a 1 px shift": (name) =>
    name.evaluate((element) => {
      element.style.transform = "translateY(1px)";
    }),
  "one changed word": (name) =>
    name.evaluate((element) => {
      element.textContent = "Lena Montgomery";
    }),
};

for (const [change, apply] of Object.entries(CHANGES)) {
  test(`a board with ${change} fails with its images attached`, async ({
    browser,
  }, testInfo) => {
    const board = { screen: "contacts", theme: "light" } as const;
    const page = await openBoard({ browser, testInfo, ...board });
    await apply(page.getByText("Lena Ortiz", { exact: true }));

    const comparison = compareRegion({
      page,
      testInfo,
      region: "table",
      ...board,
    });

    await expect(comparison).rejects.toThrow(/% of pixels changed$/);
    expect(testInfo.attachments.map(({ name }) => name)).toEqual([
      "actual",
      "reference",
      "diff",
    ]);
  });
}

for (const theme of THEMES) {
  test(`${theme}: a region 1 px wider than the screen fails with its images attached`, async ({
    browser,
  }, testInfo) => {
    const board = { screen: "phone-contacts", region: "list", theme };
    const page = await openBoard({ browser, testInfo, ...board });
    await compareRegion({ page, testInfo, ...board });
    await page.locator('[data-region="list"]').evaluate((element) => {
      Object.assign(element.style, {
        boxSizing: "border-box",
        width: "391px",
        paddingRight: "1px",
      });
    });

    const comparison = compareRegion({ page, testInfo, ...board });

    await expect(comparison).rejects.toThrow(/size 391x603, expected 390x603$/);
    expect(testInfo.attachments.map(({ name }) => name)).toEqual([
      "actual",
      "reference",
      "diff",
    ]);
  });
}

import { type Browser, expect, test, type TestInfo } from "@playwright/test";
import {
  compareRegion,
  openScreen,
  REGIONS,
  seedParityData,
  type Theme,
} from "./parity";
import { regionOf } from "./storybook";

const SEED_TIMEOUT_MS = 120_000;
const SCREEN = "contact";
const THEMES: Theme[] = ["light", "dark"];
const HOT_CONTACTS = `/contacts?perPage=9&filter=${encodeURIComponent(
  JSON.stringify({ status: "hot" }),
)}`;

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
    route: HOT_CONTACTS,
  });
  await page
    .getByRole("main")
    .getByRole("link", { name: /Lena Ortiz/ })
    .first()
    .click();
  const header = regionOf(page, "header");
  await expect(header).toContainText("Orthopedic surgery at Summit Ortho");
  // Both wait for the restriction check, and look different until it is done.
  await expect(
    header.getByRole("button", { name: "Compose draft" }),
  ).toBeEnabled();
  await expect(header.getByRole("link", { name: "Call" })).toBeVisible();
  await expect(
    header.getByRole("button", { name: "Add follow-up" }),
  ).toBeVisible();
  return { page, header };
};

test("contact names Lena Ortiz and offers her actions", async ({
  browser,
}, testInfo) => {
  const { page, header } = await openLena(browser, testInfo, "light");

  await expect(header.getByRole("heading", { level: 1 })).toHaveText(
    "Lena Ortiz",
  );
  await expect(header.getByText("Hot", { exact: true })).toBeVisible();
  await expect(
    header.getByRole("button", { name: "More contact actions" }),
  ).toBeVisible();
  await page.context().close();
});

for (const theme of THEMES) {
  test(`${theme} ${SCREEN}/header matches its reference`, async ({
    browser,
  }, testInfo) => {
    const { page } = await openLena(browser, testInfo, theme);
    // The pointer rests where the contact was in the list.
    await page.mouse.move(0, REGIONS[SCREEN].viewport[1] - 1);

    await compareRegion({
      page,
      testInfo,
      screen: SCREEN,
      region: "header",
      theme,
    });
    await page.context().close();
  });
}

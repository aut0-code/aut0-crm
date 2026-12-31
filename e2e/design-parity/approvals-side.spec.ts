import { expect, test } from "@playwright/test";
import {
  compareRegion,
  openScreen,
  seedParityData,
  type Theme,
} from "./parity";

const SCREEN = "approvals";
const REGION = "side-section";
const THEMES: Theme[] = ["light", "dark"];
const OPTIONS = [
  "Pending3",
  "Approved",
  "Rejected",
  "Me",
  "Sam Patel",
  "Grok Bot",
  "Includes a shared inbox",
  "More than one person",
];
const SEED_TIMEOUT_MS = 120_000;

test.beforeAll(() => {
  test.setTimeout(SEED_TIMEOUT_MS);
  seedParityData();
});

for (const theme of THEMES) {
  test(`${theme} ${SCREEN}/${REGION} matches its reference`, async ({
    browser,
  }, testInfo) => {
    const options = { browser, testInfo, screen: SCREEN, theme };
    const page = await openScreen(options);
    const section = page.locator(`[data-region="${REGION}"]`);
    await expect(section.getByRole("button")).toHaveText(OPTIONS);

    await compareRegion({ ...options, page, region: REGION });

    await page.context().close();
  });
}

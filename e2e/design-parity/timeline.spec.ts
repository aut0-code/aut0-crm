import { expect, test } from "@playwright/test";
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
const REGION = "timeline";
const THEMES: Theme[] = ["light", "dark"];
const HOT_CONTACTS = `/contacts?perPage=9&filter=${encodeURIComponent(
  JSON.stringify({ status: "hot" }),
)}`;

test.beforeAll(() => {
  test.setTimeout(SEED_TIMEOUT_MS);
  seedParityData();
});

for (const theme of THEMES) {
  test(`${theme} ${SCREEN}/${REGION} matches its reference`, async ({
    browser,
  }, testInfo) => {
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
    const entries = regionOf(page, REGION).getByRole("listitem");
    await expect(entries).toHaveText([
      /^Lena Ortiz replied by email.*Meeting accepted$/,
      /^Sam Patel added a note/,
      /^Sam Patel prepared a draft.*Pending approval$/,
      /^Riley Chen called/,
      /^Riley Chen added the deal Summit Ortho pilot/,
    ]);
    // The restriction check above the timeline can still move it until it is done.
    await expect(
      regionOf(page, "header").getByRole("button", { name: "Compose draft" }),
    ).toBeEnabled();
    // The pointer rests where the contact was in the list.
    await page.mouse.move(0, REGIONS[SCREEN].viewport[1] - 1);

    await compareRegion({
      page,
      testInfo,
      screen: SCREEN,
      region: REGION,
      theme,
    });
    await page.context().close();
  });
}

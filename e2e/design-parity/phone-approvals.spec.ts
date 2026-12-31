import { expect, type Page, test } from "@playwright/test";
import {
  compareRegion,
  openScreen,
  REGIONS,
  seedParityData,
  type Theme,
} from "./parity";

const SCREEN = "phone-approval";
const THEMES: Theme[] = ["light", "dark"];
const SEED_TIMEOUT_MS = 120_000;
const RECIPIENTS = ["Marcus", "Dana", "there"];
const PHONE_WIDTHS = [320, 390, 767];

test.beforeAll(() => {
  test.setTimeout(SEED_TIMEOUT_MS);
  seedParityData();
});

const actions = (page: Page) => page.locator('[data-region="actions"]');

const openDraft = async (page: Page) => {
  // A click would leave the pointer there, and the review would show a hover style.
  await page
    .getByRole("link", { name: "Intro for the anesthesia group" })
    .press("Enter");
  await expect(
    page.getByRole("heading", { name: "Recipient 1 of 3" }),
  ).toBeVisible();
  await expect(actions(page).getByRole("button")).toHaveText([
    "Approve all 3 recipients",
    "Reject all 3 recipients",
  ]);
};

const expectNoSidewaysScroll = (page: Page) =>
  expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      ),
    )
    .toBeLessThanOrEqual(0);

for (const theme of THEMES) {
  test(`${theme} ${SCREEN} matches its reference`, async ({
    browser,
  }, testInfo) => {
    const options = { browser, testInfo, screen: SCREEN, theme };
    const page = await openScreen(options);
    try {
      await openDraft(page);

      for (const region of Object.keys(REGIONS[SCREEN].regions)) {
        await compareRegion({ ...options, page, region });
      }
      await compareRegion({ ...options, page });
    } finally {
      await page.context().close();
    }
  });
}

test("every recipient's message reads to its last line above the actions", async ({
  browser,
}, testInfo) => {
  const page = await openScreen({
    browser,
    testInfo,
    screen: SCREEN,
    theme: "light",
  });
  try {
    for (const width of PHONE_WIDTHS) {
      await page.setViewportSize({ width, height: 844 });
      await expectNoSidewaysScroll(page);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await openDraft(page);

    const message = page.getByRole("region", { name: "Message", exact: true });
    for (const [index, name] of RECIPIENTS.entries()) {
      if (index > 0) {
        await page.getByRole("button", { name: "Next recipient" }).click();
      }
      await expect(
        page.getByRole("heading", { name: `Recipient ${index + 1} of 3` }),
      ).toBeVisible();
      await expect(message).toContainText(`Hello ${name},`);
      await page.evaluate(() =>
        window.scrollTo(0, document.documentElement.scrollHeight),
      );
      const bottomOfLastLine = async () => {
        const box = await message
          .getByText("Riley", { exact: true })
          .boundingBox();
        return box!.y + box!.height;
      };
      const { y: top } = (await actions(page).boundingBox())!;
      await expect.poll(bottomOfLastLine).toBeLessThanOrEqual(top);
    }

    for (const width of PHONE_WIDTHS) {
      await page.setViewportSize({ width, height: 844 });
      await expectNoSidewaysScroll(page);
    }
  } finally {
    await page.context().close();
  }
});

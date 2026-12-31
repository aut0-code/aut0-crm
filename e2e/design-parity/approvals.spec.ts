import { expect, type Page, test } from "@playwright/test";
import {
  compareRegion,
  openScreen,
  seedParityData,
  type Theme,
} from "./parity";
import { regionOf, setUpStorybook } from "./storybook";

const SCREEN_REGIONS = [
  "queue",
  "review-header",
  "recipients",
  "message",
  "decision",
  "review",
];
const STATE_REGIONS = [
  "the-draft-changed-while-open",
  "a-recipient-is-blocked",
];
const THEMES: Theme[] = ["light", "dark"];
const SEED_TIMEOUT_MS = 120_000;

const { openStory } = setUpStorybook();

test.beforeAll(() => {
  test.setTimeout(SEED_TIMEOUT_MS);
  seedParityData();
});

const expectApprovedCopy = async (page: Page) => {
  await expect(
    page.getByText(
      "Read every recipient and the exact message before you decide.",
      { exact: true },
    ),
  ).toBeVisible();
  const decision = regionOf(page, "decision");
  await expect(decision.getByRole("textbox")).toHaveAttribute(
    "placeholder",
    "Shown in the decision history. Leave out patient, claim and account details.",
  );
  await expect(decision.getByRole("button")).toHaveText([
    "Approve all 3 recipients",
    "Reject all 3 recipients",
  ]);
};

for (const theme of THEMES) {
  for (const region of SCREEN_REGIONS) {
    test(`${theme} approvals/${region} matches its reference`, async ({
      browser,
    }, testInfo) => {
      const options = { browser, testInfo, screen: "approvals", theme };
      const page = await openScreen(options);
      await expectApprovedCopy(page);

      await compareRegion({ ...options, page, region });

      await page.context().close();
    });
  }

  for (const region of STATE_REGIONS) {
    test(`${theme} states/${region} matches its reference`, async ({
      browser,
    }, testInfo) => {
      const options = { browser, testInfo, screen: "states", theme };
      const page = await openStory(options, "redesign-parts--states", region);

      await compareRegion({ ...options, page, region });

      await page.context().close();
    });
  }
}

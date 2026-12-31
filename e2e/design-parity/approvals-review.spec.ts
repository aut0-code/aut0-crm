import { expect, test } from "@playwright/test";
import {
  compareRegion,
  openScreen,
  seedParityData,
  type Theme,
} from "./parity";

const SCREEN = "approvals";
const REGIONS = ["decision", "review"];
const THEMES: Theme[] = ["light", "dark"];
const SEED_TIMEOUT_MS = 120_000;

test.beforeAll(() => {
  test.setTimeout(SEED_TIMEOUT_MS);
  seedParityData();
});

for (const theme of THEMES) {
  for (const region of REGIONS) {
    test(`${theme} ${SCREEN}/${region} matches its reference`, async ({
      browser,
    }, testInfo) => {
      const options = { browser, testInfo, screen: SCREEN, theme };
      const page = await openScreen(options);
      const decision = page.locator('[data-region="decision"]');
      await expect(decision.getByRole("textbox")).toHaveAttribute(
        "placeholder",
        "Shown in the decision history. Leave out patient, claim and account details.",
      );
      await expect(decision.getByRole("button")).toHaveText([
        "Approve all 3 recipients",
        "Reject all 3 recipients",
      ]);

      await compareRegion({ ...options, page, region });

      await page.context().close();
    });
  }
}

import { test } from "@playwright/test";
import { expectRegionMatches, seedParityData, type Theme } from "./parity";

const SEED_TIMEOUT_MS = 120_000;
const THEMES: Theme[] = ["light", "dark"];

test.beforeAll(() => {
  test.setTimeout(SEED_TIMEOUT_MS);
  seedParityData();
});

for (const theme of THEMES) {
  for (const screen of ["today", "phone-today"]) {
    test(`${theme} ${screen}/follow-ups matches its reference`, async ({
      browser,
    }, testInfo) => {
      await expectRegionMatches({
        browser,
        testInfo,
        screen,
        region: "follow-ups",
        theme,
      });
    });
  }
}

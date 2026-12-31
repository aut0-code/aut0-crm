import { expect, test } from "@playwright/test";
import {
  compareRegion,
  findCompanyRoute,
  openScreen,
  seedParityData,
  type Theme,
} from "./parity";
import { regionOf } from "./storybook";

const SEED_TIMEOUT_MS = 120_000;
const REGION = "recent-activity";
const THEMES: Theme[] = ["light", "dark"];
const SUMMIT = /Summit Ortho/;
const COMPANIES = [
  {
    screen: "company",
    name: SUMMIT,
    rows: [
      /^Lena Ortiz replied by email.*Meeting accepted$/,
      /^Sam Patel added a note about Lena Ortiz/,
      /^Riley Chen called Lena Ortiz/,
    ],
  },
  {
    screen: "rcm-company",
    name: /Clearpath RCM/,
    rows: [
      /^Priya Nair replied by email.*Interested$/,
      /^Sam Patel called Mara Lindqvist/,
      /^Sam Patel added the company/,
    ],
  },
];

test.beforeAll(() => {
  test.setTimeout(SEED_TIMEOUT_MS);
  seedParityData();
});

test.afterEach(async ({ browser }) => {
  await Promise.all(browser.contexts().map((context) => context.close()));
});

for (const { screen, name, rows } of COMPANIES) {
  for (const theme of THEMES) {
    test(`${theme} ${screen}/${REGION} matches its reference`, async ({
      browser,
    }, testInfo) => {
      const route = await findCompanyRoute(browser, testInfo, name);
      const options = { browser, testInfo, screen, theme };
      const page = await openScreen({ ...options, route });
      await expect(regionOf(page, REGION).getByRole("listitem")).toHaveText(
        rows,
      );

      await compareRegion({ ...options, page, region: REGION });
    });
  }
}

test("the Activity tab lists the draft and the deal that the card leaves out", async ({
  browser,
}, testInfo) => {
  const route = await findCompanyRoute(browser, testInfo, SUMMIT);

  const page = await openScreen({
    browser,
    testInfo,
    screen: "company",
    theme: "light",
    route: `${route}/activity`,
  });

  const entries = regionOf(page, "timeline").getByRole("listitem");
  await expect(
    entries.filter({ hasText: "Sam Patel prepared a draft for Lena Ortiz" }),
  ).toHaveCount(1);
  await expect(
    entries.filter({ hasText: "Riley Chen added the deal Summit Ortho pilot" }),
  ).toHaveCount(1);
});

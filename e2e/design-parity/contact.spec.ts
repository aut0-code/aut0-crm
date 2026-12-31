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
const OWNED_REGIONS = [
  "header",
  "note-composer",
  "reach",
  "outreach-drafts",
  "follow-ups",
  "details",
  "topbar",
];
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
  const composer = regionOf(page, "note-composer");
  await expect(
    composer.getByRole("button", { name: "Status: Hot" }),
  ).toBeVisible();
  const reach = regionOf(page, "reach");
  await expect(reach).toContainText("Read by several people");
  const drafts = regionOf(page, "outreach-drafts");
  await expect(
    drafts.getByRole("button", { name: "Following up on our call" }),
  ).toBeVisible();
  const followUps = regionOf(page, "follow-ups");
  await expect(
    followUps.getByRole("checkbox", {
      name: "Mark done: Walk through the offer brief",
    }),
  ).toBeVisible();
  const details = regionOf(page, "details");
  await expect(details).toContainText("Meridian Claims Law");
  await expect(details).toContainText("Owner operator");
  await expect(details).toContainText("Summit Ortho pilot");
  await expect(
    regionOf(page, "topbar").locator('[aria-current="page"]'),
  ).toHaveText("Lena Ortiz");
  return { page, header, composer, reach, drafts, followUps, details };
};

test("contact names Lena Ortiz and offers her actions and a note", async ({
  browser,
}, testInfo) => {
  const { page, header, composer } = await openLena(browser, testInfo, "light");

  await expect(header.getByRole("heading", { level: 1 })).toHaveText(
    "Lena Ortiz",
  );
  await expect(header.getByText("Hot", { exact: true })).toBeVisible();
  await expect(
    header.getByRole("button", { name: "More contact actions" }),
  ).toBeVisible();
  await expect(
    composer.getByRole("textbox", { name: "Add a note" }),
  ).toBeVisible();
  await expect(
    composer.getByRole("button", { name: "Save note" }),
  ).toBeVisible();
  await page.context().close();
});

test("contact labels Lena Ortiz's channels and opens her draft", async ({
  browser,
}, testInfo) => {
  const { page, reach, drafts } = await openLena(browser, testInfo, "light");

  await expect(reach.getByRole("group")).toHaveText([
    "lena.ortiz@example.comDirectWork",
    "(555) 010-0142DirectWork",
    "frontdesk@example.comShared officeRead by several people",
  ]);
  await expect(
    reach.getByRole("link", { name: "frontdesk@example.com" }),
  ).toHaveCount(0);
  await drafts
    .getByRole("button", { name: "Following up on our call" })
    .click();
  await drafts.getByRole("link", { name: "Open in Approvals" }).click();
  await expect(page).toHaveURL(/#\/approvals\/\d+$/);
  await page.context().close();
});

test("contact lists Lena Ortiz's follow-ups and details", async ({
  browser,
}, testInfo) => {
  const { page, followUps, details } = await openLena(
    browser,
    testInfo,
    "light",
  );

  await expect(followUps.getByRole("listitem")).toHaveText([
    "Walk through the offer brief2:00 PM",
    "Send sample case summaryJan 4",
  ]);
  await expect(details.getByRole("term")).toHaveText([
    "Account manager",
    "Practice location",
    "Current vendor",
    "Tags",
    "Deal",
    "First seen",
  ]);
  await expect(details.getByRole("definition")).toHaveText([
    "Riley Chen",
    "Denver, CO",
    "Meridian Claims Law",
    "Owner operatorColorado",
    "Summit Ortho pilot",
    "Dec 12",
  ]);
  await page.context().close();
});

for (const theme of THEMES) {
  for (const region of OWNED_REGIONS) {
    test(`${theme} ${SCREEN}/${region} matches its reference`, async ({
      browser,
    }, testInfo) => {
      const { page } = await openLena(browser, testInfo, theme);
      // The pointer rests where the contact was in the list.
      await page.mouse.move(0, REGIONS[SCREEN].viewport[1] - 1);
      // The refresh button shows a spinner until every request is done. The draft's
      // status is asked for last, once the timeline is there.
      await expect(regionOf(page, "timeline")).toContainText(
        "Pending approval",
      );
      await expect(
        regionOf(page, "topbar").locator(".animate-spin"),
      ).toHaveCount(0);

      await compareRegion({
        page,
        testInfo,
        screen: SCREEN,
        region,
        theme,
      });
      await page.context().close();
    });
  }
}

import {
  type Browser,
  expect,
  type Page,
  test,
  type TestInfo,
} from "@playwright/test";
import {
  compareRegion,
  findCompanyRoute,
  openScreen,
  seedParityData,
  type Theme,
} from "./parity";
import { regionOf, setUpStorybook } from "./storybook";

const SCREEN = "components";
const REGION = "add-who-a-provider-uses-today";
const STORY_ID =
  "atomic-crm-companies-current-vendor-card--add-who-a-provider-uses-today";
const SEED_TIMEOUT_MS = 120_000;
const THEMES: Theme[] = ["light", "dark"];
const WIDTHS = [320, 390, 768, 1024, 1440, 1920];
const PHONE_HEIGHT = 568;
const DESKTOP = { width: 1280, height: 800 };
const DIALOG_MAX_WIDTH = 720;
const DIALOG_MARGIN = 16;
const NOT_KNOWN = "We do not know who handles their billing or NSA disputes.";
const REFUSED = "Not saved: leave out patient and claim details.";
const HIDDEN_FIELDS = [
  "Type",
  "Handles",
  "What we know",
  "How we learned it",
  "Date",
];

const { openStory } = setUpStorybook();

test.afterEach(async ({ browser }) => {
  await Promise.all(browser.contexts().map((context) => context.close()));
});

for (const theme of THEMES) {
  test(`${theme} ${SCREEN}/${REGION} matches its reference`, async ({
    browser,
  }, testInfo) => {
    const options = { browser, testInfo, screen: SCREEN, theme };
    const page = await openStory(options, STORY_ID, REGION);

    await compareRegion({ ...options, page, region: REGION });
  });
}

test.describe("on the running app", () => {
  test.beforeEach(() => {
    test.setTimeout(SEED_TIMEOUT_MS);
    seedParityData();
  });

  const openCompany = async (
    browser: Browser,
    testInfo: TestInfo,
    name: RegExp,
  ) => {
    const route = await findCompanyRoute(browser, testInfo, name);
    const page = await openScreen({
      browser,
      testInfo,
      screen: "company",
      theme: "light",
      route,
    });
    await page.setViewportSize(DESKTOP);
    return page;
  };

  const cardOf = (page: Page) =>
    page.getByRole("group", { name: "Current vendor" });
  const dialogOf = (page: Page) =>
    page.getByRole("dialog", { name: "Current vendor" });
  const openDialog = async (page: Page, button: string) => {
    await cardOf(page).getByRole("button", { name: button }).click();
    await expect(dialogOf(page)).toBeVisible();
  };
  const choose = async (page: Page, field: string, option: string) => {
    await dialogOf(page).getByLabel(field, { exact: true }).click();
    await page.getByRole("option", { name: option, exact: true }).click();
  };
  const saveAndReload = async (page: Page) => {
    await dialogOf(page).getByRole("button", { name: "Save" }).click();
    await expect(dialogOf(page)).toBeHidden();
    await page.reload();
  };

  test("opens with the recorded facts and leaves them alone on Cancel", async ({
    browser,
  }, testInfo) => {
    const page = await openCompany(browser, testInfo, /Summit Ortho/);
    const before = await cardOf(page).innerText();
    const dialog = dialogOf(page);

    await openDialog(page, "Edit");

    await expect(dialog.getByLabel("Vendor")).toHaveValue(
      "Meridian Claims Law",
    );
    await expect(dialog.getByLabel("Type")).toHaveText("Law firm");
    await expect(dialog.getByLabel("Handles")).toHaveText("NSA disputes");
    await expect(dialog.getByLabel("What we know")).toHaveValue(
      "Works on contingency. The group says updates are slow.",
    );
    await expect(dialog.getByLabel("How we learned it")).toHaveText(
      "Learned on a call",
    );
    await expect(dialog.getByLabel("Date")).toHaveValue("Dec 17, 2026");
    await expect(dialog.getByRole("button")).toHaveText(["Cancel", "Save"]);

    await choose(page, "Vendor", "In house");
    for (const field of HIDDEN_FIELDS) {
      await expect(dialog.getByLabel(field, { exact: true })).toHaveCount(0);
    }
    await dialog.getByRole("button", { name: "Cancel" }).click();

    await expect(dialog).toBeHidden();
    expect(await cardOf(page).innerText()).toBe(before);
  });

  test("records In house, then Not known, on a provider without a vendor", async ({
    browser,
  }, testInfo) => {
    const page = await openCompany(browser, testInfo, /Alder Spine Center/);

    await openDialog(page, "Add what you know");
    await choose(page, "Vendor", "In house");
    await saveAndReload(page);
    await expect(cardOf(page)).toContainText("In house");

    await openDialog(page, "Edit");
    await choose(page, "Vendor", "Not known");
    await saveAndReload(page);

    await expect(cardOf(page)).toContainText(NOT_KNOWN);
  });

  test("links an RCM company and finds the provider by that vendor", async ({
    browser,
  }, testInfo) => {
    const vendorName = "Pinecrest Billing Partners";
    const page = await openCompany(browser, testInfo, /Northgate Imaging/);

    await openDialog(page, "Add what you know");
    await dialogOf(page).getByLabel("Vendor").click();
    const options = page.getByRole("option");
    await expect(options.nth(0)).toHaveText("In house");
    await expect(options.nth(1)).toHaveText("Not known");
    await page.keyboard.type("Pine");
    await page.getByRole("option", { name: vendorName }).click();
    await choose(page, "Type", "RCM company");
    await saveAndReload(page);

    await expect(
      cardOf(page).getByRole("link", { name: vendorName }),
    ).toBeVisible();
    await expect(cardOf(page)).toContainText("RCM company");

    await page
      .getByRole("navigation", { name: "Main" })
      .getByRole("link", { name: "Companies" })
      .click();
    await regionOf(page, "side-section")
      .getByRole("button", { name: "Current vendor" })
      .click();
    await page.getByRole("option", { name: vendorName }).click();
    const table = page.getByRole("table", { name: "Companies" });
    await expect(
      table.getByRole("link", { name: "Bayline Surgical" }),
    ).toHaveCount(0);
    await expect(
      table.getByRole("link", { name: "Northgate Imaging" }),
    ).toBeVisible();
  });

  test("refuses a note with patient details under What we know", async ({
    browser,
  }, testInfo) => {
    const note = "Patient MRN 4471 asked for an update";
    const page = await openCompany(browser, testInfo, /Summit Ortho/);
    const dialog = dialogOf(page);
    const known = dialog.getByLabel("What we know");
    await openDialog(page, "Edit");
    await known.fill(note);

    await dialog.getByRole("button", { name: "Save" }).click();

    await expect(known).toHaveAccessibleDescription(REFUSED);
    await expect(known).toHaveAttribute("aria-invalid", "true");
    await expect(dialog.getByText(REFUSED)).toHaveCount(1);
    await expect(known).toHaveValue(note);

    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();
    await page.reload();
    await expect(cardOf(page)).toContainText(
      "Works on contingency. The group says updates are slow.",
    );
  });

  test("the dialog fits every width and scrolls nothing sideways", async ({
    browser,
  }, testInfo) => {
    const page = await openCompany(browser, testInfo, /Summit Ortho/);
    const dialog = regionOf(page, REGION);

    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: PHONE_HEIGHT });
      await openDialog(page, "Edit");
      await expect
        .poll(async () => (await dialog.boundingBox())?.width)
        .toBe(Math.min(width - 2 * DIALOG_MARGIN, DIALOG_MAX_WIDTH));
      const { y, height } = (await dialog.boundingBox())!;
      expect(y, `at ${width}px`).toBeGreaterThanOrEqual(0);
      expect(y + height, `at ${width}px`).toBeLessThanOrEqual(PHONE_HEIGHT);
      const overflow = await page.evaluate(
        (region) =>
          [
            document.documentElement,
            document.querySelector(`[data-region="${region}"]`)!,
          ].map(({ scrollWidth, clientWidth }) => scrollWidth - clientWidth),
        REGION,
      );
      expect(overflow, `at ${width}px`).toEqual([0, 0]);
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(dialog).toBeHidden();
    }
  });
});

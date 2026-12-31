import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  compareRegion,
  openScreen,
  seedParityData,
  type Theme,
} from "./parity";
import { regionOf, setUpStorybook } from "./storybook";

const SEED_TIMEOUT_MS = 120_000;
const THEMES: Theme[] = ["light", "dark"];
const STORY_ID = "redesign-deal-dialogs--new-deal";
const REGION = "new-deal";
const FIELDS = ["Name", "Company", "Fee, % of wins", "Term"];
const PHONE_WIDTHS = [320, 390];
const WIDTHS = [...PHONE_WIDTHS, 600, 768, 1024, 1280, 1920];
const DIALOG_WIDTH = 432;

const { openStory } = setUpStorybook();

const waitForOpen = async (dialog: Locator) => {
  await expect(dialog).not.toHaveAttribute("data-starting-style");
  await dialog.evaluate((element) =>
    Promise.all(element.getAnimations().map(({ finished }) => finished)),
  );
};

const measureDialog = async (dialog: Locator) => {
  await waitForOpen(dialog);
  const boxOf = async (locator: Locator) => (await locator.boundingBox())!;
  const shell = await boxOf(dialog);
  const round = (length: number) => Math.round(length * 10) / 10;
  const measureFromTopLeft = async (label: string) => {
    const boxes = await Promise.all(
      [
        dialog.locator("label", { hasText: new RegExp(`^${label}$`) }),
        dialog.getByLabel(label, { exact: true }),
      ].map(boxOf),
    );
    return boxes.map(({ x, y, width, height }) =>
      [x - shell.x, y - shell.y, width, height].map(round),
    );
  };
  const measureFromBottomRight = async (name: string) => {
    const box = await boxOf(dialog.getByRole("button", { name, exact: true }));
    return [
      shell.x + shell.width - box.x - box.width,
      shell.y + shell.height - box.y - box.height,
      box.width,
      box.height,
    ].map(round);
  };
  return {
    shell: await dialog.evaluate((element) => {
      const styles = getComputedStyle(element);
      return [
        styles.width,
        styles.borderRadius,
        styles.padding,
        styles.boxShadow,
        styles.backgroundColor,
      ];
    }),
    fields: await Promise.all(FIELDS.map(measureFromTopLeft)),
    cancel: await measureFromBottomRight("Cancel"),
    save: await measureFromBottomRight("Save"),
  };
};

const openNewDeal = async (page: Page) => {
  await page.getByRole("link", { name: "New Deal" }).click();
  return page.getByRole("dialog", { name: "New deal" });
};

const openEditDeal = async (page: Page) => {
  await page.getByRole("button", { name: /Summit Ortho pilot/ }).click();
  await page
    .getByRole("dialog", { name: "Summit Ortho pilot" })
    .getByRole("link", { name: "Edit", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "Edit deal" });
  await expect(dialog.getByLabel("Company")).toHaveText("Summit Ortho");
  return dialog;
};

for (const theme of THEMES) {
  test(`${theme} components/${REGION} matches its reference`, async ({
    browser,
  }, testInfo) => {
    const options = { browser, testInfo, screen: "components", theme };
    const page = await openStory(options, STORY_ID, REGION);
    await waitForOpen(regionOf(page, REGION));

    await compareRegion({ ...options, page, region: REGION });

    await page.context().close();
  });
}

test.describe("on the running app", () => {
  test.beforeAll(() => {
    test.setTimeout(SEED_TIMEOUT_MS);
    seedParityData();
  });

  for (const { name, open } of [
    { name: "New", open: openNewDeal },
    { name: "Edit", open: openEditDeal },
  ]) {
    test(`the ${name} dialog measures the same as the drawn one`, async ({
      browser,
    }, testInfo) => {
      const story = await openStory(
        { browser, testInfo, screen: "components", theme: "light" },
        STORY_ID,
        REGION,
      );
      const drawn = await measureDialog(regionOf(story, REGION));
      await story.context().close();
      const page = await openScreen({
        browser,
        testInfo,
        screen: "deals",
        theme: "light",
      });

      const dialog = await open(page);

      expect(await measureDialog(dialog)).toEqual(drawn);
      expect(drawn.shell.slice(0, 3)).toEqual(["432px", "14px", "24px"]);
      await page.context().close();
    });

    test(`the ${name} dialog scrolls nothing sideways at any width`, async ({
      browser,
    }, testInfo) => {
      const page = await openScreen({
        browser,
        testInfo,
        screen: "deals",
        theme: "light",
      });
      const dialog = await open(page);

      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 800 });
        await expect
          .poll(async () => (await dialog.boundingBox())?.width)
          .toBe(Math.min(width - 32, DIALOG_WIDTH));
        await expect(
          dialog.getByRole("button", { name: "Save", exact: true }),
        ).toBeInViewport({ ratio: 1 });
        const tooWide = await dialog.evaluate((element) => {
          const scrollable = [element, ...element.querySelectorAll("*")].filter(
            (node) =>
              ["auto", "scroll"].includes(getComputedStyle(node).overflowX),
          );
          return [document.documentElement, ...scrollable]
            .filter(({ scrollWidth, clientWidth }) => scrollWidth > clientWidth)
            .map(({ tagName, className }) => `${tagName} ${className}`);
        });
        expect(tooWide, `at ${width}px`).toEqual([]);
      }

      await page.context().close();
    });
  }
});

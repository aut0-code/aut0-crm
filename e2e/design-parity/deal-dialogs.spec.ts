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
const DIALOGS = {
  "new-deal": {
    fields: ["Name", "Company", "Fee, % of wins", "Term"],
    submit: "Save",
  },
  "mark-won": {
    fields: ["Signature date", "Signature evidence"],
    submit: "Mark won",
  },
  "mark-lost": { fields: ["Lost reason"], submit: "Mark lost" },
};
type Region = keyof typeof DIALOGS;
const REGIONS = Object.keys(DIALOGS) as Region[];
const storyIdOf = (region: Region) => `redesign-deal-dialogs--${region}`;
const PHONE_WIDTHS = [320, 390];
const WIDTHS = [...PHONE_WIDTHS, 600, 768, 1024, 1280, 1920];
const PHONE_BREAKPOINT = 768;
const DIALOG_WIDTH = 432;

const { openStory } = setUpStorybook();

const waitForOpen = async (dialog: Locator) => {
  await expect(dialog).not.toHaveAttribute("data-starting-style");
  await dialog.evaluate((element) =>
    Promise.all(element.getAnimations().map(({ finished }) => finished)),
  );
};

const measureDialog = async (dialog: Locator, region: Region) => {
  const { fields, submit } = DIALOGS[region];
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
    fields: await Promise.all(fields.map(measureFromTopLeft)),
    cancel: await measureFromBottomRight("Cancel"),
    submit: await measureFromBottomRight(submit),
  };
};

const openNewDeal = async (page: Page) => {
  await page.getByRole("link", { name: "New Deal" }).click();
  return page.getByRole("dialog", { name: "New deal" });
};

const openSummitPilot = async (page: Page) => {
  await page.getByRole("button", { name: /Summit Ortho pilot/ }).click();
  return page.getByRole("dialog", { name: "Summit Ortho pilot" });
};

const openEditDeal = async (page: Page) => {
  const sheet = await openSummitPilot(page);
  await sheet.getByRole("link", { name: "Edit", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Edit deal" });
  await expect(dialog.getByLabel("Company")).toHaveText("Summit Ortho");
  return dialog;
};

type CloseAction = "Mark won" | "Mark lost";

const pressInSheet = (name: CloseAction) => async (page: Page) => {
  await page
    .getByRole("dialog", { name: "Summit Ortho pilot" })
    .getByRole("button", { name, exact: true })
    .click();
  return page.getByRole("dialog", { name, exact: true });
};

const openCloseDeal = (name: CloseAction) => async (page: Page) => {
  await openSummitPilot(page);
  return pressInSheet(name)(page);
};

for (const region of REGIONS) {
  for (const theme of THEMES) {
    test(`${theme} components/${region} matches its reference`, async ({
      browser,
    }, testInfo) => {
      const options = { browser, testInfo, screen: "components", theme };
      const page = await openStory(options, storyIdOf(region), region);
      await waitForOpen(regionOf(page, region));

      await compareRegion({ ...options, page, region });

      await page.context().close();
    });
  }
}

test.describe("on the running app", () => {
  test.beforeAll(() => {
    test.setTimeout(SEED_TIMEOUT_MS);
    seedParityData();
  });

  const dialogs: {
    name: string;
    region: Region;
    open: (page: Page) => Promise<Locator>;
    reopenAfterShellSwap?: (page: Page) => Promise<Locator>;
  }[] = [
    { name: "New", region: "new-deal", open: openNewDeal },
    { name: "Edit", region: "new-deal", open: openEditDeal },
    {
      name: "Mark won",
      region: "mark-won",
      open: openCloseDeal("Mark won"),
      reopenAfterShellSwap: pressInSheet("Mark won"),
    },
    {
      name: "Mark lost",
      region: "mark-lost",
      open: openCloseDeal("Mark lost"),
      reopenAfterShellSwap: pressInSheet("Mark lost"),
    },
  ];
  for (const { name, region, open, reopenAfterShellSwap } of dialogs) {
    test(`the ${name} dialog measures the same as the drawn one`, async ({
      browser,
    }, testInfo) => {
      const story = await openStory(
        { browser, testInfo, screen: "components", theme: "light" },
        storyIdOf(region),
        region,
      );
      const drawn = await measureDialog(regionOf(story, region), region);
      await story.context().close();
      const page = await openScreen({
        browser,
        testInfo,
        screen: "deals",
        theme: "light",
      });

      const dialog = await open(page);

      expect(await measureDialog(dialog, region)).toEqual(drawn);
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

      let isPhone = false;
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 800 });
        if (isPhone !== width < PHONE_BREAKPOINT)
          await reopenAfterShellSwap?.(page);
        isPhone = width < PHONE_BREAKPOINT;
        await expect
          .poll(async () => (await dialog.boundingBox())?.width)
          .toBe(Math.min(width - 32, DIALOG_WIDTH));
        await expect(
          dialog.getByRole("button", {
            name: DIALOGS[region].submit,
            exact: true,
          }),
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

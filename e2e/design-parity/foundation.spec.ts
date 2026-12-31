import { expect, type Page, test } from "@playwright/test";
import { compareRegion, openBoard, type Theme } from "./parity";
import { regionOf, setUpStorybook } from "./storybook";

const SCREEN = "components";
const USER_MENU = "user-menu-opens-above-the-sidebar-card";
const OWNED_REGIONS = [
  "primary",
  "secondary",
  "ghost",
  "destructive",
  "focus",
  "disabled",
  "saving",
  "default",
  "focused",
  "error",
  USER_MENU,
];
const THEMES: Theme[] = ["light", "dark"];

const STORY_ID = "ui-foundation--controls";
const READY_REGION = "primary";

const SHOW_STATE: Record<string, (page: Page) => Promise<void>> = {
  focus: (page) => regionOf(page, "focus").focus(),
  focused: (page) => page.getByLabel("First name").focus(),
  [USER_MENU]: async (page) => {
    await page.getByRole("button", { name: "Open user menu" }).press("Enter");
    await expect(page.getByRole("menuitem", { name: "Profile" })).toBeFocused();
  },
};

/** A new state animates in, so a color or box read before the end is not its own. */
const showState = async (page: Page, region: string) => {
  await SHOW_STATE[region]?.(page);
  await regionOf(page, region).evaluate((element) =>
    Promise.all(
      element
        .getAnimations({ subtree: true })
        .filter((animation) => animation.effect?.getTiming().iterations === 1)
        .map(({ finished }) => finished),
    ),
  );
};

const { openStory } = setUpStorybook();

const outlineOf = (page: Page) =>
  regionOf(page, "focus").evaluate((element) => {
    const { outline, outlineOffset } = getComputedStyle(element);
    return { outline, outlineOffset };
  });

for (const theme of THEMES) {
  for (const region of OWNED_REGIONS) {
    test(`${theme} ${SCREEN}/${region} matches its reference`, async ({
      browser,
    }, testInfo) => {
      const options = { browser, testInfo, screen: SCREEN, theme };
      const page = await openStory(options, STORY_ID, READY_REGION);
      await showState(page, region);

      await compareRegion({ ...options, page, region });

      await page.context().close();
    });
  }

  // The outline lies outside the region's box, so the reference cannot show it.
  test(`${theme} focus outline matches the board`, async ({
    browser,
  }, testInfo) => {
    const options = { browser, testInfo, screen: SCREEN, theme };
    const board = await openBoard(options);
    const page = await openStory(options, STORY_ID, READY_REGION);
    await showState(page, "focus");

    expect(await outlineOf(page)).toEqual(await outlineOf(board));

    await page.context().close();
    await board.context().close();
  });
}

import { type ChildProcess, spawn } from "node:child_process";
import { type AddressInfo, createServer } from "node:net";
import { expect, type Page, test } from "@playwright/test";
import { compareRegion, openBoard, openPage, type Theme } from "./parity";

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

const HOST = "127.0.0.1";
const STORY_PATH = "iframe.html?id=ui-foundation--controls&viewMode=story";
const STORYBOOK_TIMEOUT_MS = 120_000;
const STORY_TIMEOUT_MS = 30_000;

const regionOf = (page: Page, region: string) =>
  page.locator(`[data-region="${region}"]`);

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

let storybook: ChildProcess;
let storybookUrl: string;

const openStory = async (options: Parameters<typeof openPage>[0]) => {
  const page = await openPage(options);
  await page.goto(`${storybookUrl}/${STORY_PATH}`);
  await expect(regionOf(page, "primary")).toBeVisible({
    timeout: STORY_TIMEOUT_MS,
  });
  await page.evaluate(() => document.fonts.ready);
  return page;
};

const outlineOf = (page: Page) =>
  regionOf(page, "focus").evaluate((element) => {
    const { outline, outlineOffset } = getComputedStyle(element);
    return { outline, outlineOffset };
  });

/** A fixed port could belong to the Storybook of another checkout. */
const findFreePort = () =>
  new Promise<number>((resolve) => {
    const server = createServer().listen(0, HOST, () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });

test.beforeAll(async () => {
  test.setTimeout(STORYBOOK_TIMEOUT_MS);
  const port = await findFreePort();
  storybookUrl = `http://${HOST}:${port}`;
  let output = "";
  storybook = spawn(
    "npx",
    [
      ...["--no-install", "storybook", "dev", "--ci", "--exact-port"],
      ...["--host", HOST, "--port", `${port}`],
      ...["--disable-telemetry", "--no-version-updates"],
    ],
    // Its own process group lets afterAll stop the server that npx starts.
    { detached: true, stdio: ["ignore", "pipe", "pipe"] },
  );
  const record = (chunk: Buffer) => (output += chunk);
  storybook.stdout!.on("data", record);
  storybook.stderr!.on("data", record);
  const isReady = async () => {
    if (storybook.exitCode !== null)
      throw new Error(`Storybook stopped:\n${output}`);
    return fetch(`${storybookUrl}/index.json`).then(
      ({ ok }) => ok,
      () => false,
    );
  };
  await expect.poll(isReady, { timeout: STORYBOOK_TIMEOUT_MS }).toBe(true);
});

test.afterAll(() => {
  if (storybook.exitCode === null) process.kill(-storybook.pid!);
});

for (const theme of THEMES) {
  for (const region of OWNED_REGIONS) {
    test(`${theme} ${SCREEN}/${region} matches its reference`, async ({
      browser,
    }, testInfo) => {
      const options = { browser, testInfo, screen: SCREEN, theme };
      const page = await openStory(options);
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
    const page = await openStory(options);
    await showState(page, "focus");

    expect(await outlineOf(page)).toEqual(await outlineOf(board));

    await page.context().close();
    await board.context().close();
  });
}

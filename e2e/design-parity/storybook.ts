import { type ChildProcess, spawn } from "node:child_process";
import { type AddressInfo, createServer } from "node:net";
import { expect, type Page, test } from "@playwright/test";
import { openPage } from "./parity";

const HOST = "127.0.0.1";
const STORYBOOK_TIMEOUT_MS = 120_000;
const STORY_TIMEOUT_MS = 30_000;

export const regionOf = (page: Page, region: string) =>
  page.locator(`[data-region="${region}"]`);

/** A fixed port could belong to the Storybook of another checkout. */
const findFreePort = () =>
  new Promise<number>((resolve) => {
    const server = createServer().listen(0, HOST, () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });

/** Runs one Storybook for all tests of the file that calls it. */
export const setUpStorybook = () => {
  let storybook: ChildProcess;
  let storybookUrl: string;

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

  const openStory = async (
    options: Parameters<typeof openPage>[0],
    storyId: string,
    readyRegion: string,
  ) => {
    const page = await openPage(options);
    await page.goto(`${storybookUrl}/iframe.html?id=${storyId}&viewMode=story`);
    await expect(regionOf(page, readyRegion)).toBeVisible({
      timeout: STORY_TIMEOUT_MS,
    });
    await page.evaluate(() => document.fonts.ready);
    return page;
  };

  return { openStory };
};

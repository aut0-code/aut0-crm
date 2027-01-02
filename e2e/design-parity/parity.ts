import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  type Browser,
  expect,
  type Page,
  type Request,
  type TestInfo,
} from "@playwright/test";
import { PNG } from "pngjs";
import { compareImages } from "../../docs/design/crm-redesign/compare.mjs";
import {
  DESIGN_PARITY_PASSWORD,
  type ParityData,
  readParityData,
} from "../../scripts/fixtures/designParityRows.ts";

export type Theme = "light" | "dark";
type Box = [x: number, y: number, width: number, height: number];
type Regions = Record<
  string,
  { viewport: [width: number, height: number]; regions: Record<string, Box> }
>;

const REPOSITORY = path.resolve(import.meta.dirname, "../..");
export const PACK = path.join(REPOSITORY, "docs/design/crm-redesign");
const BOARD_ORIGIN = "http://127.0.0.1:5199";
const APP_TIMEOUT_MS = 30_000;
const QUIET_MS = 1_000;
const LOOPBACK_HOSTS = ["127.0.0.1", "localhost"];

const ROUTES: Record<string, string> = {
  today: "/",
  approvals: "/approvals",
  contacts: "/contacts?perPage=9",
  "contacts-filtered": `/contacts?perPage=9&filter=${encodeURIComponent(
    JSON.stringify({ prospect_contactable: true, status: "hot" }),
  )}`,
  companies: "/companies?perPage=9",
  deals: "/deals",
  "phone-today": "/",
  "phone-approval": "/approvals",
  "phone-contacts": "/contacts?perPage=9",
  "phone-deals": "/deals",
  "sign-in": "/login",
};

const readPack = (file: string) => readFileSync(path.join(PACK, file));

export const REGIONS: Regions = JSON.parse(
  readPack("regions.json").toString("utf8"),
);

const { now, timezone, viewer, sales } = readParityData() as ParityData & {
  timezone: string;
};
const { email: viewerEmail } = sales.find(({ key }) => key === viewer)!;

const isLoopback = (url: string) =>
  LOOPBACK_HOSTS.includes(new URL(url).hostname);

const assertLoopback = (url: string) => {
  if (!isLoopback(url))
    throw new Error(`Only a local stack is allowed: ${url}`);
  return url;
};

export const seedParityData = () => {
  const output = execFileSync(
    "node",
    ["scripts/fixtures/seedDesignParity.ts"],
    { cwd: REPOSITORY, encoding: "utf8" },
  );
  expect(output).toContain("seed_result=PASS");
};

const signIn = async (page: Page, appUrl: string) => {
  await page.goto(`${appUrl}/#/login`);
  await page.getByLabel("Email").fill(viewerEmail);
  await page.getByLabel("Password").fill(DESIGN_PARITY_PASSWORD);
  const submit = page.getByRole("button", { name: "Sign in", exact: true });
  // A click would leave the pointer there, and the next screen would show its hover style.
  await submit.press("Enter");
  await expect(submit).toBeHidden({ timeout: APP_TIMEOUT_MS });
};

type OpenOptions = {
  browser: Browser;
  testInfo: TestInfo;
  screen: string;
  theme: Theme;
};

export const openPage = async ({ browser, screen, theme }: OpenOptions) => {
  const [width, height] = REGIONS[screen].viewport;
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 1,
    timezoneId: timezone,
    locale: "en-US",
    colorScheme: theme,
    // Requests of a service worker would bypass the route below.
    serviceWorkers: "block",
  });
  await context.route(
    (url) => !isLoopback(url.href),
    (route) => route.abort(),
  );
  const page = await context.newPage();
  // Supabase compares the token expiry with this clock from the first load on.
  await page.clock.setFixedTime(now);
  return page;
};

/**
 * A debounce, such as that of a live search, never ends on the fixed clock of
 * openPage. Call this before typing into one: time then runs on from the same instant.
 */
export const startClock = (page: Page) => page.clock.setSystemTime(now);

const watchRequests = (page: Page) => {
  const pending = new Set<Request>();
  const settle = (request: Request) => pending.delete(request);
  page.on("request", (request) => pending.add(request));
  page.on("requestfinished", settle);
  page.on("requestfailed", settle);
  return pending;
};

/**
 * Playwright's networkidle fires once per document, and before the reference
 * fields of a list ask for their records. This waits until the screen has no
 * request, no skeleton and no change for a while.
 */
const waitForData = async (page: Page, pending: Set<Request>) => {
  let content = "";
  let changedAt = Date.now();
  const readState = async () => {
    const skeletons = await page.locator('[data-slot="skeleton"]').count();
    const current = await page.content();
    const isChanged = current !== content;
    content = current;
    if (pending.size || skeletons || isChanged) changedAt = Date.now();
    if (pending.size)
      return `waiting for ${[...pending].map((request) => request.url()).join(", ")}`;
    if (skeletons) return `waiting for ${skeletons} skeletons`;
    return Date.now() - changedAt < QUIET_MS ? "changing" : "settled";
  };
  await expect
    .poll(readState, { timeout: APP_TIMEOUT_MS, intervals: [100] })
    .toBe("settled");
};

export const openBoard = async (options: OpenOptions) => {
  const page = await openPage(options);
  await page.route(`${BOARD_ORIGIN}/**`, (route) => {
    const { pathname } = new URL(route.request().url());
    return route.fulfill({ path: path.join(PACK, pathname) });
  });
  await page.goto(
    `${BOARD_ORIGIN}/boards/${options.theme}/${options.screen}.html`,
    { waitUntil: "networkidle" },
  );
  await page.evaluate(() => document.fonts.ready);
  return page;
};

export const openScreen = async (
  options: OpenOptions & { signedIn?: boolean; route?: string },
) => {
  const { signedIn = true, route = ROUTES[options.screen] } = options;
  if (!route) throw new Error(`Add the route of ${options.screen} to ROUTES`);
  const { baseURL } = options.testInfo.project.use;
  const appUrl = new URL(assertLoopback(baseURL!)).origin;
  const page = await openPage(options);
  if (signedIn) await signIn(page, appUrl);
  const pending = watchRequests(page);
  await page.goto(`${appUrl}/#${route}`);
  await waitForData(page, pending);
  await page.evaluate(() => document.fonts.ready);
  return page;
};

export const findCompanyRoute = async (
  browser: Browser,
  testInfo: TestInfo,
  name: RegExp,
) => {
  const page = await openScreen({
    browser,
    testInfo,
    screen: "companies",
    theme: "light",
  });
  const href = await page.getByRole("link", { name }).getAttribute("href");
  await page.context().close();
  return href!.replace(/^#/, "");
};

export const findSummitRoute = (browser: Browser, testInfo: TestInfo) =>
  findCompanyRoute(browser, testInfo, /Summit Ortho/);

/** Rounds outwards, as Playwright does for an element screenshot. */
const toClip = ([x, y, width, height]: Box) => {
  const left = Math.floor(x);
  const top = Math.floor(y);
  return {
    x: left,
    y: top,
    width: Math.ceil(x + width) - left,
    height: Math.ceil(y + height) - top,
  };
};

const isInViewport = (page: Page, clip: ReturnType<typeof toClip>) => {
  const { width, height } = page.viewportSize()!;
  return (
    clip.x >= 0 &&
    clip.y >= 0 &&
    clip.x + clip.width <= width &&
    clip.y + clip.height <= height
  );
};

/** The shell has the same boxes on every desktop screen, but only this one names them. */
const SHELL_SCREEN = "company";

const boxOfRegion = (screen: string, region: string) =>
  REGIONS[screen].regions[region] ?? REGIONS[SHELL_SCREEN].regions[region];

const cropToBox = (image: Buffer, box: Box) => {
  const { x, y, width, height } = toClip(box);
  const cropped = new PNG({ width, height });
  PNG.bitblt(PNG.sync.read(image), cropped, x, y, width, height);
  return PNG.sync.write(cropped);
};

const referenceOf = (
  screen: string,
  region: string | undefined,
  theme: Theme,
) => {
  if (!region) return readPack(`reference/${theme}/${screen}.png`);
  const isDrawn = region in REGIONS[screen].regions;
  return theme === "light" && isDrawn
    ? readPack(`reference/regions/${screen}/${region}.png`)
    : cropToBox(
        readPack(`reference/${theme}/${screen}.png`),
        boxOfRegion(screen, region),
      );
};

const capture = async (
  page: Page,
  region: string | undefined,
  theme: Theme,
) => {
  const options = { animations: "disabled", caret: "hide" } as const;
  if (!region) return page.screenshot(options);
  const element = page.locator(`[data-region="${region}"]`);
  if (!(await element.count()))
    throw new Error(`MISSING: no element has data-region="${region}"`);
  if (theme === "light") return element.screenshot(options);
  const { x, y, width, height } = (await element.boundingBox())!;
  const clip = toClip([x, y, width, height]);
  // The dark crop shows the unscrolled screen, and an element screenshot scrolls.
  // A page screenshot trims its clip to the viewport, which hides an oversized element.
  return isInViewport(page, clip)
    ? page.screenshot({ ...options, clip })
    : element.screenshot(options);
};

/**
 * Rows that hold a card added after the design was approved, where the drawing is
 * empty. Every drawn row is still compared, at the normal tolerance.
 */
const ADDED_ROWS: Record<string, { top: number; bottom: number }> = {
  // The Google connections card (#968), between the last card and the tab bar.
  "phone-more": { top: 470, bottom: 544 },
};

const withoutAddedRows = (image: Buffer, screen: string): Buffer => {
  const added = ADDED_ROWS[screen];
  if (!added) return image;
  const { top, bottom } = added;
  const source = PNG.sync.read(image);
  const { width, height } = source;
  const kept = new PNG({ width, height: height - (bottom - top) });
  PNG.bitblt(source, kept, 0, 0, width, top, 0, 0);
  PNG.bitblt(source, kept, 0, bottom, width, height - bottom, 0, top);
  return PNG.sync.write(kept);
};

const diffOfPaddedImages = (actual: Buffer, reference: Buffer): Buffer => {
  const images = [actual, reference].map((image) => PNG.sync.read(image));
  const width = Math.max(...images.map((image) => image.width));
  const height = Math.max(...images.map((image) => image.height));
  const [paddedActual, paddedReference] = images.map((image) => {
    const padded = new PNG({ width, height });
    PNG.bitblt(image, padded, 0, 0, image.width, image.height);
    return PNG.sync.write(padded);
  });
  return compareImages(paddedActual, paddedReference).diff!;
};

type CompareOptions = {
  page: Page;
  testInfo: TestInfo;
  screen: string;
  region?: string;
  theme: Theme;
};

export const compareRegion = async ({
  page,
  testInfo,
  screen,
  region,
  theme,
}: CompareOptions) => {
  const [actual, reference] = [
    await capture(page, region, theme),
    referenceOf(screen, region, theme),
  ].map((image) => (region ? image : withoutAddedRows(image, screen)));
  const { pass, reason, diff } = compareImages(actual, reference);
  if (pass) return;

  const name = [screen, region, theme].filter(Boolean).join("-");
  const images = {
    actual,
    reference,
    diff: diff ?? diffOfPaddedImages(actual, reference),
  };
  for (const [kind, image] of Object.entries(images)) {
    const file = testInfo.outputPath(`${name}-${kind}.png`);
    writeFileSync(file, image);
    await testInfo.attach(kind, { path: file, contentType: "image/png" });
  }
  throw new Error(`${name}: ${reason}`);
};

export const expectRegionMatches = async ({
  region,
  ...options
}: OpenOptions & { region: string }) => {
  const page = await openScreen(options);
  try {
    await compareRegion({ ...options, page, region });
  } finally {
    await page.context().close();
  }
};

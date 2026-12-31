import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { PNG } from "pngjs";
import { compareImages } from "../../docs/design/crm-redesign/compare.mjs";
import { adminSupabase } from "../fixtures";
import { openSheet } from "./dealSheet";
import {
  compareRegion,
  findCompanyRoute,
  openPage,
  openScreen,
  PACK,
  seedParityData,
  type Theme,
} from "./parity";
import {
  expectNoSidewaysScroll,
  GOOGLE_DOMAIN,
  turnGoogleOn,
} from "./signInStates";
import { regionOf, setUpStorybook } from "./storybook";

type Options = Parameters<typeof openPage>[0];
type Screen = {
  open: (options: Options) => Promise<Page>;
  comparedRows?: number;
};

const THEMES: Theme[] = ["light", "dark"];
const SEED_TIMEOUT_MS = 120_000;
const LOAD_TIMEOUT_MS = 30_000;
const STILL_MS = 500;
const CONTACTS = "/contacts?perPage=9";
const HOT_CONTACTS = `${CONTACTS}&filter=${encodeURIComponent(
  JSON.stringify({ status: "hot" }),
)}`;
const INVITEE_EMAIL = "sam.rivera@example.com";
const INVITEE_DOMAIN = "example.com";
const OPENED_IN_ORDER = [
  "Dana Ruiz",
  "Owen Blake",
  "Priya Nair",
  "Marcus Webb",
  "Lena Ortiz",
];
const SIDEBAR_ROUTES = ["/", "/approvals", "/contacts", "/companies", "/deals"];
const SIDEBAR_WIDTHS = [320, 1024, 1280, 1920];

let inviteRoute: string;

const redeemInvitation = async () => {
  const { data, error } = await adminSupabase.auth.admin.generateLink({
    // Unlike an invitation, this can be created again when a test is retried.
    type: "magiclink",
    email: INVITEE_EMAIL,
  });
  if (error) throw error;
  const visitor = createClient(
    process.env.VITE_SUPABASE_URL!,
    process.env.VITE_SB_PUBLISHABLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );
  const { data: verified, error: verifyError } = await visitor.auth.verifyOtp({
    type: "magiclink",
    token_hash: data.properties.hashed_token,
  });
  if (verifyError) throw verifyError;
  const { access_token, refresh_token } = verified.session!;
  return `/set-password?${new URLSearchParams({ access_token, refresh_token, type: "invite" })}`;
};

const waitUntilStill = async (page: Page) => {
  let content = "";
  const isStill = async () => {
    const previous = content;
    content = await page.content();
    const loadingIndicators = await page
      .locator('.animate-spin, [data-slot="skeleton"]')
      .count();
    return loadingIndicators === 0 && content === previous;
  };
  await expect
    .poll(isStill, { timeout: LOAD_TIMEOUT_MS, intervals: [STILL_MS] })
    .toBe(true);
  await page.evaluate(() => document.fonts.ready);
};

const goToRoute = (page: Page, route: string) =>
  page.goto(new URL(`#${route}`, page.url()).href);

const contactLink = (page: Page, name: string) =>
  page
    .getByRole("main")
    .locator('a[href*="/contacts/"][href$="/show"]')
    .filter({ hasText: name })
    .first();

const openRoute = (route?: string) => (options: Options) =>
  openScreen({ ...options, route });

const openCompany = (name: RegExp) => async (options: Options) => {
  const route = await findCompanyRoute(options.browser, options.testInfo, name);
  return openScreen({ ...options, route });
};

const openAuthPage = async (
  options: Options,
  route: string,
  googleDomain: string,
) => {
  const page = await openPage(options);
  await turnGoogleOn(page, googleDomain);
  const { origin } = new URL(options.testInfo.project.use.baseURL!);
  await page.goto(`${origin}/#${route}`);
  await expect(
    page.getByRole("button", { name: /^(Sign in|Continue) with Google$/ }),
  ).toBeVisible();
  await page.waitForFunction(() =>
    [...document.images].every((image) => image.complete),
  );
  return page;
};

const openSignIn = (options: Options) =>
  openAuthPage(options, "/login", GOOGLE_DOMAIN);

const openInvitation = (options: Options) =>
  openAuthPage(options, inviteRoute, INVITEE_DOMAIN);

const openToday = async (options: Options) => {
  const page = await openScreen({ ...options, route: CONTACTS });
  const routes: string[] = [];
  for (const name of OPENED_IN_ORDER) {
    const href = await contactLink(page, name).getAttribute("href");
    routes.push(href!.replace(/^#/, ""));
  }
  for (const [index, name] of OPENED_IN_ORDER.entries()) {
    await goToRoute(page, routes[index]);
    await expect(page.getByRole("heading", { name, exact: true })).toBeVisible({
      timeout: LOAD_TIMEOUT_MS,
    });
  }
  await goToRoute(page, "/");
  await expect(regionOf(page, "side-section").getByRole("link")).toContainText(
    OPENED_IN_ORDER.toReversed(),
    { timeout: LOAD_TIMEOUT_MS },
  );
  return page;
};

const openApprovals = async (options: Options) => {
  const page = await openScreen(options);
  await expect(regionOf(page, "decision").getByRole("button")).toHaveText([
    "Approve all 3 recipients",
    "Reject all 3 recipients",
  ]);
  return page;
};

const waitForRestrictionCheckAndTimeline = async (
  page: Page,
  actions: Page | Locator,
) => {
  await expect(
    actions.getByRole("button", { name: "Compose draft" }),
  ).toBeEnabled({ timeout: LOAD_TIMEOUT_MS });
  await expect(actions.getByRole("link", { name: "Call" })).toBeVisible();
  await expect(regionOf(page, "timeline")).toContainText("Pending approval");
};

// The next three press Enter: a click would leave the pointer on the page, and
// the picture would show a hover style.
const openLena = async (options: Options) => {
  // The record keeps the list it was opened from in the sidebar. Filtering here
  // would leave the unfiltered rows on screen until the filtered ones arrive.
  const page = await openScreen({ ...options, route: HOT_CONTACTS });
  await contactLink(page, "Lena Ortiz").press("Enter");
  // Unlike toContainText, toHaveText rejects the longer, unfiltered list.
  await expect(regionOf(page, "side-section").getByRole("link")).toHaveText(
    [/Lena Ortiz/, /Priya Nair/, /Marcus Webb/, "Back to the list"],
    { timeout: LOAD_TIMEOUT_MS },
  );
  // The Outreach drafts card has a second Compose draft button.
  await waitForRestrictionCheckAndTimeline(page, regionOf(page, "header"));
  return page;
};

const openLenaOnPhone = async (options: Options) => {
  const page = await openScreen({ ...options, route: CONTACTS });
  await page
    .getByRole("main")
    .getByRole("link", { name: /Lena Ortiz/ })
    .press("Enter");
  await waitForRestrictionCheckAndTimeline(page, page);
  return page;
};

const openDraftOnPhone = async (options: Options) => {
  const page = await openScreen(options);
  await page
    .getByRole("link", { name: "Intro for the anesthesia group" })
    .press("Enter");
  await expect(
    page.getByRole("heading", { name: "Recipient 1 of 3" }),
  ).toBeVisible();
  await expect(regionOf(page, "actions").getByRole("button")).toHaveText([
    "Approve all 3 recipients",
    "Reject all 3 recipients",
  ]);
  return page;
};

const openDeal = async (options: Options) => {
  const page = await openSheet(options);
  await page.mouse.move(0, 0);
  return page;
};

const SCREENS: Record<string, Screen> = {
  today: { open: openToday },
  approvals: { open: openApprovals },
  contacts: { open: openRoute() },
  "contacts-filtered": { open: openRoute() },
  // The Provider research card (#373) came after the design was approved. It
  // starts at y 1201, where the drawing is empty: the last region ends at y 1177.
  // Rows 0 to 1200 of both images are compared, at the normal tolerance.
  contact: { open: openLena, comparedRows: 1201 },
  companies: { open: openRoute() },
  company: { open: openCompany(/Summit Ortho/) },
  "rcm-company": { open: openCompany(/Clearpath RCM/) },
  deals: { open: openRoute() },
  deal: { open: openDeal },
  "sign-in": { open: openSignIn },
  invite: { open: openInvitation },
  "phone-today": { open: openRoute() },
  "phone-approval": { open: openDraftOnPhone },
  "phone-contacts": { open: openRoute("/contacts") },
  "phone-contact": { open: openLenaOnPhone },
  "phone-deals": { open: openRoute() },
  "phone-more": { open: openRoute("/more") },
  "phone-sign-in": { open: openSignIn },
  "phone-invite": { open: openInvitation },
};

const keepRows = (image: Buffer, rows: number) => {
  const source = PNG.sync.read(image);
  const kept = new PNG({ width: source.width, height: rows });
  PNG.bitblt(source, kept, 0, 0, source.width, rows);
  return PNG.sync.write(kept);
};

const compareRows = async (
  page: Page,
  { testInfo, screen, theme }: Options,
  rows: number,
) => {
  const [actual, reference] = [
    await page.screenshot({ animations: "disabled", caret: "hide" }),
    readFileSync(path.join(PACK, `reference/${theme}/${screen}.png`)),
  ].map((image) => keepRows(image, rows));
  const { pass, reason, diff } = compareImages(actual, reference);
  if (pass) return;

  for (const [kind, image] of Object.entries({ actual, reference, diff })) {
    const file = testInfo.outputPath(`${screen}-${theme}-${kind}.png`);
    writeFileSync(file, image!);
    await testInfo.attach(kind, { path: file, contentType: "image/png" });
  }
  throw new Error(`${screen}-${theme}: ${reason}`);
};

test.describe("on the running app", () => {
  test.beforeAll(async () => {
    test.setTimeout(SEED_TIMEOUT_MS);
    seedParityData();
    inviteRoute = await redeemInvitation();
  });

  for (const [screen, { open, comparedRows }] of Object.entries(SCREENS)) {
    for (const theme of THEMES) {
      test(`${theme} ${screen} matches its whole reference`, async ({
        browser,
      }, testInfo) => {
        const options = { browser, testInfo, screen, theme };
        const page = await open(options);
        await waitUntilStill(page);

        await (comparedRows
          ? compareRows(page, options, comparedRows)
          : compareRegion({ ...options, page }));

        await page.context().close();
      });
    }
  }

  test("no sidebar page scrolls sideways from a phone to a wide window", async ({
    browser,
  }, testInfo) => {
    const page = await openScreen({
      browser,
      testInfo,
      screen: "today",
      theme: "light",
    });

    for (const width of SIDEBAR_WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      for (const route of SIDEBAR_ROUTES) {
        await goToRoute(page, route);
        await waitUntilStill(page);
        await expectNoSidewaysScroll(page, width);
      }
    }
    await page.context().close();
  });
});

test.describe("in Storybook", () => {
  const { openStory } = setUpStorybook();

  // The running form also has a photo, shared channels and a newsletter switch,
  // which the board leaves out. The story shows the drawn form in the real shell.
  for (const theme of THEMES) {
    test(`${theme} contact-form matches its whole reference`, async ({
      browser,
    }, testInfo) => {
      const options = { browser, testInfo, screen: "contact-form", theme };
      const page = await openStory(
        options,
        "redesign-contact-form--drawn-screen",
        "form",
      );
      await expect(
        page.getByRole("link", { name: "Approvals 3" }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: /Approver/ }),
      ).toBeVisible();
      await waitUntilStill(page);

      await compareRegion({ ...options, page });

      await page.context().close();
    });
  }
});

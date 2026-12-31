import { readFileSync } from "node:fs";
import path from "node:path";
import {
  type Browser,
  expect,
  type Locator,
  type Page,
  test,
  type TestInfo,
} from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { adminSupabase } from "../fixtures";
import {
  openBoard,
  openPage,
  PACK,
  seedParityData,
  type Theme,
} from "./parity";
import {
  expectNoSidewaysScroll,
  expectSpecimen,
  turnGoogleOn,
  WIDTHS,
} from "./signInStates";

const SEED_TIMEOUT_MS = 120_000;
const THEMES = ["light", "dark"] as const;
const INVITEE = { name: "Sam Rivera", email: "sam.rivera@example.com" };
const EXPIRED_LINK = "/set-password?error=otp_expired";
const JOIN = "Join aut0 CRM";
const SAVE = "Save password and continue";
const LABELS = ["New password", "Confirm password"];
const STYLED_TEXTS = [JOIN, "SR", INVITEE.name, INVITEE.email, ...LABELS];
const COMPARED_STYLES = [
  "color",
  "background-color",
  "font-size",
  "font-weight",
  "letter-spacing",
];
const FORM_GAP_PX = 16;
/** Chromium lays out in 1/64 px, and the pack rounds its boxes to 0.01 px. */
const BOX_TOLERANCE_PX = 0.03;

interface Measured {
  region: string | null;
  tag: string;
  box: [x: number, y: number, width: number, height: number];
  text?: string;
}

const MEASURED = (
  JSON.parse(
    readFileSync(path.join(PACK, "measurements/invite.json"), "utf8"),
  ) as Measured[]
).filter(({ region }) => region === "form");

const measuredBox = (text: string) =>
  MEASURED.find((element) => element.text === text)!.box;

const MEASURED_CARD = MEASURED.find(
  ({ tag, text }) => tag === "div" && !text,
)!.box;
const MEASURED_INPUTS = MEASURED.filter(({ tag }) => tag === "input");

let inviteLink: string;

const redeemInvitation = async () => {
  const { data, error } = await adminSupabase.auth.admin.generateLink({
    // Unlike an invitation, this can be created again when a test is retried.
    type: "magiclink",
    email: INVITEE.email,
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

const openLink = async (
  browser: Browser,
  testInfo: TestInfo,
  {
    link,
    heading,
    theme,
    hasGoogle = false,
  }: { link: string; heading: string; theme: Theme; hasGoogle?: boolean },
) => {
  const page = await openPage({ browser, testInfo, screen: "invite", theme });
  if (hasGoogle) await turnGoogleOn(page);
  const { origin } = new URL(testInfo.project.use.baseURL!);
  await page.goto(`${origin}/#${link}`);
  await expect(page.getByRole("heading", { name: heading })).toBeVisible();
  await expect(page).toHaveURL(`${origin}/#/set-password`);
  await page.waitForFunction(() =>
    [...document.images].every((image) => image.complete),
  );
  await page.evaluate(() => document.fonts.ready);
  return page;
};

const formOf = (page: Page) => page.locator('[data-region="form"]');

const textOf = (page: Page, text: string) =>
  formOf(page).getByText(text, { exact: true });

const reserveGoogleBlock = (page: Page) => {
  const [, googleTop] = measuredBox("Continue with Google");
  const [, passwordTop] = measuredBox("New password");
  return page.getByTestId("invitee").evaluate(
    (card, height) => {
      const spacer = document.createElement("div");
      spacer.style.height = `${height}px`;
      card.after(spacer);
    },
    passwordTop - googleTop - FORM_GAP_PX,
  );
};

const expectBox = async (
  element: Locator,
  name: string,
  expected: Measured["box"],
) => {
  const { x, y, width, height } = (await element.boundingBox())!;
  [x, y, width, height].forEach((length, index) => {
    expect(
      Math.abs(length - expected[index]),
      `${name}: ${[x, y, width, height]} instead of ${expected}`,
    ).toBeLessThanOrEqual(BOX_TOLERANCE_PX);
  });
};

const stylesOf = (element: Locator) =>
  element.evaluate((node, names) => {
    const styles = getComputedStyle(node);
    return names.map((name) => `${name}: ${styles.getPropertyValue(name)}`);
  }, COMPARED_STYLES);

test.beforeAll(async () => {
  test.setTimeout(SEED_TIMEOUT_MS);
  seedParityData();
  inviteLink = await redeemInvitation();
});

for (const theme of THEMES) {
  test(`the invitation form sits at its measured boxes in ${theme}`, async ({
    browser,
  }, testInfo) => {
    const page = await openLink(browser, testInfo, {
      link: inviteLink,
      heading: JOIN,
      theme,
    });
    const board = await openBoard({
      browser,
      testInfo,
      screen: "invite",
      theme,
    });
    await expect(page.getByText(/Google|or choose a password/)).toHaveCount(0);
    await reserveGoogleBlock(page);

    for (const text of [...STYLED_TEXTS, SAVE]) {
      await expectBox(textOf(page, text), text, measuredBox(text));
    }
    await expectBox(page.getByTestId("invitee"), "card", MEASURED_CARD);
    for (const [index, label] of LABELS.entries()) {
      const input = page.getByLabel(label);
      await expectBox(input, `${label} input`, MEASURED_INPUTS[index].box);
      expect(await stylesOf(input)).toEqual(
        await stylesOf(board.getByLabel(label)),
      );
    }
    for (const text of STYLED_TEXTS) {
      expect(await stylesOf(textOf(page, text)), text).toEqual(
        await stylesOf(textOf(board, text)),
      );
    }
    await page.context().close();
    await board.context().close();
  });

  test(`shows the ${theme} invitation-link-expired-or-already-used state`, async ({
    browser,
  }, testInfo) => {
    const page = await openLink(browser, testInfo, {
      link: EXPIRED_LINK,
      heading: "This link no longer works",
      theme,
    });

    await expectSpecimen({
      page,
      testInfo,
      specimen: "invitation-link-expired-or-already-used",
      theme,
    });
    await page.context().close();
  });

  test(`shows the ${theme} invited-address-is-outside-aut0-io state`, async ({
    browser,
  }, testInfo) => {
    const page = await openLink(browser, testInfo, {
      link: inviteLink,
      heading: JOIN,
      theme,
      hasGoogle: true,
    });

    await expectSpecimen({
      page,
      testInfo,
      specimen: "invited-address-is-outside-aut0-io",
      theme,
    });
    await page.context().close();
  });
}

test("the invitation never scrolls sideways", async ({ browser }, testInfo) => {
  const page = await openLink(browser, testInfo, {
    link: inviteLink,
    heading: JOIN,
    theme: "light",
  });

  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: width < 768 ? 844 : 900 });
    await expectNoSidewaysScroll(page, width);
  }
  await page.context().close();
});

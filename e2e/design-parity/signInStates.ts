import { expect, type Page, type TestInfo } from "@playwright/test";
import { compareRegion, REGIONS, type Theme } from "./parity";

export const GOOGLE_DOMAIN = "aut0.io";
export const WIDTHS = [320, 390, 768, 1024, 1440, 1920];
const SPECIMENS = "sign-in-states";
/** Chromium lays out in 1/64 px. The pack rounds its boxes to 0.01 px. */
const LAYOUT_UNITS_PER_PX = 64;

export const turnGoogleOn = (page: Page, domain = GOOGLE_DOMAIN) =>
  page.route("**/config.js", async (route) => {
    const response = await route.fetch();
    const script = await response.text();
    await route.fulfill({
      response,
      body: `${script}\nwindow._atomicCrmConfig.googleSignInDomain = "${domain}";`,
    });
  });

export const expectNoSidewaysScroll = async (page: Page, width: number) => {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow, `overflow at ${width} px`).toBeLessThanOrEqual(0);
};

const clearHoverAndFocus = async (page: Page) => {
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
};

/**
 * The specimens draw the form in a card with a smaller heading, on a gray sheet.
 * This gives the live form that frame and leaves everything inside it alone.
 */
const frameAsSpecimen = async (page: Page, specimen: string) => {
  const { viewport, regions } = REGIONS[SPECIMENS];
  const [width, height] = viewport;
  const box = regions[specimen].map(
    (length) =>
      `${Math.round(length * LAYOUT_UNITS_PER_PX) / LAYOUT_UNITS_PER_PX}px`,
  );
  await page.setViewportSize({ width, height });
  await page.locator('[data-region="form"]').evaluate(
    (form, { region, box: [left, top, width, height] }) => {
      const sheet = document.createElement("div");
      Object.assign(sheet.style, {
        position: "fixed",
        inset: "0",
        background: "var(--muted)",
      });
      form.before(sheet);
      form.setAttribute("data-region", region);
      Object.assign((form as HTMLElement).style, {
        position: "fixed",
        left,
        top,
        width,
        height,
        padding: "28px",
        border: "1px solid var(--border)",
        borderRadius: "14px",
        background: "var(--card)",
      });
      form.querySelector("h1")!.style.fontSize = "28px";
    },
    { region: specimen, box },
  );
};

export const expectSpecimen = async ({
  page,
  testInfo,
  specimen,
  theme,
}: {
  page: Page;
  testInfo: TestInfo;
  specimen: string;
  theme: Theme;
}) => {
  await clearHoverAndFocus(page);
  await frameAsSpecimen(page, specimen);
  await compareRegion({
    page,
    testInfo,
    screen: SPECIMENS,
    region: specimen,
    theme,
  });
};

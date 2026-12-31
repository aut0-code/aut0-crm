import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  DESIGN_PARITY_PASSWORD,
  readParityData,
} from "../../scripts/fixtures/designParityRows.ts";
import {
  compareRegion,
  openScreen,
  seedParityData,
  type Theme,
} from "./parity";

const SEED_TIMEOUT_MS = 120_000;
const SIGN_IN_TIMEOUT_MS = 30_000;
const THEMES: Theme[] = ["light", "dark"];
const PAGE_SIZE = 25;
const PHONE_WIDTHS = [320, 390];
const SCROLL_KEY = "companies.list.scrollPosition";

const { sales, viewer } = readParityData();
const { email } = sales.find(({ key }) => key === viewer)!;

test.beforeAll(() => {
  test.setTimeout(SEED_TIMEOUT_MS);
  seedParityData();
});

for (const theme of THEMES) {
  test(`the More page matches the reference in ${theme}`, async ({
    browser,
  }, testInfo) => {
    const screen = "phone-more";
    const page = await openScreen({
      browser,
      testInfo,
      screen,
      theme,
      route: "/more",
    });
    try {
      await compareRegion({ page, testInfo, screen, theme });
    } finally {
      await page.context().close();
    }
  });
}

// The list saves its scroll position with a debounce, which never ends on the fixed
// clock of openScreen. This journey runs on the real clock.
const openCompanies = async (page: Page) => {
  await page.goto("/#/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(DESIGN_PARITY_PASSWORD);
  const submit = page.getByRole("button", { name: "Sign in", exact: true });
  await submit.click();
  await expect(submit).toBeHidden({ timeout: SIGN_IN_TIMEOUT_MS });
  await page.getByRole("link", { name: "More", exact: true }).click();
  await page
    .getByRole("main")
    .getByRole("link", { name: /^Companies\s*54 providers, 7 RCM companies$/ })
    .click();
};

const scrollOf = (page: Page) => page.evaluate(() => window.scrollY);

const savedScrollOf = (page: Page) =>
  page.evaluate((suffix) => {
    const key = Object.keys(localStorage).find((name) => name.endsWith(suffix));
    return key ? Number(localStorage.getItem(key)) : null;
  }, SCROLL_KEY);

// Taps in the page, because a Playwright click can take longer than the 250 ms
// after which ra-core saves the scroll position. Forgets the saved position first,
// so that the next one read is the one saved after the tap.
const scrollToAndTap = (link: Locator) =>
  link.evaluate(async (element: HTMLElement, suffix) => {
    Object.keys(localStorage)
      .filter((name) => name.endsWith(suffix))
      .forEach((name) => localStorage.removeItem(name));
    const scrolled = new Promise((resolve) =>
      window.addEventListener("scroll", resolve, { once: true }),
    );
    element.scrollIntoView({ block: "center" });
    await scrolled;
    const { scrollY } = window;
    element.click();
    return scrollY;
  }, SCROLL_KEY);

test.describe("the companies list", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("browses companies on a phone and returns to the same place", async ({
    page,
  }) => {
    await openCompanies(page);
    const main = page.getByRole("main");
    const rows = main.getByRole("listitem");
    const typeOf = (name: string) =>
      page
        .getByRole("group", { name: "Company type" })
        .getByRole("button", { name, exact: true });

    await expect(rows).toHaveCount(PAGE_SIZE);
    await rows.last().scrollIntoViewIfNeeded();
    await page.mouse.wheel(0, 2_000);
    await expect(rows).toHaveCount(2 * PAGE_SIZE);

    await page.getByRole("button", { name: "Add filter" }).click();
    const sheet = page.getByRole("dialog");
    await sheet
      .getByRole("searchbox", { name: "Search companies" })
      .fill("Alder");
    await sheet.getByRole("button", { name: "Confirm" }).click();
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText("Alder Spine Center");
    await expect(rows).toContainText("Neurosurgery · Portland, OR");

    await page.getByRole("button", { name: "Add filter" }).click();
    await sheet.getByRole("button", { name: "Clear filters" }).click();
    await expect(rows).toHaveCount(2 * PAGE_SIZE);

    await typeOf("RCM companies").click();
    await expect(rows).toHaveCount(7);
    await expect(rows.filter({ hasText: "RCM company" })).toHaveCount(7);

    await typeOf("Providers").click();
    await expect(rows).toHaveCount(PAGE_SIZE);
    await expect(rows.filter({ hasText: "RCM company" })).toHaveCount(0);
    const opened = rows.nth(15).getByRole("link");
    const scrollY = await scrollToAndTap(opened);
    expect(scrollY).toBeGreaterThan(500);
    await expect(page).toHaveURL(/#\/companies\/[^/]+\/show$/);
    // ra-core saves 250 ms after the last scroll, so it reads the company page.
    await expect.poll(() => savedScrollOf(page)).toBe(0);
    await page.getByRole("button", { name: "Back to list" }).click();

    await expect(opened).toBeInViewport();
    await expect(typeOf("Providers")).toHaveAttribute("aria-pressed", "true");
    expect(Math.abs((await scrollOf(page)) - scrollY)).toBeLessThanOrEqual(1);
  });

  test("never scrolls sideways", async ({ page }) => {
    await openCompanies(page);
    await expect(page.getByRole("main").getByRole("listitem")).toHaveCount(
      PAGE_SIZE,
    );

    for (const width of PHONE_WIDTHS) {
      await page.setViewportSize({ width, height: 844 });
      const overflowOf = (selector: string) =>
        page
          .locator(selector)
          .evaluate(
            ({ scrollWidth, clientWidth }) => scrollWidth - clientWidth,
          );
      await expect.poll(() => overflowOf("html")).toBeLessThanOrEqual(0);
      await expect.poll(() => overflowOf("main")).toBeLessThanOrEqual(0);
    }
  });
});

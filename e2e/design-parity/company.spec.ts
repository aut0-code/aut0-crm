import {
  type Browser,
  expect,
  type Page,
  test,
  type TestInfo,
} from "@playwright/test";
import {
  compareRegion,
  openScreen,
  seedParityData,
  type Theme,
} from "./parity";
import { regionOf, setUpStorybook } from "./storybook";

const SCREEN = "company";
const SPECIMEN_SCREEN = "components";
const SPECIMEN_REGION = "not-known-yet";
const SPECIMEN_STORY_ID =
  "atomic-crm-companies-current-vendor-card--not-known-yet";
const OWNED_REGIONS = [
  "header",
  "tabs",
  "contacts",
  "deals",
  "current-vendor",
  "details",
  "about",
];
const OVERVIEW_REGIONS = [...OWNED_REGIONS, "activity"];
const WIDTHS = [320, 390, 768, 1024, 1440, 1920];
const PHONE_BREAKPOINT = 768;
const COMPANY_NAMES = [
  "Alder Spine Center",
  "Bayline Surgical",
  "Clearpath RCM",
  "Harborview Anesthesia",
  "Summit Ortho",
] as const;
type CompanyRoutes = Record<(typeof COMPANY_NAMES)[number], string>;
const THEMES: Theme[] = ["light", "dark"];
const SEED_TIMEOUT_MS = 120_000;

const findCompanyRoutes = async (browser: Browser, testInfo: TestInfo) => {
  const page = await openScreen({
    browser,
    testInfo,
    screen: "companies",
    theme: "light",
  });
  const table = page.getByRole("table", { name: "Companies" });
  const routes = await Promise.all(
    COMPANY_NAMES.map(async (name) => {
      const href = await table.getByRole("link", { name }).getAttribute("href");
      return [name, href!.replace(/^#/, "")];
    }),
  );
  await page.context().close();
  return Object.fromEntries(routes) as CompanyRoutes;
};

const sidewaysOverflowOf = (page: Page) =>
  page.evaluate(() => {
    const { scrollWidth, clientWidth } = document.documentElement;
    return scrollWidth - clientWidth;
  });

const expectOneColumn = async (page: Page, width: number) => {
  let previousBottom = 0;
  const lefts = new Set<number>();
  for (const region of OVERVIEW_REGIONS) {
    const { x, y, height } = (await regionOf(page, region).boundingBox())!;
    expect(y, `${region} at ${width}px`).toBeGreaterThanOrEqual(previousBottom);
    previousBottom = y + height;
    lefts.add(x);
  }
  expect(lefts.size, `left edges at ${width}px`).toBe(1);
};

test.afterEach(async ({ browser }) => {
  await Promise.all(browser.contexts().map((context) => context.close()));
});

test.describe("the Overview of a provider", () => {
  let routes: CompanyRoutes;

  test.beforeAll(async ({ browser }, testInfo) => {
    test.setTimeout(SEED_TIMEOUT_MS);
    seedParityData();
    routes = await findCompanyRoutes(browser, testInfo);
  });

  for (const theme of THEMES) {
    test(`matches the ${theme} reference in every owned region`, async ({
      browser,
    }, testInfo) => {
      const options = { browser, testInfo, screen: SCREEN, theme };
      const page = await openScreen({
        ...options,
        route: routes["Summit Ortho"],
      });

      const differences: string[] = [];
      for (const region of OWNED_REGIONS) {
        await compareRegion({ ...options, page, region }).catch(
          ({ message }: Error) => differences.push(message),
        );
      }

      expect(differences).toEqual([]);
    });
  }

  const openCompany = (
    options: Pick<Parameters<typeof openScreen>[0], "browser" | "testInfo">,
    name: keyof CompanyRoutes,
  ) =>
    openScreen({
      ...options,
      screen: SCREEN,
      theme: "light",
      route: routes[name],
    });

  test("never scrolls sideways, and stacks in one column on a phone", async ({
    browser,
  }, testInfo) => {
    const page = await openCompany({ browser, testInfo }, "Summit Ortho");

    for (const width of WIDTHS) {
      const isPhone = width < PHONE_BREAKPOINT;
      await page.setViewportSize({ width, height: 844 });
      await expect(
        page.getByRole("button", { name: "Back to list" }),
      ).toHaveCount(isPhone ? 1 : 0);
      for (const region of OVERVIEW_REGIONS) {
        await expect(regionOf(page, region)).toBeVisible();
      }
      await expect(page.locator('[data-slot="skeleton"]')).toHaveCount(0);

      if (isPhone) await expectOneColumn(page, width);
      await expect
        .poll(() => sidewaysOverflowOf(page), {
          message: `sideways overflow at ${width}px`,
        })
        .toBeLessThanOrEqual(0);
    }
  });

  test("offers to add the vendor when none is recorded", async ({
    browser,
  }, testInfo) => {
    const page = await openCompany({ browser, testInfo }, "Alder Spine Center");

    const card = regionOf(page, "not-known-yet");
    await expect(
      card.getByRole("heading", { name: "Current vendor" }),
    ).toBeVisible();
    await expect(card).toContainText(
      "We do not know who handles their billing or NSA disputes.",
    );
    await expect(
      card.getByRole("link", { name: "Add what you know" }),
    ).toHaveAttribute(
      "href",
      `#${routes["Alder Spine Center"].replace(/\/show$/, "")}`,
    );
    await expect(regionOf(page, "current-vendor")).toHaveCount(0);
  });

  test("shows a vendor we do not track as plain text", async ({
    browser,
  }, testInfo) => {
    const page = await openCompany({ browser, testInfo }, "Summit Ortho");

    const card = regionOf(page, "current-vendor");
    await expect(card.getByText("Meridian Claims Law")).toBeVisible();
    await expect(
      card.getByRole("link", { name: "Meridian Claims Law" }),
    ).toHaveCount(0);
    await expect(card).toContainText(
      "For our own context. Nothing is connected to this vendor.",
    );
  });

  test("links a vendor we track to its company", async ({
    browser,
  }, testInfo) => {
    const page = await openCompany({ browser, testInfo }, "Bayline Surgical");

    await regionOf(page, "current-vendor")
      .getByRole("link", { name: "Clearpath RCM" })
      .click();

    await expect(page).toHaveURL(
      ({ hash }) => hash === `#${routes["Clearpath RCM"]}`,
    );
    await expect(
      page.getByRole("heading", { name: "Clearpath RCM", level: 1 }),
    ).toBeVisible();
  });

  test("shows the first five contacts and leads to the others", async ({
    browser,
  }, testInfo) => {
    const page = await openCompany(
      { browser, testInfo },
      "Harborview Anesthesia",
    );
    const contacts = regionOf(page, "contacts").getByRole("rowheader");
    await expect(contacts).toHaveCount(5);

    await page.getByRole("link", { name: "View all contacts (9)" }).click();

    await expect(page).toHaveURL(
      ({ hash }) => hash === `#${routes["Harborview Anesthesia"]}/contacts`,
    );
    await expect(contacts).toHaveCount(9);
  });
});

test.describe("the vendor card without a vendor", () => {
  const { openStory } = setUpStorybook();

  for (const theme of THEMES) {
    test(`matches the ${theme} reference`, async ({ browser }, testInfo) => {
      const options = { browser, testInfo, screen: SPECIMEN_SCREEN, theme };
      const page = await openStory(options, SPECIMEN_STORY_ID, SPECIMEN_REGION);

      await compareRegion({ ...options, page, region: SPECIMEN_REGION });
    });
  }
});

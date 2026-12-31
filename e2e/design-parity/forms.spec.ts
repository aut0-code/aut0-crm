import {
  type Browser,
  expect,
  type Locator,
  type Page,
  test,
  type TestInfo,
} from "@playwright/test";
import { compareRegion, openScreen, seedParityData } from "./parity";
import { regionOf, setUpStorybook } from "./storybook";

const SEED_TIMEOUT_MS = 120_000;
const SCREEN = "contact-form";
const STORY_ID = "redesign-contact-form--drawn";

const SECTIONS = [
  {
    title: "Person",
    note: "Who they are and where they work.",
    labels: [
      "First name (required)",
      "Last name (required)",
      "Title or specialty",
      "Practice",
      "Gender",
      "LinkedIn",
    ],
  },
  {
    title: "Reach",
    note: "A direct channel reaches this person. A shared office inbox is read by several people.",
    labels: [],
  },
  {
    title: "Context",
    note: "Anything the next person should know.",
    labels: ["Background", "Account manager", "Tags"],
  },
];
const LINE_FIELDS = SECTIONS.flatMap(({ labels }) => labels).filter(
  (label) => label !== "Background",
);

const { openStory } = setUpStorybook();

const boxOf = async (locator: Locator) => (await locator.boundingBox())!;

const sectionOf = (page: Page, title: string) =>
  page
    .locator("section")
    .filter({ has: page.getByRole("heading", { level: 2, name: title }) });

const expectNoSidewaysScroll = async (page: Page) =>
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    ),
  ).toBeLessThanOrEqual(0);

const expectFieldHeight = async (page: Page, height: number) => {
  for (const label of LINE_FIELDS) {
    const field = page.getByLabel(label, { exact: true });
    expect((await boxOf(field)).height, label).toBe(height);
  }
};

const expectSections = async (page: Page) => {
  await expect(
    page.locator("section").getByRole("heading", { level: 2 }),
  ).toHaveText(SECTIONS.map(({ title }) => title));
  for (const { title, note, labels } of SECTIONS) {
    const section = sectionOf(page, title);
    await expect(section.getByText(note, { exact: true })).toBeVisible();
    for (const label of labels) {
      await expect(section.getByLabel(label, { exact: true })).toBeVisible();
    }
  }
  const lastField = (title: string) =>
    sectionOf(page, title).locator("> div").last().locator("> *").last();
  await expect(
    lastField("Person").getByRole("button", { name: "Change" }),
  ).toBeVisible();
  await expect(
    lastField("Context").getByRole("switch", { name: "Has newsletter" }),
  ).toBeVisible();
  await expect(page.getByLabel("Tags", { exact: true })).toHaveText(
    "Owner operator, Colorado",
  );
  const reach = sectionOf(page, "Reach");
  for (const [value, scope] of [
    ["lena.ortiz@example.com", "Direct"],
    ["frontdesk@example.com", "Shared office"],
  ]) {
    await expect(
      reach.getByRole("listitem").filter({ hasText: value }),
    ).toContainText(scope);
  }
  for (const name of ["Add email", "Add phone"]) {
    await expect(reach.getByRole("button", { name })).toBeVisible();
  }
};

const openEditForm = async (page: Page) => {
  await page.getByRole("button", { name: "More contact actions" }).click();
  await page.getByRole("menuitem", { name: "Edit contact" }).click();
};

const openContacts = (browser: Browser, testInfo: TestInfo) =>
  openScreen({ browser, testInfo, screen: "contacts", theme: "light" });

const findLenaRoute = async (browser: Browser, testInfo: TestInfo) => {
  const page = await openContacts(browser, testInfo);
  const href = await page
    .locator('a[href*="/contacts/"][href$="/show"]', { hasText: "Lena Ortiz" })
    .getAttribute("href");
  await page.context().close();
  return href!.replace(/^#/, "").replace(/\/show$/, "");
};

for (const theme of ["light", "dark"] as const) {
  test(`the drawn contact form matches the ${theme} reference`, async ({
    browser,
  }, testInfo) => {
    const options = { browser, testInfo, screen: SCREEN, theme };

    const page = await openStory(options, STORY_ID, "form");

    await compareRegion({ ...options, page, region: "form" });
    await page.context().close();
  });
}

test.describe("on the running app", () => {
  test.beforeAll(() => {
    test.setTimeout(SEED_TIMEOUT_MS);
    seedParityData();
  });

  for (const theme of ["light", "dark"] as const) {
    test(`the title of the contact form matches the ${theme} reference`, async ({
      browser,
    }, testInfo) => {
      const route = await findLenaRoute(browser, testInfo);
      const options = { browser, testInfo, screen: SCREEN, theme };

      const page = await openScreen({ ...options, route });

      await expect(regionOf(page, "title").getByRole("heading")).toHaveText(
        "Edit contact",
      );
      await compareRegion({ ...options, page, region: "title" });
      await page.context().close();
    });
  }

  for (const theme of ["light", "dark"] as const) {
    test(`Lena's edit form keeps the fields the board leaves out in the ${theme} theme`, async ({
      browser,
    }, testInfo) => {
      const route = await findLenaRoute(browser, testInfo);
      const page = await openScreen({
        ...{ browser, testInfo, screen: SCREEN, theme },
        route: `${route}/show`,
      });
      await openEditForm(page);

      await expectSections(page);
      const heading = page.getByRole("heading", { level: 2, name: "Person" });
      await expect(heading).toHaveCSS("font-size", "17px");
      await expect(heading).toHaveCSS("font-weight", "600");
      await expectFieldHeight(page, 40);
      const [manager, tags] = await Promise.all(
        ["Account manager", "Tags"].map((label) =>
          boxOf(page.getByLabel(label, { exact: true })),
        ),
      );
      expect(tags.y).toBe(manager.y);
      expect(tags.width).toBe(manager.width);

      const form = regionOf(page, "form");
      const card = await boxOf(form);
      expect(card.width).toBeLessThanOrEqual(1000);
      const [remove, cancel, save, exportCard, merge] = await Promise.all(
        [
          form.getByRole("button", { name: "Delete contact" }),
          form.getByRole("button", { name: "Cancel" }),
          form.getByRole("button", { name: "Save contact" }),
          page.getByRole("button", { name: "Export to vCard" }),
          page.getByRole("button", { name: "Merge with another contact" }),
        ].map(boxOf),
      );
      const middle = card.x + card.width / 2;
      expect(remove.x + remove.width).toBeLessThan(middle);
      expect(cancel.x).toBeGreaterThan(middle);
      expect(save.x).toBeGreaterThan(cancel.x);
      expect(exportCard.y).toBeGreaterThan(card.y + card.height);
      expect(merge.y).toBe(exportCard.y);

      await expectNoSidewaysScroll(page);
      await page.setViewportSize({ width: 1920, height: 1110 });
      await expectNoSidewaysScroll(page);
      expect((await boxOf(form)).width).toBeLessThanOrEqual(1000);
      await page.context().close();
    });
  }

  test("Lena's edit form stacks into one column on a phone", async ({
    browser,
  }, testInfo) => {
    const route = await findLenaRoute(browser, testInfo);
    const page = await openScreen({
      ...{ browser, testInfo, screen: "phone-contacts", theme: "light" },
      route: `${route}/show`,
    });

    await openEditForm(page);

    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await expectSections(page);
      await expectFieldHeight(page, 44);
      const note = await boxOf(page.getByText(SECTIONS[0].note));
      const fields = await Promise.all(
        SECTIONS[0].labels.map((label) =>
          boxOf(page.getByLabel(label, { exact: true })),
        ),
      );
      expect(new Set(fields.map(({ x }) => x))).toEqual(new Set([note.x]));
      expect(fields[0].y).toBeGreaterThan(note.y + note.height);
      await expectNoSidewaysScroll(page);
      const overflow = await sectionOf(page, "Reach").evaluate(
        (section) => section.scrollWidth - section.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
    }
    await page.context().close();
  });

  test("a new contact opens under a title of the same style", async ({
    browser,
  }, testInfo) => {
    const page = await openContacts(browser, testInfo);

    await page.locator('a[href="#/contacts/create"]').click();

    const heading = regionOf(page, "title").getByRole("heading", { level: 1 });
    await expect(heading).toHaveText("New contact");
    await expect(heading).toHaveCSS("font-size", "30px");
    await expect(heading).toHaveCSS("font-weight", "600");
    await expect(heading).toHaveCSS("line-height", "34.5px");
    await page.context().close();
  });
});

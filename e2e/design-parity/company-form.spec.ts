import {
  type Browser,
  expect,
  type Page,
  test,
  type TestInfo,
} from "@playwright/test";
import { openScreen, seedParityData } from "./parity";
import { regionOf, setUpStorybook } from "./storybook";

const SEED_TIMEOUT_MS = 120_000;
const CONTACT_FORM_STORY = "redesign-contact-form--drawn";
const SCREEN = "contact-form";
const SUMMIT_SEARCH = `/companies?filter=${encodeURIComponent(
  JSON.stringify({ q: "Summit Ortho" }),
)}`;
const PHONE_WIDTHS = [320, 390];
const DESKTOP_WIDTHS = [768, 1024, 1440, 1920];
const PHONE_FIELD_HEIGHT = 44;

const { openStory } = setUpStorybook();

test.beforeAll(() => {
  test.setTimeout(SEED_TIMEOUT_MS);
  seedParityData();
});

const findSummitRoute = async (browser: Browser, testInfo: TestInfo) => {
  const page = await openScreen({
    browser,
    testInfo,
    screen: "companies",
    theme: "light",
    route: SUMMIT_SEARCH,
  });
  const href = await page
    .locator('a[href*="/companies/"][href$="/show"]', {
      hasText: "Summit Ortho",
    })
    .first()
    .getAttribute("href");
  await page.context().close();
  return href!.replace(/^#/, "").replace(/\/show$/, "");
};

const resizeAndWaitForRemount = async (page: Page, width: number) => {
  await page.setViewportSize({ width, height: 844 });
  await expect(regionOf(page, "form")).toBeVisible();
};

const measureForm = (page: Page) =>
  regionOf(page, "form").evaluate((card) => {
    const find = (root: Element, selector: string) => {
      const element = root.querySelector(selector);
      if (!element) throw new Error(`The form has no ${selector}`);
      return element;
    };
    const boxOf = (element: Element) => element.getBoundingClientRect();
    const stylesOf = (element: Element, properties: string[]) => {
      const styles = getComputedStyle(element);
      return properties.map(
        (name) => `${name}: ${styles.getPropertyValue(name)}`,
      );
    };
    const TEXT = ["font-size", "font-weight", "line-height", "color"];
    const SURFACE = [
      "background-color",
      "border-top-color",
      "border-top-width",
      "border-radius",
      "padding",
    ];

    const section = find(card, "section");
    const heading = find(section, "h2");
    const note = find(section, "h2 + p");
    const fields = section.children[1];
    const label = find(fields, "label");
    const input = find(fields, "input[data-slot]");
    const bar = card.lastElementChild!;
    const buttons = [...bar.querySelectorAll("button")];
    const [remove, cancel, save] = buttons;

    return {
      card: [boxOf(card).width, ...stylesOf(card, SURFACE)],
      section: stylesOf(section, ["padding", "column-gap", "border-bottom"]),
      heading: stylesOf(heading, TEXT),
      note: [boxOf(note).top - boxOf(heading).bottom, ...stylesOf(note, TEXT)],
      noteColumnWidth: boxOf(section.children[0]).width,
      fieldColumn: [
        boxOf(fields).left - boxOf(card).left,
        boxOf(fields).width,
        ...stylesOf(fields, ["row-gap"]),
      ],
      label: [boxOf(input).top - boxOf(label).bottom, ...stylesOf(label, TEXT)],
      input: [boxOf(input).height, ...stylesOf(input, [...TEXT, ...SURFACE])],
      bar: [boxOf(bar).height, ...stylesOf(bar, SURFACE)],
      buttons: buttons.map((button) => [
        boxOf(button).height,
        ...stylesOf(button, [...TEXT, ...SURFACE]),
      ]),
      buttonPositions: [
        boxOf(remove).left - boxOf(bar).left,
        boxOf(save).left - boxOf(cancel).right,
        boxOf(bar).right - boxOf(save).right,
      ],
    };
  });

for (const theme of ["light", "dark"] as const) {
  test(`the company form has the sizes of the contact form in the ${theme} theme`, async ({
    browser,
  }, testInfo) => {
    const options = { browser, testInfo, screen: SCREEN, theme };
    const route = await findSummitRoute(browser, testInfo);
    const story = await openStory(options, CONTACT_FORM_STORY, "form");
    const contactForm = await measureForm(story);
    await story.context().close();

    const page = await openScreen({ ...options, route });

    expect(await measureForm(page)).toEqual(contactForm);
    expect(contactForm.card[0]).toBe(1000);
    await expect(regionOf(page, "form").getByRole("button")).toContainText([
      "Delete company",
      "Cancel",
      "Save company",
    ]);
    await page.context().close();
  });
}

test("the company form shows its three sections and never scrolls sideways", async ({
  browser,
}, testInfo) => {
  const route = await findSummitRoute(browser, testInfo);
  const page = await openScreen({
    browser,
    testInfo,
    screen: SCREEN,
    theme: "light",
    route,
  });
  const form = regionOf(page, "form");

  await expect(regionOf(page, "title").getByRole("heading")).toHaveText(
    "Edit company",
  );
  await expect(form.locator("section h2")).toHaveText([
    "Company",
    "Contact details",
    "Context",
  ]);
  await expect(form.locator("section h2 + p")).toHaveText([
    "What it is and who it works with.",
    "How to reach the office.",
    "Anything the next person should know.",
  ]);

  for (const width of [...PHONE_WIDTHS, ...DESKTOP_WIDTHS]) {
    await resizeAndWaitForRemount(page, width);
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth), {
        message: `the page fits in ${width} px`,
      })
      .toBeLessThanOrEqual(width);
  }

  for (const width of PHONE_WIDTHS) {
    await resizeAndWaitForRemount(page, width);
    const fields = form.locator(
      'input[data-slot="form-control"], [data-slot="select-trigger"]',
    );
    const boxes = await fields.evaluateAll((elements) =>
      elements.map((element) => {
        const { left, height } = element.getBoundingClientRect();
        return { left, height };
      }),
    );
    const headingBox = await form.locator("section h2").first().boundingBox();
    expect(boxes.length).toBeGreaterThan(0);
    for (const box of boxes) {
      expect(box).toEqual({ left: headingBox!.x, height: PHONE_FIELD_HEIGHT });
    }
  }
  await page.context().close();
});

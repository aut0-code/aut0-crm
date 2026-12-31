import { page, userEvent } from "vitest/browser";
import { contrastRatio, resolveColor, setDarkTheme } from "@/test/themeColors";
import {
  backdropsPerGradientStop,
  composite,
  renderSideSection,
} from "./sideSectionFixture.test.helper";

const MIN_CONTRAST = 4.5;
const APPLIED = { company_id: 11, contactable: true, "tags@cs": "{1}" };
const TAB_STOPS = [
  "Clear 3 filters",
  "Practice: Aspen Dental",
  "Remove filter Aspen Dental",
  "Specialty",
  "Contactable",
  "Not contactable",
  "Today",
  "This week",
  "Before this week",
  "Before this month",
  "Before last month",
  "Cold",
  "Warm",
  "Hot",
  "In contract",
  "Colorado",
  "Owner operator",
  "Has open follow-ups",
  "Me",
  "Sam Patel",
];

type Rendered = Awaited<ReturnType<typeof renderSideSection>>;

const buttonOf = ({ screen }: Rendered, name: string) =>
  screen.getByRole("button", { name, exact: true });

const focusOutlineOf = (element: Element) => {
  const { outlineStyle, outlineWidth, outlineColor, outlineOffset } =
    getComputedStyle(element);
  const reach = parseFloat(outlineWidth) + parseFloat(outlineOffset);
  const { left, top, right, bottom } = element.getBoundingClientRect();
  return {
    look: `${outlineWidth} ${outlineStyle} ${outlineColor}`,
    left: left - reach,
    top: top - reach,
    right: right + reach,
    bottom: bottom + reach,
  };
};

const expectUnclippedOutline = (element: Element, region: Element) => {
  const name = element.getAttribute("aria-label") ?? element.textContent;
  const outline = focusOutlineOf(element);
  const box = region.getBoundingClientRect();
  expect(outline.look, name!).toBe(`2px solid ${resolveColor("--ring")}`);
  expect(outline.left, `left of ${name}`).toBeGreaterThanOrEqual(box.left);
  expect(outline.right, `right of ${name}`).toBeLessThanOrEqual(box.right);
  expect(outline.top, `top of ${name}`).toBeGreaterThanOrEqual(
    box.top + region.clientTop,
  );
  expect(outline.bottom, `bottom of ${name}`).toBeLessThanOrEqual(box.bottom);
};

const textElementsOf = (root: Element) =>
  [...root.querySelectorAll("*")].filter((element) =>
    [...element.childNodes].some(
      (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
    ),
  );

const lowestContrast = (element: Element, color: string) =>
  Math.min(
    ...backdropsPerGradientStop(element).map((backdrop) =>
      contrastRatio(composite(color, backdrop), backdrop),
    ),
  );

const lowContrastTexts = (root: Element) =>
  [
    ...textElementsOf(root).map((element) => ({
      text: element.textContent,
      ratio: lowestContrast(element, getComputedStyle(element).color),
    })),
    ...[...root.querySelectorAll("input")].flatMap((input) => [
      {
        text: `value of ${input.placeholder}`,
        ratio: lowestContrast(input, getComputedStyle(input).color),
      },
      {
        text: `placeholder ${input.placeholder}`,
        ratio: lowestContrast(
          input,
          getComputedStyle(input, "::placeholder").color,
        ),
      },
    ]),
  ]
    .filter(({ ratio }) => ratio < MIN_CONTRAST)
    .map(({ text, ratio }) => `${text}: ${ratio.toFixed(2)}`);

const openPracticeMenu = async () => {
  const rendered = await renderSideSection("contacts");
  const { screen, region } = rendered;
  region.focus();
  await userEvent.tab();
  await userEvent.keyboard("{Enter}");
  const search = screen.getByRole("combobox");
  await expect.element(search).toHaveFocus();
  const menu = screen.getByRole("dialog", { name: "Practice" }).element();
  await Promise.all(
    menu.getAnimations().map((animation) => animation.finished),
  );
  return { ...rendered, menu, search: search.element() };
};

describe.each(["light", "dark"])(
  "side section accessibility in the %s theme",
  (theme) => {
    beforeEach(() => {
      setDarkTheme(theme === "dark");
    });

    afterEach(() => {
      setDarkTheme(false);
    });

    it.each([
      ["full", 960],
      ["short", 640],
    ])(
      "reaches every control with Tab in reading order, with a visible focus outline, in a %s window",
      async (_, height) => {
        const rendered = await renderSideSection("contacts", APPLIED);
        const { region } = rendered;
        await page.viewport(1440, height);
        await expect.element(buttonOf(rendered, TAB_STOPS[0])).toBeVisible();
        expect(region.querySelectorAll("button")).toHaveLength(
          TAB_STOPS.length,
        );

        region.focus();
        for (const name of TAB_STOPS) {
          await userEvent.tab();
          await expect.element(buttonOf(rendered, name)).toHaveFocus();
          expectUnclippedOutline(document.activeElement!, region);
        }
        await userEvent.tab();
        await expect.element(buttonOf(rendered, "Riley Chen")).toHaveFocus();

        for (const name of [...TAB_STOPS].reverse()) {
          await userEvent.tab({ shift: true });
          await expect.element(buttonOf(rendered, name)).toHaveFocus();
          expectUnclippedOutline(document.activeElement!, region);
        }
        await userEvent.tab({ shift: true });
        expect(document.activeElement).toBe(region);
        expect(focusOutlineOf(region).look).toBe(
          `2px solid ${resolveColor("--ring")}`,
        );
      },
    );

    it("keeps text contrast at 4.5 to 1 or more at any height of the sidebar", async () => {
      const contacts = await renderSideSection("contacts", APPLIED);
      await expect.element(buttonOf(contacts, TAB_STOPS[0])).toBeVisible();
      expect(lowContrastTexts(contacts.region)).toEqual([]);
      await contacts.screen.unmount();

      const approvals = await renderSideSection("approvals", {
        status: "pending",
      });
      await expect.element(buttonOf(approvals, "Clear 1 filter")).toBeVisible();
      expect(lowContrastTexts(approvals.region)).toEqual([]);
    });

    it("shows an unclipped focus outline on the search field of an open menu", async () => {
      const { menu, search } = await openPracticeMenu();

      expectUnclippedOutline(search, menu);
    });

    it("keeps text contrast at 4.5 to 1 or more in an open menu, with and without results", async () => {
      const { screen, menu } = await openPracticeMenu();
      await expect
        .element(screen.getByRole("option", { name: "Aspen Dental" }))
        .toBeVisible();
      expect(lowContrastTexts(menu)).toEqual([]);

      await userEvent.keyboard("zzz");
      await expect.element(screen.getByText("No results")).toBeVisible();
      expect(lowContrastTexts(menu)).toEqual([]);
    });
  },
);

describe("side section names and states", () => {
  it.each([
    ["Contactable", "{Enter}"],
    ["Hot", " "],
    ["Colorado", "{Enter}"],
    ["Owner operator", " "],
  ])(
    "announces %s as pressed, then not pressed, from the keyboard",
    async (name, key) => {
      const rendered = await renderSideSection("contacts");
      const button = buttonOf(rendered, name);
      await expect.element(button).toHaveAttribute("aria-pressed", "false");

      (button.element() as HTMLElement).focus();
      await userEvent.keyboard(key);
      await expect.element(button).toHaveAttribute("aria-pressed", "true");
      await expect.element(button).toHaveFocus();

      await userEvent.keyboard(key);
      await expect.element(button).toHaveAttribute("aria-pressed", "false");
    },
  );

  it("names the section and each group, with its controls inside", async () => {
    const { screen } = await renderSideSection("contacts", { company_id: 11 });
    const section = screen.getByRole("region", { name: "Contacts tools" });

    for (const [group, control] of [
      ["Practice", "Practice: Aspen Dental"],
      ["Specialty", "Specialty"],
      ["Contactability", "Contactable"],
      ["Last activity", "Today"],
      ["Status", "Hot"],
      ["Tags", "Colorado"],
      ["Follow-ups", "Has open follow-ups"],
      ["Account manager", "Sam Patel"],
    ]) {
      await expect
        .element(
          section
            .getByRole("region", { name: group, exact: true })
            .getByRole("button", { name: control, exact: true }),
        )
        .toBeInTheDocument();
    }
  });
});

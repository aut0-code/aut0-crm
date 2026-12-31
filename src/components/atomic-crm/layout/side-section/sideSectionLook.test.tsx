import approvalsMeasurements from "../../../../../docs/design/crm-redesign/measurements/approvals.json";
import contactsMeasurements from "../../../../../docs/design/crm-redesign/measurements/contacts.json";
import filteredMeasurements from "../../../../../docs/design/crm-redesign/measurements/contacts-filtered.json";
import darkApprovalsBoard from "../../../../../docs/design/crm-redesign/boards/dark/approvals.html?raw";
import darkContactsBoard from "../../../../../docs/design/crm-redesign/boards/dark/contacts.html?raw";
import darkFilteredBoard from "../../../../../docs/design/crm-redesign/boards/dark/contacts-filtered.html?raw";
import lightApprovalsBoard from "../../../../../docs/design/crm-redesign/boards/light/approvals.html?raw";
import lightContactsBoard from "../../../../../docs/design/crm-redesign/boards/light/contacts.html?raw";
import lightFilteredBoard from "../../../../../docs/design/crm-redesign/boards/light/contacts-filtered.html?raw";
import { userEvent } from "vitest/browser";
import { setDarkTheme } from "@/test/themeColors";
import { renderSideSection } from "./sideSectionFixture.test.helper";

type Measurement = {
  region: string | null;
  tag: string;
  box: number[];
  text?: string;
  label?: string;
  icon?: string;
  font?: string;
  color?: string;
  background?: string;
  border?: string;
  radius?: string;
  padding?: string;
  gap?: string;
};

const SCREENS = [
  {
    name: "contacts",
    section: "contacts",
    filter: {},
    measurements: contactsMeasurements as Measurement[],
    boards: { light: lightContactsBoard, dark: darkContactsBoard },
  },
  {
    name: "contacts-filtered",
    section: "contacts",
    filter: { contactable: true, status: "hot" },
    measurements: filteredMeasurements as Measurement[],
    boards: { light: lightFilteredBoard, dark: darkFilteredBoard },
  },
  {
    name: "approvals",
    section: "approvals",
    filter: {},
    measurements: approvalsMeasurements as Measurement[],
    boards: { light: lightApprovalsBoard, dark: darkApprovalsBoard },
  },
] as const;

const CASES = (["light", "dark"] as const).flatMap((theme) =>
  SCREENS.map((screen) => ({ ...screen, theme })),
);

// The measured sidebar is 232.64 px wide with fractional text widths. Here it is 232 px, and text widths are whole pixels.
const WIDTH_TOLERANCE = 0.7;
const TEXT_WIDTH_TOLERANCE = 3;

const toMeasuredColor = (color: string) => {
  const [red, green, blue, alpha = 1] = color.match(/[\d.]+/g)!.map(Number);
  const hex = [red, green, blue]
    .map((channel) => channel.toString(16).padStart(2, "0"))
    .join("");
  return alpha === 1 ? `#${hex}` : `#${hex}@${alpha}`;
};

const ownText = (element: Element) =>
  [...element.childNodes]
    .filter((node) => node.nodeType === Node.TEXT_NODE)
    .map((node) => node.textContent)
    .join("")
    .trim();

const iconClass = (icon: string) =>
  `lucide-${icon.replace(/([a-z])([A-Z0-9])/g, "$1-$2").toLowerCase()}`;

const isFilled = (element: Element) =>
  getComputedStyle(element).backgroundColor !== "rgba(0, 0, 0, 0)";

const isMeasuredBy = (
  element: Element,
  { tag, text, label, icon }: Measurement,
) => {
  if (icon) return element.classList.contains(iconClass(icon));
  if (element.localName !== tag) return false;
  if (label) return element.getAttribute("aria-label") === label;
  if (text) {
    return [element, ...element.querySelectorAll("span")].some(
      (node) => ownText(node) === text,
    );
  }
  return isFilled(element);
};

const pairInReadingOrder = (region: Element, measurements: Measurement[]) => {
  const elements = [region, ...region.querySelectorAll("*")];
  let next = 0;
  return measurements.map((measurement) => {
    const index = elements.findIndex(
      (element, position) =>
        position >= next && isMeasuredBy(element, measurement),
    );
    if (index < 0) {
      throw new Error(`Nothing drawn for ${JSON.stringify(measurement)}`);
    }
    next = index + 1;
    return { measurement, element: elements[index] };
  });
};

const lookOf = (element: Element) => {
  const style = getComputedStyle(element);
  return {
    font: `${style.fontWeight} ${style.fontSize}/${style.lineHeight}`,
    color: toMeasuredColor(style.color),
    background: isFilled(element)
      ? toMeasuredColor(style.backgroundColor)
      : undefined,
    border:
      style.borderTopWidth === "0px"
        ? undefined
        : `${style.borderTopWidth} ${toMeasuredColor(style.borderTopColor)}`,
    radius: style.borderRadius,
    padding: style.padding,
    gap: style.gap,
  };
};

const ALWAYS_COMPARED = ["background", "border"] as const;
const COMPARED_WHEN_MEASURED = [
  "font",
  "color",
  "radius",
  "padding",
  "gap",
] as const;

const comparedKeys = (measurement: Measurement) => [
  ...ALWAYS_COMPARED,
  ...COMPARED_WHEN_MEASURED.filter((key) => key in measurement),
];

const iconLook = (icon: Element) => {
  const { stroke, strokeWidth } = getComputedStyle(icon);
  return [toMeasuredColor(stroke), parseFloat(strokeWidth)];
};

const boardIconLooks = (board: string) =>
  [
    ...new DOMParser()
      .parseFromString(board, "text/html")
      .querySelectorAll('[data-region="side-section"] svg'),
  ].map((icon) => [
    icon.getAttribute("stroke"),
    Number(icon.getAttribute("stroke-width")),
  ]);

describe("side section look", () => {
  // The pointer stays where an earlier test left it, and would draw a hover here.
  beforeEach(() => userEvent.unhover(document.body));

  afterEach(() => {
    setDarkTheme(false);
  });

  it.each(CASES)(
    "draws $name as measured in the $theme theme",
    async ({ section, filter, measurements, boards, theme }) => {
      setDarkTheme(theme === "dark");
      const { region } = await renderSideSection(section, filter);
      const measured = measurements.filter(
        (entry) => entry.region === "side-section",
      );

      const pairs = pairInReadingOrder(region, measured);

      for (const { measurement, element } of pairs) {
        const name = JSON.stringify(measurement);
        const look = lookOf(element);
        for (const key of comparedKeys(measurement)) {
          expect(look[key], `${key} of ${name}`).toBe(measurement[key]);
        }
        const [left, top, width, height] = measurement.box;
        const box = element.getBoundingClientRect();
        expect(box.top, `top of ${name}`).toBeCloseTo(top, 1);
        expect(box.height, `height of ${name}`).toBeCloseTo(height, 1);
        const sideOffset = Math.min(
          Math.abs(box.left - left),
          Math.abs(box.right - left - width),
        );
        expect(sideOffset, `side of ${name}`).toBeLessThan(WIDTH_TOLERANCE);
        expect(Math.abs(box.width - width), `width of ${name}`).toBeLessThan(
          measurement.text ? TEXT_WIDTH_TOLERANCE : WIDTH_TOLERANCE,
        );
      }
      expect(
        [...region.querySelectorAll("*")].map(ownText).filter(Boolean),
      ).toEqual(measured.flatMap(({ text }) => text ?? []));
      expect([...region.querySelectorAll("svg")].map(iconLook)).toEqual(
        boardIconLooks(boards[theme]),
      );
    },
  );
});

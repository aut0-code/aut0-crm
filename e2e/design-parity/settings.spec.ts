import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  compareRegion,
  openScreen,
  PACK,
  seedParityData,
  type Theme,
} from "./parity";
import { setUpStorybook } from "./storybook";

const THEMES: Theme[] = ["light", "dark"];
const SCREEN = "components";
const OWNED_REGIONS = ["default", "error"];
const STORY_ID = "settings-fields--drawn";
const READY_REGION = "default";
const SEED_TIMEOUT_MS = 120_000;
const DESKTOP_SCREEN = "contact-form";
const SETTINGS_VIEWPORT = { width: 1280, height: 800 };

const { openStory } = setUpStorybook();

for (const theme of THEMES) {
  for (const region of OWNED_REGIONS) {
    test(`${theme} ${SCREEN}/${region} matches its reference`, async ({
      browser,
    }, testInfo) => {
      const options = { browser, testInfo, screen: SCREEN, theme };
      const page = await openStory(options, STORY_ID, READY_REGION);

      await compareRegion({ ...options, page, region });

      await page.context().close();
    });
  }
}

type Measurement = {
  region: string | null;
  tag: string;
  box: [x: number, y: number, width: number, height: number];
  text?: string;
  font?: string;
  spacing?: string;
  color?: string;
  background?: string;
  border?: string;
  radius?: string;
  padding?: string;
};

const readMeasurements = (screen: string): Measurement[] =>
  JSON.parse(
    readFileSync(path.join(PACK, `measurements/${screen}.json`), "utf8"),
  );

const COMPONENTS = readMeasurements("components");
const CONTACT_FORM = readMeasurements("contact-form");

const find = (
  measurements: Measurement[],
  region: string | null,
  tag: string,
) => {
  const match = measurements.find(
    (entry) => entry.region === region && entry.tag === tag,
  );
  if (!match) throw new Error(`The pack does not measure ${region} ${tag}`);
  return match;
};

const toExpected = ({
  box,
  font = "",
  spacing = "normal",
  color,
  background,
  border,
  radius,
  padding,
}: Measurement) => {
  const [typeface, lineHeight] = font.split("/");
  return {
    family: expect.stringContaining("Outfit"),
    font: typeface,
    lineHeight,
    spacing,
    color,
    background,
    border,
    radius,
    padding,
    height: box[3],
  };
};

type Property = keyof ReturnType<typeof toExpected>;

const readStyle = (element: Locator) =>
  element.evaluate((node) => {
    const style = getComputedStyle(node);
    const round = (length: string) =>
      length.replace(/-?[\d.]+/, (value) => `${+Number(value).toFixed(2)}`);
    const toHex = (color: string) =>
      color.replace(/^rgb\((\d+), (\d+), (\d+)\)$/, (_, ...channels) =>
        channels
          .slice(0, 3)
          .reduce(
            (hex, channel) =>
              hex + Number(channel).toString(16).padStart(2, "0"),
            "#",
          ),
      );
    return {
      family: style.fontFamily,
      font: `${style.fontWeight} ${style.fontSize}`,
      lineHeight: round(style.lineHeight),
      spacing: round(style.letterSpacing),
      color: toHex(style.color),
      background: toHex(style.backgroundColor),
      border: `${style.borderTopWidth} ${toHex(style.borderTopColor)}`,
      radius: style.borderTopLeftRadius,
      padding: style.padding,
      height: +node.getBoundingClientRect().height.toFixed(2),
    };
  });

const pick = <Style extends object>(style: Style, properties: Property[]) =>
  Object.fromEntries(
    Object.entries(style).filter(([name]) =>
      properties.includes(name as Property),
    ),
  );

const TEXT: Property[] = ["family", "font", "lineHeight", "spacing", "color"];
const BOX: Property[] = ["background", "border", "radius"];
// Buttons and inputs center one line in a fixed height, so their line height draws nothing.
const CONTROL: Property[] = [
  "family",
  "font",
  "color",
  ...BOX,
  "padding",
  "height",
];

const FIELD: Measurement = {
  ...find(COMPONENTS, "error", "input"),
  border: find(COMPONENTS, "default", "button").border,
};
const CARD = find(COMPONENTS, "not-known-yet", "div");
const CARD_HEADING = find(COMPONENTS, "not-known-yet", "h2");
const LABEL = find(COMPONENTS, "default", "label");

const ELEMENTS: {
  name: string;
  locate: (page: Page) => Locator;
  measured: Measurement;
  properties: Property[];
}[] = [
  {
    name: "page title",
    locate: (page) => page.getByRole("heading", { level: 1 }),
    measured: find(COMPONENTS, null, "h1"),
    properties: TEXT,
  },
  {
    name: "Access heading",
    locate: (page) => page.locator("#access h2"),
    measured: CARD_HEADING,
    properties: TEXT,
  },
  {
    name: "Google connections heading",
    locate: (page) => page.locator("#google-connections h2"),
    measured: CARD_HEADING,
    properties: TEXT,
  },
  {
    name: "form section heading",
    locate: (page) => page.locator("#branding h2"),
    measured: find(CONTACT_FORM, "form", "h2"),
    properties: TEXT,
  },
  {
    name: "primary button",
    locate: (page) => page.getByRole("button", { name: "Save", exact: true }),
    measured: find(COMPONENTS, "primary", "button"),
    properties: CONTROL,
  },
  {
    name: "secondary button",
    locate: (page) => page.getByRole("button", { name: "Invite", exact: true }),
    measured: find(COMPONENTS, "secondary", "button"),
    properties: CONTROL,
  },
  {
    name: "invitation field",
    locate: (page) => page.locator("#access").getByLabel("First name"),
    measured: FIELD,
    properties: CONTROL,
  },
  {
    name: "sector field",
    locate: (page) => page.locator("#companies").getByRole("textbox").first(),
    measured: FIELD,
    properties: CONTROL,
  },
  {
    name: "currency select",
    locate: (page) =>
      page.locator("#deals").getByRole("combobox", { name: "Currency" }),
    measured: find(COMPONENTS, "default", "button"),
    properties: [...BOX, "padding", "height"],
  },
  {
    name: "invitation field label",
    locate: (page) => page.locator("#access label").first(),
    measured: LABEL,
    properties: TEXT,
  },
  {
    name: "configuration field label",
    locate: (page) => page.locator("#branding label").first(),
    measured: LABEL,
    properties: TEXT,
  },
  {
    name: "sector list label",
    locate: (page) => page.locator("#companies label").first(),
    measured: LABEL,
    properties: TEXT,
  },
  {
    name: "Access card",
    locate: (page) => page.locator("#access"),
    measured: CARD,
    properties: [...BOX, "padding"],
  },
  {
    name: "configuration card",
    locate: (page) => page.locator("form:has(#branding) > div"),
    measured: CARD,
    properties: BOX,
  },
];

test.describe("computed styles on #/settings", () => {
  let settings: Page;

  test.beforeAll(async ({ browser }, testInfo) => {
    test.setTimeout(SEED_TIMEOUT_MS);
    seedParityData();
    settings = await openScreen({
      browser,
      testInfo,
      screen: DESKTOP_SCREEN,
      route: "/settings",
      theme: "light",
    });
    await settings.setViewportSize(SETTINGS_VIEWPORT);
    await expect(
      settings.getByRole("button", { name: "Save", exact: true }),
    ).toBeEnabled();
  });

  test.afterAll(() => settings?.context().close());

  for (const { name, locate, measured, properties } of ELEMENTS) {
    test(`the ${name} has the measured style`, async () => {
      const style = await readStyle(locate(settings));

      expect(pick(style, properties)).toEqual(
        pick(toExpected(measured), properties),
      );
    });
  }
});

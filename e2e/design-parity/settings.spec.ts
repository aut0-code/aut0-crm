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
const DESKTOP = {
  screen: "contact-form",
  viewport: { width: 1280, height: 800 },
  widths: [768, 1920],
};
const PHONE = {
  screen: "phone-more",
  viewport: { width: 390, height: 844 },
  widths: [320],
};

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
const CONTACTS = readMeasurements("contacts");
const PHONE_MORE = readMeasurements("phone-more");
const PHONE_SIGN_IN = readMeasurements("phone-sign-in");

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
// Users has its search icon on the right, unlike the drawn list search: 16 px and a 4 px gap join that inset.
const ICON_ROOM_PX = 20;
const [FIELD_INSET_Y, FIELD_INSET_X] = FIELD.padding!.split(" ");
const FIELD_WITH_ICON: Measurement = {
  ...FIELD,
  padding: `${FIELD_INSET_Y} ${parseFloat(FIELD_INSET_X) + ICON_ROOM_PX}px ${FIELD_INSET_Y} ${FIELD_INSET_X}`,
};
const CARD = find(COMPONENTS, "not-known-yet", "div");
const CARD_HEADING = find(COMPONENTS, "not-known-yet", "h2");
const CARD_BOX: Property[] = [...BOX, "padding"];
const LABEL = find(COMPONENTS, "default", "label");
const PRIMARY_BUTTON = find(COMPONENTS, "primary", "button");
const SECONDARY_BUTTON = find(COMPONENTS, "secondary", "button");
const FORM_HEADING = find(CONTACT_FORM, "form", "h2");
const PHONE_FIELD = find(PHONE_SIGN_IN, null, "input");

type Element = {
  name: string;
  locate: (page: Page) => Locator;
  measured: Measurement;
  properties: Property[];
};

const locateButton = (name: string) => (page: Page) =>
  page.getByRole("button", { name, exact: true });
const locateCard = (page: Page) =>
  page.getByRole("main").locator("div:has(> div > h2)");
const locateFormCard = (page: Page) => page.locator("main form > div");

const PAGE_TITLE: Element = {
  name: "page title",
  locate: (page) => page.getByRole("heading", { level: 1 }),
  measured: find(COMPONENTS, null, "h1"),
  properties: TEXT,
};
const PHONE_TITLE: Element = {
  ...PAGE_TITLE,
  measured: find(PHONE_MORE, null, "h1"),
};
const FIRST_NAME_FIELD: Element = {
  name: "first name field",
  locate: (page) => page.getByRole("main").getByLabel("First name"),
  measured: FIELD,
  properties: CONTROL,
};
const FORM_CARD: Element[] = [
  {
    name: "form section heading",
    locate: (page) => page.locator("main form h2").first(),
    measured: FORM_HEADING,
    properties: TEXT,
  },
  {
    name: "first name label",
    locate: (page) =>
      page.locator("main form label").filter({ hasText: "First name" }),
    measured: LABEL,
    properties: TEXT,
  },
  {
    name: "form card",
    locate: locateFormCard,
    measured: CARD,
    properties: BOX,
  },
  {
    name: "cancel button",
    locate: locateButton("Cancel"),
    measured: SECONDARY_BUTTON,
    properties: CONTROL,
  },
];
const SECTION_CARD: Element[] = [
  {
    name: "card",
    locate: locateCard,
    measured: CARD,
    properties: CARD_BOX,
  },
  {
    name: "card heading",
    locate: (page) => locateCard(page).locator("h2").first(),
    measured: CARD_HEADING,
    properties: TEXT,
  },
];

const DESKTOP_SETTINGS: Element[] = [
  PAGE_TITLE,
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
    measured: FORM_HEADING,
    properties: TEXT,
  },
  {
    name: "primary button",
    locate: locateButton("Save"),
    measured: PRIMARY_BUTTON,
    properties: CONTROL,
  },
  {
    name: "secondary button",
    locate: locateButton("Invite"),
    measured: SECONDARY_BUTTON,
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
    properties: CARD_BOX,
  },
  {
    name: "configuration card",
    locate: (page) => page.locator("form:has(#branding) > div"),
    measured: CARD,
    properties: BOX,
  },
];

const PHONE_SETTINGS: Element[] = [
  PHONE_TITLE,
  {
    name: "Profile heading",
    locate: (page) =>
      page.getByRole("region", { name: "Profile" }).getByRole("heading"),
    measured: CARD_HEADING,
    properties: TEXT,
  },
  {
    name: "Profile card",
    locate: (page) => page.getByRole("region", { name: "Profile" }),
    measured: CARD,
    properties: CARD_BOX,
  },
  {
    name: "Access heading",
    locate: (page) => page.locator("#access h2"),
    measured: CARD_HEADING,
    properties: TEXT,
  },
  {
    name: "Access card",
    locate: (page) => page.locator("#access"),
    measured: CARD,
    properties: CARD_BOX,
  },
  {
    name: "Invite button",
    locate: locateButton("Invite"),
    measured: SECONDARY_BUTTON,
    properties: CONTROL,
  },
  {
    name: "invitation field",
    locate: (page) => page.locator("#access").getByLabel("First name"),
    measured: PHONE_FIELD,
    properties: CONTROL,
  },
  {
    name: "invitation field label",
    locate: (page) => page.locator("#access label").first(),
    measured: LABEL,
    properties: TEXT,
  },
  {
    name: "Change password button",
    locate: locateButton("Change password"),
    measured: SECONDARY_BUTTON,
    properties: CONTROL,
  },
  {
    name: "Log out button",
    locate: locateButton("Log out"),
    measured: find(COMPONENTS, "destructive", "button"),
    properties: CONTROL,
  },
];

const DESKTOP_USERS: Element[] = [
  PAGE_TITLE,
  {
    name: "New user button",
    locate: (page) => page.getByRole("link", { name: "New user", exact: true }),
    measured: PRIMARY_BUTTON,
    properties: CONTROL,
  },
  {
    name: "Export button",
    locate: locateButton("Export"),
    measured: SECONDARY_BUTTON,
    properties: CONTROL,
  },
  {
    name: "search field",
    locate: (page) => page.getByRole("main").getByPlaceholder("Search"),
    measured: FIELD_WITH_ICON,
    properties: CONTROL,
  },
  {
    name: "table",
    locate: (page) => page.getByRole("table", { name: "Users" }),
    measured: find(CONTACTS, "table", "table"),
    properties: BOX,
  },
];

const USER_FORM: Element[] = [
  PAGE_TITLE,
  ...FORM_CARD,
  FIRST_NAME_FIELD,
  {
    name: "Save button",
    locate: locateButton("Save"),
    measured: PRIMARY_BUTTON,
    properties: CONTROL,
  },
];

const stopHovering = (page: Page) => page.mouse.move(0, 0);

const editProfile = async (page: Page) => {
  await locateButton("Edit")(page).click();
  await expect(FIRST_NAME_FIELD.locate(page)).toBeVisible();
  await stopHovering(page);
};

const openSeededUser = async (page: Page) => {
  await page.getByRole("link", { name: "Sam Patel", exact: true }).click();
  await expect(PAGE_TITLE.locate(page)).toHaveText("Edit Sam Patel");
  await expect(FIRST_NAME_FIELD.locate(page)).toHaveValue("Sam");
  await stopHovering(page);
};

const PAGES: (typeof DESKTOP & {
  route: string;
  /** Names the page that `prepare` opens from the route. */
  name?: string;
  prepare?: (page: Page) => Promise<void>;
  elements: Element[];
})[] = [
  {
    ...DESKTOP,
    route: "/settings",
    prepare: (page) => expect(locateButton("Save")(page)).toBeEnabled(),
    elements: DESKTOP_SETTINGS,
  },
  { ...PHONE, route: "/settings", elements: PHONE_SETTINGS },
  {
    ...DESKTOP,
    route: "/profile",
    prepare: editProfile,
    elements: [
      PAGE_TITLE,
      ...FORM_CARD,
      FIRST_NAME_FIELD,
      {
        name: "language select",
        locate: (page) =>
          page.getByRole("main").getByRole("combobox", { name: "Language" }),
        measured: find(COMPONENTS, "default", "button"),
        properties: [...BOX, "padding", "height"],
      },
      {
        name: "disabled Save button",
        locate: locateButton("Save"),
        measured: find(COMPONENTS, "disabled", "button"),
        properties: CONTROL,
      },
    ],
  },
  {
    ...PHONE,
    route: "/profile",
    prepare: editProfile,
    elements: [
      PHONE_TITLE,
      ...FORM_CARD,
      { ...FIRST_NAME_FIELD, measured: PHONE_FIELD },
    ],
  },
  { ...DESKTOP, route: "/sales", elements: DESKTOP_USERS },
  { ...DESKTOP, route: "/sales/create", elements: USER_FORM },
  {
    ...DESKTOP,
    route: "/sales",
    name: "/sales/<Sam Patel>",
    prepare: openSeededUser,
    elements: USER_FORM,
  },
  {
    ...DESKTOP,
    route: "/import",
    elements: [
      PAGE_TITLE,
      ...SECTION_CARD,
      {
        name: "Import button",
        locate: locateButton("Import"),
        measured: PRIMARY_BUTTON,
        properties: CONTROL,
      },
    ],
  },
  {
    ...DESKTOP,
    route: "/changelog",
    elements: [PAGE_TITLE, ...SECTION_CARD],
  },
  { ...PHONE, route: "/changelog", elements: [PHONE_TITLE, ...SECTION_CARD] },
];

const readSidewaysOverflow = (page: Page) =>
  page.evaluate(() =>
    Math.max(
      ...[document.documentElement, document.querySelector("main")!].map(
        ({ scrollWidth, clientWidth }) => scrollWidth - clientWidth,
      ),
    ),
  );

test.describe("computed styles", () => {
  test.beforeAll(() => {
    test.setTimeout(SEED_TIMEOUT_MS);
    seedParityData();
  });

  for (const {
    screen,
    viewport,
    widths,
    route,
    name: pageName = route,
    prepare,
    elements,
  } of PAGES) {
    test.describe(`on #${pageName} at ${viewport.width} px`, () => {
      let page: Page;

      test.beforeAll(async ({ browser }, testInfo) => {
        page = await openScreen({
          browser,
          testInfo,
          screen,
          route,
          theme: "light",
        });
        await page.setViewportSize(viewport);
        await prepare?.(page);
      });

      test.afterAll(() => page?.context().close());

      for (const { name, locate, measured, properties } of elements) {
        test(`the ${name} has the measured style`, async () => {
          await expect
            .poll(async () => pick(await readStyle(locate(page)), properties))
            .toEqual(pick(toExpected(measured), properties));
        });
      }

      for (const width of widths) {
        test(`nothing scrolls sideways at ${width} px`, async () => {
          await page.setViewportSize({ ...viewport, width });

          await expect.poll(() => readSidewaysOverflow(page)).toBe(0);

          await page.setViewportSize(viewport);
        });
      }
    });
  }
});

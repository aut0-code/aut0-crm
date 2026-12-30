import { memoryStore } from "ra-core";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import {
  buildCompany,
  buildContact,
  createTestAuthProvider,
  StoryWrapper,
} from "@/test/StoryWrapper";
import { ContactShow } from "../contacts/ContactShow";
import Header from "./Header";

const mockIsMobile = vi.hoisted(() => vi.fn(() => false));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: mockIsMobile }));

const UNBROKEN_NAME =
  "Wolfeschlegelsteinhausenbergerdorffwelchevoralternwarengewissen";
const PAPER = "rgb(252, 252, 250)";
const NAVY = "rgb(26, 46, 69)";
const COBALT = "rgb(45, 106, 227)";
const BRAND_FONT = '"Outfit Variable", ui-sans-serif, system-ui, sans-serif';

const TEXT_ON_SURFACE = [
  ["foreground", "background"],
  ["muted-foreground", "background"],
  ["card-foreground", "card"],
  ["muted-foreground", "card"],
  ["secondary-foreground", "secondary"],
  ["muted-foreground", "secondary"],
  ["muted-foreground", "muted"],
  ["accent-foreground", "accent"],
  ["primary-foreground", "primary"],
  ["destructive", "background"],
];

const readToken = (theme: string, token: string) => {
  const probe = document.createElement("div");
  probe.className = theme;
  probe.style.backgroundColor = `var(--${token})`;
  document.body.append(probe);
  const color = getComputedStyle(probe).backgroundColor;
  probe.remove();
  return color;
};

const luminance = (color: string) => {
  const context = document.createElement("canvas").getContext("2d")!;
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  const [r, g, b] = [...context.getImageData(0, 0, 1, 1).data].map((channel) =>
    channel / 255 <= 0.04045
      ? channel / 255 / 12.92
      : ((channel / 255 + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const contrast = (a: string, b: string) => {
  const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (light + 0.05) / (dark + 0.05);
};

const OPERATOR = "Riley Operator";

const renderHeader = (fullName: string, theme = "light") =>
  render(
    <StoryWrapper
      store={memoryStore({ theme })}
      authProvider={{
        ...createTestAuthProvider(),
        getIdentity: async () => ({ id: 0, fullName }),
      }}
    >
      <Header />
    </StoryWrapper>,
  );

// toBeVisible() passes for a clipped element because it still has a box, so
// check what is painted at each end of the text instead.
const isPaintedInFull = (element: Element) => {
  const range = document.createRange();
  range.selectNodeContents(element);
  const { left, right, top, height } = range.getBoundingClientRect();
  return [left + 1, right - 1].every(
    (x) => document.elementFromPoint(x, top + height / 2) === element,
  );
};

describe("brand shell", () => {
  beforeEach(async () => {
    mockIsMobile.mockReturnValue(false);
    await page.viewport(1280, 800);
  });

  it("sets headings and controls in navy Outfit on paper, with a local fallback", async () => {
    const screen = await render(
      <StoryWrapper>
        <Header />
      </StoryWrapper>,
    );
    const title = screen.getByRole("heading", { level: 1 });
    const activeTab = screen.getByRole("link", { name: "Dashboard" });
    await expect.element(activeTab).toHaveAttribute("aria-current", "page");

    expect(getComputedStyle(title.element())).toMatchObject({
      fontFamily: BRAND_FONT,
      color: NAVY,
    });
    expect(getComputedStyle(activeTab.element())).toMatchObject({
      fontFamily: BRAND_FONT,
      borderBottomColor: COBALT,
    });
    expect(getComputedStyle(document.body).backgroundColor).toBe(PAPER);
  });

  it("outlines a header link in cobalt when it takes keyboard focus", async () => {
    const screen = await render(
      <StoryWrapper>
        <Header />
      </StoryWrapper>,
    );
    const contacts = screen.getByRole("link", { name: "Contacts" });
    await expect.element(contacts).toBeVisible();

    await userEvent.tab();
    await userEvent.tab();
    await userEvent.tab();

    await expect.element(contacts).toHaveFocus();
    await expect
      .poll(() => getComputedStyle(contacts.element()))
      .toMatchObject({ outlineStyle: "solid", outlineColor: COBALT });
  });

  it("keeps an unbroken name and the header controls inside a 390px contact page", async () => {
    mockIsMobile.mockReturnValue(true);
    await page.viewport(390, 844);

    const screen = await render(
      <StoryWrapper
        data={{
          companies: [buildCompany({ id: 1, name: UNBROKEN_NAME })],
          contacts: [
            buildContact({ id: 1, last_name: UNBROKEN_NAME, company_id: 1 }),
          ],
        }}
      >
        <ContactShow resource="contacts" id={1} />
      </StoryWrapper>,
    );

    await expect
      .element(screen.getByRole("link", { name: UNBROKEN_NAME, exact: true }))
      .toBeVisible();
    const main = screen.getByRole("main").element();
    expect(main.scrollWidth).toBe(main.clientWidth);
    const search = screen.getByRole("button", { name: "Search", exact: true });
    expect(search.element().getBoundingClientRect().right).toBeLessThan(390);
  });

  it.each(["light", "dark"])(
    "shows the signed-in name in the %s header",
    async (theme) => {
      const screen = await renderHeader(OPERATOR, theme);

      const name = screen.getByText(OPERATOR);
      await expect.element(name).toBeInTheDocument();
      await expect.poll(() => isPaintedInFull(name.element())).toBe(true);
      expect(document.documentElement).toHaveClass(theme);
    },
  );

  it.each([1279, 768])(
    "shows the signed-in name in the user menu at %i px",
    async (width) => {
      await page.viewport(width, 800);
      const screen = await renderHeader(OPERATOR);

      await screen.getByRole("button", { name: "R", exact: true }).click();

      const name = screen.getByRole("menu").getByText(OPERATOR);
      await expect.element(name).toBeInTheDocument();
      await expect.poll(() => isPaintedInFull(name.element())).toBe(true);
    },
  );

  it.each([1280, 768])(
    "keeps the header controls on screen beside a long name at %i px",
    async (width) => {
      await page.viewport(width, 800);

      const screen = await renderHeader(`Riley ${UNBROKEN_NAME}`);

      const avatar = screen.getByRole("button", { name: "R", exact: true });
      await expect.element(avatar).toBeInViewport({ ratio: 1 });
      await expect
        .element(screen.getByRole("heading", { level: 1 }))
        .toBeInViewport({ ratio: 1 });
      expect(document.documentElement.scrollWidth).toBe(width);
    },
  );

  it.each(["light", "dark"])(
    "keeps text readable on every %s surface",
    (theme) => {
      const unreadable = TEXT_ON_SURFACE.filter(
        ([text, surface]) =>
          contrast(readToken(theme, text), readToken(theme, surface)) < 4.5,
      );

      expect(unreadable).toEqual([]);
    },
  );
});

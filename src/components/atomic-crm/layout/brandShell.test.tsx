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
import { Layout } from "./Layout";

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

const renderShell = (fullName: string, theme = "light") =>
  render(
    <StoryWrapper
      store={memoryStore({ theme })}
      authProvider={{
        ...createTestAuthProvider(),
        getIdentity: async () => ({ id: 0, fullName }),
      }}
    >
      <Layout>
        <h1>Practice overview</h1>
      </Layout>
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

  it("sets headings in navy Outfit on paper, with a local fallback", async () => {
    const screen = await renderShell(OPERATOR);
    const heading = screen.getByRole("heading", { level: 1 });
    const today = screen.getByRole("link", { name: "Today" });
    await expect.element(today).toHaveAttribute("aria-current", "page");

    expect(getComputedStyle(heading.element())).toMatchObject({
      fontFamily: BRAND_FONT,
      color: NAVY,
    });
    expect(getComputedStyle(today.element()).fontFamily).toBe(BRAND_FONT);
    expect(getComputedStyle(document.body).backgroundColor).toBe(PAPER);
  });

  it("outlines a sidebar link in cobalt when it takes keyboard focus", async () => {
    const screen = await renderShell(OPERATOR);
    const approvals = screen.getByRole("link", { name: "Approvals" });
    await expect.element(approvals).toBeVisible();

    await userEvent.tab();
    await userEvent.tab();
    await userEvent.tab();

    await expect.element(approvals).toHaveFocus();
    await expect
      .poll(() => getComputedStyle(approvals.element()))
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

  it.each([
    ["light", 1280],
    ["dark", 1280],
    ["light", 768],
  ])(
    "shows the signed-in name in the %s sidebar at %i px",
    async (theme, width) => {
      await page.viewport(width, 800);

      const screen = await renderShell(OPERATOR, theme);

      const name = screen.getByText(OPERATOR);
      await expect.element(name).toBeInTheDocument();
      await expect.poll(() => isPaintedInFull(name.element())).toBe(true);
      expect(document.documentElement).toHaveClass(theme);
    },
  );

  it.each([1920, 1280, 768])(
    "keeps the shell controls on screen beside a long name at %i px",
    async (width) => {
      await page.viewport(width, 800);

      const screen = await renderShell(`Riley ${UNBROKEN_NAME}`);

      await expect
        .element(screen.getByRole("button", { name: /^Riley/ }))
        .toBeInViewport({ ratio: 1 });
      await expect
        .element(screen.getByRole("button", { name: "Search" }))
        .toBeInViewport({ ratio: 1 });
      await expect
        .element(screen.getByRole("button", { name: "Refresh" }))
        .toBeInViewport({ ratio: 1 });
      expect(document.documentElement.scrollWidth).toBe(width);
    },
  );

  it("keeps the full-height sidebar in place while the page scrolls", async () => {
    const screen = await render(
      <StoryWrapper>
        <Layout>
          <div style={{ height: 3000 }} />
        </Layout>
      </StoryWrapper>,
    );
    const sidebar = screen.getByRole("complementary");
    await expect.element(sidebar).toBeVisible();

    window.scrollTo(0, 1500);

    await expect.poll(() => window.scrollY).toBe(1500);
    const { top, height } = sidebar.element().getBoundingClientRect();
    expect({ top, height }).toEqual({ top: 0, height: 800 });
  });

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

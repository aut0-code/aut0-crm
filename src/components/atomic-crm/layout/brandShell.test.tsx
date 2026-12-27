import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { buildCompany, buildContact, StoryWrapper } from "@/test/StoryWrapper";
import { ContactShow } from "../contacts/ContactShow";
import Header from "./Header";

const mockIsMobile = vi.hoisted(() => vi.fn(() => false));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: mockIsMobile }));

const UNBROKEN_NAME =
  "Wolfeschlegelsteinhausenbergerdorffwelchevoralternwarengewissen";
const PAPER = "rgb(247, 244, 238)";
const NAVY = "rgb(20, 33, 61)";
const COBALT = "rgb(29, 78, 216)";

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

describe("brand shell", () => {
  beforeEach(async () => {
    mockIsMobile.mockReturnValue(false);
    await page.viewport(1280, 800);
  });

  it("sets serif headings and sans controls in navy on paper, each with a local fallback", async () => {
    const screen = await render(
      <StoryWrapper>
        <Header />
      </StoryWrapper>,
    );
    const title = screen.getByRole("heading", { level: 1 });
    const activeTab = screen.getByRole("link", { name: "Dashboard" });
    await expect.element(activeTab).toHaveAttribute("aria-current", "page");

    expect(getComputedStyle(title.element())).toMatchObject({
      fontFamily: '"Newsreader Variable", Georgia, "Times New Roman", serif',
      color: NAVY,
    });
    expect(getComputedStyle(activeTab.element())).toMatchObject({
      fontFamily: '"Inter Variable", ui-sans-serif, system-ui, sans-serif',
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

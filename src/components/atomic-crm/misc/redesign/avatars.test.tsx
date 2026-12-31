import { render } from "vitest-browser-react";

import { CompanyAvatar } from "../../companies/CompanyAvatar";
import { Avatar } from "../../contacts/Avatar";
import type { Company, Contact } from "../../types";

const UPLOADED_SRC =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
const GRAVATAR_SRC = "https://www.gravatar.com/avatar/0a1b?d=404";
const FAVICON_SRC = "https://favicon.show/example.com";

const contact = (fields: Partial<Contact>) =>
  ({ id: 1, first_name: "Lena", last_name: "Ortiz", ...fields }) as Contact;
const company = (fields: Partial<Company> = {}) =>
  ({ id: 1, name: "Summit Ortho", ...fields }) as Company;

const resolveColor = (variable: string) => {
  const probe = document.createElement("div");
  probe.style.color = `var(${variable})`;
  document.body.append(probe);
  const { color } = getComputedStyle(probe);
  probe.remove();
  return color;
};

const rootOf = (container: Element) => container.firstElementChild!;

describe("Avatar", () => {
  it("draws the letters in the name's color in a circle", async () => {
    const screen = await render(<Avatar record={contact({})} />);

    const letters = getComputedStyle(screen.getByText("LO").element());
    expect(letters.backgroundColor).toBe(resolveColor("--avatar-2-bg"));
    expect(letters.color).toBe(resolveColor("--avatar-2-fg"));
    expect(letters.fontSize).toBe("14px");
    expect(letters.fontWeight).toBe("600");
    const box = screen.getByText("LO").element().getBoundingClientRect();
    expect([box.width, box.height]).toEqual([40, 40]);
    expect(parseFloat(letters.borderRadius)).toBeGreaterThanOrEqual(20);
  });

  it.each([
    [32, "12px"],
    [36, "13px"],
    [58, "21px"],
    [68, "24px"],
  ])("scales the letters of a %i px circle to %s", async (width, fontSize) => {
    const screen = await render(<Avatar record={contact({})} width={width} />);

    const letters = screen.getByText("LO").element();
    expect(getComputedStyle(letters).fontSize).toBe(fontSize);
    expect(letters.getBoundingClientRect().width).toBe(width);
  });

  it("shows letters in place of a gravatar or favicon", async () => {
    const screen = await render(
      <>
        <Avatar record={contact({ avatar: { src: GRAVATAR_SRC } })} />
        <Avatar
          record={contact({
            first_name: "Grok",
            last_name: "",
            avatar: { src: FAVICON_SRC },
          })}
        />
      </>,
    );

    await expect.element(screen.getByText("LO")).toBeVisible();
    await expect.element(screen.getByText("G", { exact: true })).toBeVisible();
    expect(screen.container.querySelector("img")).toBeNull();
  });

  it("shows letters without requesting an image when the photo lookup failed", async () => {
    const imageRequest = vi.spyOn(window, "Image");
    onTestFinished(() => imageRequest.mockRestore());

    const screen = await render(
      <Avatar record={contact({ avatar: { src: "ERROR" } })} />,
    );

    await expect.element(screen.getByText("LO")).toBeVisible();
    expect(imageRequest).not.toHaveBeenCalled();
  });

  it("shows an uploaded photo in place of the letters", async () => {
    const screen = await render(
      <Avatar record={contact({ avatar: { src: UPLOADED_SRC } })} />,
    );

    await expect
      .poll(() => screen.container.querySelector("img")?.src)
      .toBe(UPLOADED_SRC);
    expect(screen.container.textContent).toBe("");
  });

  it.each([undefined, { src: GRAVATAR_SRC }, { src: "ERROR" }])(
    "renders nothing without a name or an uploaded photo (%j)",
    async (avatar) => {
      const screen = await render(
        <Avatar record={contact({ first_name: "", last_name: "", avatar })} />,
      );

      expect(screen.container.childElementCount).toBe(0);
    },
  );
});

describe("CompanyAvatar", () => {
  it("draws the letters in a square tile", async () => {
    const screen = await render(<CompanyAvatar record={company()} />);

    const tile = getComputedStyle(rootOf(screen.container));
    expect([tile.width, tile.height]).toEqual(["40px", "40px"]);
    expect(tile.borderRadius).toBe("8px");
    expect(tile.borderTopWidth).toBe("1px");
    expect(tile.borderTopColor).toBe(resolveColor("--border"));
    expect(tile.backgroundColor).toBe(resolveColor("--panel"));
    const letters = getComputedStyle(screen.getByText("SO").element());
    expect(letters.color).toBe(resolveColor("--foreground"));
    expect(letters.fontSize).toBe("14px");
    expect(letters.fontWeight).toBe("600");
  });

  it.each([
    [36, "12px"],
    [68, "23px"],
  ])("scales the letters of a %i px tile to %s", async (width, fontSize) => {
    const screen = await render(
      <CompanyAvatar record={company()} width={width} />,
    );

    expect(getComputedStyle(screen.getByText("SO").element()).fontSize).toBe(
      fontSize,
    );
  });

  it("shows letters in place of a favicon", async () => {
    const logo = { src: FAVICON_SRC, title: "Company favicon" };
    const screen = await render(
      <CompanyAvatar record={company({ logo } as Partial<Company>)} />,
    );

    await expect.element(screen.getByText("SO")).toBeVisible();
    expect(screen.container.querySelector("img")).toBeNull();
  });

  it("shows an uploaded logo in place of the letters", async () => {
    const logo = { src: UPLOADED_SRC, title: "logo.gif" };
    const screen = await render(
      <CompanyAvatar record={company({ logo } as Partial<Company>)} />,
    );

    await expect
      .element(screen.getByRole("img", { name: "Summit Ortho" }))
      .toHaveAttribute("src", UPLOADED_SRC);
    expect(screen.container.textContent).toBe("");
  });
});

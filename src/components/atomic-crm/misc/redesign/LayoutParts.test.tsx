import { StickyNote } from "lucide-react";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { resolveColor, setDarkTheme } from "@/test/themeColors";

import { DetailItem, DetailList } from "./DetailList";
import { PageTitle } from "./PageTitle";
import { SectionCard } from "./SectionCard";
import { TableShell } from "./TableShell";
import { TimelineItem } from "./TimelineItem";

const styleOf = (locator: { element: () => Element }) =>
  getComputedStyle(locator.element());

describe.each(["light", "dark"])("layout parts in the %s theme", (theme) => {
  beforeEach(() => {
    setDarkTheme(theme === "dark");
  });

  afterEach(() => {
    setDarkTheme(false);
  });

  it("heads a page with its title, subtitle and actions", async () => {
    const screen = await render(
      <PageTitle
        title="Contacts"
        subtitle="214 people at 61 companies"
        actions={<button type="button">Import</button>}
      />,
    );

    const heading = styleOf(
      screen.getByRole("heading", { level: 1, name: "Contacts" }),
    );
    expect([heading.fontSize, heading.fontWeight, heading.lineHeight]).toEqual([
      "30px",
      "600",
      "34.5px",
    ]);
    const subtitle = styleOf(screen.getByText("214 people at 61 companies"));
    expect(subtitle.color).toBe(resolveColor("--foreground-soft"));
    await expect
      .element(screen.getByRole("button", { name: "Import" }))
      .toBeVisible();
  });

  it("frames a section with its heading and a focusable action", async () => {
    const screen = await render(
      <SectionCard
        title="Details"
        action={<a href="#edit">Edit</a>}
        data-region="details"
      >
        <p>Card body</p>
      </SectionCard>,
    );

    const card = getComputedStyle(
      screen.container.querySelector('[data-region="details"]')!,
    );
    expect(card.backgroundColor).toBe(resolveColor("--card"));
    expect(card.borderTopColor).toBe(resolveColor("--border"));
    expect([card.borderRadius, card.padding]).toEqual(["12px", "20px"]);
    await expect
      .element(screen.getByRole("heading", { level: 2, name: "Details" }))
      .toBeVisible();
    await expect.element(screen.getByText("Card body")).toBeVisible();

    await userEvent.tab();

    const link = screen.getByRole("link", { name: "Edit" });
    await expect.element(link).toHaveFocus();
    const { color, outline, outlineOffset } = styleOf(link);
    expect(color).toBe(resolveColor("--link"));
    expect(outline).toBe(`${resolveColor("--ring")} solid 2px`);
    expect(outlineOffset).toBe("2px");
  });

  it("pairs each detail with its label and rules off all but the last", async () => {
    const screen = await render(
      <DetailList>
        <DetailItem label="Practice location">Denver, CO</DetailItem>
        <DetailItem label="First seen">Dec 12</DetailItem>
      </DetailList>,
    );

    const terms = screen.getByRole("term").elements();
    const values = screen.getByRole("definition").elements();
    expect(terms.map((term) => term.textContent)).toEqual([
      "Practice location",
      "First seen",
    ]);
    expect(values.map((value) => value.textContent)).toEqual([
      "Denver, CO",
      "Dec 12",
    ]);
    expect(getComputedStyle(terms[0]).color).toBe(
      resolveColor("--muted-foreground"),
    );
    const rules = terms.map(
      (term) => getComputedStyle(term.parentElement!).borderBottomWidth,
    );
    expect(rules).toEqual(["1px", "0px"]);
  });

  it("wraps a long detail value inside the card", async () => {
    const screen = await render(
      <div style={{ width: 240 }}>
        <DetailList>
          <DetailItem label="Website">{"summit".repeat(20)}</DetailItem>
        </DetailList>
      </div>,
    );

    const list = screen.container.querySelector("dl")!;
    expect(list.scrollWidth).toBeLessThanOrEqual(list.clientWidth);
  });

  it("joins timeline items with a rail that stops at the last one", async () => {
    const screen = await render(
      <ol>
        <TimelineItem
          icon={StickyNote}
          tone="grey"
          title="Sam Patel added a note"
          time="8:15 AM"
          body="Disputes are handled in house."
        />
        <TimelineItem
          icon={StickyNote}
          tone="green"
          title="Riley Chen added the deal"
          time="Dec 19"
        />
      </ol>,
    );

    const [first, last] = screen.getByRole("listitem").elements();
    const circleOf = (item: Element) =>
      item.querySelector("svg")!.parentElement!;
    const railOf = (item: Element) => circleOf(item).nextElementSibling!;
    const circle = circleOf(first).getBoundingClientRect();
    expect([circle.width, circle.height]).toEqual([34, 34]);
    expect(getComputedStyle(circleOf(first)).backgroundColor).toBe(
      resolveColor("--chip-grey-bg"),
    );
    expect(getComputedStyle(circleOf(last)).color).toBe(
      resolveColor("--chip-green-fg"),
    );
    expect(railOf(first).getBoundingClientRect().bottom).toBe(
      circleOf(last).getBoundingClientRect().top,
    );
    expect(railOf(last).checkVisibility()).toBe(false);
    expect(styleOf(screen.getByText("8:15 AM")).color).toBe(
      resolveColor("--muted-foreground"),
    );
    await expect
      .element(screen.getByText("Disputes are handled in house."))
      .toBeVisible();
  });

  it("names a table and its columns and highlights the hovered row", async () => {
    const screen = await render(
      <TableShell
        label="Contacts"
        columns={[
          { id: "name", header: "Name", width: "60%" },
          { id: "next", header: "Next step", align: "right" },
        ]}
      >
        <tr>
          <th scope="row">Lena Ortiz</th>
          <td>Email</td>
        </tr>
        <tr>
          <th scope="row">Priya Nair</th>
          <td>Call</td>
        </tr>
      </TableShell>,
    );

    await expect
      .element(screen.getByRole("table", { name: "Contacts" }))
      .toBeVisible();
    const name = screen.getByRole("columnheader", { name: "Name" });
    const next = screen.getByRole("columnheader", { name: "Next step" });
    expect(name.element().getBoundingClientRect().height).toBe(42);
    expect(styleOf(name).backgroundColor).toBe(resolveColor("--muted"));
    expect([styleOf(name).textAlign, styleOf(next).textAlign]).toEqual([
      "left",
      "right",
    ]);
    const lena = screen.getByRole("rowheader", { name: "Lena Ortiz" });
    const priya = screen.getByRole("rowheader", { name: "Priya Nair" });
    expect(lena.element().getBoundingClientRect().height).toBe(64);
    expect([
      styleOf(lena).borderBottomWidth,
      styleOf(priya).borderBottomWidth,
    ]).toEqual(["1px", "0px"]);

    await userEvent.hover(page.getByText("Priya Nair"));

    await expect
      .poll(() => styleOf(priya).backgroundColor)
      .toBe(resolveColor("--panel"));
  });
});

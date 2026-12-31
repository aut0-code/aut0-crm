import { render } from "vitest-browser-react";
import { page } from "vitest/browser";
import {
  StoryWrapper,
  buildCompany,
  buildContact,
  buildDeal,
  buildSale,
} from "@/test/StoryWrapper";

const WIDTHS = [320, 390, 463, 465, 600, 639, 640, 768, 1024, 1280, 1920];
const DIALOG_WIDTH = 432;
const LONG_NAME =
  "Greater Northwestern Anesthesiology and Orthopedics Associates of Minneapolis";
const LONG_CONTACT = {
  first_name: "Maximiliana Alexandrina",
  last_name: "Featherstonehaugh-Cholmondeley",
};
const LONG_MANAGER = {
  first_name: "Bartholomew Christopherson",
  last_name: "Wolfeschlegelsteinhausen-Bergerdorff",
};

const shortNames = {
  companies: [buildCompany()],
  contacts: [buildContact({ id: 1, company_id: 1 })],
  deals: [buildDeal({ contact_ids: [1] })],
};
const longNames = {
  companies: [buildCompany({ name: LONG_NAME })],
  contacts: [buildContact({ id: 1, company_id: 1, ...LONG_CONTACT })],
  sales: [buildSale(LONG_MANAGER)],
  deals: [
    buildDeal({
      name: LONG_NAME,
      contact_ids: [1],
      description: "x".repeat(200),
      stage: "won",
    }),
  ],
};

const openDialog = async (
  path: string,
  title: string,
  data: typeof shortNames,
) => {
  const screen = await render(
    <StoryWrapper data={data} initialEntries={[path]}>
      {null}
    </StoryWrapper>,
  );
  const dialog = screen.getByRole("dialog", { name: title });
  await expect
    .element(dialog.getByRole("combobox", { name: "Account manager" }))
    .toBeInTheDocument();
  return dialog;
};

const findSidewaysScrollers = (dialog: Element) =>
  [dialog, ...dialog.querySelectorAll("*")]
    .filter((node) =>
      ["auto", "scroll"].includes(getComputedStyle(node).overflowX),
    )
    .filter(({ scrollWidth, clientWidth }) => scrollWidth > clientWidth)
    .map(
      ({ className, scrollWidth, clientWidth }) =>
        `${className}: ${scrollWidth} > ${clientWidth}`,
    );

describe("deal dialogs", () => {
  it.each([
    ["New deal", "short", "/deals/create", shortNames],
    ["New deal", "long", "/deals/create", longNames],
    ["Edit deal", "short", "/deals/1", shortNames],
    ["Edit deal", "long", "/deals/1", longNames],
  ])(
    "%s with %s names scrolls nothing sideways at any width",
    async (title, _length, path, data) => {
      await page.viewport(1280, 800);
      const dialog = await openDialog(path, title, data);
      if (path === "/deals/1") {
        await expect
          .element(
            dialog.getByText(data.contacts[0].last_name, { exact: false }),
          )
          .toBeInTheDocument();
        await expect
          .element(dialog.getByRole("combobox", { name: /company/i }))
          .toHaveTextContent(data.companies[0].name);
      }

      for (const width of WIDTHS) {
        await page.viewport(width, 800);
        await expect
          .poll(() => dialog.element().getBoundingClientRect().width)
          .toBe(Math.min(width - 32, DIALOG_WIDTH));

        expect(
          findSidewaysScrollers(dialog.element()),
          `at ${width}px`,
        ).toEqual([]);
      }
    },
  );

  it("shows all of an unset term and keeps the remove button of a long contact on a small phone", async () => {
    await page.viewport(320, 800);
    const dialog = await openDialog("/deals/1", "Edit deal", longNames);
    const term = dialog.getByRole("combobox", { name: "Term" });
    const contact = dialog.getByText(LONG_CONTACT.last_name, { exact: false });
    await expect.element(term).toHaveTextContent("Term not set");
    await expect.element(contact).toBeInTheDocument();

    const value = term.element().querySelector('[data-slot="select-value"]')!;
    const badge = contact.element().closest('[data-slot="badge"]')!;
    const remove = badge.querySelector("button")!;

    expect(value.scrollWidth).toBeLessThanOrEqual(value.clientWidth);
    expect(remove.getBoundingClientRect().right).toBeLessThanOrEqual(
      badge.getBoundingClientRect().right,
    );
  });
});

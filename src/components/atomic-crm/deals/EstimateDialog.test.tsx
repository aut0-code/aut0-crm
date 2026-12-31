import { onlineManager } from "@tanstack/react-query";
import { HttpError, type DataProvider } from "ra-core";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";
import {
  StoryWrapper,
  buildCompany,
  buildDeal,
  createCrmDb,
} from "@/test/StoryWrapper";

import { createDataProvider } from "../providers/fakerest";
import type { Deal } from "../types";

const NUMBERS = {
  cases_per_month: 60,
  win_rate_percent: 70,
  average_award: 1200,
  fee_percent: 15,
};
const FIELDS = [
  "Cases a month",
  "Expected win rate, %",
  "Average award, $",
  "Fee, % of wins",
];
const NOT_ENOUGH = "Not enough to estimate yet";

const openDeal = async (
  deal: Partial<Deal>,
  overrides: Partial<DataProvider> = {},
) => {
  const dataProvider = createDataProvider({
    db: createCrmDb({ companies: [buildCompany()], deals: [buildDeal(deal)] }),
    latency: 0,
    silent: true,
  });
  window.location.hash = "/deals/1/show";
  const screen = await render(
    <StoryWrapper
      dataProvider={{ ...dataProvider, ...overrides }}
      routing="hash"
    >
      {null}
    </StoryWrapper>,
  );
  const dialog = screen.getByRole("dialog", { name: "Estimated fees" });
  return {
    screen,
    dialog,
    sheet: screen.getByRole("dialog", { name: "Acme deal" }),
    result: dialog.getByRole("status"),
    readDeal: async () =>
      (await dataProvider.getOne<Deal>("deals", { id: 1 })).data,
    openEditor: async () => {
      await screen
        .getByRole("button", { name: /^(Add|Edit) estimate$/ })
        .click();
      await expect.element(dialog).toBeVisible();
    },
    fill: async (values: string[]) => {
      for (const [index, value] of values.entries()) {
        await dialog.getByLabelText(FIELDS[index]).fill(value);
      }
    },
  };
};

describe("estimate dialog", () => {
  beforeEach(() => page.viewport(1280, 800));
  afterEach(() => {
    onlineManager.setOnline(true);
    window.location.hash = "";
  });

  it("works the estimate out while typing and saves it everywhere", async () => {
    const { screen, sheet, dialog, result, readDeal, openEditor, fill } =
      await openDeal({ amount: null });
    await openEditor();
    await expect.element(result).toHaveTextContent(NOT_ENOUGH);

    await fill(["60", "70", "1,200"]);
    await expect.element(result).toHaveTextContent(NOT_ENOUGH);
    await dialog.getByLabelText("Fee, % of wins").fill("15");
    await expect.element(result).toHaveTextContent("About $91K a year");
    await dialog.getByRole("button", { name: "Save estimate" }).click();

    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(sheet.getByText("About $91K a year")).toBeVisible();
    await expect
      .element(sheet.getByRole("banner").getByText("15% of wins"))
      .toBeVisible();
    await expect
      .element(sheet.getByText("15% of the cases we win"))
      .toBeVisible();
    expect(await readDeal()).toMatchObject({ ...NUMBERS, amount: 90720 });
    await sheet.getByRole("button", { name: "Close deal" }).click();
    await expect
      .element(screen.getByRole("button", { name: /Est\. \$91K a year/ }))
      .toBeVisible();
  });

  it("leaves the amount to the database", async () => {
    const update = vi.fn(async (_resource, params) => ({
      data: { ...params.previousData, ...params.data },
    })) as DataProvider["update"] & ReturnType<typeof vi.fn>;
    const { dialog, openEditor, fill } = await openDeal(
      { ...NUMBERS, amount: 90720 },
      { update },
    );
    await openEditor();

    await fill(["80"]);
    await dialog.getByRole("button", { name: "Save estimate" }).click();

    await expect.element(dialog).not.toBeInTheDocument();
    expect(update.mock.calls[0][1].data).toEqual({
      ...NUMBERS,
      cases_per_month: 80,
    });
  });

  it("opens with the deal's numbers and drops the changes on Cancel", async () => {
    const { dialog, result, readDeal, openEditor, fill } = await openDeal({
      ...NUMBERS,
      amount: 90720,
    });
    await openEditor();
    for (const [index, value] of ["60", "70", "1,200", "15"].entries()) {
      await expect
        .element(dialog.getByLabelText(FIELDS[index]))
        .toHaveValue(value);
    }

    await fill(["120"]);
    await expect.element(result).toHaveTextContent("About $181K a year");
    await dialog.getByRole("button", { name: "Cancel" }).click();

    await expect.element(dialog).not.toBeInTheDocument();
    expect(await readDeal()).toMatchObject({ ...NUMBERS, amount: 90720 });
    await openEditor();
    await expect
      .element(dialog.getByLabelText("Cases a month"))
      .toHaveValue("60");
  });

  it("keeps an older amount until all four numbers replace it", async () => {
    const { sheet, dialog, result, readDeal, openEditor, fill } =
      await openDeal({ amount: 48000 });
    await openEditor();
    await fill(["60"]);
    await expect.element(result).toHaveTextContent(NOT_ENOUGH);
    await dialog.getByRole("button", { name: "Save estimate" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(sheet.getByText("About $48K a year")).toBeVisible();

    await openEditor();
    await fill(["60", "70", "1200", "15"]);
    await dialog.getByRole("button", { name: "Save estimate" }).click();

    await expect.element(sheet.getByText("About $91K a year")).toBeVisible();
    expect((await readDeal()).amount).toBe(90720);
  });

  it.each([
    { name: "worked out", deal: { ...NUMBERS, amount: 90720 } },
    { name: "older", deal: { amount: 48000, fee_percent: 15 } },
  ])("asks once before it removes an estimate $name", async ({ deal }) => {
    const { sheet, dialog, readDeal, openEditor, fill } = await openDeal(deal);
    const warning = dialog.getByRole("alert");
    await openEditor();
    await fill(["", "", "", ""]);

    await dialog.getByRole("button", { name: "Save estimate" }).click();
    await expect
      .element(warning)
      .toHaveTextContent(
        "Remove the yearly estimate? This also clears the deal's fee.",
      );
    expect(await readDeal()).toMatchObject(deal);
    await dialog.getByRole("button", { name: "Remove estimate" }).click();

    await expect.element(dialog).not.toBeInTheDocument();
    await expect
      .element(sheet.getByRole("button", { name: "Add estimate" }))
      .toBeVisible();
    expect(await readDeal()).toMatchObject({ amount: null, fee_percent: null });
    await expect
      .poll(() => sheet.element().contains(document.activeElement))
      .toBe(true);
  });

  it("asks again after a number comes back", async () => {
    const { dialog, openEditor, fill } = await openDeal({ amount: 48000 });
    await openEditor();
    await dialog.getByRole("button", { name: "Save estimate" }).click();
    await expect.element(dialog.getByRole("alert")).toBeVisible();

    await fill(["60"]);

    await expect.element(dialog.getByRole("alert")).not.toBeInTheDocument();
    await expect
      .element(dialog.getByRole("button", { name: "Save estimate" }))
      .toBeVisible();
  });

  it("names a refused number and saves nothing", async () => {
    const { dialog, result, readDeal, openEditor, fill } = await openDeal({
      ...NUMBERS,
      amount: 90720,
    });
    const winRate = dialog.getByLabelText("Expected win rate, %");
    await openEditor();

    await fill(["60", "170"]);
    await expect.element(result).toHaveTextContent(NOT_ENOUGH);
    await userEvent.keyboard("{Enter}");

    await expect.element(winRate).toHaveFocus();
    await expect
      .element(winRate)
      .toHaveAccessibleDescription("Must be 100 or less");
    expect(await readDeal()).toMatchObject(NUMBERS);
  });

  it("keeps the numbers and says why when the database refuses them", async () => {
    const { dialog, openEditor, fill } = await openDeal(
      { ...NUMBERS, amount: 90720 },
      {
        update: () =>
          Promise.reject(
            new HttpError("invalid deal estimate", 400, {
              hint: "crm_deal_estimate_invalid",
            }),
          ),
      },
    );
    await openEditor();
    await fill(["80"]);

    await dialog.getByRole("button", { name: "Save estimate" }).click();

    await expect
      .element(dialog.getByRole("alert"))
      .toHaveTextContent(
        "Not saved: the fee and win rate must be from 0 to 100, the term at least one month, and no number can be negative.",
      );
    await expect
      .element(dialog.getByLabelText("Cases a month"))
      .toHaveValue("80");
  });

  it("holds the edit still until its save finishes", async () => {
    let finishSave = () => {};
    const update = vi.fn(
      (_resource, { data, previousData }) =>
        new Promise((resolve) => {
          finishSave = () => resolve({ data: { ...previousData, ...data } });
        }),
    ) as DataProvider["update"] & ReturnType<typeof vi.fn>;
    const { sheet, dialog, openEditor, fill } = await openDeal(
      { ...NUMBERS, amount: 90720 },
      { update },
    );
    const cases = dialog.getByLabelText("Cases a month");
    await openEditor();
    await fill(["80"]);
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => update.mock.calls.length).toBe(1);

    await userEvent.keyboard("5{Escape}");
    await dialog.getByRole("button", { name: "Cancel" }).click({ force: true });
    await userEvent.click(document.body, {
      position: { x: 5, y: 5 },
      force: true,
    });

    await expect.element(dialog).toHaveAttribute("data-open");
    await expect.element(cases).toHaveValue("80");
    finishSave();
    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(sheet).toBeVisible();
    await openEditor();
    await fill(["90"]);
    await expect.element(cases).toHaveValue("90");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(update).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      name: "Cancel",
      dismiss: () =>
        page
          .getByRole("dialog", { name: "Estimated fees" })
          .getByRole("button", { name: "Cancel" })
          .click(),
    },
    { name: "Escape", dismiss: () => userEvent.keyboard("{Escape}") },
  ])("forgets a refusal after $name", async ({ dismiss }) => {
    const { dialog, openEditor, fill } = await openDeal(
      { ...NUMBERS, amount: 90720 },
      { update: () => Promise.reject(new HttpError("refused", 500)) },
    );
    await openEditor();
    await fill(["80"]);
    await dialog.getByRole("button", { name: "Save estimate" }).click();
    await expect.element(dialog.getByRole("alert")).toBeVisible();

    await dismiss();
    await expect.element(dialog).not.toBeInTheDocument();
    await openEditor();

    await expect.element(dialog.getByRole("alert")).not.toBeInTheDocument();
    await expect
      .element(dialog.getByLabelText("Cases a month"))
      .toHaveValue("60");
  });

  it("does not hold the edit while waiting for a connection", async () => {
    const { dialog, openEditor, fill } = await openDeal(
      { ...NUMBERS, amount: 90720 },
      { update: () => Promise.reject(new TypeError("Failed to fetch")) },
    );
    await openEditor();
    await fill(["80"]);
    onlineManager.setOnline(false);

    await dialog.getByRole("button", { name: "Save estimate" }).click();

    await expect.element(dialog.getByRole("alert")).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
  });

  it.each([
    { field: "Fee, % of wins", unit: "%" },
    { field: "Average award, $", unit: "$" },
  ])("saves nothing when $field is only $unit", async ({ field, unit }) => {
    const { dialog, readDeal, openEditor } = await openDeal({
      ...NUMBERS,
      amount: 90720,
    });
    await openEditor();
    await dialog.getByLabelText(field).fill(unit);

    await dialog.getByRole("button", { name: "Save estimate" }).click();

    await expect
      .element(dialog.getByLabelText(field))
      .toHaveAccessibleDescription("Must be a number");
    expect(await readDeal()).toMatchObject({ ...NUMBERS, amount: 90720 });
  });
});

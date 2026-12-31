import { describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";

import { CreateForm, EditForm } from "./DealInputs.stories";

describe("DealInputs", () => {
  beforeAll(() => {
    page.viewport(1600, 900);
  });

  it("creates a contact missing from the list and selects it", async () => {
    const screen = await render(<CreateForm />);

    // pick the company first: the contact created from this form should inherit it
    await screen.getByRole("combobox", { name: /company/i }).click();
    await screen.getByRole("option", { name: /Smith Corp/ }).click();

    // contacts is the first of the form's autocompletes (categories comes later)
    const contactInput = screen.getByPlaceholder("Search").first();
    await contactInput.click();
    await userEvent.type(contactInput, "Grace Hopper");

    // no contact matches, so creating one is the only option left
    await screen.getByRole("option", { name: /Create Grace Hopper/ }).click();

    // the creation form opens, prefilled from what was typed and from the deal
    const sheet = screen.getByRole("dialog");
    await expect
      .element(sheet.getByLabelText(/first name/i))
      .toHaveValue("Grace");
    await expect
      .element(sheet.getByLabelText(/last name/i))
      .toHaveValue("Hopper");
    await expect
      .element(sheet.getByRole("combobox", { name: /practice/i }))
      .toHaveTextContent("Smith Corp");

    await sheet.getByRole("button", { name: /^save$/i }).click();

    // back on the deal form, the new contact is selected
    await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
    await expect.element(screen.getByText(/Grace Hopper/)).toBeInTheDocument();
  });

  it("opens a new deal as Initial and offers only the open stages", async () => {
    const screen = await render(<CreateForm />);
    const stageInput = screen.getByRole("combobox", { name: /stage/i });

    await expect.element(stageInput).toHaveTextContent("Initial");
    await stageInput.click();

    await expect
      .element(screen.getByRole("option", { name: "Initial" }))
      .toBeVisible();
    expect(
      screen
        .getByRole("option")
        .elements()
        .map((option) => option.textContent),
    ).toEqual(["Initial", "In discussion"]);
  });

  it("shows the stage of an existing deal without letting it change", async () => {
    const screen = await render(<EditForm stage="in-discussion" />);

    await expect.element(screen.getByText("In discussion")).toBeVisible();
    await expect
      .element(screen.getByRole("combobox", { name: /stage/i }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByLabelText(/onboarded on/i))
      .not.toBeInTheDocument();
  });

  it("edits onboarding apart from first use on a won deal without an estimate", async () => {
    const saved = vi.fn();
    const screen = await render(<EditForm stage="won" onSave={saved} />);

    await screen.getByLabelText(/onboarded on/i).fill("2026-02-10");
    await screen.getByRole("button", { name: /^save$/i }).click();

    await expect
      .poll(() => saved.mock.lastCall?.[0])
      .toMatchObject({
        stage: "won",
        onboarded_on: "2026-02-10",
        first_used_on: null,
        amount: null,
      });
  });

  it("rejects a closing date the database would refuse", async () => {
    const screen = await render(<CreateForm />);

    await screen.getByLabelText(/expected closing date/i).fill("20250-12-31");
    await screen.getByRole("button", { name: /^save$/i }).click();

    await expect.element(screen.getByText("Invalid date")).toBeVisible();
  });

  const renderLoadedDeal = async (
    props: Parameters<typeof EditForm>[0],
  ): Promise<Awaited<ReturnType<typeof render>>> => {
    const screen = await render(<EditForm stage="initial" {...props} />);
    await expect
      .element(screen.getByRole("textbox", { name: /^name/i }))
      .toHaveValue("Acme deal");
    return screen;
  };

  const fillRequired = async (
    screen: Awaited<ReturnType<typeof render>>,
  ): Promise<void> => {
    await screen.getByRole("textbox", { name: /^name/i }).fill("New deal");
    await screen.getByRole("combobox", { name: /company/i }).click();
    await screen.getByRole("option", { name: /Smith Corp/ }).click();
  };

  it("saves a new deal without an amount as no estimate", async () => {
    const saved = vi.fn();
    const screen = await render(<CreateForm onSave={saved} />);
    const estimate = screen.getByLabelText("Yearly estimate", { exact: true });
    await fillRequired(screen);

    await expect.element(estimate).toHaveValue(null);
    await estimate.fill("500");
    await estimate.clear();
    await screen.getByRole("button", { name: /^save$/i }).click();

    await expect
      .poll(() => saved.mock.lastCall?.[0])
      .toMatchObject({ name: "New deal", amount: null });
  });

  it("saves the fee and the term, and clears them again", async () => {
    const saved = vi.fn();
    const screen = await renderLoadedDeal({
      onSave: saved,
      deal: { amount: 0 },
    });
    const fee = screen.getByLabelText("Fee (% of wins)");
    const term = screen.getByLabelText("Term (months)");
    const save = screen.getByRole("button", { name: /^save$/i });

    await expect
      .element(screen.getByLabelText("Yearly estimate"))
      .toHaveValue(null);
    await fee.fill("12.5");
    await term.fill("12");
    await save.click();
    await expect
      .poll(() => saved.mock.lastCall?.[0])
      .toMatchObject({ fee_percent: 12.5, term_months: 12, amount: 0 });

    await fee.clear();
    await term.clear();
    await save.click();
    await expect
      .poll(() => saved.mock.lastCall?.[0])
      .toMatchObject({ fee_percent: null, term_months: null });
  });

  it("shows an estimate of 0 worked out from all four numbers", async () => {
    const screen = await renderLoadedDeal({
      deal: {
        amount: 0,
        cases_per_month: 60,
        win_rate_percent: 0,
        average_award: 1200,
        fee_percent: 15,
      },
    });

    await expect
      .element(screen.getByLabelText("Yearly estimate"))
      .toHaveValue(0);
  });

  it.each([
    ["Fee (% of wins)", "100.01", "Must be 100 or less"],
    ["Fee (% of wins)", "-1", "Must be at least 0"],
    ["Fee (% of wins)", "12.345", "Use at most two decimals"],
    ["Term (months)", "0", "Must be at least 1"],
    ["Term (months)", "1.5", "Must be a whole number"],
    ["Yearly estimate", "-1", "Must be at least 0"],
  ])("explains why %s cannot be %s", async (label, value, message) => {
    const saved = vi.fn();
    const screen = await renderLoadedDeal({ onSave: saved });

    await screen.getByLabelText(label).fill(value);
    await screen.getByRole("button", { name: /^save$/i }).click();

    await expect.element(screen.getByText(message)).toBeVisible();
    expect(saved).not.toHaveBeenCalled();
  });

  it("does not offer to create a contact before anything is typed", async () => {
    const screen = await render(<CreateForm />);

    await screen.getByPlaceholder("Search").first().click();

    // the hint is shown instead, and cannot be selected
    const hint = screen.getByRole("option", {
      name: /Start typing to create a new contact/,
    });
    await expect.element(hint).toHaveAttribute("aria-disabled", "true");
  });
});

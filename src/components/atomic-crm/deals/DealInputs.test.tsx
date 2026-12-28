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
      .element(sheet.getByRole("combobox", { name: /company/i }))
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

  it("edits onboarding apart from first use on a won deal without a budget", async () => {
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

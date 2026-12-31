import { describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";

import { buildSale } from "@/test/StoryWrapper";

import { CreateForm, EditForm } from "./DealInputs.stories";

type Screen = Awaited<ReturnType<typeof render>>;

const getContactSearch = (screen: Screen) =>
  screen
    .getByRole("group")
    .filter({ has: page.getByText("Contacts", { exact: true }) })
    .getByPlaceholder("Search");

const chooseTerm = async (screen: Screen, term: string) => {
  await screen.getByRole("combobox", { name: "Term" }).click();
  await screen.getByRole("option", { name: term, exact: true }).click();
};

describe("DealInputs", () => {
  beforeAll(() => {
    page.viewport(1600, 900);
  });

  it("creates a contact missing from the list and selects it", async () => {
    const screen = await render(<CreateForm />);

    // pick the company first: the contact created from this form should inherit it
    await screen.getByRole("combobox", { name: /company/i }).click();
    await screen.getByRole("option", { name: /Smith Corp/ }).click();

    const contactInput = getContactSearch(screen);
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
  ): Promise<Screen> => {
    const screen = await render(<EditForm stage="initial" {...props} />);
    await expect
      .element(screen.getByRole("textbox", { name: /^name/i }))
      .toHaveValue("Acme deal");
    return screen;
  };

  const fillRequired = async (screen: Screen): Promise<void> => {
    await screen.getByRole("textbox", { name: /^name/i }).fill("New deal");
    await screen.getByRole("combobox", { name: /company/i }).click();
    await screen.getByRole("option", { name: /Smith Corp/ }).click();
  };

  it("saves a new deal with its fee and term, and asks for no amount", async () => {
    const saved = vi.fn();
    const screen = await render(<CreateForm onSave={saved} />);
    await expect
      .element(screen.getByRole("combobox", { name: "Term" }))
      .toHaveTextContent("1 year");
    await fillRequired(screen);

    await screen.getByLabelText("Fee, % of wins").fill("12.5");
    await chooseTerm(screen, "2 years");
    await screen.getByRole("button", { name: /^save$/i }).click();

    await expect
      .poll(() => saved.mock.lastCall?.[0])
      .toMatchObject({ name: "New deal", fee_percent: 12.5, term_months: 24 });
    expect(saved.mock.lastCall?.[0].amount).toBeUndefined();
    await expect
      .element(screen.getByLabelText(/estimate|budget|amount/i))
      .not.toBeInTheDocument();
  });

  it("clears the fee and the term", async () => {
    const saved = vi.fn();
    const screen = await renderLoadedDeal({
      onSave: saved,
      deal: { fee_percent: 15, term_months: 12 },
    });

    await screen.getByLabelText("Fee, % of wins").clear();
    await chooseTerm(screen, "Term not set");
    await screen.getByRole("button", { name: /^save$/i }).click();

    await expect
      .poll(() => saved.mock.lastCall?.[0])
      .toMatchObject({ fee_percent: null, term_months: null });
  });

  it.each([64000, 0, null])(
    "keeps the stored amount %s of an old deal when its fee and term change",
    async (amount) => {
      const saved = vi.fn();
      const screen = await renderLoadedDeal({
        onSave: saved,
        deal: { amount },
      });

      await screen.getByLabelText("Fee, % of wins").fill("15");
      await chooseTerm(screen, "1 year");
      await screen.getByRole("button", { name: /^save$/i }).click();

      await expect
        .poll(() => saved.mock.lastCall?.[0])
        .toMatchObject({ fee_percent: 15, term_months: 12, amount });
    },
  );

  it("keeps a stored term that is not in the list", async () => {
    const saved = vi.fn();
    const screen = await renderLoadedDeal({
      onSave: saved,
      deal: { term_months: 18 },
    });
    await expect
      .element(screen.getByRole("combobox", { name: "Term" }))
      .toHaveTextContent("18 months");

    await screen.getByRole("textbox", { name: /^name/i }).fill("Renamed");
    await screen.getByRole("button", { name: /^save$/i }).click();

    await expect
      .poll(() => saved.mock.lastCall?.[0])
      .toMatchObject({ name: "Renamed", term_months: 18 });
  });

  it("keeps the company when it is picked again", async () => {
    const saved = vi.fn();
    const screen = await renderLoadedDeal({ onSave: saved });
    const company = screen.getByRole("combobox", {
      name: "Company",
      exact: true,
    });
    await expect.element(company).toHaveTextContent("Acme");

    await company.click();
    await screen.getByRole("option", { name: "Acme", exact: true }).click();
    await screen.getByRole("textbox", { name: /^name/i }).fill("Renamed");
    await screen.getByRole("button", { name: /^save$/i }).click();

    await expect
      .poll(() => saved.mock.lastCall?.[0])
      .toMatchObject({ name: "Renamed", company_id: 1 });
    await expect.element(company).toHaveTextContent("Acme");
  });

  it("finds and assigns a manager beyond the first page of a large team", async () => {
    const saved = vi.fn();
    const screen = await renderLoadedDeal({
      onSave: saved,
      deal: { sales_id: 1 },
      data: {
        sales: Array.from({ length: 60 }, (_, index) =>
          buildSale({
            id: index + 1,
            first_name: "Pat",
            last_name: `Manager${String(index + 1).padStart(2, "0")}`,
          }),
        ),
      },
    });
    const manager = screen.getByRole("combobox", { name: "Account manager" });
    await expect.element(manager).toHaveTextContent("Pat Manager01");

    await manager.click();
    await screen.getByPlaceholder("Search...").fill("Manager60");
    await screen.getByRole("option", { name: "Pat Manager60" }).click();
    await expect.element(manager).toHaveTextContent("Pat Manager60");
    await screen.getByRole("button", { name: /^save$/i }).click();

    await expect
      .poll(() => saved.mock.lastCall?.[0])
      .toMatchObject({ sales_id: 60 });
  });

  it("clears the account manager", async () => {
    const saved = vi.fn();
    const screen = await renderLoadedDeal({
      onSave: saved,
      deal: { sales_id: 1 },
      data: { sales: [buildSale({ id: 1 })] },
    });

    await screen.getByRole("button", { name: "Clear value" }).click();
    await screen.getByRole("button", { name: /^save$/i }).click();

    await expect
      .poll(() => saved.mock.lastCall?.[0])
      .toMatchObject({ sales_id: null });
  });

  it("changes the account manager", async () => {
    const saved = vi.fn();
    const screen = await renderLoadedDeal({ onSave: saved });

    await screen.getByRole("combobox", { name: "Account manager" }).click();
    await screen.getByRole("option", { name: "Jane Doe" }).click();
    await screen.getByRole("button", { name: /^save$/i }).click();

    await expect
      .poll(() => saved.mock.lastCall?.[0])
      .toMatchObject({ sales_id: 0 });
  });

  it.each([
    ["100.01", "Must be 100 or less"],
    ["-1", "Must be at least 0"],
    ["12.345", "Use at most two decimals"],
  ])("explains why the fee cannot be %s", async (value, message) => {
    const saved = vi.fn();
    const screen = await renderLoadedDeal({ onSave: saved });

    await screen.getByLabelText("Fee, % of wins").fill(value);
    await screen.getByRole("button", { name: /^save$/i }).click();

    await expect.element(screen.getByText(message)).toBeVisible();
    expect(saved).not.toHaveBeenCalled();
  });

  it("says under the field that a name and a company are required", async () => {
    const screen = await render(<CreateForm />);

    await screen.getByRole("button", { name: /^save$/i }).click();

    await expect.poll(() => screen.getByText("Required").all().length).toBe(2);
  });

  it("does not offer to create a contact before anything is typed", async () => {
    const screen = await render(<CreateForm />);

    await getContactSearch(screen).click();

    // the hint is shown instead, and cannot be selected
    const hint = screen.getByRole("option", {
      name: /Start typing to create a new contact/,
    });
    await expect.element(hint).toHaveAttribute("aria-disabled", "true");
  });
});

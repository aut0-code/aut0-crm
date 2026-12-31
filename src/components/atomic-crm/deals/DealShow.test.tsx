import { render } from "vitest-browser-react";

import { ClosingDate, Lost, WithDeletedContact, Won } from "./DealShow.stories";

describe("DealShow", () => {
  it("flags a past closing date", async () => {
    const screen = await render(
      <ClosingDate expectedClosingDate="2020-01-15" />,
    );

    await expect.element(screen.getByText("Acme deal")).toBeVisible();
    await expect.element(screen.getByText("Jan 15, 2020")).toBeVisible();
    await expect.element(screen.getByText("Past")).toBeVisible();
  });

  it("shows an out-of-range closing date as invalid instead of crashing", async () => {
    const screen = await render(
      <ClosingDate expectedClosingDate="20250-12-31" />,
    );

    await expect.element(screen.getByText("Invalid date")).toBeVisible();
    await expect.element(screen.getByText("Past")).not.toBeInTheDocument();
  });

  it("says when a deal has no closing date", async () => {
    const screen = await render(<ClosingDate expectedClosingDate={null} />);

    await expect.element(screen.getByText("No closing date")).toBeVisible();
    await expect.element(screen.getByText("Past")).not.toBeInTheDocument();
  });

  it("shows a win with its evidence, and onboarding apart from first use", async () => {
    const screen = await render(<Won />);
    const steps = screen
      .getByRole("group", { name: "Agreement progress" })
      .getByRole("listitem");

    await expect
      .poll(() => steps.elements().map(({ textContent }) => textContent))
      .toEqual([
        expect.stringMatching(/^InitialJan 1/),
        "In discussion",
        expect.stringMatching(/^WonJan 15/),
        expect.stringMatching(/^OnboardedFeb 10/),
        "First use",
      ]);
    await expect.element(steps.nth(3)).toHaveAttribute("aria-current", "step");
    await expect
      .element(screen.getByText("Countersigned agreement on file"))
      .toBeVisible();
  });

  it("replaces the actions with the reason on a lost deal", async () => {
    const screen = await render(<Lost />);

    await expect
      .element(
        screen
          .getByRole("group", { name: "Lost reason" })
          .getByText("Chose another vendor"),
      )
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: /^(Mark|Move|Record) / }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByText(/A closed deal cannot be reopened/))
      .not.toBeInTheDocument();
  });

  it("lists only the participants that still exist", async () => {
    const screen = await render(<WithDeletedContact />);
    const links = screen
      .getByRole("region", { name: "Participants" })
      .getByRole("link");

    await expect.element(links).toHaveLength(2);
    await expect
      .element(links.filter({ hasText: "Avery Doctor" }))
      .toHaveAttribute("href", "/contacts/1/show");
    await expect
      .element(links.filter({ hasText: "Blake Doctor" }))
      .toHaveAttribute("href", "/contacts/2/show");
  });
});

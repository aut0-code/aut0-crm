import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import { buildSale, StoryWrapper } from "@/test/StoryWrapper";

const renderUsers = async () => {
  await page.viewport(1280, 800);
  return render(
    <StoryWrapper
      initialEntries={["/sales"]}
      data={{
        sales: [
          buildSale(),
          buildSale({
            id: 1,
            administrator: false,
            first_name: "Olive",
            last_name: "Ordinary",
            email: "olive@example.invalid",
          }),
          buildSale({
            id: 2,
            administrator: false,
            disabled: true,
            first_name: "Remy",
            last_name: "Revoked",
            email: "remy@example.invalid",
          }),
        ],
      }}
    >
      {null}
    </StoryWrapper>,
  );
};

describe("SalesList", () => {
  it("lists each user with their email and only the chips that apply", async () => {
    const screen = await renderUsers();
    const rowNamed = (name: string) =>
      screen.getByRole("row", { name, exact: true });

    await expect
      .element(rowNamed("Jane Doe janedoe@atomic.dev Admin"))
      .toBeVisible();
    await expect
      .element(rowNamed("Olive Ordinary olive@example.invalid"))
      .toBeVisible();
    await expect
      .element(rowNamed("Remy Revoked remy@example.invalid Disabled"))
      .toBeVisible();
  });

  it("opens the edit form of the user whose name is clicked", async () => {
    const screen = await renderUsers();

    await screen.getByRole("link", { name: "Olive Ordinary" }).click();

    await expect
      .element(screen.getByRole("heading", { name: "Edit Olive Ordinary" }))
      .toBeVisible();
    await expect
      .element(screen.getByLabelText(/Email/))
      .toHaveValue("olive@example.invalid");
  });

  it("says so when the search matches nobody", async () => {
    const screen = await renderUsers();
    await expect.element(screen.getByRole("table")).toBeVisible();

    await screen.getByPlaceholder("Search").fill("nobody");

    await expect.element(screen.getByText("No result found")).toBeVisible();
    await expect.element(screen.getByRole("table")).not.toBeInTheDocument();
  });
});

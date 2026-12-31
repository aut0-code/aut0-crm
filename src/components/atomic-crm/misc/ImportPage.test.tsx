import { render } from "vitest-browser-react";
import { page } from "vitest/browser";
import { StoryWrapper, buildCompany, buildDeal } from "@/test/StoryWrapper";

import { Layout } from "../layout/Layout";
import { DEFAULT_USER } from "../providers/fakerest/authProvider";

const renderPopulatedBoard = async (layout?: typeof Layout) => {
  const screen = await render(
    <StoryWrapper
      data={{ companies: [buildCompany()], deals: [buildDeal()] }}
      initialEntries={["/deals"]}
      layout={layout}
    >
      {null}
    </StoryWrapper>,
  );
  await expect
    .element(screen.getByRole("button", { name: /^Acme deal/ }))
    .toBeVisible();
  return screen;
};

const uploadDeal = async (
  screen: Awaited<ReturnType<typeof renderPopulatedBoard>>,
) => {
  await screen
    .getByLabelText("CSV File")
    .upload(
      new File(
        ["name,company,stage\nImported deal,Acme,Initial"],
        "deals.csv",
        { type: "text/csv" },
      ),
    );
  await screen.getByRole("button", { name: "Start import" }).click();
};

describe("importing a CSV of deals into a board that already has deals", () => {
  it("is offered on the Import data page of the user menu on desktop", async () => {
    await page.viewport(1440, 920);
    const screen = await renderPopulatedBoard(Layout);

    await screen
      .getByRole("button", { name: new RegExp(DEFAULT_USER.last_name) })
      .click();
    await screen.getByRole("menuitem", { name: "Import data" }).click();
    await screen.getByRole("button", { name: "Import CSV" }).click();
    await screen.getByLabelText("Resource").click();
    await screen.getByRole("listbox").getByText("Deals").click();
    await uploadDeal(screen);
    await screen
      .getByRole("navigation", { name: "Main" })
      .getByRole("link", { name: "Deals" })
      .click();

    await expect
      .element(screen.getByRole("button", { name: /^Imported deal/ }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: /^Acme deal/ }))
      .toBeVisible();
  });

  it("is offered on the deals page on a phone, which has no user menu", async () => {
    await page.viewport(320, 844);
    const screen = await renderPopulatedBoard();

    await screen.getByRole("button", { name: "Import CSV" }).click();
    await expect
      .element(screen.getByRole("heading", { name: "Import deals" }))
      .toBeVisible();
    await uploadDeal(screen);

    await expect
      .element(screen.getByRole("button", { name: /^Imported deal/ }))
      .toBeVisible();
    const { scrollWidth, clientWidth } = document.documentElement;
    expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
  });
});

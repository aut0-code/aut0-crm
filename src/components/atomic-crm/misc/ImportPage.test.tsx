import { render } from "vitest-browser-react";
import { page } from "vitest/browser";
import { StoryWrapper, buildCompany, buildDeal } from "@/test/StoryWrapper";

import { Layout } from "../layout/Layout";
import { DEFAULT_USER } from "../providers/fakerest/authProvider";

const renderDealsPage = (layout?: typeof Layout) =>
  render(
    <StoryWrapper
      data={{ companies: [buildCompany()], deals: [buildDeal()] }}
      initialEntries={["/deals"]}
      layout={layout}
    >
      {null}
    </StoryWrapper>,
  );

const uploadDeal = async (
  screen: Awaited<ReturnType<typeof renderDealsPage>>,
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
    const screen = await renderDealsPage(Layout);
    await expect
      .element(screen.getByRole("button", { name: /^Acme deal/ }))
      .toBeVisible();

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

  it("is offered in the filter sheet of the deals page on a phone, which has no user menu", async () => {
    await page.viewport(320, 844);
    const screen = await renderDealsPage();
    await expect
      .element(screen.getByRole("heading", { name: "No deals in this stage" }))
      .toBeVisible();

    await screen.getByRole("button", { name: "Filter deals" }).click();
    const filterSheet = screen.getByRole("dialog", { name: "Filter deals" });
    const importButton = filterSheet.getByRole("button", {
      name: "Import CSV",
    });
    await expect.element(importButton).toBeVisible();
    expect(
      importButton.element().getBoundingClientRect().height,
    ).toBeGreaterThanOrEqual(44);
    await importButton.click();
    await expect
      .element(screen.getByRole("heading", { name: "Import deals" }))
      .toBeVisible();
    await expect.element(filterSheet).not.toBeInTheDocument();
    await uploadDeal(screen);
    await screen.getByRole("button", { name: "Initial 2" }).click();

    await expect
      .element(screen.getByRole("link", { name: /^Imported deal/ }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: /^Acme deal/ }))
      .toBeVisible();
    const { scrollWidth, clientWidth } = document.documentElement;
    expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
  });
});

import { render } from "vitest-browser-react";
import { page } from "vitest/browser";
import {
  StoryWrapper,
  buildCompany,
  buildDeal,
  buildSale,
} from "@/test/StoryWrapper";

import { Layout } from "../layout/Layout";
import { DEFAULT_USER } from "../providers/fakerest/authProvider";

const OTHER_OWNER_ID = 1;

const renderBoardAt = async (
  filter: Record<string, unknown>,
  { isPhone = false } = {},
) => {
  await page.viewport(isPhone ? 390 : 1440, 920);
  return render(
    <StoryWrapper
      data={{
        companies: [
          buildCompany(),
          buildCompany({ id: 2, name: "Summit Ortho" }),
        ],
        sales: [
          buildSale(),
          buildSale({ id: OTHER_OWNER_ID, user_id: `${OTHER_OWNER_ID}` }),
        ],
        deals: [
          buildDeal({ id: 1, name: "My first deal" }),
          buildDeal({ id: 2, name: "My second deal", stage: "won" }),
          buildDeal({
            id: 3,
            name: "Summit pilot",
            company_id: 2,
            categories: ["print-project"],
            sales_id: OTHER_OWNER_ID,
          }),
        ],
      }}
      initialEntries={[
        `/deals?filter=${encodeURIComponent(JSON.stringify(filter))}`,
      ]}
      layout={isPhone ? undefined : Layout}
    >
      {null}
    </StoryWrapper>,
  );
};

// The board has no control for these filters, but links saved before it lost
// its search and account manager filters still carry them
const SAVED_FILTERS = [
  { name: "a search", filter: { q: "Summit pilot" } },
  { name: "another owner", filter: { sales_id: OTHER_OWNER_ID } },
];

describe("a board opened from a link with a saved filter", () => {
  it.each(SAVED_FILTERS)(
    "shows every deal again after pressing All deals when the link filters by $name",
    async ({ filter }) => {
      const screen = await renderBoardAt(filter);
      const all = screen.getByRole("button", { name: "All deals" });
      await expect
        .element(screen.getByText("1 deal, 1 still open"))
        .toBeVisible();

      await all.click();

      await expect
        .element(screen.getByText("3 deals, 2 still open"))
        .toBeVisible();
      await expect.element(all).toHaveAttribute("aria-pressed", "true");
    },
  );

  it.each(SAVED_FILTERS)(
    "shows all of my deals, then every deal, when the link filters by $name",
    async ({ filter }) => {
      const screen = await renderBoardAt(filter);
      const mine = screen.getByRole("button", { name: "My deals" });
      await expect
        .element(screen.getByText("1 deal, 1 still open"))
        .toBeVisible();

      await mine.click();

      await expect
        .element(screen.getByText("2 deals, 1 still open"))
        .toBeVisible();
      await expect.element(mine).toHaveAttribute("aria-pressed", "true");

      await screen.getByRole("button", { name: "All deals" }).click();

      await expect
        .element(screen.getByText("3 deals, 2 still open"))
        .toBeVisible();
    },
  );

  it.each([
    ["company", "Summit Ortho", { company_id: 2 }],
    ["category", "Print project", { "categories@ov": '{"print-project"}' }],
  ])(
    "names the %s of the link in the side menu and clears it there",
    async (_, label, filter) => {
      const screen = await renderBoardAt(filter);
      await expect
        .element(screen.getByText("1 deal, 1 still open"))
        .toBeVisible();
      await expect
        .element(screen.getByRole("button", { name: "All deals" }))
        .toHaveAttribute("aria-pressed", "true");

      await screen
        .getByRole("button", { name: `Remove filter ${label}` })
        .click();

      await expect
        .element(screen.getByText("3 deals, 2 still open"))
        .toBeVisible();
    },
  );

  it("drops a company filter with All deals on a phone, which has no side menu", async () => {
    const screen = await renderBoardAt({ company_id: 2 }, { isPhone: true });
    const all = screen.getByRole("button", { name: "All deals" });
    await expect.element(screen.getByText("Summit pilot")).toBeVisible();
    await expect.element(all).toHaveAttribute("aria-pressed", "false");

    await all.click();

    await expect.element(screen.getByText("My first deal")).toBeVisible();
    await expect.element(all).toHaveAttribute("aria-pressed", "true");
  });

  it("does not present a searched part of my deals as My deals", async () => {
    const screen = await renderBoardAt({
      q: "first",
      sales_id: DEFAULT_USER.id,
    });
    await expect
      .element(screen.getByText("1 deal, 1 still open"))
      .toBeVisible();

    for (const name of ["All deals", "My deals"]) {
      await expect
        .element(screen.getByRole("button", { name }))
        .toHaveAttribute("aria-pressed", "false");
    }
  });

  it("shows My deals as pressed when the link filters by my deals only", async () => {
    const screen = await renderBoardAt({ sales_id: DEFAULT_USER.id });

    await expect
      .element(screen.getByText("2 deals, 1 still open"))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "My deals" }))
      .toHaveAttribute("aria-pressed", "true");
  });
});

import { memoryStore } from "ra-core";
import { useLocation } from "react-router";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { buildCompany, StoryWrapper } from "@/test/StoryWrapper";
import type { Company } from "../types";

const PAGE_SIZE = 25;
// React Query retries a failed request three times before it reports the error.
const RETRIES_TIMEOUT_MS = 12_000;

const COMPANIES = [
  buildCompany({
    id: 1,
    name: "Summit Billing",
    company_type: "rcm",
    city: "Denver",
    state_abbr: "CO",
  }),
  buildCompany({
    id: 2,
    name: "Harbor Practice",
    city: "Boston",
    state_abbr: "MA",
  }),
];

const CurrentPath = () => (
  <output aria-label="Current path">{useLocation().pathname}</output>
);

const renderList = ({
  companies = COMPANIES,
  ...props
}: { companies?: Company[] } & Pick<
  React.ComponentProps<typeof StoryWrapper>,
  "dataProvider" | "store"
> = {}) =>
  render(
    <StoryWrapper
      data={{ companies }}
      initialEntries={["/companies"]}
      layout={({ children }) => (
        <>
          {children}
          <CurrentPath />
        </>
      )}
      {...props}
    >
      <p>Dashboard page</p>
    </StoryWrapper>,
  );

const rowTexts = () =>
  page
    .getByRole("main")
    .getByRole("link")
    .elements()
    .map((row) => (row as HTMLElement).innerText.split(/\n+/).slice(-2));

describe("CompanyListMobile", () => {
  beforeEach(async () => {
    await page.viewport(390, 844);
    return () => page.viewport(1280, 800);
  });

  it("lists companies by name with their type and place", async () => {
    const screen = await renderList();

    await expect
      .element(screen.getByRole("heading", { name: "Companies" }))
      .toBeVisible();
    await expect.poll(rowTexts).toEqual([
      ["Harbor Practice", "Provider · Boston, MA"],
      ["Summit Billing", "RCM company · Denver, CO"],
    ]);
  });

  it("opens a company, and Back returns to the list", async () => {
    const screen = await renderList();
    const path = screen.getByLabelText("Current path");

    await screen.getByRole("link", { name: /Harbor Practice/ }).click();
    await expect.element(path).toHaveTextContent("/companies/2/show");
    await expect
      .element(screen.getByRole("heading", { name: "Harbor Practice" }))
      .toBeVisible();
    await screen.getByRole("button", { name: "Back to list" }).click();

    await expect.element(path).toHaveTextContent("/companies");
    await expect
      .element(screen.getByRole("link", { name: /Summit Billing/ }))
      .toBeVisible();
  });

  it("loads the next companies when the end of the list is reached", async () => {
    const companies = Array.from({ length: PAGE_SIZE + 5 }, (_, index) =>
      buildCompany({
        id: index + 1,
        name: `Company ${String(index + 1).padStart(2, "0")}`,
      }),
    );
    const screen = await renderList({ companies });
    await expect.poll(() => rowTexts().length).toBe(PAGE_SIZE);

    screen
      .getByRole("link", { name: /Company 25/ })
      .element()
      .scrollIntoView();

    await expect.poll(() => rowTexts().length).toBe(companies.length);
  });

  it("ignores a filter saved on desktop, which phones cannot show or clear", async () => {
    const store = memoryStore({
      "companies.listParams": {
        filter: { q: "Harbor" },
        order: "ASC",
        page: 1,
        perPage: 10,
        sort: "name",
      },
    });

    await renderList({ store });

    await expect.poll(() => rowTexts().length).toBe(COMPANIES.length);
  });

  it("keeps a long name inside a 320 px screen", async () => {
    await page.viewport(320, 844);
    const name =
      "Wolfeschlegelsteinhausenbergerdorff-Featherstonehaugh Family Practice";
    const screen = await renderList({
      companies: [buildCompany({ name })],
    });

    await expect.element(screen.getByText(name)).toBeVisible();

    const { scrollWidth, clientWidth } = screen.getByRole("main").element();
    expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
  });

  it("says that no company was found when there is none", async () => {
    const screen = await renderList({ companies: [] });

    await expect
      .element(screen.getByRole("heading", { name: "No companies found" }))
      .toBeVisible();
  });

  it("shows an error with Retry, which loads the list again", async () => {
    let isFailing = true;
    const screen = await renderList({
      dataProvider: {
        getList: async () => {
          if (isFailing) throw new Error("Synthetic failure");
          return { data: COMPANIES as never[], total: COMPANIES.length };
        },
      },
    });
    const alert = screen.getByRole("alert");
    await expect
      .element(alert.getByText("Companies could not be loaded."), {
        timeout: RETRIES_TIMEOUT_MS,
      })
      .toBeVisible();

    isFailing = false;
    await alert.getByRole("button", { name: "Retry" }).click();

    await expect.poll(() => rowTexts().length).toBe(COMPANIES.length);
  });
});

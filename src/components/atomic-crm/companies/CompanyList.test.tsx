import type { ReactNode } from "react";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";

import { buildCompany, buildSale, StoryWrapper } from "@/test/StoryWrapper";
import { Layout } from "../layout/Layout";
import type { Company } from "../types";

const COMPANIES = [
  buildCompany({
    id: 1,
    name: "Aspen Dental",
    city: "Denver",
    state_abbr: "CO",
    nb_contacts: 12,
    nb_deals: 1,
    vendor_arrangement: null,
  }),
  buildCompany({
    id: 2,
    name: "Boulder Spine",
    vendor_arrangement: "not_known",
  }),
  buildCompany({ id: 3, name: "Cedar Clinic", vendor_arrangement: "in_house" }),
  buildCompany({
    id: 4,
    name: "Denver Hearing",
    vendor_arrangement: "outside_vendor",
    vendor_name: "Halo Billing",
  }),
  buildCompany({
    id: 5,
    name: "Estes Family Care",
    vendor_arrangement: "outside_vendor",
    vendor_company_id: 6,
  }),
  buildCompany({ id: 6, name: "Frontier RCM", company_type: "rcm" }),
  buildCompany({ id: 7, name: "Granite RCM", company_type: "rcm" }),
];
const PROVIDERS = [
  "Aspen Dental",
  "Boulder Spine",
  "Cedar Clinic",
  "Denver Hearing",
  "Estes Family Care",
];
const RCM_COMPANIES = ["Frontier RCM", "Granite RCM"];

const Page = ({ children }: { children: ReactNode }) => <main>{children}</main>;

const renderCompanies = ({
  companies = COMPANIES,
  search = "",
  ...props
}: {
  companies?: Company[];
  search?: string;
} & Partial<Parameters<typeof StoryWrapper>[0]> = {}) =>
  render(
    <StoryWrapper
      initialEntries={[`/companies${search}`]}
      data={{ companies, sales: [buildSale()] }}
      layout={Page}
      {...props}
    >
      {null}
    </StoryWrapper>,
  );

const table = () => page.getByRole("table", { name: "Companies" });

const expectRows = (names: string[]) =>
  expect
    .poll(() =>
      table()
        .getByRole("rowheader")
        .getByRole("link")
        .elements()
        .map((link) => link.querySelector(".font-medium")?.textContent),
    )
    .toEqual(names);

const cellOf = (company: string, column: string) => {
  const index = table()
    .getByRole("columnheader")
    .elements()
    .findIndex((header) => header.textContent === column);
  const row = table()
    .getByRole("link", { name: new RegExp(company) })
    .element()
    .closest("tr")!;
  return row.children[index];
};

const expectCell = (company: string, column: string, text: string) =>
  expect.poll(() => cellOf(company, column).textContent).toBe(text);

const button = (name: string) =>
  page.getByRole("button", { name, exact: true });

describe("CompanyList", () => {
  beforeEach(async () => {
    await page.viewport(1440, 960);
  });

  it("shows every company under All, only providers under Providers and only RCM companies under RCM companies", async () => {
    await renderCompanies();
    await expectRows([...PROVIDERS, ...RCM_COMPANIES]);
    await expect.element(button("All")).toHaveAttribute("aria-pressed", "true");

    await button("Providers").click();
    await expectRows(PROVIDERS);
    await expect
      .element(button("Providers"))
      .toHaveAttribute("aria-pressed", "true");

    await button("RCM companies").click();
    await expectRows(RCM_COMPANIES);

    await button("All").click();
    await expectRows([...PROVIDERS, ...RCM_COMPANIES]);
  });

  it("keeps the search when the type changes", async () => {
    await renderCompanies();

    await page
      .getByRole("searchbox", { name: "Search companies" })
      .fill("Frontier");
    await expectRows(["Frontier RCM"]);
    await button("Providers").click();

    await expect
      .element(page.getByText("No companies match these filters"))
      .toBeVisible();
    await button("Clear filters").click();
    await expectRows([...PROVIDERS, ...RCM_COMPANIES]);
    await expect
      .element(page.getByRole("searchbox", { name: "Search companies" }))
      .toHaveValue("");
  });

  it.each([
    ["Aspen Dental", "Provider", "Not known"],
    ["Boulder Spine", "Provider", "Not known"],
    ["Cedar Clinic", "Provider", "In house"],
    ["Frontier RCM", "RCM company", "Does not apply"],
  ])("describes %s as %s with vendor %s", async (name, type, vendor) => {
    await renderCompanies();
    await expectRows([...PROVIDERS, ...RCM_COMPANIES]);

    await expectCell(name, "Type", type);
    await expectCell(name, "Current vendor", vendor);
  });

  it.each([
    ["Denver Hearing", "Halo Billing"],
    ["Estes Family Care", "Frontier RCM"],
  ])(
    "shows the current vendor of %s as plain text, not a link",
    async (name, vendor) => {
      await renderCompanies();
      await expectRows([...PROVIDERS, ...RCM_COMPANIES]);

      await expectCell(name, "Current vendor", vendor);
      expect(cellOf(name, "Current vendor").querySelector("a")).toBeNull();
    },
  );

  it("shows where a company is, its counts and its account manager", async () => {
    await renderCompanies();
    await expectRows([...PROVIDERS, ...RCM_COMPANIES]);

    await expectCell("Aspen Dental", "Location", "Denver, CO");
    await expectCell("Aspen Dental", "Contacts", "12");
    await expectCell("Aspen Dental", "Deals", "1");
    await expectCell("Aspen Dental", "Account manager", "Jane Doe");
  });

  it("counts all companies in the title and moves between pages", async () => {
    await renderCompanies({ search: "?perPage=5" });

    await expect
      .element(page.getByText("5 providers and 2 RCM companies"))
      .toBeVisible();
    await expect.element(page.getByText("1 to 5 of 7 companies")).toBeVisible();
    await expect
      .element(button("Previous"))
      .toHaveAttribute("aria-disabled", "true");

    await button("Next").click();

    await expectRows(RCM_COMPANIES);
    await expect.element(page.getByText("6 to 7 of 7 companies")).toBeVisible();
    await expect
      .element(button("Next"))
      .toHaveAttribute("aria-disabled", "true");
    await button("Previous").click();
    await expectRows(PROVIDERS);
  });

  it("sorts by the chosen field", async () => {
    await renderCompanies();
    await expectRows([...PROVIDERS, ...RCM_COMPANIES]);

    await page.getByRole("button", { name: "Sort by: Name" }).click();
    await page.getByRole("menuitem", { name: "Name descending" }).click();

    await expectRows([...PROVIDERS, ...RCM_COMPANIES].reverse());
  });

  it("offers to import or add the first company when there is none", async () => {
    await renderCompanies({ companies: [] });

    await expect
      .element(page.getByRole("heading", { name: "No companies yet" }))
      .toBeVisible();
    await expect.element(button("Import companies")).toBeVisible();
  });

  it("offers a retry when the companies cannot be loaded", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await renderCompanies({
      dataProvider: { getList: () => Promise.reject(new Error("offline")) },
    });

    await expect
      .element(page.getByText("Companies could not be loaded."))
      .toBeVisible();
    await expect.element(button("Retry")).toBeVisible();
  });

  it.each([768, 1024, 1280, 1920])(
    "fits a window %i px wide without scrolling sideways or cutting off what a company is",
    async (width) => {
      await page.viewport(width, 900);
      await renderCompanies({ layout: Layout });
      await expectRows([...PROVIDERS, ...RCM_COMPANIES]);

      const { scrollWidth, clientWidth } = document.documentElement;
      expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
      const pill = cellOf("Frontier RCM", "Type");
      expect(
        pill.firstElementChild!.getBoundingClientRect().right,
      ).toBeLessThan(pill.getBoundingClientRect().right);
      const name = page.getByText("Frontier RCM").first().element();
      expect(name.scrollWidth).toBeLessThanOrEqual(name.clientWidth);
    },
  );
});

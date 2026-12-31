import type { ReactNode } from "react";
import { useLocation } from "react-router";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";

import {
  buildCompany,
  buildSale,
  createTestAuthProvider,
  StoryWrapper,
} from "@/test/StoryWrapper";
import { Sidebar } from "../layout/Sidebar";
import { i18nProvider } from "../providers/commons/i18nProvider";
import type { Company, Sale } from "../types";

const ME = 0;
const SAM = 1;
const GROK = 2;
const TAYLOR = 3;

const COMPANIES = [
  buildCompany({
    id: 1,
    name: "Aspen Dental",
    size: 1,
    sector: "energy",
    sales_id: ME,
    vendor_arrangement: null,
  }),
  buildCompany({
    id: 2,
    name: "Boulder Spine",
    size: 10,
    sector: "health-care",
    sales_id: SAM,
    vendor_arrangement: "not_known",
  }),
  buildCompany({
    id: 3,
    name: "Cedar Clinic",
    size: 50,
    sector: "health-care",
    sales_id: ME,
    vendor_arrangement: "in_house",
  }),
  buildCompany({
    id: 4,
    name: "Denver Hearing",
    size: 250,
    sector: "energy",
    sales_id: SAM,
    vendor_arrangement: "outside_vendor",
    vendor_name: "Halo Billing",
  }),
  buildCompany({
    id: 5,
    name: "Estes Family Care",
    size: 500,
    sector: "energy",
    sales_id: ME,
    vendor_arrangement: "outside_vendor",
    vendor_name: "Clearpath RCM",
  }),
  buildCompany({
    id: 6,
    name: "Frontier RCM",
    company_type: "rcm",
    size: 500,
    sector: "energy",
    sales_id: undefined,
  }),
  buildCompany({
    id: 7,
    name: "Golden Eye Care",
    size: 250,
    sector: "health-care",
    sales_id: ME,
    vendor_arrangement: "outside_vendor",
    vendor_name: "Halo Billing",
  }),
];
const ALL_NAMES = COMPANIES.map(({ name }) => name);

const SALES = [
  buildSale({ id: ME, first_name: "Riley", last_name: "Chen" }),
  buildSale({ id: SAM, first_name: "Sam", last_name: "Patel" }),
  buildSale({ id: GROK, first_name: "Grok", last_name: "Bot" }),
];

const AddressFilter = () => (
  <output aria-label="Address filter">
    {new URLSearchParams(useLocation().search).get("filter")}
  </output>
);

const PageLayout = ({ children }: { children: ReactNode }) => (
  <div className="flex">
    <Sidebar />
    <main className="flex-[999_1_560px]">
      {children}
      <AddressFilter />
    </main>
  </div>
);

const renderCompanies = ({
  filter = {},
  canListSales = true,
  companies = COMPANIES,
  sales = SALES,
}: {
  filter?: Record<string, unknown>;
  canListSales?: boolean;
  companies?: Company[];
  sales?: Sale[];
} = {}) =>
  render(
    <StoryWrapper
      initialEntries={[
        `/companies?${new URLSearchParams({ filter: JSON.stringify(filter) })}`,
      ]}
      data={{ companies, sales }}
      authProvider={{
        ...createTestAuthProvider(),
        canAccess: async ({ resource }) => resource !== "sales" || canListSales,
      }}
      layout={PageLayout}
    >
      {null}
    </StoryWrapper>,
  );

const tools = () => page.getByRole("region", { name: "Companies tools" });

const buttonOf = (name: string) =>
  tools().getByRole("button", { name, exact: true });

const labelsOf = (group: string) =>
  tools()
    .getByRole("region", { name: group })
    .getByRole("button")
    .elements()
    .map((button) => button.textContent);

const chooseFrom = async (group: string, option: string) => {
  await tools()
    .getByRole("button", { name: new RegExp(`^${group}`) })
    .click();
  await page.getByRole("option", { name: option, exact: true }).click();
};

const expectCompanies = (names: string[], allNames = ALL_NAMES) =>
  expect
    .poll(() => {
      const rows = page
        .getByRole("rowheader")
        .elements()
        .map((row) => row.textContent!);
      return allNames.filter((name) => rows.some((row) => row.includes(name)));
    })
    .toEqual(names);

const expectVendorChoices = async (vendors: string[]) => {
  await buttonOf("Current vendor").click();
  await expect
    .poll(() =>
      page
        .getByRole("option")
        .elements()
        .map((option) => option.textContent),
    )
    .toEqual(vendors);
};

const expectAddressFilter = (filter: Record<string, unknown>) =>
  expect
    .poll(() =>
      JSON.parse(page.getByLabelText("Address filter").element().textContent!),
    )
    .toEqual(filter);

describe("CompanyListFilter", () => {
  beforeEach(async () => {
    await page.viewport(1440, 960);
  });

  it("holds every filter in the side menu, in the order of the design, and none beside the list", async () => {
    await renderCompanies();

    await expect
      .element(tools().getByRole("heading", { name: "Filter companies" }))
      .toBeVisible();
    await expect.element(buttonOf("Sam Patel")).toBeVisible();
    expect(
      tools()
        .getByRole("heading", { level: 3 })
        .elements()
        .map((heading) => heading.textContent),
    ).toEqual(["Current vendor", "Sector", "Size", "Account manager"]);
    expect(labelsOf("Current vendor")).toEqual([
      "Any vendor",
      "Not known",
      "In house",
    ]);
    expect(labelsOf("Sector")).toEqual(["Any sector"]);
    expect(labelsOf("Size")).toEqual([
      "1 employee",
      "2 to 9",
      "10 to 49",
      "50 to 249",
      "250 or more",
    ]);
    expect(labelsOf("Account manager")).toEqual(["Me", "Sam Patel"]);

    await expectCompanies(ALL_NAMES);
    const main = page.getByRole("main");
    await expect
      .element(main.getByRole("searchbox", { name: "Search companies" }))
      .toBeVisible();
    await expect
      .element(main.getByRole("button", { name: /employee|^Me$/ }))
      .not.toBeInTheDocument();
  });

  it.each([
    ["Not known", ["Aspen Dental", "Boulder Spine"]],
    ["In house", ["Cedar Clinic"]],
    ["1 employee", ["Aspen Dental"]],
    ["2 to 9", ["Boulder Spine"]],
    ["10 to 49", ["Cedar Clinic"]],
    ["50 to 249", ["Denver Hearing", "Golden Eye Care"]],
    ["250 or more", ["Estes Family Care", "Frontier RCM"]],
    [
      "Me",
      ["Aspen Dental", "Cedar Clinic", "Estes Family Care", "Golden Eye Care"],
    ],
    ["Sam Patel", ["Boulder Spine", "Denver Hearing"]],
  ])("filters by %s and removes the filter again", async (label, names) => {
    await renderCompanies();

    await buttonOf(label).click();
    await expectCompanies(names);
    await expect
      .element(buttonOf(label))
      .toHaveAttribute("aria-pressed", "true");

    await buttonOf(label).click();
    await expectCompanies(ALL_NAMES);
  });

  it("lists each vendor once and filters by the chosen one", async () => {
    await renderCompanies();

    await expectVendorChoices(["Clearpath RCM", "Halo Billing"]);
    await page.getByRole("option", { name: "Halo Billing" }).click();

    await expectCompanies(["Denver Hearing", "Golden Eye Care"]);
  });

  it("offers a vendor recorded only as a link to its company, and finds every practice that uses it", async () => {
    const linked = {
      vendor_arrangement: "outside_vendor",
      vendor_company_id: 1,
    } as const;
    const companies = [
      buildCompany({ id: 1, name: "Synthetic RCM", company_type: "rcm" }),
      buildCompany({ id: 2, name: "Aspen Dental", ...linked }),
      buildCompany({
        id: 3,
        name: "Boulder Spine",
        ...linked,
        vendor_name: "Synthetic RCM",
      }),
      buildCompany({
        id: 4,
        name: "Cedar Clinic",
        ...linked,
        vendor_name: "Synthetic Denver",
      }),
      buildCompany({
        id: 5,
        name: "Denver Hearing",
        vendor_arrangement: "outside_vendor",
        vendor_name: "Halo Billing",
      }),
      buildCompany({ id: 6, name: "Unused RCM", company_type: "rcm" }),
      buildCompany({ id: 7, name: "Link Only RCM", company_type: "rcm" }),
      buildCompany({
        id: 8,
        name: "Estes Family Care",
        ...linked,
        vendor_company_id: 7,
      }),
    ];
    await renderCompanies({ companies });

    await expectVendorChoices([
      "Halo Billing",
      "Link Only RCM",
      "Synthetic Denver",
      "Synthetic RCM",
    ]);
    await page
      .getByRole("option", { name: "Synthetic RCM", exact: true })
      .click();

    await expectCompanies(
      ["Aspen Dental", "Boulder Spine", "Cedar Clinic"],
      [
        "Aspen Dental",
        "Boulder Spine",
        "Cedar Clinic",
        "Denver Hearing",
        "Estes Family Care",
      ],
    );
  });

  it.each([1000, 1001])(
    "offers every vendor and account manager of %i companies",
    async (count) => {
      const companies = [
        ...Array.from({ length: count - 1 }, (_, index) =>
          buildCompany({
            id: index + 1,
            name: `Practice ${index + 1}`,
            sales_id: SAM,
            vendor_arrangement: "outside_vendor",
            vendor_name: "Alpha Billing",
          }),
        ),
        buildCompany({
          id: count,
          name: "Zulu Practice",
          sales_id: TAYLOR,
          vendor_arrangement: "outside_vendor",
          vendor_name: "Zulu Billing",
        }),
      ];
      const taylor = buildSale({
        id: TAYLOR,
        first_name: "Taylor",
        last_name: "Reed",
      });
      await renderCompanies({ companies, sales: [...SALES, taylor] });

      await expect.element(buttonOf("Taylor Reed")).toBeVisible();
      await expect.element(buttonOf("Sam Patel")).toBeVisible();
      await expectVendorChoices(["Alpha Billing", "Zulu Billing"]);
    },
  );

  it("filters by sector", async () => {
    await renderCompanies();

    await chooseFrom("Sector", "Health Care");

    await expectCompanies(["Boulder Spine", "Cedar Clinic", "Golden Eye Care"]);
  });

  it("replaces one answer about the vendor with another", async () => {
    await renderCompanies();

    await chooseFrom("Current vendor", "Halo Billing");
    await expectAddressFilter({ vendor_name: "Halo Billing" });

    await buttonOf("Not known").click();
    await expectAddressFilter({ vendor_arrangement: "not_known" });

    await buttonOf("In house").click();
    await expectAddressFilter({ vendor_arrangement: "in_house" });

    await chooseFrom("Current vendor", "Clearpath RCM");
    await expectAddressFilter({ vendor_name: "Clearpath RCM" });
    await expectCompanies(["Estes Family Care"]);
  });

  it("clears every side menu filter and keeps the search and the company type", async () => {
    const pageFilters = { q: "estes", company_type: "provider" };
    await renderCompanies({
      filter: {
        ...pageFilters,
        vendor_name: "Clearpath RCM",
        sector: "energy",
        size: 500,
        sales_id: ME,
      },
    });
    await expectCompanies(["Estes Family Care"]);

    await buttonOf("Clear 4 filters").click();

    await expectAddressFilter(pageFilters);
    await expectCompanies(["Estes Family Care"]);
    await expect
      .element(tools().getByRole("button", { name: /^Clear/ }))
      .not.toBeInTheDocument();
  });

  it("offers only Me to someone who may not list the team", async () => {
    await renderCompanies({ canListSales: false });

    await expectCompanies(ALL_NAMES);
    expect(labelsOf("Account manager")).toEqual(["Me"]);
  });

  it("keeps the filters in place when nothing matches", async () => {
    await renderCompanies({ filter: { size: 1, sector: "health-care" } });

    await expect
      .element(page.getByText("No companies match these filters"))
      .toBeVisible();
    await buttonOf("Clear 2 filters").click();

    await expectCompanies(ALL_NAMES);
  });
});

describe("company filter messages", () => {
  afterEach(async () => {
    await i18nProvider.changeLocale("en");
  });

  it.each([
    ["title", "Filter companies", "Filtrer les entreprises"],
    ["any_vendor", "Any vendor", "Tous les prestataires"],
    ["any_sector", "Any sector", "Tous les secteurs"],
    ["sizes.10", "2 to 9", "2 à 9"],
  ])("translates %s in both catalogs", async (key, english, french) => {
    const translate = () =>
      i18nProvider.translate(`crm.companies.filters.${key}`, {});

    expect(translate()).toBe(english);

    await i18nProvider.changeLocale("fr");
    expect(translate()).toBe(french);
  });
});

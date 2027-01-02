import type { DataProvider } from "ra-core";
import type { ReactNode } from "react";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";

import {
  buildCompany,
  buildSale,
  createCrmDb,
  StoryWrapper,
} from "@/test/StoryWrapper";
import { Layout } from "../layout/Layout";
import { createDataProvider } from "../providers/fakerest";
import type { Company } from "../types";

const COMPANIES = [
  buildCompany({
    id: 1,
    name: "Aspen Dental",
    city: "Denver",
    state_abbr: "CO",
    created_at: "2025-03-01T09:00:00.000Z",
    nb_contacts: 12,
    nb_deals: 1,
    vendor_arrangement: null,
  }),
  buildCompany({
    id: 2,
    name: "Boulder Spine",
    created_at: "2025-06-01T09:00:00.000Z",
    nb_contacts: 0,
    vendor_arrangement: "not_known",
  }),
  buildCompany({
    id: 3,
    name: "Cedar Clinic",
    created_at: "2025-01-01T09:00:00.000Z",
    nb_contacts: 9,
    vendor_arrangement: "in_house",
  }),
  buildCompany({
    id: 4,
    name: "Denver Hearing",
    created_at: "2025-07-01T09:00:00.000Z",
    nb_contacts: 3,
    vendor_arrangement: "outside_vendor",
    vendor_name: "Halo Billing",
  }),
  buildCompany({
    id: 5,
    name: "Estes Family Care",
    created_at: "2025-02-01T09:00:00.000Z",
    nb_contacts: 20,
    vendor_arrangement: "outside_vendor",
    vendor_company_id: 6,
  }),
  buildCompany({
    id: 6,
    name: "Frontier RCM",
    created_at: "2025-05-01T09:00:00.000Z",
    nb_contacts: 1,
    company_type: "rcm",
  }),
  buildCompany({
    id: 7,
    name: "Granite RCM",
    created_at: "2025-04-01T09:00:00.000Z",
    nb_contacts: 5,
    company_type: "rcm",
  }),
];
const PROVIDERS = [
  "Aspen Dental",
  "Boulder Spine",
  "Cedar Clinic",
  "Denver Hearing",
  "Estes Family Care",
];
const RCM_COMPANIES = ["Frontier RCM", "Granite RCM"];
const BY_NAME = [...PROVIDERS, ...RCM_COMPANIES];
const OLDEST_FIRST = [
  "Cedar Clinic",
  "Estes Family Care",
  "Aspen Dental",
  "Granite RCM",
  "Frontier RCM",
  "Boulder Spine",
  "Denver Hearing",
];
const FEWEST_CONTACTS_FIRST = [
  "Boulder Spine",
  "Frontier RCM",
  "Denver Hearing",
  "Granite RCM",
  "Cedar Clinic",
  "Aspen Dental",
  "Estes Family Care",
];

const LIST_PAGE_SIZE = 25;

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

/** Holds back the list without filters until the test releases it. */
const holdUnfilteredList = (companies: Company[]) => {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { getList } = createDataProvider({
    db: createCrmDb({ companies }),
    latency: 0,
    silent: true,
  });
  const onHold = vi.fn();
  const heldGetList = (async (resource, params) => {
    const isUnfilteredList =
      resource === "companies" &&
      params.pagination?.perPage === LIST_PAGE_SIZE &&
      Object.keys(params.filter).length === 0;
    if (isUnfilteredList) {
      onHold();
      await released;
    }
    return getList(resource, params);
  }) as DataProvider["getList"];
  return { getList: heldGetList, onHold, release };
};

const RCM_FILTER = `?${new URLSearchParams({ filter: '{"company_type":"rcm"}' })}`;

// The search applies 500 ms after the last keystroke.
const waitForSearchDebounce = () =>
  new Promise((resolve) => setTimeout(resolve, 800));

const searchField = () =>
  page.getByRole("searchbox", { name: "Search companies" });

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

const catchDownload = () => {
  const createObjectURL = vi
    .spyOn(URL, "createObjectURL")
    .mockReturnValue("#download");
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  return async () => {
    await expect.poll(() => createObjectURL.mock.calls.length).toBe(1);
    return (createObjectURL.mock.calls[0][0] as Blob).text();
  };
};

const parseCsv = (csv: string) => {
  const [header, ...lines] = csv
    .trim()
    .split(/\r?\n/)
    .map((line) =>
      [...line.matchAll(/("(?:[^"]|"")*"|[^,]*)(?:,|$)/g)].map(([, cell]) =>
        cell.replace(/^"|"$/g, "").replaceAll('""', '"'),
      ),
    );
  return lines.map((cells) =>
    Object.fromEntries(header.map((name, index) => [name, cells[index]])),
  );
};

describe("CompanyList", () => {
  beforeEach(async () => {
    await page.viewport(1440, 960);
  });
  afterEach(() => {
    vi.restoreAllMocks();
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

    await searchField().fill("Frontier");
    await expectRows(["Frontier RCM"]);
    await button("Providers").click();

    await expect
      .element(page.getByText("No companies match these filters"))
      .toBeVisible();
    await button("Clear filters").click();
    await expectRows([...PROVIDERS, ...RCM_COMPANIES]);
    await expect.element(searchField()).toHaveValue("");
  });

  it("clears a search typed just before pressing Clear filters", async () => {
    await renderCompanies();
    await searchField().fill("Frontier");
    await expectRows(["Frontier RCM"]);
    await button("Providers").click();
    await expect.element(button("Clear filters")).toBeVisible();

    // No provider matches, so the button stays even if the search runs before the click.
    await searchField().fill("Granite");
    await button("Clear filters").click();
    await waitForSearchDebounce();

    await expectRows([...PROVIDERS, ...RCM_COMPANIES]);
    await expect.element(searchField()).toHaveValue("");
  });

  it("applies a search typed just before changing the type", async () => {
    await renderCompanies();
    await expectRows([...PROVIDERS, ...RCM_COMPANIES]);

    await searchField().fill("Granite");
    await button("RCM companies").click();
    await waitForSearchDebounce();

    await expectRows(["Granite RCM"]);
    await expect.element(searchField()).toHaveValue("Granite");
  });

  it("keeps the type switch and claims nothing while another type loads", async () => {
    const companies = [buildCompany({ id: 1, name: "Aspen Dental" })];
    const { getList, onHold, release } = holdUnfilteredList(companies);
    await renderCompanies({
      companies,
      search: RCM_FILTER,
      dataProvider: { getList },
    });
    await expect
      .element(page.getByText("No companies match these filters"))
      .toBeVisible();

    await button("All").click();
    await expect.poll(() => onHold.mock.calls.length).toBeGreaterThan(0);

    await expect.element(button("All")).toHaveAttribute("aria-pressed", "true");
    await expect.element(button("Providers")).toBeVisible();
    await expect
      .element(page.getByText("No companies yet"))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByText("No companies match these filters"))
      .not.toBeInTheDocument();
    release();
    await expectRows(["Aspen Dental"]);
  });

  it("says there are no companies once an unfiltered list has loaded empty", async () => {
    await renderCompanies({ companies: [], search: RCM_FILTER });
    await expect.element(button("Clear filters")).toBeVisible();

    await button("All").click();

    await expect
      .element(page.getByRole("heading", { name: "No companies yet" }))
      .toBeVisible();
  });

  it("imports companies from the person card menu when the list has companies", async () => {
    await renderCompanies({ layout: Layout });
    await expectRows([...PROVIDERS, ...RCM_COMPANIES]);

    await page.getByRole("button", { name: /^Jane Doe/ }).click();
    await page.getByRole("menuitem", { name: "Import companies" }).click();

    const dialog = page.getByRole("dialog", { name: "Import companies" });
    await expect.element(dialog).toBeVisible();
    await expect
      .element(dialog.getByRole("button", { name: "Start import" }))
      .toBeInTheDocument();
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

  it.each([
    ["Name", "ascending", "name", BY_NAME],
    ["Name", "descending", "name", [...BY_NAME].reverse()],
    ["Date added", "ascending", "created_at", OLDEST_FIRST],
    ["Date added", "descending", "created_at", [...OLDEST_FIRST].reverse()],
    ["Contacts", "ascending", "nb_contacts", FEWEST_CONTACTS_FIRST],
    [
      "Contacts",
      "descending",
      "nb_contacts",
      [...FEWEST_CONTACTS_FIRST].reverse(),
    ],
  ])("sorts by %s %s", async (label, direction, field, names) => {
    const oppositeOrder = direction === "ascending" ? "DESC" : "ASC";
    await renderCompanies({ search: `?sort=${field}&order=${oppositeOrder}` });
    await expectRows([...names].reverse());

    await button(`Sort by: ${label}`).click();
    await page
      .getByRole("menuitem", { name: `${label} ${direction}`, exact: true })
      .click();

    await expectRows(names);
  });

  it("exports the table columns as the table words them, and keeps the raw ones for an import", async () => {
    const csv = catchDownload();
    await renderCompanies();
    await expectRows(BY_NAME);

    await button("Export").click();

    const rows = parseCsv(await csv());
    expect(rows.map(({ name }) => name)).toEqual(BY_NAME);
    expect(
      rows.map(({ type, current_vendor }) => [type, current_vendor]),
    ).toEqual([
      ["Provider", "Not known"],
      ["Provider", "Not known"],
      ["Provider", "In house"],
      ["Provider", "Halo Billing"],
      ["Provider", "Frontier RCM"],
      ["RCM company", "Does not apply"],
      ["RCM company", "Does not apply"],
    ]);
    expect(rows[0]).toMatchObject({
      location: "Denver, CO",
      nb_contacts: "12",
      nb_deals: "1",
      account_manager: "Jane Doe",
    });
    expect(rows[2]).toMatchObject({
      company_type: "provider",
      vendor_arrangement: "in_house",
    });
    expect(rows[5]).toMatchObject({ company_type: "rcm" });
  });

  it("exports only the companies that match the filters, in the order of the list", async () => {
    const csv = catchDownload();
    await renderCompanies({
      search: `?${new URLSearchParams({
        filter: '{"company_type":"rcm"}',
        sort: "name",
        order: "DESC",
      })}`,
    });
    await expectRows([...RCM_COMPANIES].reverse());

    await button("Export").click();

    const rows = parseCsv(await csv());
    expect(rows.map(({ name }) => name)).toEqual([...RCM_COMPANIES].reverse());
  });

  it("leaves the export cells empty for a company without a place or an account manager", async () => {
    const csv = catchDownload();
    await renderCompanies({
      companies: [
        buildCompany({
          id: 1,
          name: "Aspen Dental",
          city: "",
          state_abbr: "",
          sales_id: undefined,
          vendor_arrangement: "outside_vendor",
        }),
      ],
    });
    await expectRows(["Aspen Dental"]);

    await button("Export").click();

    expect(parseCsv(await csv())).toMatchObject([
      { location: "", current_vendor: "Outside vendor", account_manager: "" },
    ]);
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

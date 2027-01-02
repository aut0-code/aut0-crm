import { focusManager } from "@tanstack/react-query";
import { memoryStore } from "ra-core";
import { ScrollRestoration, useLocation } from "react-router";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { buildCompany, createCrmDb, StoryWrapper } from "@/test/StoryWrapper";
import { i18nProvider } from "../providers/commons/i18nProvider";
import { createDataProvider } from "../providers/fakerest";
import type { Company } from "../types";

const PAGE_SIZE = 25;
// React Query retries a failed request three times before it reports the error.
const RETRIES_TIMEOUT_MS = 12_000;

const COMPANIES = [
  buildCompany({
    id: 1,
    name: "Summit Billing",
    company_type: "rcm",
    sector: "Billing",
    city: "Denver",
    state_abbr: "CO",
  }),
  buildCompany({
    id: 2,
    name: "Harbor Practice",
    sector: "Radiology",
    vendor_arrangement: "outside_vendor",
    vendor_company_id: 1,
    city: "Boston",
    state_abbr: "MA",
  }),
];

const NUMBERED_COMPANIES = Array.from({ length: PAGE_SIZE + 5 }, (_, index) =>
  buildCompany({
    id: index + 1,
    name: `Company ${String(index + 1).padStart(2, "0")}`,
    company_type: index % 5 === 4 ? "rcm" : "provider",
  }),
);

const CurrentPath = () => (
  <output aria-label="Current path">{useLocation().pathname}</output>
);

const renderList = ({
  companies = COMPANIES,
  ...props
}: { companies?: Company[] } & Pick<
  React.ComponentProps<typeof StoryWrapper>,
  "dataProvider" | "i18nProvider" | "layout" | "routing" | "store"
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
    .map((row) => (row as HTMLElement).innerText.split(/\n+/).slice(1));

const rowNames = () => rowTexts().map(([name]) => name);

type Screen = Awaited<ReturnType<typeof renderList>>;

const typeButton = (screen: Screen, name: string, pressed: boolean) =>
  screen.getByRole("button", { name, pressed, exact: true });

const openSheet = (screen: Screen) =>
  screen.getByRole("button", { name: "Add filter" }).click();

const expectNoSidewaysScroll = (screen: Screen) => {
  const { scrollWidth, clientWidth } = screen.getByRole("main").element();
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
};

describe("CompanyListMobile", () => {
  beforeEach(async () => {
    await page.viewport(390, 844);
    return () => page.viewport(1280, 800);
  });

  it("lists companies by name with their sector, place, type and current vendor", async () => {
    const screen = await renderList();

    await expect
      .element(screen.getByRole("heading", { name: "Companies" }))
      .toBeVisible();
    await expect.poll(rowTexts).toEqual([
      [
        "Harbor Practice",
        "Radiology · Boston, MA",
        "Provider",
        "Current vendor",
        "Summit Billing",
      ],
      [
        "Summit Billing",
        "Billing · Denver, CO",
        "RCM company",
        "Current vendor",
        "Does not apply",
      ],
    ]);
  });

  it("places the switch and rows as the phone contacts board does", async () => {
    const screen = await renderList();
    const row = screen.getByRole("link", { name: /^Summit Billing/ });
    await expect.element(row).toBeVisible();

    const switchBox = screen
      .getByRole("group", { name: "Company type" })
      .element()
      .getBoundingClientRect();
    const rowBoxes = screen
      .getByRole("listitem")
      .elements()
      .map((item) => item.getBoundingClientRect());
    expect([switchBox.x, switchBox.y, switchBox.height]).toEqual([16, 80, 52]);
    expect([rowBoxes[0].x, rowBoxes[0].y, rowBoxes[0].width]).toEqual([
      0, 149, 390,
    ]);
    expect(rowBoxes[0].height).toBeCloseTo(100.31, 0);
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
      .element(screen.getByRole("link", { name: /^Summit Billing/ }))
      .toBeVisible();
  });

  it("loads the next companies when the end of the list is reached", async () => {
    const screen = await renderList({ companies: NUMBERED_COMPANIES });
    await expect.poll(() => rowTexts().length).toBe(PAGE_SIZE);

    screen
      .getByRole("link", { name: /Company 25/ })
      .element()
      .scrollIntoView();

    await expect.poll(() => rowTexts().length).toBe(NUMBERED_COMPANIES.length);
  });

  it("keeps its own filters and sort apart from the desktop list", async () => {
    const store = memoryStore({
      "companies.listParams": {
        filter: { q: "Harbor" },
        order: "DESC",
        page: 1,
        perPage: 10,
        sort: "nb_contacts",
      },
    });

    await renderList({ store });

    await expect.poll(rowNames).toEqual(["Harbor Practice", "Summit Billing"]);
  });

  it("switches between all companies, providers and RCM companies", async () => {
    const screen = await renderList();
    await expect.poll(rowNames).toHaveLength(COMPANIES.length);

    await typeButton(screen, "RCM companies", false).click();
    await expect.poll(rowNames).toEqual(["Summit Billing"]);
    await typeButton(screen, "Providers", false).click();
    await expect.poll(rowNames).toEqual(["Harbor Practice"]);
    await typeButton(screen, "All", false).click();

    await expect.poll(rowNames).toHaveLength(COMPANIES.length);
  });

  it("searches and filters in the sheet, and Clear filters keeps the type", async () => {
    const screen = await renderList({
      companies: [
        ...COMPANIES,
        buildCompany({ id: 3, name: "Harbor Dental", size: 250 }),
      ],
    });
    await typeButton(screen, "Providers", false).click();
    await expect.poll(rowNames).toEqual(["Harbor Dental", "Harbor Practice"]);

    await openSheet(screen);
    const sheet = screen.getByRole("dialog");
    await sheet
      .getByRole("searchbox", { name: "Search companies" })
      .fill("Practice");
    await sheet.getByRole("button", { name: "Confirm" }).click();
    await expect.poll(rowNames).toEqual(["Harbor Practice"]);

    await openSheet(screen);
    await sheet.getByRole("button", { name: "50 to 249" }).click();
    await sheet.getByRole("button", { name: "Confirm" }).click();
    await expect
      .element(
        screen.getByRole("heading", {
          name: "No companies match these filters",
        }),
      )
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Add filter" }))
      .toHaveAccessibleDescription("2 applied");

    await openSheet(screen);
    await sheet.getByRole("button", { name: "Clear filters" }).click();
    await expect.poll(rowNames).toEqual(["Harbor Dental", "Harbor Practice"]);
    await expect.element(typeButton(screen, "Providers", true)).toBeVisible();
  });

  it("picks a current vendor in the sheet", async () => {
    const screen = await renderList();
    await expect.poll(rowNames).toHaveLength(COMPANIES.length);

    await openSheet(screen);
    await screen
      .getByRole("dialog")
      .getByRole("button", { name: "Current vendor" })
      .click();
    await screen.getByRole("option", { name: "Summit Billing" }).click();
    await screen
      .getByRole("dialog")
      .getByRole("button", { name: "Confirm" })
      .click();

    await expect.poll(rowNames).toEqual(["Harbor Practice"]);
  });

  it.each([
    ["Back to list", "as soon as it scrolls"],
    ["browser back", "as soon as it scrolls"],
    ["Back to list", "after a pause"],
    ["browser back", "after a pause"],
  ])(
    "returns to the same place and type with %s when the row is tapped %s",
    async (wayBack, tapTime) => {
      window.location.hash = "#/companies";
      const store = memoryStore();
      const savedByRaCore = () =>
        store.getItem("companies.list.scrollPosition");
      const screen = await renderList({
        companies: NUMBERED_COMPANIES.map((company) => ({
          ...company,
          company_type: Number(company.id) > 2 ? "rcm" : "provider",
        })),
        routing: "hash",
        store,
        layout: ({ children }) => (
          <>
            <ScrollRestoration />
            {children}
          </>
        ),
      });
      await typeButton(screen, "RCM companies", false).click();
      await expect.poll(() => rowNames()[0]).toBe("Company 03");
      screen
        .getByRole("link", { name: /Company 27/ })
        .element()
        .scrollIntoView();
      const row = screen
        .getByRole("listitem")
        .getByRole("link", { name: /Company 30/ });
      await expect.element(row).toBeInTheDocument();
      const scrolled = new Promise((resolve) =>
        window.addEventListener("scroll", resolve, { once: true }),
      );
      row.element().scrollIntoView({ block: "center" });
      await scrolled;
      const { scrollY } = window;
      expect(scrollY).toBeGreaterThan(1000);
      if (tapTime === "after a pause") {
        await expect.poll(savedByRaCore).toBe(scrollY);
      }

      (row.element() as HTMLElement).click();
      await expect
        .element(screen.getByRole("heading", { name: "Company 30" }))
        .toBeVisible();
      if (tapTime === "as soon as it scrolls") {
        // ra-core saves 250 ms after the last scroll, so it reads the company page.
        await expect.poll(savedByRaCore).toBe(0);
      }
      if (wayBack === "browser back") window.history.back();
      else await screen.getByRole("button", { name: wayBack }).click();

      await expect.element(row).toBeInViewport();
      expect(Math.abs(window.scrollY - scrollY)).toBeLessThanOrEqual(1);
      // ra-core saves again only once the page has been still for 250 ms.
      await expect.poll(savedByRaCore).toBe(scrollY);
      expect(Math.abs(window.scrollY - scrollY)).toBeLessThanOrEqual(1);
      await expect.element(row).toBeInViewport();
      await expect
        .element(typeButton(screen, "RCM companies", true))
        .toBeInTheDocument();
    },
  );

  it.each([
    ["en", "RCM companies"],
    ["fr", "Sociétés RCM"],
  ])("fits the type switch on a 320 px screen in %s", async (locale, label) => {
    await page.viewport(320, 844);
    const screen = await renderList({
      i18nProvider,
      store: memoryStore({ locale }),
    });
    await expect.element(typeButton(screen, label, false)).toBeVisible();

    expectNoSidewaysScroll(screen);
  });

  it("keeps a long name inside a 320 px screen", async () => {
    await page.viewport(320, 844);
    const name =
      "Wolfeschlegelsteinhausenbergerdorff-Featherstonehaugh Family Practice";
    const screen = await renderList({
      companies: [buildCompany({ name })],
    });

    await expect.element(screen.getByText(name)).toBeVisible();

    expectNoSidewaysScroll(screen);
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

  describe("when a later read fails", () => {
    const renderNumberedList = async () => {
      const base = createDataProvider({
        db: createCrmDb({ companies: NUMBERED_COMPANIES }),
        latency: 0,
        silent: true,
      });
      const server = { failingPage: 0, pagesRead: [] as number[] };
      const getList: typeof base.getList = async (resource, params) => {
        const isCompanyPage =
          resource === "companies" && params.pagination?.perPage === PAGE_SIZE;
        if (isCompanyPage) {
          const { page: number } = params.pagination!;
          server.pagesRead = [...server.pagesRead, number];
          if (number === server.failingPage) throw new Error("Failed to fetch");
        }
        return base.getList(resource, params);
      };
      const screen = await renderList({ dataProvider: { ...base, getList } });
      return { screen, server };
    };
    const expectLoadError = (screen: Screen) =>
      expect
        .element(screen.getByRole("alert"), { timeout: RETRIES_TIMEOUT_MS })
        .toMatchTextContent("Companies could not be loaded.");

    it("keeps the rows, and Retry loads the failed page", async () => {
      const { screen, server } = await renderNumberedList();
      server.failingPage = 2;
      await expect.poll(() => rowTexts().length).toBe(PAGE_SIZE);
      screen
        .getByRole("link", { name: /Company 25/ })
        .element()
        .scrollIntoView();
      await expectLoadError(screen);
      expect(rowTexts()).toHaveLength(PAGE_SIZE);

      server.failingPage = 0;
      server.pagesRead = [];
      await screen.getByRole("button", { name: "Retry" }).click();

      await expect
        .poll(() => rowTexts().length)
        .toBe(NUMBERED_COMPANIES.length);
      await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
      expect(server.pagesRead).toEqual([2]);
    });

    it("reads the shown rows again on Retry when refreshing them failed", async () => {
      const { screen, server } = await renderNumberedList();
      await expect.poll(() => rowTexts().length).toBe(PAGE_SIZE);
      server.failingPage = 1;
      focusManager.setFocused(false);
      focusManager.setFocused(true);
      onTestFinished(() => focusManager.setFocused(undefined));
      await expectLoadError(screen);

      server.failingPage = 0;
      server.pagesRead = [];
      await screen.getByRole("button", { name: "Retry" }).click();

      await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
      expect(server.pagesRead[0]).toBe(1);
    });
  });
});

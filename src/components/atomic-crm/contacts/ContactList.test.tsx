import { endOfYesterday, startOfMonth, startOfWeek, subMonths } from "date-fns";
import { parse } from "papaparse";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";

import { config } from "../root/config";
import type { Contact } from "../types";
import {
  AdminAccountManagerFilter,
  AdminAccountManagerFilterMobile,
  DesktopEmpty,
  DesktopSuccess,
  DesktopLoading,
  DesktopLoadingFiltered,
  DesktopError,
  Prospects,
  ProspectsMobile,
  ProspectsOverTwoPages,
  ProspectsWithTwinPractices,
  BulkTagButton,
  NonAdminAccountManagerFilter,
  LONG_NAME,
  LONG_STATUS,
  LongStatus,
  SelectableContacts,
  TABLE_ROWS_NOW,
  TableRows,
} from "./ContactList.stories";
import {
  BOARD_NOW,
  MobileEmpty,
  MobileError,
  LONG_TEXT,
  MobileLoading,
  MobileLongText,
  MobileManyContacts,
  MobileNoMatch,
  MobileProspects,
  MobileSparseContacts,
  MobileSuccess,
  MobileWithNameSearch,
} from "./ContactList.mobile.stories";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const NO_MATCH = "No contacts match these filters";

describe("ContactList", () => {
  it("renders an invite to create the first contact when the app is empty", async () => {
    const screen = await render(<DesktopEmpty />);
    await expect
      .element(screen.getByRole("heading", { name: "No contacts yet" }))
      .toBeVisible();
    await expect
      .element(
        screen.getByText("Import a list or add the first person by hand."),
      )
      .toBeVisible();

    await screen.getByRole("link", { name: "New contact" }).last().click();

    await expect
      .element(screen.getByLabelText("Address path"))
      .toHaveTextContent("/contacts/create");
  });

  it("renders contacts in a list", async () => {
    const screen = await render(<DesktopSuccess />);

    await expect.element(screen.getByText("Ada Lovelace")).toBeVisible();
    await expect.element(screen.getByText("Grace Hopper")).toBeVisible();
    await expect
      .element(screen.getByRole("heading", { name: "No contacts yet" }))
      .not.toBeInTheDocument();
  });

  it("renders a skeleton while loading", async () => {
    const screen = await render(<DesktopLoading />);

    await expect
      .element(screen.getByRole("main").getByRole("status").first())
      .toHaveAttribute("aria-busy", "true");
  });

  it("offers a retry instead of an empty list when loading contacts fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let isDown = true;
    const screen = await render(<DesktopError isDown={() => isDown} />);
    await expect
      .element(
        screen.getByRole("alert").getByText("Contacts could not be loaded."),
      )
      .toBeVisible();
    await expect
      .element(screen.getByRole("heading", { name: "No contacts yet" }))
      .not.toBeInTheDocument();

    isDown = false;
    await screen.getByRole("button", { name: "Retry" }).click();

    await expect.element(screen.getByText("Ada Lovelace")).toBeVisible();
    await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  });

  it("switches between all prospects and the priority cohort, keeping filters", async () => {
    const screen = await render(<Prospects />);
    const priority = screen.getByRole("button", { name: "Priority" });

    await expect
      .element(screen.getByText("3 people at 1 company"))
      .toBeVisible();
    await pickSideFilter(screen, "Specialty", "Dermatology");
    await expect.element(screen.getByText("2 of 3 people")).toBeVisible();

    await priority.click();
    await expect.element(screen.getByText("1 of 3 people")).toBeVisible();
    await expect.element(screen.getByText("Avery Test")).toBeVisible();
    await expect.element(priority).toHaveAttribute("aria-pressed", "true");

    await screen.getByRole("button", { name: "All", exact: true }).click();
    await expect.element(screen.getByText("2 of 3 people")).toBeVisible();
    await expect.element(screen.getByText("Casey Test")).toBeVisible();
  });

  it("shows no count while other filters load", async () => {
    const screen = await render(<DesktopLoadingFiltered />);
    await expect
      .element(screen.getByText("2 people at 0 companies"))
      .toBeVisible();

    await screen.getByRole("button", { name: "Priority" }).click();

    await expect.element(screen.getByText(/people/)).not.toBeInTheDocument();
  });

  it("shows neither a count nor a pager when loading contacts fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const screen = await render(<DesktopError />);

    await expect
      .element(screen.getByRole("button", { name: "Retry" }))
      .toBeVisible();
    expect(screen.getByText(/people/).query()).toBeNull();
    expect(screen.getByRole("button", { name: "Next" }).query()).toBeNull();
  });

  it("sorts by name or last activity, and turns the order around on the same field", async () => {
    const screen = await render(<SelectableContacts />);
    const oldestLast = [1, 2, 3, 4, 5].map((id) => `Contact ${id}`);
    await expect.poll(() => readNames(screen)).toEqual(oldestLast);

    await screen
      .getByRole("button", { name: "Sort by: Last activity" })
      .click();
    await expect
      .poll(() =>
        screen
          .getByRole("menuitem")
          .elements()
          .map((item) => item.textContent),
      )
      .toEqual([
        "First name ascending",
        "Last name ascending",
        "Last activity ascending",
      ]);
    await screen
      .getByRole("menuitem", { name: "Last activity ascending" })
      .click();
    await expect
      .poll(() => readNames(screen))
      .toEqual([...oldestLast].reverse());
    expect(readAddress(screen)).toMatchObject({
      sort: "last_seen",
      order: "ASC",
    });

    for (const [current, choice, sort, order] of [
      ["Last activity", "Last activity descending", "last_seen", "DESC"],
      ["Last activity", "First name ascending", "first_name", "ASC"],
      ["First name", "First name descending", "first_name", "DESC"],
      ["First name", "Last name ascending", "last_name", "ASC"],
    ]) {
      await screen.getByRole("button", { name: `Sort by: ${current}` }).click();
      await screen.getByRole("menuitem", { name: choice }).click();
      await expect
        .poll(() => readAddress(screen))
        .toMatchObject({ sort, order });
    }
  });

  it("moves between pages, keeping the page size", async () => {
    const screen = await render(<SelectableContacts search="perPage=3" />);
    const previous = screen.getByRole("button", { name: "Previous" });
    const next = screen.getByRole("button", { name: "Next" });
    await expect
      .element(screen.getByText("1 to 3 of 5 contacts"))
      .toBeVisible();
    await expect.element(previous).toHaveAttribute("aria-disabled", "true");

    await next.click();

    await expect
      .poll(() => readNames(screen))
      .toEqual(["Contact 4", "Contact 5"]);
    await expect
      .element(screen.getByText("4 to 5 of 5 contacts"))
      .toBeVisible();
    await expect.element(next).toHaveAttribute("aria-disabled", "true");
    expect(readAddress(screen)).toMatchObject({ page: "2", perPage: "3" });

    await previous.click();

    await expect
      .poll(() => readNames(screen))
      .toEqual(["Contact 1", "Contact 2", "Contact 3"]);
    expect(readAddress(screen)).toMatchObject({ page: "1", perPage: "3" });
  });

  it("exports every contact that matches the filters from the title", async () => {
    const readExport = captureExport();
    const screen = await render(
      <Prospects filter={{ prospect_contactable: true }} />,
    );
    await expect.element(screen.getByText("2 of 3 people")).toBeVisible();

    await screen.getByRole("button", { name: "Export", exact: true }).click();

    await expect.poll(readExport).toEqual(["Avery Test", "Blake Test"]);
  });

  it("filters prospects by practice", async () => {
    const screen = await render(<Prospects />);

    await pickSideFilter(screen, "Practice", "Harbor");

    await expect.element(screen.getByText("2 of 3 people")).toBeVisible();
    await expect
      .element(screen.getByText("Casey Test"))
      .not.toBeInTheDocument();
  });

  it("writes the list parameters of the reach and date filters", async () => {
    const screen = await render(<Prospects />);
    const weekStart = startOfWeek(new Date()).toISOString();
    const monthStart = startOfMonth(new Date());

    await expectSideOptions(screen, [
      ["Contactable", { prospect_contactable: true }],
      ["Not contactable", { prospect_contactable: false }],
      ["Today", { "last_seen@gte": endOfYesterday().toISOString() }],
      ["This week", { "last_seen@gte": weekStart }],
      ["Before this week", { "last_seen@lte": weekStart }],
      ["Before this month", { "last_seen@lte": monthStart.toISOString() }],
      [
        "Before last month",
        { "last_seen@lte": subMonths(monthStart, 1).toISOString() },
      ],
    ]);
  });

  it("writes the list parameters of the status, tag, follow-up and manager filters", async () => {
    const screen = await render(<Prospects />);

    await expectSideOptions(screen, [
      ["Cold", { status: "cold" }],
      ["Warm", { status: "warm" }],
      ["Hot", { status: "hot" }],
      ["In contract", { status: "in-contract" }],
      ["VIP", { "tags@cs": "{1}" }],
      ["Has open follow-ups", { "nb_tasks@gt": 0 }],
      ["Me", { sales_id: 0 }],
      ["Marie Curie", { sales_id: 1 }],
      ["Unassigned", { "sales_id@is": "null" }],
    ]);
  });

  it("replaces the owner filter with Unassigned and back", async () => {
    const screen = await render(<Prospects filter={{ sales_id: 1 }} />);
    const sideMenu = screen.getByRole("region", { name: "Contacts tools" });

    await sideMenu.getByRole("button", { name: "Unassigned" }).click();
    await expect
      .poll(() => readAddressFilter(screen))
      .toEqual({ "sales_id@is": "null" });

    await sideMenu.getByRole("button", { name: "Me", exact: true }).click();
    await expect.poll(() => readAddressFilter(screen)).toEqual({ sales_id: 0 });
  });

  it("adds up the list parameters of practice, specialty and the search", async () => {
    const screen = await render(<Prospects />);

    await pickSideFilter(screen, "Practice", "Harbor");
    await expect
      .poll(() => readAddressFilter(screen))
      .toEqual({ company_id: 1 });
    await pickSideFilter(screen, "Specialty", "Dermatology");
    await expect
      .poll(() => readAddressFilter(screen))
      .toEqual({ company_id: 1, "title@ilike": "Dermatology" });
    await screen.getByPlaceholder("Search contacts").fill("avery");
    await expect
      .poll(() => readAddressFilter(screen))
      .toEqual({ company_id: 1, "title@ilike": "Dermatology", q: "avery" });
  });

  it("counts and clears the side menu filters, keeping the search and the cohort", async () => {
    const pageFilters = { q: "test", prospect_cohort: "priority" };
    const screen = await render(
      <Prospects
        filter={{ ...pageFilters, prospect_contactable: true, company_id: 1 }}
      />,
    );
    const clear = screen.getByRole("button", { name: "Clear 2 filters" });

    await expect.element(clear).toHaveTextContent("Clear 2");
    await clear.click();

    await expect.poll(() => readAddressFilter(screen)).toEqual(pageFilters);
    await expect.element(clear).not.toBeInTheDocument();
    await expect
      .element(screen.getByPlaceholder("Search contacts"))
      .toHaveValue("test");
  });

  it("counts one date filter when two presets share the same cutoff", async () => {
    vi.setSystemTime(new Date(2026, 10, 3, 12));
    const cutoff = new Date(2026, 10, 1).toISOString();
    const screen = await render(<Prospects />);
    const clear = screen.getByRole("button", { name: /^Clear \d/ });

    await screen.getByRole("button", { name: "Before this month" }).click();

    await expect
      .poll(() => readAddressFilter(screen))
      .toEqual({ "last_seen@lte": cutoff });
    await expect.element(clear).toHaveTextContent("Clear 1");
    await clear.click();
    await expect.poll(() => readAddressFilter(screen)).toEqual({});
  });

  it("counts a saved date filter that no longer matches a preset", async () => {
    vi.setSystemTime(new Date(2026, 11, 30, 12));
    const cutoff = new Date(2026, 11, 20).toISOString();
    const screen = await render(
      <Prospects filter={{ "last_seen@lte": cutoff }} />,
    );
    const clear = screen.getByRole("button", { name: /^Clear \d/ });
    await expect.element(clear).toHaveTextContent("Clear 1");

    await screen
      .getByRole("button", { name: "Contactable", exact: true })
      .click();

    await expect.element(clear).toHaveTextContent("Clear 2");
    await clear.click();
    await expect.poll(() => readAddressFilter(screen)).toEqual({});
  });

  it("offers each specialty once, and names one from an old link", async () => {
    const screen = await render(
      <Prospects filter={{ "title@ilike": "dermat" }} />,
    );
    await expect.element(screen.getByText("2 of 3 people")).toBeVisible();

    await screen.getByRole("button", { name: "Specialty: dermat" }).click();

    await expect
      .poll(() =>
        screen
          .getByRole("option")
          .elements()
          .map((option) => option.textContent),
      )
      .toEqual(["Cardiology", "Dermatology", "dermat"]);
  });

  it("offers a specialty found only after the first 1,000 contacts", async () => {
    const screen = await render(<ProspectsOverTwoPages />);

    await pickSideFilter(screen, "Specialty", "Urology");

    await expect.element(screen.getByText("1 of 1001 people")).toBeVisible();
  });

  it("offers both practices of the same name on either side of a page boundary", async () => {
    const screen = await render(<ProspectsWithTwinPractices />);
    await screen.getByRole("button", { name: "Practice", exact: true }).click();
    await screen.getByPlaceholder("Search", { exact: true }).fill("Twin");
    const twins = screen.getByRole("option", { name: "Twin Practice" });

    await expect.poll(() => twins.elements()).toHaveLength(2);
    await twins.nth(1).click();

    await expect
      .poll(() => readAddressFilter(screen))
      .toEqual({ company_id: 1001 });
  });

  it("keeps the switch on screen when no prospect matches", async () => {
    const screen = await render(<Prospects />);

    await screen.getByRole("button", { name: "Priority" }).click();
    await screen.getByRole("button", { name: "Not contactable" }).click();

    await expect.element(screen.getByText("0 of 3 people")).toBeVisible();
    await expect.element(screen.getByText(NO_MATCH)).toBeVisible();
    await screen.getByRole("button", { name: "All", exact: true }).click();
    await expect.element(screen.getByText("Casey Test")).toBeVisible();
  });

  it("shows the reach and next step of direct, shared and restricted contacts", async () => {
    const screen = await render(<Prospects />);

    await expect
      .poll(() => readRow(screen, "Avery Test"))
      .toMatchObject({ Practice: "Harbor", Reach: "Direct" });
    await expectOutreachLinks(screen);
    expect(readRow(screen, "Avery Test")["Next step"]).toBe("Email");
    expect(readRow(screen, "Blake Test")).toMatchObject({
      Reach: "Shared office",
      "Next step": "Call",
    });
    expect(readRow(screen, "Casey Test")).toMatchObject({
      Reach: "Do not contact",
      "Next step": "Unavailable",
    });
  });

  it("shows the status, open follow-ups and day of the last activity", async () => {
    vi.setSystemTime(TABLE_ROWS_NOW);
    const screen = await render(<TableRows />);

    await expect
      .poll(() => readRow(screen, "Ada Lovelace"))
      .toMatchObject({
        Status: "Hot",
        "Follow-ups": "2",
        "Last activity": "Today",
      });
    expect(readRow(screen, "Grace Hopper")).toMatchObject({
      Status: "In contract",
      "Follow-ups": "None",
      "Last activity": "Yesterday",
    });
    expect(readRow(screen, LONG_NAME)["Last activity"]).toBe("Dec 1");
  });

  it.each([1024, 1280, 1920])(
    "keeps 64 px rows and never scrolls sideways at %i px",
    async (width) => {
      await page.viewport(width, 800);
      onTestFinished(() => page.viewport(1280, 800));
      const screen = await render(<TableRows />);
      await expect.element(rowOf(screen, LONG_NAME)).toBeVisible();

      const table = screen.getByRole("table").element();

      expect(table.scrollWidth).toBeLessThanOrEqual(table.clientWidth);
      expect(
        screen
          .getByRole("row")
          .elements()
          .slice(1)
          .map((row) => row.getBoundingClientRect().height),
      ).toEqual([64, 64, 64]);
    },
  );

  it.each([1024, 1280, 1920])(
    "keeps a long status in its column, with its full text, at %i px",
    async (width) => {
      await page.viewport(width, 800);
      onTestFinished(() => page.viewport(1280, 800));
      const screen = await render(<LongStatus />);
      const status = rowOf(screen, "Ada Lovelace").getByText(LONG_STATUS);
      const standardStatus = rowOf(screen, "Grace Hopper").getByText(
        "In contract",
      );
      await expect.element(status).toBeVisible();
      const row = rowOf(screen, "Ada Lovelace").element();
      const cell = status.element().closest("td")!;

      expect(textRight(status.element())).toBeLessThanOrEqual(
        cell.getBoundingClientRect().right,
      );
      expect(cell.scrollWidth).toBeLessThanOrEqual(cell.clientWidth);
      expect(row.getBoundingClientRect().height).toBe(64);
      await expect.element(status).toHaveAttribute("title", LONG_STATUS);
      expect(isCutOff(standardStatus.element())).toBe(false);
    },
  );

  it("opens the record from anywhere in the row", async () => {
    const screen = await render(<Prospects />);

    await rowOf(screen, "Casey Test").getByText("Do not contact").click();

    await expect
      .element(screen.getByLabelText("Address path"))
      .toHaveTextContent("/contacts/3/show");
  });

  it.each([
    { click: "Control-click", options: { modifiers: ["Control"] } },
    { click: "Meta-click", options: { modifiers: ["Meta"] } },
    { click: "Shift-click", options: { modifiers: ["Shift"] } },
    { click: "middle click", options: { button: "middle" } },
  ] as const)(
    "opens the record in a new tab on a $click, keeping the list",
    async ({ options }) => {
      const open = vi.spyOn(window, "open").mockReturnValue(null);
      const screen = await render(<Prospects />);
      const avery = rowOf(screen, "Avery Test");
      await screen.getByText("3 people at 1 company").click();

      await avery.getByText("Direct").click(options);

      expect(open.mock.calls.map(([url]) => url)).toEqual(["/contacts/1/show"]);
      expect(screen.getByLabelText("Address path").element().textContent).toBe(
        "/",
      );
    },
  );

  it("does not open the record on a right click", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const screen = await render(<Prospects />);

    await rowOf(screen, "Avery Test")
      .getByText("Direct")
      .click({ button: "right" });

    expect(open).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Address path").element().textContent).toBe(
      "/",
    );
  });

  it("keeps the action of the practice link, the outreach link and the checkbox", async () => {
    const screen = await render(<Prospects />);
    const path = screen.getByLabelText("Address path");
    const avery = rowOf(screen, "Avery Test");
    const preventMailClient = (event: Event) => {
      const isMail = (event.target as Element).closest('a[href^="mailto:"]');
      if (isMail) event.preventDefault();
    };
    document.addEventListener("click", preventMailClient);
    onTestFinished(() =>
      document.removeEventListener("click", preventMailClient),
    );

    await avery.getByRole("link", { name: "Email" }).click();
    await avery.getByRole("checkbox").click();

    await expect.element(avery.getByRole("checkbox")).toBeChecked();
    expect(path.element().textContent).toBe("/");

    await avery.getByRole("link", { name: "Harbor" }).click();

    await expect.element(path).toHaveTextContent("/companies/1/show");
  });

  it("exports the contacts between a click and a shift-click", async () => {
    const readExport = captureExport();
    const screen = await render(<SelectableContacts />);

    await selectContact(screen, "Contact 2");
    await selectContact(screen, "Contact 4", { modifiers: ["Shift"] });

    expect(readSelection(screen)).toEqual([
      "Contact 2",
      "Contact 3",
      "Contact 4",
    ]);
    await selectionBarButton(screen, "Export").click();
    await expect
      .poll(readExport)
      .toEqual(["Contact 2", "Contact 3", "Contact 4"]);

    await selectContact(screen, "Contact 3", { modifiers: ["Shift"] });
    expect(readSelection(screen)).toEqual(["Contact 2"]);
  });

  it("deletes only the one selected contact", async () => {
    const screen = await render(<SelectableContacts />);

    await selectContact(screen, "Contact 3");
    await selectionBarButton(screen, "Delete").click();

    await expect
      .poll(() => readNames(screen))
      .toEqual(["Contact 1", "Contact 2", "Contact 4", "Contact 5"]);
  });

  it("counts the selection in a bar that goes away once it is cleared", async () => {
    const screen = await render(<SelectableContacts />);
    for (const id of [1, 2, 3]) await selectContact(screen, `Contact ${id}`);
    const bar = screen.getByRole("toolbar", {
      name: "Actions for 3 selected contacts",
    });
    await expect.element(bar.getByText("3 selected")).toBeVisible();

    await bar.getByRole("button", { name: "Clear selection" }).click();

    await expect.element(screen.getByRole("toolbar")).not.toBeInTheDocument();
    expect(readSelection(screen)).toEqual([]);
  });

  it("starts a campaign with the selected contacts, where campaigns exist", async () => {
    const startLink = page.getByRole("link", { name: "Start a campaign" });
    const withoutCampaigns = await render(<SelectableContacts />);
    await selectContact(withoutCampaigns, "Contact 2");
    await expect.element(page.getByRole("toolbar")).toBeVisible();
    await expect.element(startLink).not.toBeInTheDocument();
    await withoutCampaigns.unmount();
    config.supabaseUrl = "http://crm.invalid";
    onTestFinished(() => {
      config.supabaseUrl = undefined;
    });
    const screen = await render(<SelectableContacts />);
    await selectContact(screen, "Contact 2");
    await selectContact(screen, "Contact 4");

    await startLink.click();

    await expect
      .element(screen.getByLabelText("Address path"))
      .toHaveTextContent("/campaigns/create");
    await expect
      .element(screen.getByLabelText("Address search"))
      .toHaveTextContent("?contacts=2,4");
    await expect.element(screen.getByText("2 selected contacts")).toBeVisible();
  });

  it("keeps the selection bar inside a screen shorter than the list", async () => {
    await page.viewport(1280, 400);
    onTestFinished(() => page.viewport(1280, 800));
    const screen = await render(<SelectableContacts />);
    await selectContact(screen, "Contact 1");
    const bar = screen.getByRole("toolbar").element();

    window.scrollTo(0, 0);

    expect(document.documentElement.scrollHeight).toBeGreaterThan(400);
    expect(bar.getBoundingClientRect().bottom).toBeLessThanOrEqual(400);
  });

  it("offers every page once the whole page is selected", async () => {
    const screen = await render(<ProspectsOverTwoPages />);
    const selectAll = screen.getByRole("button", { name: "Select all" });
    await screen
      .getByRole("checkbox", { name: /^Select Ada/ })
      .first()
      .click();
    await expect.element(screen.getByText("1 selected")).toBeVisible();
    await expect.element(selectAll).not.toBeInTheDocument();

    await screen.getByRole("checkbox", { name: "Select all contacts" }).click();
    await expect.element(screen.getByText("25 selected")).toBeVisible();
    await selectAll.click();

    await expect.element(screen.getByText("1001 selected")).toBeVisible();
    await expect.element(selectAll).not.toBeInTheDocument();
  });

  it("offers every page while a filter hides a selected contact", async () => {
    const readExport = captureExport();
    const { screen, selectAll } = await selectPageAfterHidingContact1();
    await expect.element(screen.getByText("26 selected")).toBeVisible();

    await selectAll.click();

    await expect.element(selectAll).not.toBeInTheDocument();
    await selectionBarButton(screen, "Export").click();
    await expect
      .poll(readExport)
      .toEqual(
        Array.from({ length: 26 }, (_, index) => `Contact ${index + 2}`),
      );
  });

  it("stops offering every page once each match is selected by hand", async () => {
    const { screen, selectAll } = await selectPageAfterHidingContact1();
    await expect.element(selectAll).toBeVisible();

    await screen.getByRole("button", { name: "Next" }).click();
    await selectContact(screen, "Contact 27");
    await expect.element(screen.getByText("27 selected")).toBeVisible();
    await screen.getByRole("button", { name: "Previous" }).click();

    await expect.element(rowOf(screen, "Contact 26")).toBeVisible();
    await expect.element(selectAll).not.toBeInTheDocument();
  });

  it("selects and clears the page from the header, for the bulk tag action", async () => {
    const screen = await render(<SelectableContacts />);
    const header = screen.getByRole("checkbox", {
      name: "Select all contacts",
    });

    await selectContact(screen, "Contact 2");
    await expect.element(header).toBePartiallyChecked();
    await header.click();

    await expect.element(header).toBeChecked();
    expect(readSelection(screen)).toHaveLength(5);
    await screen.getByRole("button", { name: "Add tag" }).click();
    await screen.getByRole("button", { name: "VIP" }).click();
    await expect
      .element(screen.getByText("Tag added to 5 contacts"))
      .toBeInTheDocument();
    await screen.getByRole("button", { name: /close/i }).click();

    await header.click();
    await header.click();
    await expect.poll(() => readSelection(screen)).toEqual([]);
    await expect
      .element(screen.getByRole("button", { name: "Add tag" }))
      .not.toBeInTheDocument();
  });

  it("clears a zero-result search typed just before, with every other filter", async () => {
    const screen = await render(<Prospects />);
    const search = screen.getByPlaceholder("Search contacts");
    await expect
      .element(screen.getByText("3 people at 1 company"))
      .toBeVisible();
    await screen.getByRole("button", { name: "Priority" }).click();
    await pickSideFilter(screen, "Specialty", "Cardiology");
    await search.fill("nobody");
    await expect.element(screen.getByText(NO_MATCH)).toBeVisible();

    await search.fill("nobody else");
    await screen.getByRole("button", { name: "Clear filters" }).click();
    await waitForFilterDebounce();

    await expect
      .element(screen.getByText("3 people at 1 company"))
      .toBeVisible();
    await expect.element(search).toHaveValue("");
    await expect
      .element(screen.getByText("Any specialty", { exact: true }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "All", exact: true }))
      .toHaveAttribute("aria-pressed", "true");
  });

  it("shows the bulk tag button only after selecting contacts", async () => {
    const screen = await render(<BulkTagButton />);

    await expect
      .element(screen.getByRole("button", { name: "Add tag" }))
      .not.toBeInTheDocument();

    await expect
      .poll(() => getSelectionCheckboxes(screen.container).length)
      .toBe(2);

    const [selectionCheckbox] = getSelectionCheckboxes(screen.container);
    await selectionCheckbox.click();

    await expect
      .element(screen.getByRole("button", { name: "Add tag" }))
      .toBeVisible();
  });

  it("adds an existing tag to selected contacts without duplicating it", async () => {
    const screen = await render(<BulkTagButton />);

    await expect
      .poll(() => getSelectionCheckboxes(screen.container).length)
      .toBe(2);

    const checkboxes = getSelectionCheckboxes(screen.container);
    await checkboxes[0].click();
    await checkboxes[1].click();

    await screen.getByRole("button", { name: "Add tag" }).click();
    await screen.getByRole("button", { name: "VIP" }).click();

    await expect
      .element(screen.getByText("Tag added to 1 contact"))
      .toBeInTheDocument();
    await expectContactsTagged(screen, "VIP", ["Ada Lovelace", "Grace Hopper"]);
    // close the notification
    await screen.getByRole("button", { name: /close/i }).click();
  });

  it("removes a tag from selected contacts when they all already have it", async () => {
    const screen = await render(<BulkTagButton />);

    await expect
      .poll(() => getSelectionCheckboxes(screen.container).length)
      .toBe(2);

    const checkboxes = getSelectionCheckboxes(screen.container);
    await checkboxes[0].click();
    await checkboxes[1].click();
    await screen.getByRole("button", { name: "Add tag" }).click();
    await screen.getByRole("button", { name: "VIP" }).click();
    await expect
      .element(screen.getByText("Tag added to 1 contact"))
      .toBeInTheDocument();
    await screen.getByRole("button", { name: /close/i }).click();

    await checkboxes[0].click();
    await checkboxes[1].click();
    await screen.getByRole("button", { name: "Add tag" }).click();
    await screen.getByRole("button", { name: "VIP" }).click();

    await expect
      .element(screen.getByText("Tag removed from 2 contacts"))
      .toBeInTheDocument();
    await expectContactsTagged(screen, "VIP", []);
    await screen.getByRole("button", { name: /close/i }).click();
  });

  it("creates a new tag inline and applies it to the full selected list", async () => {
    const screen = await render(<BulkTagButton />);

    await expect
      .poll(() => getSelectionCheckboxes(screen.container).length)
      .toBe(2);

    const checkboxes = getSelectionCheckboxes(screen.container);
    await checkboxes[0].click();
    await checkboxes[1].click();

    await screen.getByRole("button", { name: "Add tag" }).click();
    await screen.getByRole("button", { name: /Create new tag/ }).click();

    await expect
      .element(
        screen.getByText(
          "Create a new tag and apply it to the selected contacts.",
        ),
      )
      .toBeVisible();

    await screen.getByLabelText("Tag name").fill("Prospect");
    await screen.getByRole("button", { name: /^Save$/ }).click();

    await expect
      .element(screen.getByText("Tag added to 2 contacts"))
      .toBeInTheDocument();
    await expectContactsTagged(screen, "Prospect", [
      "Ada Lovelace",
      "Grace Hopper",
    ]);
    // close the notification
    await screen.getByRole("button", { name: /close/i }).click();
  });

  it.each([
    ["the title", "Import", Prospects],
    ["the empty list", "Import contacts", DesktopEmpty],
  ])(
    "imports contacts from %s, in a dialog with no resource to pick",
    async (_, name, Story) => {
      const screen = await render(<Story />);

      await screen.getByRole("button", { name, exact: true }).click();

      await expect
        .element(screen.getByRole("heading", { name: "Import contacts" }))
        .toBeVisible();
      await expect
        .element(screen.getByLabelText("Resource"))
        .not.toBeInTheDocument();
    },
  );

  describe("account manager filter", () => {
    beforeAll(() => {
      page.viewport(1600, 900);
    });

    it("restricts the list to the contacts of the account manager an admin picks", async () => {
      const screen = await render(<AdminAccountManagerFilter />);

      await expect.element(screen.getByText("Ada Lovelace")).toBeVisible();
      await expect.element(screen.getByText("Grace Hopper")).toBeVisible();

      await screen.getByRole("button", { name: "Marie Curie" }).click();

      await expect.element(screen.getByText("Grace Hopper")).toBeVisible();
      await expect
        .element(screen.getByText("Ada Lovelace"))
        .not.toBeInTheDocument();
    });

    it("brings every contact back when the admin untoggles the account manager", async () => {
      const screen = await render(<AdminAccountManagerFilter />);

      await screen.getByRole("button", { name: "Marie Curie" }).click();
      await expect
        .element(screen.getByText("Ada Lovelace"))
        .not.toBeInTheDocument();

      await screen.getByRole("button", { name: "Marie Curie" }).click();

      await expect.element(screen.getByText("Ada Lovelace")).toBeVisible();
      await expect.element(screen.getByText("Grace Hopper")).toBeVisible();
    });

    it("keeps the current user out of the account manager list, offering only Me", async () => {
      const screen = await render(<AdminAccountManagerFilter />);

      await expect
        .element(screen.getByRole("button", { name: "Me" }))
        .toBeVisible();
      await expect
        .element(screen.getByRole("button", { name: "Jane Doe" }))
        .not.toBeInTheDocument();
    });

    it("offers no account manager list to a user who is not an admin", async () => {
      const screen = await render(<NonAdminAccountManagerFilter />);

      await expect
        .element(screen.getByRole("button", { name: "Me" }))
        .toBeVisible();
      await expect
        .element(screen.getByRole("button", { name: "Marie Curie" }))
        .not.toBeInTheDocument();
    });
  });

  describe("on mobile", () => {
    beforeEach(async () => {
      await page.viewport(390, 844);
      return () => page.viewport(1280, 800);
    });

    it("shows each contact as one full-width link with practice, last activity, reach and status", async () => {
      vi.setSystemTime(BOARD_NOW);
      const screen = await render(<MobileProspects />);

      await expect
        .poll(() => readMobileRows(screen))
        .toEqual([
          ["Lena Ortiz", "Summit Ortho", "Today", "Direct", "Hot"],
          ["Priya Nair", "Clearpath RCM", "Yesterday", "Direct", "Hot"],
          ["Marcus Webb", "Harborview Anesthesia", "Dec 28", "Direct", "Hot"],
          ["Dana Ruiz", "Harborview Anesthesia", "Dec 22", "Direct", "Warm"],
          [
            "Owen Blake",
            "Lakeside Emergency Group",
            "Dec 21",
            "Shared office",
            "Warm",
          ],
          [
            "Aisha Coleman",
            "Northgate Imaging",
            "Dec 18",
            "Do not contact",
            "Cold",
          ],
        ]);
      expect(outreachLinksIn(screen)).toHaveLength(0);
      const rows = screen.getByRole("listitem").elements();
      expect(
        rows.map((row) => row.querySelectorAll("a, button").length),
      ).toEqual(rows.map(() => 1));
    });

    it("places the switch, rows and hairlines as the phone contacts board does", async () => {
      vi.setSystemTime(BOARD_NOW);
      const screen = await render(<MobileProspects />);
      await expect.poll(() => readMobileRows(screen)).toHaveLength(6);
      await expect.element(screen.getByText("Summit Ortho")).toBeVisible();

      const cohort = screen.getByRole("group", { name: "Cohort" });
      const { x, y, height } = cohort.element().getBoundingClientRect();
      expect([x, y, height]).toEqual([16, 80, 52]);
      for (const button of cohort.getByRole("button").elements()) {
        expect(button.getBoundingClientRect().height).toBe(44);
      }
      const list = regionBox(screen, "list");
      expect([list.x, list.y, list.width]).toEqual([0, 148, 390]);
      expect(list.height).toBeCloseTo(602.88, 0);
      const row = screen.getByRole("listitem").first().element();
      const { borderBottomWidth, borderRadius } = getComputedStyle(row);
      expect([borderBottomWidth, borderRadius]).toEqual(["1px", "0px"]);
      const avatar = row.querySelector('[data-slot="avatar"]')!;
      expect(avatar.getBoundingClientRect().width).toBe(42);
    });

    it("shows exactly the six rows of the board above the tab bar", async () => {
      vi.setSystemTime(BOARD_NOW);
      const screen = await renderManyContacts();

      await expect
        .poll(() => rowBox(screen, 7).top)
        .toBeGreaterThanOrEqual(regionBox(screen, "tab-bar").top);
      expect(regionBox(screen, "list").bottom).toBeCloseTo(750.88, 0);
      expect(document.elementFromPoint(36, 769)?.closest("a")).toBeNull();
    });

    it("closes the space under the sixth row while the list is scrolled", async () => {
      const screen = await renderManyContacts();
      await expect.poll(() => gapUnderSixthRow(screen)).toBeGreaterThan(0);

      window.scrollTo(0, 1);
      await expect.poll(() => gapUnderSixthRow(screen)).toBeCloseTo(0, 1);

      window.scrollTo(0, 0);
      await expect.poll(() => gapUnderSixthRow(screen)).toBeGreaterThan(0);
    });

    it.each([667, 915])(
      "leaves no space under the sixth row on a %i px high phone",
      async (height) => {
        await page.viewport(390, height);
        const screen = await renderManyContacts();

        await waitForLayout();
        expect(gapUnderSixthRow(screen)).toBeCloseTo(0, 1);
      },
    );

    it.each([
      [667, "12px"],
      [844, "12px"],
      [844, "16px"],
    ])(
      "loads the next page at the end of the list on a %i px high phone with %s text",
      async (height, fontSize) => {
        await page.viewport(390, height);
        document.documentElement.style.fontSize = fontSize;
        onTestFinished(() => {
          document.documentElement.style.fontSize = "";
        });
        const screen = await renderManyContacts();

        window.scrollTo(0, document.documentElement.scrollHeight);

        await expect
          .poll(() => screen.getByRole("listitem").elements())
          .toHaveLength(2 * PAGE_SIZE);
      },
    );

    it("keeps the avatar and both chips on contacts without a name or a configured status", async () => {
      const screen = await render(<MobileSparseContacts />);
      await expect.element(screen.getByText("Contact #1")).toBeVisible();

      const readMarkers = (name: string) => {
        const row = screen
          .getByRole("listitem")
          .filter({ hasText: name })
          .element();
        const avatar = row.querySelector('[data-slot="avatar"]');
        return {
          avatarWidth: avatar?.getBoundingClientRect().width,
          hasAvatarContent:
            !!avatar?.querySelector("svg") || !!avatar?.textContent,
          chips: [...row.querySelectorAll("span.rounded-full.border")].map(
            (chip) => chip.textContent,
          ),
        };
      };

      const drawn = { avatarWidth: 42, hasAvatarContent: true };
      expect({
        unset: readMarkers("Contact #1"),
        blank: readMarkers("Contact #2"),
        unconfigured: readMarkers("Avery"),
        configured: readMarkers("Blake"),
      }).toEqual({
        unset: { ...drawn, chips: ["Do not contact", "No status"] },
        blank: { ...drawn, chips: ["Do not contact", "No status"] },
        unconfigured: { ...drawn, chips: ["Do not contact", "retired"] },
        configured: { ...drawn, chips: ["Do not contact", "Hot"] },
      });
    });

    it("announces the count without showing it on the list, and shows it in the sheet", async () => {
      const screen = await render(<ProspectsMobile />);
      const counts = screen.getByText(/^\d prospects?$/);
      await expect.element(counts).toHaveTextContent("3 prospects");
      expect(counts.elements().map(isPainted)).toEqual([false]);

      await screen.getByRole("button", { name: "Add filter" }).click();
      const sheet = screen.getByRole("dialog");
      const sheetCount = sheet.getByText(/^\d prospects?$/);
      await expect.element(sheetCount).toHaveTextContent("3 prospects");
      expect(isPainted(sheetCount.element())).toBe(true);
      await sheet.getByRole("button", { name: "Not contactable" }).click();

      await expect.element(sheetCount).toHaveTextContent("1 prospect");
    });

    it("marks the filter button only while a filter of the sheet is applied", async () => {
      const screen = await render(<ProspectsMobile />);
      const filterButton = screen.getByRole("button", { name: "Add filter" });
      const dot = () =>
        filterButton.element().querySelector('[data-slot="filter-dot"]');
      await screen.getByRole("button", { name: "Priority" }).click();
      await expect.element(screen.getByText("2 prospects")).toBeVisible();
      await expect.element(filterButton).toHaveAccessibleDescription("");
      expect(dot()).toBeNull();

      await filterButton.click();
      const sheet = screen.getByRole("dialog");
      await sheet
        .getByRole("button", { name: "Contactable", exact: true })
        .click();
      await sheet.getByRole("button", { name: "Confirm" }).click();
      await expect
        .element(filterButton)
        .toHaveAccessibleDescription("1 applied");
      expect(dot()).not.toBeNull();

      await filterButton.click();
      await sheet.getByRole("button", { name: "Clear filters" }).click();
      await expect.element(filterButton).toHaveAccessibleDescription("");
      expect(dot()).toBeNull();
      await expect
        .element(screen.getByRole("button", { name: "Priority" }))
        .toHaveAttribute("aria-pressed", "true");
    });

    it("shows a skeleton at once while contacts load", async () => {
      const screen = await render(<MobileLoading />);

      await expect.element(screen.getByRole("status")).toBeVisible();
      await expect
        .element(screen.getByRole("group", { name: "Cohort" }))
        .toBeVisible();
    });

    it("invites to create the first contact under the header when there is none", async () => {
      const screen = await render(<MobileEmpty />);

      await expect
        .element(screen.getByRole("heading", { name: "No contacts found" }))
        .toBeVisible();
      await expect
        .element(screen.getByRole("heading", { name: "Contacts" }))
        .toBeVisible();
      await screen.getByRole("button", { name: "New contact" }).click();
      await expect.element(screen.getByRole("dialog")).toBeVisible();
    });

    it("offers to clear the filters when no contact matches", async () => {
      const screen = await render(<MobileNoMatch />);
      await expect
        .element(screen.getByText("Remove a filter to see more people."))
        .toBeVisible();

      await screen
        .getByRole("button", { name: "Clear search and filters" })
        .click();

      await expect.element(screen.getByText("Ada Lovelace")).toBeVisible();
    });

    it.each([320, 390])(
      "never scrolls sideways on a %i px screen",
      async (width) => {
        await page.viewport(width, 844);
        const screen = await render(<MobileLongText />);
        const practice = screen
          .getByRole("listitem")
          .getByText(LONG_TEXT, { exact: true });
        await expect.element(practice).toBeVisible();

        const { scrollWidth, clientWidth } = screen.getByRole("main").element();
        expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
        expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
      },
    );

    it("leaves name search to the global search, keeping filters", async () => {
      const screen = await render(<MobileSuccess />);

      await expect.element(screen.getByText("Ada Lovelace")).toBeVisible();
      await expect
        .element(screen.getByRole("button", { name: "Search", exact: true }))
        .toBeVisible();
      await expect
        .element(screen.getByRole("button", { name: "Add filter" }))
        .toBeVisible();
      await expect.element(screen.getByRole("textbox")).not.toBeInTheDocument();
    });

    it("filters prospects from the sheet, showing status and removable filters", async () => {
      const screen = await render(<ProspectsMobile />);
      await expect.element(screen.getByText("3 prospects")).toBeVisible();

      await screen.getByRole("button", { name: "Add filter" }).click();
      await screen.getByRole("combobox", { name: "Practice" }).click();
      await screen.getByRole("option", { name: "Harbor" }).click();
      await screen.getByRole("textbox", { name: "Specialty" }).fill("cardio");
      await screen.getByRole("button", { name: "Confirm" }).click();

      await expect.element(screen.getByText("1 prospect")).toBeVisible();
      await expect.element(screen.getByText("Shared office")).toBeVisible();
      await screen.getByRole("button", { name: "cardio" }).click();
      await expect.element(screen.getByText("2 prospects")).toBeVisible();
      await screen.getByRole("button", { name: "Harbor" }).click();
      await expect.element(screen.getByText("Do not contact")).toBeVisible();
    });

    it("clears a filter typed just before pressing Clear filters", async () => {
      const screen = await render(<ProspectsMobile />);
      await expect.element(screen.getByText("3 prospects")).toBeVisible();
      await screen.getByRole("button", { name: "Add filter" }).click();
      await screen.getByRole("button", { name: "Not contactable" }).click();
      const specialty = screen.getByRole("textbox", { name: "Specialty" });

      await specialty.fill("cardio");
      await screen.getByRole("button", { name: "Clear filters" }).click();
      await expect.element(specialty).not.toBeInTheDocument();
      await waitForFilterDebounce();

      await expect.element(screen.getByText("3 prospects")).toBeVisible();
      await expect
        .element(screen.getByRole("button", { name: "cardio" }))
        .not.toBeInTheDocument();
      await screen.getByRole("button", { name: "Add filter" }).click();
      await expect.element(specialty).toHaveValue("");
    });

    it("clears a zero-result filter from the list, without the sheet", async () => {
      const screen = await render(<ProspectsMobile />);
      await expect.element(screen.getByText("3 prospects")).toBeVisible();
      await screen.getByRole("button", { name: "Add filter" }).click();
      const specialty = screen.getByRole("textbox", { name: "Specialty" });
      await specialty.fill("nothing");
      await screen.getByRole("button", { name: "Confirm" }).click();
      await expect.element(screen.getByText("No contacts found")).toBeVisible();

      await screen
        .getByRole("button", { name: "Clear search and filters" })
        .click();
      await waitForFilterDebounce();

      await expect.element(screen.getByText("3 prospects")).toBeVisible();
      await screen.getByRole("button", { name: "Add filter" }).click();
      await expect.element(specialty).toHaveValue("");
    });

    it("offers a retry instead of an empty list when loading contacts fails", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const screen = await render(<MobileError />);
      const alert = screen.getByRole("alert");

      await expect
        .element(alert.getByText("Error loading contacts"))
        .toBeVisible();
      await expect
        .element(alert.getByRole("button", { name: "Retry" }))
        .toBeVisible();
      await expect
        .element(screen.getByText("No contacts found"))
        .not.toBeInTheDocument();
    });

    it("drops a name search it has no search box to show", async () => {
      const screen = await render(<MobileWithNameSearch />);

      await expect.element(screen.getByText("Ada Lovelace")).toBeVisible();
      await expect.element(screen.getByText("Grace Hopper")).toBeVisible();
    });
  });

  describe("account manager filter on mobile", () => {
    beforeAll(() => {
      page.viewport(375, 667);
    });

    it("picks an account manager from inside the filter sheet", async () => {
      const screen = await render(<AdminAccountManagerFilterMobile />);

      await expect.element(screen.getByText("Ada Lovelace")).toBeVisible();

      await screen.getByRole("button", { name: "Add filter" }).click();
      await screen.getByRole("button", { name: "Marie Curie" }).click();
      await screen.getByRole("button", { name: "Confirm" }).click();

      await expect.element(screen.getByText("Grace Hopper")).toBeVisible();
      await expect
        .element(screen.getByText("Ada Lovelace"))
        .not.toBeInTheDocument();
      await expect
        .element(screen.getByRole("button", { name: "Marie Curie" }))
        .toBeVisible();
    });

    it("lists only unowned contacts under Unassigned on a phone", async () => {
      const screen = await render(<AdminAccountManagerFilterMobile />);
      await expect.element(screen.getByText("Ada Lovelace")).toBeVisible();

      await screen.getByRole("button", { name: "Add filter" }).click();
      await screen.getByRole("button", { name: "Unassigned" }).click();
      await screen.getByRole("button", { name: "Confirm" }).click();

      await expect.element(screen.getByText("Una Owned")).toBeVisible();
      await expect
        .element(screen.getByText("Ada Lovelace"))
        .not.toBeInTheDocument();
      await expect
        .element(screen.getByRole("button", { name: "Unassigned" }))
        .toBeVisible();
    });
  });
});

type Screen = Awaited<ReturnType<typeof render>>;

const readAddressFilter = (screen: Screen) =>
  JSON.parse(
    screen.getByLabelText("Address filter").element().textContent || "{}",
  );

const readAddress = (screen: Screen) =>
  Object.fromEntries(
    new URLSearchParams(
      screen.getByLabelText("Address search").element().textContent ?? "",
    ),
  );

const expectSideOptions = async (
  screen: Screen,
  options: [name: string, filter: Record<string, unknown>][],
) => {
  const sideMenu = screen.getByRole("region", { name: "Contacts tools" });
  for (const [name, filter] of options) {
    const option = sideMenu.getByRole("button", { name, exact: true });
    await option.click();
    await expect.poll(() => readAddressFilter(screen)).toEqual(filter);
    await expect.element(option).toHaveAttribute("aria-pressed", "true");
    await option.click();
    await expect.poll(() => readAddressFilter(screen)).toEqual({});
  }
};

const pickSideFilter = async (screen: Screen, name: string, option: string) => {
  await screen
    .getByRole("region", { name: "Contacts tools" })
    .getByRole("button", { name, exact: true })
    .click();
  await screen.getByRole("option", { name: option }).click();
};

// FilterLiveForm applies an edit 500 ms after the last keystroke.
const waitForFilterDebounce = () =>
  new Promise((resolve) => setTimeout(resolve, 800));

const PAGE_SIZE = 25;

const renderManyContacts = async () => {
  const screen = await render(<MobileManyContacts />);
  await expect
    .poll(() => screen.getByRole("listitem").elements())
    .toHaveLength(PAGE_SIZE);
  await expect.element(screen.getByText("Northgate Imaging")).toBeVisible();
  return screen;
};

const waitForLayout = () =>
  new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve)),
  );

const rowBox = (screen: Screen, position: number) =>
  screen.getByRole("listitem").elements()[position - 1].getBoundingClientRect();

const gapUnderSixthRow = (screen: Screen) =>
  rowBox(screen, 7).top - rowBox(screen, 6).bottom;

const outreachLinksIn = (screen: Screen) =>
  Array.from(
    screen.container.querySelectorAll('a[href^="mailto:"], a[href^="tel:"]'),
  );

const readMobileRows = (screen: Screen) =>
  screen
    .getByRole("listitem")
    .elements()
    .map((row) =>
      (row as HTMLElement).innerText.split(/\n+/).filter(Boolean).slice(1),
    );

const regionBox = (screen: Screen, region: string) =>
  screen.container
    .querySelector(`[data-region="${region}"]`)!
    .getBoundingClientRect();

const isPainted = (element: Element) =>
  element.getBoundingClientRect().height > 1;

const expectOutreachLinks = async (screen: Screen) => {
  await expect.element(screen.getByText("Casey Test")).toBeVisible();
  const links = outreachLinksIn(screen);
  expect(
    links.map((link) => [link.textContent, link.getAttribute("href")]),
  ).toEqual([
    ["Email", "mailto:avery@example.invalid"],
    ["Call", "tel:+15550100100"],
  ]);
  expect(links.some((link) => link.parentElement?.closest("a"))).toBe(false);
};

const getSelectionCheckboxes = (container: HTMLElement) =>
  Array.from(
    container.querySelectorAll<HTMLElement>('tbody input[type="checkbox"]'),
  );

const rowOf = (screen: Screen, name: string) =>
  screen.getByRole("row", { name, exact: false });

const textRight = (element: Element) => {
  const range = document.createRange();
  range.selectNodeContents(element);
  const clip = element.getBoundingClientRect().right;
  const isClipped = getComputedStyle(element).overflowX === "hidden";
  const { right } = range.getBoundingClientRect();
  return isClipped ? Math.min(right, clip) : right;
};

const isCutOff = (element: Element) =>
  element.scrollWidth > element.clientWidth;

const readRow = (screen: Screen, name: string) => {
  const headers = screen.getByRole("columnheader").elements();
  const row = rowOf(screen, name).query();
  return Object.fromEntries(
    Array.from(row?.children ?? []).map((cell, index) => [
      headers[index].textContent,
      cell.textContent,
    ]),
  );
};

const readNames = (screen: Screen) =>
  screen
    .getByRole("rowheader")
    .getByRole("link")
    .elements()
    .map((link) => link.querySelector(".font-medium")?.textContent);

const selectContact = (
  screen: Screen,
  name: string,
  options?: { modifiers: ["Shift"] },
) => screen.getByRole("checkbox", { name: `Select ${name}` }).click(options);

const selectPageAfterHidingContact1 = async () => {
  const screen = await render(
    <SelectableContacts
      titles={["Cardiology", ...Array(26).fill("Dermatology")]}
    />,
  );
  await screen
    .getByRole("checkbox", { name: "Select Contact 1", exact: true })
    .click();
  await pickSideFilter(screen, "Specialty", "Dermatology");
  await expect
    .element(screen.getByText("1 to 25 of 26 contacts"))
    .toBeVisible();
  await screen.getByRole("checkbox", { name: "Select all contacts" }).click();
  return {
    screen,
    selectAll: screen.getByRole("button", { name: "Select all" }),
  };
};

const readSelection = (screen: Screen) =>
  getSelectionCheckboxes(screen.container)
    .filter((checkbox) => (checkbox as HTMLInputElement).checked)
    .map((checkbox) => checkbox.ariaLabel?.replace("Select ", ""));

const selectionBarButton = (screen: Screen, name: string) =>
  screen.getByRole("button", { name, exact: true }).last();

const captureExport = () => {
  let file = new Blob();
  vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
    file = blob as Blob;
    return "#export";
  });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  return async () => {
    const { data } = parse<Contact>(await file.text(), { header: true });
    return data.map(
      ({ first_name, last_name }) => `${first_name} ${last_name}`,
    );
  };
};

const expectContactsTagged = async (
  screen: Screen,
  tag: string,
  names: string[],
) => {
  const filter = screen
    .getByRole("region", { name: "Contacts tools" })
    .getByRole("button", { name: tag, exact: true });
  await filter.click();
  await expect.element(filter).toHaveAttribute("aria-pressed", "true");
  await expect
    .poll(() => screen.getByRole("rowheader").elements().length)
    .toBe(names.length);
  for (const name of names) {
    await expect.element(rowOf(screen, name)).toBeVisible();
  }
  await filter.click();
};

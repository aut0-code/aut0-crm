import { endOfYesterday, startOfMonth, startOfWeek, subMonths } from "date-fns";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";

import {
  AdminAccountManagerFilter,
  AdminAccountManagerFilterMobile,
  DesktopEmpty,
  DesktopSuccess,
  DesktopLoading,
  DesktopError,
  Prospects,
  ProspectsMobile,
  ProspectsOverTwoPages,
  ProspectsWithTwinPractices,
  BulkTagButton,
  NonAdminAccountManagerFilter,
} from "./ContactList.stories";
import {
  MobileError,
  MobileSuccess,
  MobileWithNameSearch,
} from "./ContactList.mobile.stories";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("ContactList", () => {
  it("renders an invite to create the first contact when the app is empty", async () => {
    const screen = await render(<DesktopEmpty />);
    await expect
      .element(screen.getByRole("heading", { name: "No contacts found" }))
      .toBeInTheDocument();
    await expect
      .element(screen.getByText("It seems your contact list is empty."))
      .toBeVisible();
  });

  it("renders contacts in a list", async () => {
    const screen = await render(<DesktopSuccess />);

    await expect.element(screen.getByText("Ada Lovelace")).toBeVisible();
    await expect.element(screen.getByText("Grace Hopper")).toBeVisible();
    await expect
      .element(screen.getByRole("heading", { name: "No contacts found" }))
      .not.toBeInTheDocument();
  });

  it("renders a skeleton while loading", async () => {
    const screen = await render(<DesktopLoading />);

    await expect
      .poll(() => screen.container.querySelector('[data-slot="skeleton"]'))
      .not.toBeNull();
  });

  it("offers a retry instead of an empty list when loading contacts fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const screen = await render(<DesktopError />);

    await expect
      .element(screen.getByText("Error loading contacts"))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Retry" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("heading", { name: "No contacts found" }))
      .not.toBeInTheDocument();
  });

  it("switches between all prospects and the priority cohort, keeping filters", async () => {
    const screen = await render(<Prospects />);
    const priority = screen.getByRole("button", { name: "Priority" });

    await expect.element(screen.getByText("3 prospects")).toBeVisible();
    await pickSideFilter(screen, "Specialty", "Dermatology");
    await expect.element(screen.getByText("2 prospects")).toBeVisible();

    await priority.click();
    await expect.element(screen.getByText("1 prospect")).toBeVisible();
    await expect.element(screen.getByText("Avery Test")).toBeVisible();
    await expect.element(priority).toHaveAttribute("aria-pressed", "true");

    await screen.getByRole("button", { name: "All", exact: true }).click();
    await expect.element(screen.getByText("2 prospects")).toBeVisible();
    await expect.element(screen.getByText("Casey Test")).toBeVisible();
  });

  it("filters prospects by practice", async () => {
    const screen = await render(<Prospects />);

    await pickSideFilter(screen, "Practice", "Harbor");

    await expect.element(screen.getByText("2 prospects")).toBeVisible();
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
    ]);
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
    await screen.getByPlaceholder("Search name, company...").fill("avery");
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
      .element(screen.getByPlaceholder("Search name, company..."))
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
    await expect.element(screen.getByText("2 prospects")).toBeVisible();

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

    await expect.element(screen.getByText("1 prospect")).toBeVisible();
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

    await expect.element(screen.getByText("0 prospects")).toBeVisible();
    await expect.element(screen.getByText("No contacts found")).toBeVisible();
    await screen.getByRole("button", { name: "All", exact: true }).click();
    await expect.element(screen.getByText("Casey Test")).toBeVisible();
  });

  it("labels direct, shared and blocked prospects", async () => {
    const screen = await render(<Prospects />);

    for (const [name, status] of [
      [/Avery Test/, "Direct"],
      [/Blake Test/, "Shared"],
      [/Casey Test/, "Blocked"],
    ] as const) {
      await expect
        .element(screen.getByRole("link", { name }).getByText(status))
        .toBeVisible();
    }
  });

  it("offers email or call outreach, but none for a blocked prospect", async () => {
    const screen = await render(<Prospects />);

    await expectOutreachLinks(screen);
  });

  it("clears a zero-result search typed just before, with every other filter", async () => {
    const screen = await render(<Prospects />);
    const search = screen.getByPlaceholder("Search name, company...");
    await expect.element(screen.getByText("3 prospects")).toBeVisible();
    await screen.getByRole("button", { name: "Priority" }).click();
    await pickSideFilter(screen, "Specialty", "Cardiology");
    await search.fill("nobody");
    await expect.element(screen.getByText("No contacts found")).toBeVisible();

    await search.fill("nobody else");
    await screen
      .getByRole("button", { name: "Clear search and filters" })
      .click();
    await waitForFilterDebounce();

    await expect.element(screen.getByText("3 prospects")).toBeVisible();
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
      .element(screen.getByRole("button", { name: /^tag$/i }))
      .not.toBeInTheDocument();

    await expect
      .poll(() => getSelectionCheckboxes(screen.container).length)
      .toBe(2);

    const [selectionCheckbox] = getSelectionCheckboxes(screen.container);
    await selectionCheckbox.click();

    await expect
      .element(screen.getByRole("button", { name: /^tag$/i }))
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

    await screen.getByRole("button", { name: /^tag$/i }).click();
    await screen.getByRole("button", { name: "VIP" }).click();

    await expect
      .element(screen.getByText("Tag added to 1 contact"))
      .toBeInTheDocument();
    await expect
      .poll(() => screen.getByText("VIP").all().length)
      .toBeGreaterThanOrEqual(2);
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
    await screen.getByRole("button", { name: /^tag$/i }).click();
    await screen.getByRole("button", { name: "VIP" }).click();
    await expect
      .element(screen.getByText("Tag added to 1 contact"))
      .toBeInTheDocument();
    await screen.getByRole("button", { name: /close/i }).click();

    await checkboxes[0].click();
    await checkboxes[1].click();
    await screen.getByRole("button", { name: /^tag$/i }).click();
    await screen.getByRole("button", { name: "VIP" }).click();

    await expect
      .element(screen.getByText("Tag removed from 2 contacts"))
      .toBeInTheDocument();
    await expect
      .poll(() => screen.getByRole("row").getByText("VIP").all().length)
      .toBe(0);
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

    await screen.getByRole("button", { name: /^Tag$/ }).click();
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
    await expect.element(screen.getByText("Prospect").first()).toBeVisible();
    // close the notification
    await screen.getByRole("button", { name: /close/i }).click();
  });

  it("imports contacts from a dialog with no resource to pick", async () => {
    const screen = await render(<DesktopEmpty />);

    await screen.getByRole("button", { name: "Import CSV" }).click();

    await expect
      .element(screen.getByRole("heading", { name: "Import contacts" }))
      .toBeVisible();
    await expect
      .element(screen.getByLabelText("Resource"))
      .not.toBeInTheDocument();
  });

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

  describe("header on mobile", () => {
    beforeAll(() => {
      page.viewport(375, 667);
    });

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
      await expect.element(screen.getByText("Shared")).toBeVisible();
      await screen.getByRole("button", { name: "cardio" }).click();
      await expect.element(screen.getByText("2 prospects")).toBeVisible();
      await screen.getByRole("button", { name: "Harbor" }).click();
      await expect.element(screen.getByText("Blocked")).toBeVisible();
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

    it("offers email or call outreach, but none for a blocked prospect", async () => {
      const screen = await render(<ProspectsMobile />);

      await expectOutreachLinks(screen);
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

      await expect
        .element(screen.getByRole("button", { name: "Retry" }))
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
    });
  });
});

type Screen = Awaited<ReturnType<typeof render>>;

const readAddressFilter = (screen: Screen) =>
  JSON.parse(
    screen.getByLabelText("Address filter").element().textContent || "{}",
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

const expectOutreachLinks = async (screen: Screen) => {
  await expect.element(screen.getByText("Casey Test")).toBeVisible();
  const links = Array.from(
    screen.container.querySelectorAll('a[href^="mailto:"], a[href^="tel:"]'),
  );
  expect(
    links.map((link) => [link.textContent, link.getAttribute("href")]),
  ).toEqual([
    ["Email", "mailto:avery@example.invalid"],
    ["Call", "tel:+15550100100"],
  ]);
  expect(links.some((link) => link.parentElement?.closest("a"))).toBe(false);
};

const getSelectionCheckboxes = (container: HTMLElement) =>
  Array.from(container.querySelectorAll('[data-slot="checkbox"]')).map(
    (element) => element as HTMLElement,
  );

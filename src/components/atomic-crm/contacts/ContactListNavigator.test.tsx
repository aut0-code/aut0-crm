import { type DataProvider, type Identifier, memoryStore } from "ra-core";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { buildContact, createCrmDb, StoryWrapper } from "@/test/StoryWrapper";

import { Layout } from "../layout/Layout";
import { createDataProvider } from "../providers/fakerest";
import type { Contact } from "../types";

const MIN_ROW_HEIGHT = 44;
const MAX_ROWS = 25;

const pad = (value: number) => String(value).padStart(2, "0");

const buildContactsInListOrder = (count: number) =>
  Array.from({ length: count }, (_, index) =>
    buildContact({
      id: index + 1,
      first_name: "Person",
      last_name: pad(index + 1),
      company_name: `Practice ${pad(index + 1)}`,
      last_seen: new Date(Date.UTC(2025, 5, 30 - index)).toISOString(),
      status: "hot",
    }),
  );

const threeHotOneCold = [
  ...buildContactsInListOrder(3),
  buildContact({
    id: 4,
    first_name: "Cole",
    last_name: "Winter",
    status: "cold",
    last_seen: "2025-01-01T00:00:00.000Z",
  }),
];

const openList = async ({
  contacts = threeHotOneCold,
  filter = { status: "hot" },
  search = "",
  wrapGetList = (getList) => getList,
}: {
  contacts?: Contact[];
  filter?: Record<string, unknown>;
  search?: string;
  wrapGetList?: (getList: DataProvider["getList"]) => DataProvider["getList"];
} = {}) => {
  const base = createDataProvider({
    db: createCrmDb({ contacts }),
    silent: true,
  });
  const dataProvider = { ...base, getList: wrapGetList(base.getList) };
  const store = memoryStore();
  window.location.hash = `#/contacts?filter=${encodeURIComponent(
    JSON.stringify(filter),
  )}${search}`;
  const screen = await renderApp(dataProvider, store);
  return { store, screen };
};

const renderApp = (
  dataProvider: ReturnType<typeof createDataProvider>,
  store = memoryStore(),
) =>
  render(
    <StoryWrapper
      routing="hash"
      layout={Layout}
      dataProvider={dataProvider}
      store={store}
    >
      <h1>Today page</h1>
    </StoryWrapper>,
  );

const main = () => page.getByRole("main");
const section = () => page.getByRole("region", { name: "Contacts tools" });
const heading = (name: string) =>
  section().getByRole("heading", { name, exact: true });
const previous = () =>
  section().getByRole("button", { name: "Previous contact" });
const next = () => section().getByRole("button", { name: "Next contact" });
const backToTheList = () =>
  section().getByRole("link", { name: "Back to the list" });
const row = (name: RegExp) => section().getByRole("link", { name });
const rowElements = () => [
  ...document.querySelectorAll<HTMLAnchorElement>(
    '[data-region="side-section"] a[href$="/show"]',
  ),
];
const rowIds = () =>
  rowElements().map((row) =>
    Number(row.href.match(/contacts\/(\d+)\/show/)![1]),
  );
const currentIds = () =>
  rowElements().flatMap((row, index) =>
    row.getAttribute("aria-current") === "page" ? [rowIds()[index]] : [],
  );
const idsBetween = (first: number, last: number) =>
  Array.from({ length: last - first + 1 }, (_, index) => first + index);

const expectDisabled = (button: ReturnType<typeof next>, isDisabled: boolean) =>
  expect.element(button).toHaveAttribute("aria-disabled", String(isDisabled));

const openFromList = async (name: string) => {
  await main()
    .getByRole("link", { name: new RegExp(`^${name}`) })
    .click();
  await expect
    .element(main().getByRole("heading", { level: 1, name }))
    .toBeVisible();
};

describe("ContactListNavigator", () => {
  beforeEach(async () => {
    await page.viewport(1440, 960);
    return () => {
      window.location.hash = "";
    };
  });

  it.each([
    ["Hot contacts", "one status is the only filter", { status: "hot" }],
    ["Contacts", "there is no filter", {}],
    ["Filtered contacts", "there is a search", { q: "Person" }],
    [
      "Filtered contacts",
      "a second filter is applied",
      { status: "hot", "nb_tasks@gt": -1 },
    ],
  ])("names the list %j when %s", async (title, _, filter) => {
    await openList({ filter });

    await openFromList("Person 01");

    await expect.element(heading(title)).toBeVisible();
  });

  it("lists the contacts of the filtered list in its order, with the open one highlighted", async () => {
    await openList({ search: "&sort=last_seen&order=ASC&page=1&perPage=25" });

    await openFromList("Person 02");

    await expect.poll(rowIds).toEqual([3, 2, 1]);
    expect(currentIds()).toEqual([2]);
    await expect
      .element(row(/^Person 02/))
      .toHaveTextContent("P0Person 02Practice 02");
    for (const row of rowElements())
      expect(row.getBoundingClientRect().height).toBeGreaterThanOrEqual(
        MIN_ROW_HEIGHT,
      );
  });

  it("opens the next and previous contact, and stops at both ends of the list", async () => {
    await openList();
    await openFromList("Person 01");
    await expect.poll(currentIds).toEqual([1]);
    await expectDisabled(previous(), true);

    await next().click();
    await expect.poll(currentIds).toEqual([2]);
    await expect
      .element(main().getByRole("heading", { level: 1, name: "Person 02" }))
      .toBeVisible();
    await expectDisabled(previous(), false);
    await expectDisabled(next(), false);

    await next().click();
    await expect.poll(currentIds).toEqual([3]);
    await expectDisabled(next(), true);

    await previous().click();
    await expect.poll(currentIds).toEqual([2]);
  });

  it("opens the contact of a clicked row and keeps the section", async () => {
    await openList();
    await openFromList("Person 01");

    await row(/^Person 03/).click();

    await expect
      .element(main().getByRole("heading", { level: 1, name: "Person 03" }))
      .toBeVisible();
    expect(currentIds()).toEqual([3]);
    expect(rowIds()).toEqual([1, 2, 3]);
  });

  it("shows 25 contacts of a longer list and moves them with the open one", async () => {
    await openList({
      contacts: buildContactsInListOrder(30),
      search: "&sort=last_seen&order=DESC&page=1&perPage=30",
    });

    await openFromList("Person 13");
    await expect.poll(rowIds).toEqual(idsBetween(1, MAX_ROWS));

    await next().click();
    await expect.poll(currentIds).toEqual([14]);
    expect(rowIds()).toEqual(idsBetween(2, 26));

    await row(/^Person 26/).click();
    await expect.poll(currentIds).toEqual([26]);
    expect(rowIds()).toEqual(idsBetween(6, 30));
  });

  it("keeps the open contact, the buttons and the way back in sight in a long list", async () => {
    await page.viewport(1280, 800);
    await openList({
      contacts: buildContactsInListOrder(30),
      search: "&sort=last_seen&order=DESC&page=1&perPage=30",
    });

    await openFromList("Person 30");

    await expect.poll(currentIds).toEqual([30]);
    await expect.element(row(/^Person 30/)).toBeInViewport({ ratio: 1 });
    await expect.element(previous()).toBeInViewport({ ratio: 1 });
    await expect.element(backToTheList()).toBeInViewport({ ratio: 1 });
  });

  it("follows the open contact past the first 1,000 of a list, up to its last contact", async () => {
    await openList({
      contacts: buildContactsInListOrder(1021),
      search: "&sort=last_seen&order=DESC&page=40&perPage=25",
    });

    await openFromList("Person 1000");
    await expect.poll(rowIds).toEqual(idsBetween(988, 1012));
    expect(currentIds()).toEqual([1000]);

    await next().click();
    await expect.poll(currentIds).toEqual([1001]);
    await previous().click();
    await expect.poll(currentIds).toEqual([1000]);

    await row(/^Person 1012/).click();
    await expect.poll(rowIds).toEqual(idsBetween(997, 1021));
    await expectDisabled(next(), false);
    await row(/^Person 1021/).click();
    await expect.poll(currentIds).toEqual([1021]);
    await expectDisabled(next(), true);
  });

  it("keeps a contact past the first 1,000 between its neighbors when it stops matching", async () => {
    await openList({
      contacts: buildContactsInListOrder(1021),
      search: "&sort=last_seen&order=DESC&page=41&perPage=25",
    });
    await openFromList("Person 1010");
    await expect.poll(currentIds).toEqual([1010]);

    await main().getByRole("button", { name: "Status: Hot" }).first().click();
    await page.getByRole("menuitemradio", { name: "Cold" }).click();
    await expect
      .element(main().getByRole("button", { name: "Status: Cold" }).first())
      .toBeVisible();
    await next().click();
    await expect.poll(currentIds).toEqual([1011]);

    await expect.poll(rowIds).not.toContain(1010);
    await previous().click();
    await expect.poll(currentIds).toEqual([1009]);
  });

  it("keeps the search, filter, sort and page it was opened with when another tab changes the list", async () => {
    const { store } = await openList({
      filter: { status: "hot", q: "Person" },
      search: "&sort=last_seen&order=ASC&page=2&perPage=1",
    });
    await openFromList("Person 02");
    await expect.poll(rowIds).toEqual([3, 2, 1]);

    store.setItem("contacts.listParams", {
      filter: { status: "cold" },
      sort: "first_name",
      order: "DESC",
      page: 1,
      perPage: 25,
    });
    await next().click();

    await expect.poll(currentIds).toEqual([1]);
    expect(rowIds()).toEqual([3, 2, 1]);
    await expect.element(heading("Filtered contacts")).toBeVisible();

    await backToTheList().click();

    await expect.element(page.getByText("3 of 4 people")).toBeVisible();
    await expect.element(main().getByRole("searchbox")).toHaveValue("Person");
    await expect
      .element(section().getByRole("button", { name: "Hot" }))
      .toHaveAttribute("aria-pressed", "true");
    await expect
      .poll(() =>
        main()
          .getByRole("link", { name: /^Person/ })
          .elements()
          .map(({ textContent }) => textContent),
      )
      .toEqual([expect.stringContaining("Person 02")]);
  });

  it("shows no section when the contact is opened from a link", async () => {
    await openList();
    await expect
      .element(main().getByRole("link", { name: /^Person 01/ }))
      .toBeVisible();

    window.location.hash = "#/contacts/1/show";

    await expect
      .element(main().getByRole("heading", { level: 1, name: "Person 01" }))
      .toBeVisible();
    await expect.element(section()).not.toBeInTheDocument();
  });

  it("keeps a contact that stops matching highlighted in its place until the person moves on", async () => {
    const listedIds: Identifier[][] = [];
    await openList({
      wrapGetList: (getList) => async (resource, params) => {
        const result = await getList(resource, params);
        if (resource === "contacts" && params.pagination?.perPage === 1000)
          listedIds.push(result.data.map(({ id }) => id));
        return result;
      },
    });
    await openFromList("Person 02");
    await expect.poll(currentIds).toEqual([2]);

    await main().getByRole("button", { name: "Status: Hot" }).first().click();
    await page.getByRole("menuitemradio", { name: "Cold" }).click();
    await expect
      .element(main().getByRole("button", { name: "Status: Cold" }).first())
      .toBeVisible();

    await expect.poll(() => listedIds.at(-1)).toEqual([1, 3]);
    expect(currentIds()).toEqual([2]);
    expect(rowIds()).toEqual([1, 2, 3]);

    await next().click();
    await expect.poll(currentIds).toEqual([3]);
    await expect.poll(rowIds).toEqual([1, 3]);
  });

  it("holds the list's place with placeholder rows while it loads", async () => {
    let load = () => {};
    const isLoaded = new Promise<void>((resolve) => {
      load = resolve;
    });
    await openList({
      wrapGetList: (getList) => async (resource, params) => {
        if (resource === "contacts" && params.pagination?.perPage === 1000)
          await isLoaded;
        return getList(resource, params);
      },
    });
    await openFromList("Person 01");

    const status = section().getByRole("status", { name: "Loading contacts" });
    await expect.element(status).toBeVisible();
    await expect.element(heading("Hot contacts")).toBeVisible();
    await expect.element(backToTheList()).toBeVisible();
    await expectDisabled(next(), true);

    load();

    await expect.poll(rowIds).toEqual([1, 2, 3]);
    await expect.element(status).not.toBeInTheDocument();
  });

  it("offers no next contact until the open one has its place in the list", async () => {
    const { screen } = await openList();
    await openFromList("Person 03");
    await expect.poll(currentIds).toEqual([3]);
    await screen.unmount();
    const base = createDataProvider({
      db: createCrmDb({
        contacts: threeHotOneCold.map((contact) =>
          contact.id === 3 ? { ...contact, status: "cold" } : contact,
        ),
      }),
      silent: true,
    });
    let load = () => {};
    const isLoaded = new Promise<void>((resolve) => {
      load = resolve;
    });

    await renderApp({
      ...base,
      getOne: async (resource, params) => {
        if (resource === "contacts") await isLoaded;
        return base.getOne(resource, params);
      },
    });

    await expect.poll(rowIds).toEqual([1, 2]);
    await expectDisabled(next(), true);
    await expectDisabled(previous(), true);

    load();

    await expect.poll(currentIds).toEqual([3]);
    await expectDisabled(next(), true);
    await expectDisabled(previous(), false);
  });

  it("keeps Back to the list when the list fails to load", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await openList({
      wrapGetList: (getList) => async (resource, params) => {
        if (resource === "contacts" && params.pagination?.perPage === 1000)
          throw new Error("Contacts are unavailable");
        return getList(resource, params);
      },
    });
    await openFromList("Person 01");

    await expect
      .element(section().getByRole("status"), { timeout: 15_000 })
      .not.toBeInTheDocument();
    expect(rowIds()).toEqual([]);
    await expectDisabled(previous(), true);
    await expectDisabled(next(), true);
    await expect.element(backToTheList()).toBeVisible();
  });

  it("returns to the list with the same filter", async () => {
    await openList();
    await openFromList("Person 01");
    await next().click();
    await expect.poll(currentIds).toEqual([2]);

    await backToTheList().click();

    await expect.element(page.getByText("3 of 4 people")).toBeVisible();
    await expect
      .element(section().getByRole("button", { name: "Hot" }))
      .toHaveAttribute("aria-pressed", "true");
  });
});

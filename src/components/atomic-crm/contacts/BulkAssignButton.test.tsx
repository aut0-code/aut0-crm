import type { DataProvider, Identifier } from "ra-core";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";

import { createDataProvider } from "@/components/atomic-crm/providers/fakerest";
import {
  buildContact,
  buildSale,
  createCrmDb,
  StoryWrapper,
} from "@/test/StoryWrapper";
import { SideSectionSlot } from "../layout/side-section";
import { Topbar } from "../layout/Topbar";
import type { Contact } from "../types";

const ME = 0;
const MARIE = 1;
const UNASSIGNED_FILTER = { "sales_id@is": "null" };

const buildContacts = (count: number, overrides: Partial<Contact> = {}) =>
  Array.from({ length: count }, (_, index) =>
    buildContact({
      id: index + 1,
      first_name: "Lead",
      last_name: String(index + 1),
      last_seen: new Date(2026, 0, 100 - index).toISOString(),
      sales_id: null,
      tags: [],
      ...overrides,
    }),
  );

const createProvider = (contacts: Contact[]) =>
  createDataProvider({
    db: createCrmDb({
      contacts,
      sales: [
        buildSale({ id: ME }),
        buildSale({
          id: MARIE,
          first_name: "Marie",
          last_name: "Curie",
          user_id: "1",
        }),
        buildSale({
          id: 2,
          first_name: "Left",
          last_name: "Long Ago",
          user_id: "2",
          disabled: true,
        }),
      ],
    }),
    silent: true,
  });

const renderList = (
  dataProvider: DataProvider,
  {
    filter = {},
    canListMembers = true,
  }: { filter?: Record<string, unknown>; canListMembers?: boolean } = {},
) =>
  render(
    <StoryWrapper
      dataProvider={dataProvider as never}
      authProvider={{
        canAccess: async ({ resource }) =>
          canListMembers || resource !== "sales",
      }}
      initialEntries={[
        `/contacts?${new URLSearchParams({ filter: JSON.stringify(filter) })}`,
      ]}
      layout={({ children }) => (
        <div className="flex">
          <aside className="bg-sidebar-gradient text-white">
            <SideSectionSlot />
          </aside>
          <main className="min-w-0 flex-1">
            <Topbar />
            {children}
          </main>
        </div>
      )}
    >
      {null}
    </StoryWrapper>,
  );

type Screen = Awaited<ReturnType<typeof renderList>>;

const select = async (screen: Screen, ids: number[]) => {
  for (const id of ids) {
    await screen
      .getByRole("checkbox", { name: `Select Lead ${id}`, exact: true })
      .click();
  }
};

const readListedNames = (screen: Screen) =>
  screen
    .getByRole("checkbox", { name: /^Select Lead/ })
    .elements()
    .map(({ ariaLabel }) => ariaLabel?.replace("Select ", ""));

const assignTo = async (screen: Screen, name: string) => {
  await screen.getByRole("button", { name: "Assign", exact: true }).click();
  await screen.getByRole("menuitem", { name, exact: true }).click();
};

const readContact = async (dataProvider: DataProvider, id: Identifier) =>
  (await dataProvider.getOne<Contact>("contacts", { id })).data;

const readOwners = async (dataProvider: DataProvider, ids: number[]) =>
  Promise.all(
    ids.map(async (id) => (await readContact(dataProvider, id)).sales_id),
  );

const failUpdatesOf = (dataProvider: DataProvider, failingId: number) => {
  let isFailing = true;
  const update: DataProvider["update"] = (resource, params) =>
    isFailing && params.id === failingId
      ? Promise.reject(new Error("Synthetic failure"))
      : dataProvider.update(resource, params);
  return {
    dataProvider: { ...dataProvider, update } as DataProvider,
    recover: () => {
      isFailing = false;
    },
  };
};

const holdUpdatesOf = (dataProvider: DataProvider, heldId: number) => {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const update: DataProvider["update"] = async (resource, params) => {
    if (params.id === heldId) await released;
    return dataProvider.update(resource, params);
  };
  return { dataProvider: { ...dataProvider, update } as DataProvider, release };
};

const readSelectedNames = (screen: Screen) =>
  screen
    .getByRole("checkbox", { name: /^Select Lead/, checked: true })
    .elements()
    .map(({ ariaLabel }) => ariaLabel?.replace("Select ", ""));

describe("assigning the selected contacts", () => {
  beforeEach(async () => {
    await page.viewport(1280, 800);
    return () => vi.restoreAllMocks();
  });

  it("offers Me, then active teammates, then Nobody, between Add tag and Export", async () => {
    const screen = await renderList(createProvider(buildContacts(2)));
    await select(screen, [1]);

    const labels = screen
      .getByRole("toolbar")
      .getByRole("button")
      .elements()
      .map((button) => button.textContent);
    await screen.getByRole("button", { name: "Assign", exact: true }).click();

    expect(labels).toEqual(["Add tag", "Assign", "Export", "Delete", ""]);
    await expect
      .poll(() =>
        screen
          .getByRole("menuitem")
          .elements()
          .map((item) => item.textContent),
      )
      .toEqual(["Me", "Marie Curie", "Nobody"]);
  });

  it("offers only Me and Nobody to a member who cannot list the others", async () => {
    const dataProvider = createProvider(buildContacts(1));
    const screen = await renderList(dataProvider, { canListMembers: false });
    await select(screen, [1]);

    await screen.getByRole("button", { name: "Assign", exact: true }).click();
    await expect.element(screen.getByRole("menuitem").first()).toBeVisible();

    expect(
      screen
        .getByRole("menuitem")
        .elements()
        .map((item) => item.textContent),
    ).toEqual(["Me", "Nobody"]);
  });

  it("assigns three selected contacts to a teammate and they leave the Unassigned list", async () => {
    const dataProvider = createProvider(buildContacts(4));
    const screen = await renderList(dataProvider);
    await screen
      .getByRole("region", { name: "Contacts tools" })
      .getByRole("button", { name: "Unassigned" })
      .click();
    await expect.poll(() => readListedNames(screen)).toHaveLength(4);
    await select(screen, [1, 2, 3]);

    await assignTo(screen, "Marie Curie");

    await expect
      .element(screen.getByText("Account manager updated for 3 contacts"))
      .toBeInTheDocument();
    await expect.poll(() => readListedNames(screen)).toEqual(["Lead 4"]);
    await expect.element(screen.getByRole("toolbar")).not.toBeInTheDocument();
    expect(await readOwners(dataProvider, [1, 2, 3, 4])).toEqual([
      MARIE,
      MARIE,
      MARIE,
      null,
    ]);
  });

  it("removes the owner with the keyboard alone", async () => {
    const dataProvider = createProvider(buildContacts(1, { sales_id: MARIE }));
    const screen = await renderList(dataProvider);
    await select(screen, [1]);

    const trigger = screen.getByRole("button", { name: "Assign", exact: true });
    (trigger.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect
      .element(screen.getByRole("menuitem", { name: "Marie Curie" }))
      .toBeVisible();
    await userEvent.keyboard("{End}{Enter}");

    await expect.poll(() => readOwners(dataProvider, [1])).toEqual([null]);
  });

  it("assigns every page after Select all", async () => {
    const dataProvider = createProvider(buildContacts(30));
    const screen = await renderList(dataProvider);
    await screen.getByRole("checkbox", { name: "Select all contacts" }).click();
    await screen.getByRole("button", { name: "Select all" }).click();
    await expect.element(screen.getByText("30 selected")).toBeVisible();

    await assignTo(screen, "Me");

    await expect
      .element(screen.getByText("Account manager updated for 30 contacts"))
      .toBeInTheDocument();
    const { total } = await dataProvider.getList("contacts", {
      filter: { sales_id: ME },
      pagination: { page: 1, perPage: 1 },
      sort: { field: "id", order: "ASC" },
    });
    expect(total).toBe(30);
  });

  it("reports both counts and keeps only the failed contact selected when one of three updates fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { dataProvider, recover } = failUpdatesOf(
      createProvider(buildContacts(3)),
      2,
    );
    const screen = await renderList(dataProvider, {
      filter: UNASSIGNED_FILTER,
    });
    await select(screen, [1, 2, 3]);

    await assignTo(screen, "Marie Curie");

    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("2 assigned, 1 could not be assigned.");
    await expect.element(screen.getByText("1 selected")).toBeVisible();
    await expect
      .element(screen.getByRole("checkbox", { name: "Select Lead 2" }))
      .toBeChecked();
    await expect
      .element(screen.getByRole("button", { name: "Assign", exact: true }))
      .toHaveFocus();
    expect(await readOwners(dataProvider, [1, 2, 3])).toEqual([
      MARIE,
      null,
      MARIE,
    ]);

    recover();
    await screen.getByRole("button", { name: "Try again" }).click();

    await expect
      .element(screen.getByText("Account manager updated for 1 contact"))
      .toBeInTheDocument();
    await expect.element(screen.getByRole("toolbar")).not.toBeInTheDocument();
    expect(await readOwners(dataProvider, [2])).toEqual([MARIE]);
  });

  it("drops the failure message once the selection changes", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { dataProvider } = failUpdatesOf(createProvider(buildContacts(3)), 2);
    const screen = await renderList(dataProvider);
    await select(screen, [1, 2]);
    await assignTo(screen, "Marie Curie");
    await expect.element(screen.getByRole("alert")).toBeVisible();

    await select(screen, [3]);

    await expect.element(screen.getByText("2 selected")).toBeVisible();
    await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  });

  describe("when a later assignment succeeds after a partial failure", () => {
    const failToAssignLead2ToMarie = async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const { dataProvider, recover } = failUpdatesOf(
        createProvider(buildContacts(4)),
        2,
      );
      const screen = await renderList(dataProvider);
      await select(screen, [1, 2, 3]);
      await assignTo(screen, "Marie Curie");
      await expect.element(screen.getByRole("alert")).toBeVisible();
      recover();
      return { dataProvider, screen };
    };

    const expectNoRetryForLead2 = async (screen: Screen) => {
      await expect.poll(() => readSelectedNames(screen)).toEqual(["Lead 2"]);
      await expect.element(screen.getByText("1 selected")).toBeVisible();
      await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
      await expect
        .element(screen.getByRole("button", { name: "Try again" }))
        .not.toBeInTheDocument();
    };

    it("does not offer the old retry when the contact given to someone else is selected again", async () => {
      const { dataProvider, screen } = await failToAssignLead2ToMarie();
      await assignTo(screen, "Me");
      await expect.element(screen.getByRole("toolbar")).not.toBeInTheDocument();

      await select(screen, [2]);

      await expectNoRetryForLead2(screen);
      expect(await readOwners(dataProvider, [1, 2, 3])).toEqual([
        MARIE,
        ME,
        MARIE,
      ]);
    });

    it("does not offer the retry again once it succeeded", async () => {
      const { screen } = await failToAssignLead2ToMarie();
      await screen.getByRole("button", { name: "Try again" }).click();
      await expect.element(screen.getByRole("toolbar")).not.toBeInTheDocument();

      await select(screen, [2]);

      await expectNoRetryForLead2(screen);
    });

    it("does not offer the old retry after assigning it together with another contact", async () => {
      const { dataProvider, screen } = await failToAssignLead2ToMarie();
      await select(screen, [4]);
      await assignTo(screen, "Me");
      await expect.element(screen.getByRole("toolbar")).not.toBeInTheDocument();

      await select(screen, [2]);

      await expectNoRetryForLead2(screen);
      expect(await readOwners(dataProvider, [2, 4])).toEqual([ME, ME]);
    });
  });

  it("retries with the latest chosen owner when a later assignment fails too", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { dataProvider, recover } = failUpdatesOf(
      createProvider(buildContacts(3)),
      2,
    );
    const screen = await renderList(dataProvider);
    await select(screen, [1, 2, 3]);
    await assignTo(screen, "Marie Curie");
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("2 assigned, 1 could not be assigned.");

    await assignTo(screen, "Me");
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("0 assigned, 1 could not be assigned.");
    recover();
    await screen.getByRole("button", { name: "Try again" }).click();

    await expect
      .poll(() => readOwners(dataProvider, [1, 2, 3]))
      .toEqual([MARIE, ME, MARIE]);
  });

  describe("when the selection changes before the assignment ends", () => {
    it("keeps a contact selected meanwhile, and retries only the failed one", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const failing = failUpdatesOf(createProvider(buildContacts(4)), 2);
      const { dataProvider, release } = holdUpdatesOf(failing.dataProvider, 2);
      const screen = await renderList(dataProvider);
      await select(screen, [1, 2, 3]);
      await assignTo(screen, "Marie Curie");

      await select(screen, [4]);
      release();

      await expect
        .element(screen.getByRole("alert"))
        .toHaveTextContent("2 assigned, 1 could not be assigned.");
      expect(readSelectedNames(screen)).toEqual(["Lead 2", "Lead 4"]);

      failing.recover();
      await screen.getByRole("button", { name: "Try again" }).click();

      await expect
        .element(screen.getByText("Account manager updated for 1 contact"))
        .toBeInTheDocument();
      await expect.poll(() => readSelectedNames(screen)).toEqual(["Lead 4"]);
      await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
      expect(await readOwners(dataProvider, [1, 2, 3, 4])).toEqual([
        MARIE,
        MARIE,
        MARIE,
        null,
      ]);
    });

    it("keeps a contact selected meanwhile when every update succeeds", async () => {
      const { dataProvider, release } = holdUpdatesOf(
        createProvider(buildContacts(4)),
        2,
      );
      const screen = await renderList(dataProvider);
      await select(screen, [1, 2, 3]);
      await assignTo(screen, "Marie Curie");

      await select(screen, [4]);
      release();

      await expect
        .element(screen.getByText("Account manager updated for 3 contacts"))
        .toBeInTheDocument();
      await expect.poll(() => readSelectedNames(screen)).toEqual(["Lead 4"]);
      expect(await readOwners(dataProvider, [4])).toEqual([null]);
    });

    it("still reports the failure after the selection was cleared", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const { dataProvider, release } = holdUpdatesOf(
        failUpdatesOf(createProvider(buildContacts(3)), 2).dataProvider,
        2,
      );
      const screen = await renderList(dataProvider);
      await select(screen, [1, 2, 3]);
      await assignTo(screen, "Marie Curie");

      await screen.getByRole("button", { name: "Clear selection" }).click();
      await expect.element(screen.getByRole("toolbar")).not.toBeInTheDocument();
      release();

      await expect
        .element(screen.getByRole("alert"))
        .toHaveTextContent("2 assigned, 1 could not be assigned.");
      expect(readSelectedNames(screen)).toEqual(["Lead 2"]);
    });

    it("keeps a contact selected after leaving the list and coming back", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const { dataProvider, release } = holdUpdatesOf(
        failUpdatesOf(createProvider(buildContacts(4)), 2).dataProvider,
        2,
      );
      const screen = await renderList(dataProvider);
      await select(screen, [1, 2, 3]);
      await assignTo(screen, "Marie Curie");

      await screen.getByRole("link", { name: /^Lead 4/ }).click();
      await expect
        .element(screen.getByRole("heading", { level: 1, name: "Lead 4" }))
        .toBeVisible();
      await screen.getByRole("link", { name: "Contacts", exact: true }).click();
      await select(screen, [4]);
      release();

      await expect
        .poll(() => readSelectedNames(screen))
        .toEqual(["Lead 2", "Lead 4"]);
    });
  });

  it("keeps tags and status another session changed before the assignment", async () => {
    const dataProvider = createProvider(buildContacts(1, { status: "cold" }));
    const screen = await renderList(dataProvider);
    await select(screen, [1]);
    const loaded = await readContact(dataProvider, 1);
    await dataProvider.update("contacts", {
      id: 1,
      data: { tags: [7], status: "hot", title: "Surgeon" },
      previousData: loaded,
    });

    await assignTo(screen, "Marie Curie");

    await expect.poll(() => readOwners(dataProvider, [1])).toEqual([MARIE]);
    expect(await readContact(dataProvider, 1)).toEqual({
      ...loaded,
      tags: [7],
      status: "hot",
      title: "Surgeon",
      sales_id: MARIE,
    });
  });
});

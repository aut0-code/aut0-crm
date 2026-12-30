import {
  HttpError,
  ResourceContextProvider,
  memoryStore,
  type DataProvider,
  type Store,
} from "ra-core";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";
import {
  StoryWrapper,
  buildCompany,
  buildDeal,
  createCrmDb,
} from "@/test/StoryWrapper";

import { createDataProvider } from "../providers/fakerest";
import {
  CONFIGURATION_STORE_KEY,
  type ConfigurationContextValue,
} from "../root/ConfigurationContext";
import { defaultConfiguration } from "../root/defaultConfiguration";
import type { Deal } from "../types";
import DealList from "./DealList";

import {
  AdminAccountManagerFilter,
  NonAdminAccountManagerFilter,
  RequiredFieldsOnly,
} from "./DealList.stories";
import { WithDeletedContact } from "./DealShow.stories";

describe("DealList", () => {
  beforeAll(() => {
    page.viewport(1600, 900);
  });

  it("lets an admin filter the board by account manager instead of only-mine", async () => {
    const screen = await render(<AdminAccountManagerFilter />);

    await expect.element(screen.getByText("Acme - Jane deal")).toBeVisible();
    await expect.element(screen.getByText("Acme - Marie deal")).toBeVisible();
    await expect
      .element(screen.getByText("Only deals I manage"))
      .not.toBeInTheDocument();

    await screen.getByRole("combobox", { name: "Account manager" }).click();
    await screen.getByRole("option", { name: "Marie Curie" }).click();

    await expect
      .element(screen.getByText("Acme - Jane deal"))
      .not.toBeInTheDocument();

    const clearButton = screen.getByRole("button", { name: "Clear value" });
    await clearButton.element().focus();
    await userEvent.keyboard("{Enter}");

    await expect.element(screen.getByText("Acme - Jane deal")).toBeVisible();
    await expect.element(screen.getByText("Acme - Marie deal")).toBeVisible();
  });

  it.each(["/deals", "/deals/1/show", "/deals/1"])(
    "shows a deal that only has the fields the database requires at %s",
    async (path) => {
      const screen = await render(<RequiredFieldsOnly path={path} />);

      await expect.element(screen.getByText(/Acme deal/).first()).toBeVisible();
    },
  );

  it("explains a deal whose estimate numbers the database refuses", async () => {
    const screen = await render(
      <StoryWrapper
        data={{ companies: [buildCompany()], deals: [buildDeal()] }}
        dataProvider={{
          update: async () => {
            throw new HttpError("invalid deal estimate", 400, {
              hint: "crm_deal_estimate_invalid",
            });
          },
        }}
        initialEntries={["/deals/1"]}
      >
        {null}
      </StoryWrapper>,
    );

    await screen.getByLabelText("Fee (% of wins)").fill("15");
    await screen.getByRole("button", { name: "Save" }).click();

    await expect
      .element(screen.getByText(/the fee and win rate must be from 0 to 100/))
      .toBeVisible();
  });

  it("shows no estimate for an old amount of 0", async () => {
    const screen = await render(
      <StoryWrapper
        data={{
          companies: [buildCompany()],
          deals: [buildDeal({ amount: 0, categories: [] })],
        }}
        initialEntries={["/deals/1/show"]}
      >
        {null}
      </StoryWrapper>,
    );

    const deal = screen.getByRole("dialog");
    await expect
      .element(deal.getByText("Stage", { exact: true }))
      .toBeVisible();
    await expect
      .element(deal.getByText("Yearly estimate"))
      .not.toBeInTheDocument();
  });

  it("shows an estimate of $0 worked out from all four numbers", async () => {
    const screen = await render(
      <StoryWrapper
        data={{
          companies: [buildCompany()],
          deals: [
            buildDeal({
              amount: 0,
              cases_per_month: 60,
              win_rate_percent: 0,
              average_award: 1200,
              fee_percent: 15,
            }),
          ],
        }}
        initialEntries={["/deals/1/show"]}
      >
        {null}
      </StoryWrapper>,
    );

    const deal = screen.getByRole("dialog");
    await expect.element(deal.getByText("Yearly estimate")).toBeVisible();
    await expect.element(deal.getByText(/^\$0/)).toBeVisible();
  });

  it("shows the number of deals per stage and of existing participants per deal", async () => {
    const screen = await render(<WithDeletedContact path="/deals" />);

    const initial = screen.getByRole("region", { name: "Initial" });
    await expect.element(initial.getByText("1 deal")).toBeVisible();
    await expect.element(initial.getByText("2 participants")).toBeVisible();
    await expect
      .element(screen.getByRole("region", { name: "Won" }).getByText("0 deals"))
      .toBeVisible();
  });

  it("never presents a partial stage count as the total when the board is truncated", async () => {
    const screen = await render(
      <StoryWrapper
        data={{
          companies: [buildCompany()],
          deals: [
            buildDeal({ id: 1, stage: "won", index: 0 }),
            ...Array.from({ length: 100 }, (_, i) =>
              buildDeal({ id: i + 2, stage: "initial", index: i + 1 }),
            ),
          ],
        }}
        initialEntries={["/deals"]}
      >
        {null}
      </StoryWrapper>,
    );

    const initial = screen.getByRole("region", { name: "Initial" });
    const won = screen.getByRole("region", { name: "Won" });
    await expect.element(initial.getByText(/^100 deals/)).toBeVisible();
    await expect
      .element(won.getByText("0 deals", { exact: true }))
      .not.toBeInTheDocument();
    await expect.element(won.getByText("0 deals shown")).toBeVisible();
    await expect.element(initial.getByText("100 deals shown")).toBeVisible();
    await expect
      .element(screen.getByText(/^Showing 100 of 101 deals/))
      .toBeVisible();
  });

  it("shows plain stage counts when every deal fits on the board", async () => {
    const screen = await render(
      <StoryWrapper
        data={{
          companies: [buildCompany()],
          deals: [
            buildDeal({ id: 1, stage: "won", index: 0 }),
            ...Array.from({ length: 99 }, (_, i) =>
              buildDeal({ id: i + 2, stage: "initial", index: i + 1 }),
            ),
          ],
        }}
        initialEntries={["/deals"]}
      >
        {null}
      </StoryWrapper>,
    );

    await expect
      .element(
        screen
          .getByRole("region", { name: "Initial" })
          .getByText("99 deals", { exact: true }),
      )
      .toBeVisible();
    await expect
      .element(
        screen
          .getByRole("region", { name: "Won" })
          .getByText("1 deal", { exact: true }),
      )
      .toBeVisible();
    await expect.element(screen.getByText(/^Showing/)).not.toBeInTheDocument();
  });

  it("offers Retry instead of the empty board when the deals do not load", async () => {
    const dataProvider = createDataProvider({
      db: createCrmDb({ companies: [buildCompany()], deals: [buildDeal()] }),
      latency: 0,
      silent: true,
    });
    let isOffline = true;
    const getList = ((resource, params) =>
      isOffline && resource === "deals"
        ? Promise.reject(new Error("Offline"))
        : dataProvider.getList(resource, params)) as DataProvider["getList"];
    const screen = await render(
      <StoryWrapper
        dataProvider={{ ...dataProvider, getList }}
        initialEntries={["/deals"]}
      >
        {null}
      </StoryWrapper>,
    );
    const alert = screen
      .getByRole("alert")
      .filter({ hasText: "Deals could not be loaded." });
    await expect.element(alert).toBeVisible();
    await expect
      .element(screen.getByText("No deals found"))
      .not.toBeInTheDocument();

    isOffline = false;
    await alert.getByRole("button", { name: "Retry" }).click();

    await expect.element(screen.getByText(/Acme deal/)).toBeVisible();
    await expect.element(alert).not.toBeInTheDocument();
  });

  it("keeps the only-mine switch for a user who is not an admin", async () => {
    const screen = await render(<NonAdminAccountManagerFilter />);

    await expect.element(screen.getByText("Only deals I manage")).toBeVisible();
    await expect
      .element(screen.getByRole("combobox", { name: "Account manager" }))
      .not.toBeInTheDocument();
  });
});

describe("moving a card on the board", () => {
  const renderBoard = async (
    deals: Deal[],
    {
      refuseStageWrites = false,
      store,
      getConfiguration,
    }: {
      refuseStageWrites?: boolean;
      store?: Store;
      getConfiguration?: () => Promise<ConfigurationContextValue>;
    } = {},
  ) => {
    await page.viewport(1600, 900);
    const dataProvider = createDataProvider({
      db: createCrmDb({ companies: [buildCompany()], deals }),
      latency: 0,
      silent: true,
    });
    const update = ((resource, params) =>
      refuseStageWrites && params.data.stage
        ? Promise.reject(new Error("invalid deal stage transition"))
        : dataProvider.update(resource, params)) as DataProvider["update"];
    const screen = await render(
      <StoryWrapper
        dataProvider={{
          ...dataProvider,
          update,
          ...(getConfiguration && { getConfiguration }),
        }}
        store={store}
      >
        <ResourceContextProvider value="deals">
          <DealList />
        </ResourceContextProvider>
      </StoryWrapper>,
    );

    const readBoard = () =>
      Object.fromEntries(
        [
          ...document.querySelectorAll<HTMLElement>("[data-rfd-droppable-id]"),
        ].map((column) => [
          column.dataset.rfdDroppableId,
          [...column.querySelectorAll("[data-rfd-draggable-id]")].map((card) =>
            Number(card.getAttribute("data-rfd-draggable-id")),
          ),
        ]),
      );
    const readStoredDeals = async () => {
      const { data } = await dataProvider.getList<Deal>("deals", {
        filter: {},
        pagination: { page: 1, perPage: 10 },
        sort: { field: "id", order: "ASC" },
      });
      return data.map(({ id, stage, index }) => [id, stage, index]);
    };
    const drag = async (id: number, keys: string) => {
      const card = document.querySelector<HTMLElement>(
        `[data-rfd-drag-handle-draggable-id="${id}"]`,
      )!;
      card.focus();
      await userEvent.keyboard(`[Space]${keys}[Space]`);
    };

    await expect
      .poll(() => Object.values(readBoard()).flat())
      .toHaveLength(deals.length);
    return { screen, readBoard, readStoredDeals, drag };
  };

  const discussedDeals = [
    buildDeal({ id: 1, stage: "in-discussion", index: 0 }),
    buildDeal({ id: 2, stage: "in-discussion", index: 1 }),
  ];

  it.each([
    {
      name: "Lost",
      keys: "{ArrowRight}{ArrowRight}",
      why: /use Mark won .* or Mark lost with a reason/,
    },
    {
      name: "Won",
      keys: "{ArrowRight}",
      why: /use Mark won with a signature date/,
    },
    { name: "Initial", keys: "{ArrowLeft}", why: /earlier stage/ },
  ])(
    "changes no deal and says why when a discussed deal is dropped on $name",
    async ({ keys, why }) => {
      const { screen, readBoard, readStoredDeals, drag } =
        await renderBoard(discussedDeals);

      await drag(1, keys);

      await expect.element(screen.getByText(why)).toBeVisible();
      expect(readBoard()).toMatchObject({
        initial: [],
        "in-discussion": [1, 2],
        won: [],
        lost: [],
      });
      expect(await readStoredDeals()).toEqual([
        [1, "in-discussion", 0],
        [2, "in-discussion", 1],
      ]);
    },
  );

  it("puts the card back and leaves the other deals alone when the server refuses a move", async () => {
    const { screen, readBoard, readStoredDeals, drag } = await renderBoard(
      [
        buildDeal({ id: 1, stage: "initial", index: 0 }),
        buildDeal({ id: 2, stage: "initial", index: 1 }),
        buildDeal({ id: 3, stage: "in-discussion", index: 0 }),
      ],
      { refuseStageWrites: true },
    );

    await drag(1, "{ArrowRight}");

    await expect.element(screen.getByText(/deal not moved/i)).toBeVisible();
    await expect
      .poll(readBoard)
      .toMatchObject({ initial: [1, 2], "in-discussion": [3] });
    expect(await readStoredDeals()).toEqual([
      [1, "initial", 0],
      [2, "initial", 1],
      [3, "in-discussion", 0],
    ]);
  });

  it("saves a move from Initial to In discussion", async () => {
    const { readBoard, readStoredDeals, drag } = await renderBoard([
      buildDeal({ id: 1, stage: "initial", index: 0 }),
      buildDeal({ id: 2, stage: "initial", index: 1 }),
    ]);

    await drag(1, "{ArrowRight}");

    await expect.poll(readStoredDeals).toEqual([
      [1, "in-discussion", 1],
      [2, "initial", 0],
    ]);
    expect(readBoard()).toMatchObject({ initial: [2], "in-discussion": [1] });
  });

  it("saves a card dropped with the pointer on an empty column at phone width", async () => {
    const { screen, readStoredDeals } = await renderBoard([
      buildDeal({ id: 1, stage: "initial", index: 0 }),
    ]);
    await page.viewport(390, 844);
    await expect.element(screen.getByText("0 participants")).toBeVisible();

    await userEvent.dragAndDrop(
      screen.getByRole("button", { name: /Acme deal/ }),
      screen.getByRole("region", { name: "In discussion" }),
      {
        sourcePosition: { x: 130, y: 20 },
        targetPosition: { x: 10, y: 100 },
        steps: 10,
      },
    );

    await expect.poll(readStoredDeals).toEqual([[1, "in-discussion", 1]]);
  });

  it("shows migrated deals under their own stage when the browser cached the old stages and the settings do not load", async () => {
    await page.viewport(1600, 900);
    const store = memoryStore({
      [CONFIGURATION_STORE_KEY]: {
        ...defaultConfiguration,
        dealStages: [
          { value: "opportunity", label: "Opportunity" },
          { value: "proposal-sent", label: "Proposal Sent" },
          { value: "in-negociation", label: "In Negotiation" },
          { value: "won", label: "Won" },
          { value: "lost", label: "Lost" },
          { value: "delayed", label: "Delayed" },
        ],
      },
    });

    const { readBoard } = await renderBoard(
      [
        buildDeal({ id: 1, stage: "initial" }),
        buildDeal({ id: 2, stage: "in-discussion" }),
      ],
      {
        store,
        getConfiguration: () => Promise.reject(new Error("Offline")),
      },
    );

    expect(readBoard()).toEqual({
      initial: [1],
      "in-discussion": [2],
      won: [],
      lost: [],
    });
  });

  it("saves a new order inside a column", async () => {
    const { readBoard, readStoredDeals, drag } =
      await renderBoard(discussedDeals);

    await drag(2, "{ArrowUp}");

    await expect.poll(readStoredDeals).toEqual([
      [1, "in-discussion", 1],
      [2, "in-discussion", 0],
    ]);
    expect(readBoard()).toMatchObject({ "in-discussion": [2, 1] });
  });

  // A deal keeps its position when its stage changes outside the board, so it
  // can tie with a card of its new column or leave a gap there.
  it.each([
    {
      name: "reorders a card upwards past tied cards",
      deals: [
        buildDeal({ id: 1, stage: "lost", index: 0 }),
        buildDeal({ id: 2, stage: "lost", index: 1 }),
        buildDeal({ id: 3, stage: "lost", index: 0 }),
      ],
      before: { lost: [1, 3, 2] },
      move: { id: 2, keys: "{ArrowUp}" },
      after: { lost: [1, 2, 3] },
    },
    {
      name: "reorders a card downwards past tied cards",
      deals: [
        buildDeal({ id: 1, stage: "lost", index: 0 }),
        buildDeal({ id: 2, stage: "lost", index: 0 }),
        buildDeal({ id: 3, stage: "lost", index: 0 }),
      ],
      before: { lost: [1, 2, 3] },
      move: { id: 1, keys: "{ArrowDown}" },
      after: { lost: [2, 1, 3] },
    },
    {
      name: "reorders cards that never had a position",
      deals: [1, 2, 3].map((id) => ({
        ...buildDeal({ id, stage: "initial" }),
        index: null as unknown as number,
      })),
      before: { initial: [1, 2, 3] },
      move: { id: 3, keys: "{ArrowUp}" },
      after: { initial: [1, 3, 2] },
    },
    {
      name: "moves a card between columns that both have tied cards",
      deals: [
        buildDeal({ id: 1, stage: "initial", index: 1 }),
        buildDeal({ id: 2, stage: "initial", index: 2 }),
        buildDeal({ id: 3, stage: "initial", index: 1 }),
        buildDeal({ id: 4, stage: "in-discussion", index: 0 }),
        buildDeal({ id: 5, stage: "in-discussion", index: 0 }),
      ],
      before: { initial: [1, 3, 2], "in-discussion": [4, 5] },
      move: { id: 1, keys: "{ArrowRight}{ArrowDown}" },
      after: { initial: [3, 2], "in-discussion": [4, 1, 5] },
    },
    {
      name: "drops a card last in a column that has a gap",
      deals: [
        buildDeal({ id: 1, stage: "initial", index: 0 }),
        buildDeal({ id: 2, stage: "in-discussion", index: 0 }),
        buildDeal({ id: 3, stage: "in-discussion", index: 12 }),
      ],
      before: { initial: [1], "in-discussion": [2, 3] },
      move: { id: 1, keys: "{ArrowRight}{ArrowDown}{ArrowDown}" },
      after: { initial: [], "in-discussion": [2, 3, 1] },
    },
  ])("$name", async ({ deals, before, move, after }) => {
    const { readBoard, readStoredDeals, drag } = await renderBoard(deals);
    expect(readBoard()).toMatchObject(before);
    const readStoredOrder = async () => {
      const stored = await readStoredDeals();
      return Object.fromEntries(
        Object.keys(after).map((stage) => [
          stage,
          stored
            .filter((deal) => deal[1] === stage)
            .sort((a, b) => Number(a[2]) - Number(b[2]))
            .map(([id]) => id),
        ]),
      );
    };

    await drag(move.id, move.keys);

    await expect.poll(readStoredOrder).toEqual(after);
    await expect.poll(readBoard).toMatchObject(after);
    const positions = (await readStoredDeals()).map(
      ([, stage, index]) => `${stage} ${index}`,
    );
    expect(new Set(positions).size).toBe(positions.length);
  });
});

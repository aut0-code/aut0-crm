import {
  HttpError,
  ResourceContextProvider,
  memoryStore,
  type DataProvider,
  type Store,
} from "ra-core";
import { render } from "vitest-browser-react";
import { page, userEvent, type Locator } from "vitest/browser";
import {
  StoryWrapper,
  buildCompany,
  buildDeal,
  createCrmDb,
} from "@/test/StoryWrapper";

import parityData from "../../../../docs/design/crm-redesign/parity-data.json";
import { Layout } from "../layout/Layout";
import { createDataProvider } from "../providers/fakerest";
import { DEFAULT_USER } from "../providers/fakerest/authProvider";
import type { Db } from "../providers/fakerest/dataGenerator/types";
import {
  CONFIGURATION_STORE_KEY,
  type ConfigurationContextValue,
} from "../root/ConfigurationContext";
import {
  defaultConfiguration,
  defaultDealStages,
} from "../root/defaultConfiguration";
import type { Deal } from "../types";
import DealList from "./DealList";

import {
  ArchivedDeals,
  OwnerFilter,
  RequiredFieldsOnly,
} from "./DealList.stories";
import { WithDeletedContact } from "./DealShow.stories";

const getRegion = (name: string) =>
  document.querySelector<HTMLElement>(`[data-region="${name}"]`)!;

const parityCompanies = parityData.companies.map(({ name }, id) =>
  buildCompany({ id, name }),
);
type ParityDeal = Partial<Deal> & {
  company: string;
  sales: string;
  estimate?: Partial<Deal>;
};
const OTHER_OWNER_ID = 1;
const parityDeals = (parityData.deals as ParityDeal[]).map(
  ({ company, sales, estimate, ...deal }, id) =>
    buildDeal({
      ...deal,
      ...estimate,
      id,
      company_id: parityData.companies.findIndex(({ key }) => key === company),
      sales_id: sales === parityData.viewer ? DEFAULT_USER.id : OTHER_OWNER_ID,
    }),
);

const parityCategories = [
  { value: "Practice pilot", label: "Practice pilot" },
  { value: "Group rollout", label: "Group rollout" },
];

const renderCards = async (
  deals: Deal[],
  {
    now = parityData.now,
    layout,
  }: { now?: string; layout?: typeof Layout } = {},
) => {
  vi.setSystemTime(now);
  await page.viewport(1440, 920);
  const screen = await render(
    <StoryWrapper
      data={{
        companies: parityCompanies,
        configuration: [
          { id: 1, config: { dealCategories: parityCategories } },
        ] as unknown as Db["configuration"],
        deals,
      }}
      initialEntries={["/deals"]}
      layout={layout}
    >
      {null}
    </StoryWrapper>,
  );
  await expect
    .poll(() => document.querySelectorAll("[data-rfd-draggable-id]").length)
    .toBe(deals.length);
  const getCard = (name: string) =>
    screen.getByRole("button", { name: new RegExp(`^${name}`) });
  return { screen, getCard };
};

describe("DealList", () => {
  beforeAll(() => {
    page.viewport(1600, 900);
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

    const fee = screen.getByLabelText("Fee, % of wins");
    await fee.fill("17");
    // A DOM click: the message closes by itself, sometimes before the browser confirms a
    // pointer click.
    const save = screen.getByRole("button", { name: "Save" });
    await expect.element(save).toBeEnabled();
    (save.element() as HTMLButtonElement).click();

    await expect
      .element(screen.getByText(/the fee and win rate must be from 0 to 100/))
      .toBeVisible();
    await expect
      .element(screen.getByRole("dialog", { name: "Edit deal" }))
      .toBeVisible();
    await expect.element(fee).toHaveValue(17);
  });

  it("returns from the edit form to the deal on Cancel", async () => {
    const screen = await render(
      <StoryWrapper
        data={{ companies: [buildCompany()], deals: [buildDeal()] }}
        initialEntries={["/deals/1"]}
      >
        {null}
      </StoryWrapper>,
    );

    await screen
      .getByRole("dialog", { name: "Edit deal" })
      .getByRole("button", { name: "Cancel" })
      .click();

    await expect
      .element(screen.getByRole("dialog", { name: "Acme deal" }))
      .toBeVisible();
  });

  it("shows no estimate for an old amount of 0", async () => {
    const screen = await render(
      <StoryWrapper
        data={{
          companies: [buildCompany()],
          deals: [buildDeal({ amount: 0, categories: [] })],
        }}
        initialEntries={["/deals"]}
      >
        {null}
      </StoryWrapper>,
    );

    const card = screen.getByRole("button", { name: /Acme deal/ });
    await expect.element(card.getByText("No estimate yet")).toBeVisible();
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
        initialEntries={["/deals"]}
      >
        {null}
      </StoryWrapper>,
    );

    const card = screen.getByRole("button", { name: /Acme deal/ });
    await expect.element(card.getByText("Est. $0 a year")).toBeVisible();
  });

  it("shows the number of deals per stage", async () => {
    const screen = await render(<WithDeletedContact path="/deals" />);

    const initial = screen.getByRole("region", { name: "Initial" });
    await expect.element(initial.getByText("1 deal")).toBeVisible();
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
    const title = page.elementLocator(getRegion("title"));
    await expect
      .element(title.getByText("101 deals", { exact: true }))
      .toBeVisible();
    await expect.element(title.getByText(/still open/)).not.toBeInTheDocument();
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
    expect(getRegion("title").querySelector("p")).toBeNull();

    isOffline = false;
    await alert.getByRole("button", { name: "Retry" }).click();

    await expect.element(screen.getByText(/Acme deal/)).toBeVisible();
    await expect.element(alert).not.toBeInTheDocument();
  });
});

describe("deal cards", () => {
  const readLines = (card: Locator) =>
    [...card.element().querySelectorAll("*")]
      .filter((node) => node.childElementCount === 0 && node.textContent)
      .map((node) => node.textContent);

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    {
      name: "Bayline group rollout",
      progress: "Progress: Initial, step 1 of 5",
      lines: ["Bayline Surgical", "15% of wins", "Feb 20", "Est. $64K a year"],
    },
    {
      name: "Hand surgery add-on",
      progress: "Progress: Initial, step 1 of 5",
      lines: ["Summit Ortho", "15% of wins", "Mar 12", "Est. $18K a year"],
    },
    {
      name: "Emergency group trial",
      progress: "Progress: Initial, step 1 of 5",
      lines: [
        "Lakeside Emergency Group",
        "18% of wins",
        "Feb 6",
        "No estimate yet",
      ],
    },
    {
      name: "Summit Ortho pilot",
      progress: "Progress: In discussion, step 2 of 5",
      lines: ["Summit Ortho", "15% of wins", "Jan 29", "Est. $91K a year"],
    },
    {
      name: "Harborview anesthesia",
      progress: "Progress: In discussion, step 2 of 5",
      lines: [
        "Harborview Anesthesia",
        "14% of wins",
        "Jan 15",
        "Est. $140K a year",
      ],
    },
    {
      name: "Clearpath dispute automation",
      progress: "Progress: In discussion, step 2 of 5",
      lines: ["Clearpath RCM", "8% of wins", "Feb 2", "Est. $75K a year"],
    },
    {
      name: "Pinecrest partner plan",
      progress: "Progress: First use, step 5 of 5",
      lines: [
        "Pinecrest Billing Partners",
        "8% of wins",
        "Signed Dec 9",
        "Est. $110K a year",
        "In use since Dec 20",
      ],
    },
    {
      name: "Clearpath starter plan",
      progress: "Progress: Onboarded, step 4 of 5",
      lines: [
        "Clearpath RCM",
        "8% of wins",
        "Signed Dec 19",
        "Est. $45K a year",
        "Onboarded, waiting for first use",
      ],
    },
    {
      name: "Eastfield anesthesia",
      progress: "Progress: Won, step 3 of 5",
      lines: [
        "Eastfield Anesthesia",
        "15% of wins",
        "Signed Dec 22",
        "Est. $52K a year",
        "Next: onboarding",
      ],
    },
    {
      name: "Imaging group",
      progress: null,
      lines: ["Northgate Imaging", "15% of wins", "Chose another vendor"],
    },
    {
      name: "Alder evaluation",
      progress: null,
      lines: ["Alder Spine Center", "15% of wins", "No budget this year"],
    },
  ])("shows the $name card as designed", async ({ name, progress, lines }) => {
    const { getCard } = await renderCards(parityDeals);

    const card = getCard(name);
    await expect.poll(() => readLines(card)).toEqual([name, ...lines]);
    const bar = card.getByRole("img");
    if (progress) {
      await expect.element(bar).toHaveAccessibleName(progress);
    } else {
      await expect.element(bar).not.toBeInTheDocument();
    }
  });

  const readColumnHeader = (stage: string) =>
    document
      .querySelector<HTMLElement>(`[data-region="column-${stage}"]`)
      ?.innerText.split(/\n+/)
      .slice(0, 3);

  it.each([
    ["initial", ["Initial", "3 deals", "Est. $82K a year from 2"]],
    ["in-discussion", ["In discussion", "3 deals", "Est. $306K a year"]],
    ["won", ["Won", "3 deals", "Est. $207K a year"]],
    ["lost", ["Lost", "2 deals", "No longer counted"]],
  ])("shows the header of the %s column as designed", async (stage, header) => {
    await renderCards(parityDeals);

    expect(readColumnHeader(stage)).toEqual(header);
  });

  it("shows no amount without Est.", async () => {
    await renderCards(parityDeals);

    const columns = [
      ...document.querySelectorAll<HTMLElement>('[data-region^="column-"]'),
    ].map((column) => column.innerText);
    const amounts = columns.flatMap(
      (text) => text.match(/.{0,5}[$€£]\d/g) ?? [],
    );
    expect(amounts).toHaveLength(11);
    expect(amounts.filter((amount) => !amount.startsWith("Est. "))).toEqual([]);
  });

  it("says when a deal has no fee and no estimate", async () => {
    const { getCard } = await renderCards([
      buildDeal({ name: "Bare deal", fee_percent: null, amount: null }),
    ]);

    const card = getCard("Bare deal");
    await expect.element(card.getByText("Fee not set")).toBeVisible();
    await expect.element(card.getByText("No estimate yet")).toBeVisible();
    await expect
      .element(card.getByText(/of wins|Est\./))
      .not.toBeInTheDocument();
    expect(readColumnHeader("initial")).toEqual([
      "Initial",
      "1 deal",
      "No estimate yet",
    ]);
  });

  it("keeps the decimals of a fee and shows an estimate of a million or more in millions", async () => {
    const { getCard } = await renderCards([
      buildDeal({ name: "Large deal", fee_percent: 7.25, amount: 1_500_000 }),
    ]);

    const card = getCard("Large deal");
    await expect.element(card.getByText("7.25% of wins")).toBeVisible();
    await expect.element(card.getByText("Est. $1.5M a year")).toBeVisible();
  });

  it("rounds an estimate above a million to the nearest thousand", async () => {
    const { getCard } = await renderCards([
      buildDeal({ name: "Large deal", amount: 1_049_000 }),
    ]);

    await expect
      .element(getCard("Large deal").getByText("Est. $1.049M a year"))
      .toBeVisible();
  });

  it("shows a recorded first use when the onboarding date is unknown", async () => {
    const { getCard } = await renderCards([
      buildDeal({
        name: "Used deal",
        stage: "won",
        onboarded_on: null,
        first_used_on: "2026-12-20",
      }),
    ]);

    const card = getCard("Used deal");
    await expect.element(card.getByText("In use since Dec 20")).toBeVisible();
    await expect
      .element(card.getByRole("img"))
      .toHaveAccessibleName("Progress: First use, step 5 of 5");
    await expect
      .element(card.getByText("Next: onboarding"))
      .not.toBeInTheDocument();
  });
});

describe("above the board", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows the Deals title with 11 deals, 6 still open, Export and New deal", async () => {
    await renderCards(parityDeals);

    const title = page.elementLocator(getRegion("title"));
    await expect
      .element(title.getByRole("heading", { name: "Deals", exact: true }))
      .toBeVisible();
    await expect
      .element(title.getByText("11 deals, 6 still open", { exact: true }))
      .toBeVisible();
    await expect
      .element(title.getByRole("button", { name: "Export" }))
      .toBeEnabled();
    await expect
      .element(title.getByRole("link", { name: "New deal", exact: true }))
      .toHaveAttribute("href", "/deals/create");
  });

  it("keeps only All deals, My deals and Archived deals above the board", async () => {
    const { screen } = await renderCards(parityDeals);

    const buttons = page
      .elementLocator(getRegion("filters"))
      .getByRole("button");
    expect(buttons.elements().map((button) => button.textContent)).toEqual([
      "All deals",
      "My deals",
      "Archived deals",
    ]);
    await expect
      .element(screen.getByRole("button", { name: "All deals" }))
      .toHaveAttribute("aria-pressed", "true");
    for (const role of ["searchbox", "textbox", "combobox", "switch"]) {
      await expect.element(screen.getByRole(role)).not.toBeInTheDocument();
    }
  });

  it("counts and shows only my deals after pressing My deals", async () => {
    const { screen, getCard } = await renderCards(parityDeals);
    const mine = screen.getByRole("button", { name: "My deals" });

    await mine.click();

    await expect
      .element(screen.getByText("8 deals, 6 still open"))
      .toBeVisible();
    await expect.element(mine).toHaveAttribute("aria-pressed", "true");
    await expect
      .element(getCard("Pinecrest partner plan"))
      .not.toBeInTheDocument();
    await expect.element(getCard("Imaging group")).not.toBeInTheDocument();
    await expect.element(getCard("Eastfield anesthesia")).toBeVisible();

    await screen.getByRole("button", { name: "All deals" }).click();

    await expect
      .element(screen.getByText("11 deals, 6 still open"))
      .toBeVisible();
    await expect.element(getCard("Pinecrest partner plan")).toBeVisible();
  });

  it("keeps the empty columns when I manage no deal", async () => {
    const screen = await render(<OwnerFilter viewerHasDeals={false} />);
    await expect.element(screen.getByText("Marie deal")).toBeVisible();

    await screen.getByRole("button", { name: "My deals" }).click();

    await expect
      .element(screen.getByText("0 deals, 0 still open"))
      .toBeVisible();
    await expect
      .element(screen.getByRole("region", { name: "Initial" }))
      .toBeVisible();
    await expect
      .element(screen.getByText("No deals found"))
      .not.toBeInTheDocument();
  });

  it("opens the archived deals dialog with an empty state when none are archived", async () => {
    const { screen } = await renderCards(parityDeals);

    await screen.getByRole("button", { name: "Archived deals" }).click();

    const dialog = screen.getByRole("dialog", { name: "Archived Deals" });
    await expect.element(dialog.getByText("No archived deals")).toBeVisible();
  });

  it("lists an archived deal in the dialog and not on the board", async () => {
    await page.viewport(1440, 920);
    const screen = await render(<ArchivedDeals />);
    await expect.element(screen.getByText("Open deal")).toBeVisible();
    await expect.element(screen.getByText("Old deal")).not.toBeInTheDocument();
    await expect
      .element(screen.getByText("1 deal, 1 still open"))
      .toBeVisible();

    await screen.getByRole("button", { name: "Archived deals" }).click();

    const dialog = screen.getByRole("dialog", { name: "Archived Deals" });
    await expect.element(dialog.getByText("Old deal")).toBeVisible();
    await expect.element(dialog.getByText("Open deal")).not.toBeInTheDocument();
  });

  it("says when the archived deals do not load, and loads them on Retry", async () => {
    await page.viewport(1440, 920);
    let isOffline = true;
    const screen = await render(
      <ArchivedDeals canLoadArchived={() => !isOffline} />,
    );

    await screen.getByRole("button", { name: "Archived deals" }).click();

    const dialog = screen.getByRole("dialog", { name: "Archived Deals" });
    await expect
      .element(dialog.getByText("Archived deals could not be loaded."))
      .toBeVisible();

    isOffline = false;
    await dialog.getByRole("button", { name: "Retry" }).click();

    await expect.element(dialog.getByText("Old deal")).toBeVisible();
  });

  it("keeps New deal and the owner filter on a phone, with nothing scrolling the page sideways", async () => {
    await page.viewport(320, 844);
    const screen = await render(<OwnerFilter />);

    await expect
      .element(screen.getByRole("link", { name: "New deal" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "My deals" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("heading", { name: "Deals", exact: true }))
      .toBeVisible();
    const { scrollWidth, clientWidth } = document.documentElement;
    expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
  });
});

describe("the side menu", () => {
  const ALL_DEALS = "11 deals, 6 still open";

  afterEach(() => {
    vi.useRealTimers();
  });

  const renderSideMenu = async (now = parityData.now) => {
    const { screen, getCard } = await renderCards(parityDeals, {
      now,
      layout: Layout,
    });
    const side = screen.getByRole("region", { name: "Deals tools" });
    const readDeals = () =>
      [...document.querySelectorAll("[data-rfd-draggable-id]")]
        .map(
          (card) =>
            parityDeals[Number(card.getAttribute("data-rfd-draggable-id"))]
              .name,
        )
        .sort();
    const pick = async (group: string, option: string) => {
      await side.getByRole("button", { name: group, exact: true }).click();
      await screen.getByRole("option", { name: option, exact: true }).click();
    };
    return { screen, side, getCard, readDeals, pick };
  };

  it("holds the four filter groups in order", async () => {
    await renderSideMenu();

    expect(getRegion("side-section").innerText.split(/\n+/)).toEqual([
      "Filter deals",
      "Company",
      "Any company",
      "Category",
      "Any category",
      "Expected close",
      "Past due",
      "This month",
      "Next month",
      "Later",
      "After signing",
      "Needs onboarding",
      "Waiting for first use",
      "In use",
    ]);
  });

  it.each([
    [parityData.now, "Past due", []],
    [parityData.now, "This month", []],
    [
      parityData.now,
      "Next month",
      ["Harborview anesthesia", "Summit Ortho pilot"],
    ],
    [
      parityData.now,
      "Later",
      [
        "Bayline group rollout",
        "Clearpath dispute automation",
        "Emergency group trial",
        "Hand surgery add-on",
      ],
    ],
    ["2027-01-29T12:00:00", "Past due", ["Harborview anesthesia"]],
    ["2027-01-29T12:00:00", "This month", ["Summit Ortho pilot"]],
    [
      "2027-01-31T23:30:00",
      "Next month",
      [
        "Bayline group rollout",
        "Clearpath dispute automation",
        "Emergency group trial",
      ],
    ],
    [parityData.now, "Needs onboarding", ["Eastfield anesthesia"]],
    [parityData.now, "Waiting for first use", ["Clearpath starter plan"]],
    [parityData.now, "In use", ["Pinecrest partner plan"]],
  ])("at %s, %s leaves only %j until Clear", async (now, option, names) => {
    const { screen, side, readDeals } = await renderSideMenu(now);

    await side.getByRole("button", { name: option }).click();

    await expect.poll(readDeals).toEqual(names);
    const clear = side.getByRole("button", { name: /^Clear/ });
    await expect.element(clear).toHaveTextContent("Clear 1");

    await clear.click();

    await expect.element(screen.getByText(ALL_DEALS)).toBeVisible();
    await expect.poll(readDeals).toHaveLength(11);
    await expect.element(clear).not.toBeInTheDocument();
  });

  it("filters by a company and a category, and removes each on its own", async () => {
    const { side, readDeals, pick } = await renderSideMenu();

    await pick("Company", "Summit Ortho");
    await expect
      .poll(readDeals)
      .toEqual(["Hand surgery add-on", "Summit Ortho pilot"]);
    await pick("Category", "Practice pilot");
    await expect.poll(readDeals).toEqual(["Summit Ortho pilot"]);
    await expect
      .element(side.getByRole("button", { name: /^Clear/ }))
      .toHaveTextContent("Clear 2");

    await side
      .getByRole("button", { name: "Remove filter Summit Ortho" })
      .click();
    await expect.poll(readDeals).toEqual(["Summit Ortho pilot"]);
    await side
      .getByRole("button", { name: "Remove filter Practice pilot" })
      .click();
    await expect.poll(readDeals).toHaveLength(11);
  });

  it("lists every company by name", async () => {
    const { screen, side } = await renderSideMenu();

    await side.getByRole("button", { name: "Company", exact: true }).click();
    await expect.element(screen.getByRole("option").first()).toBeVisible();

    const names = screen
      .getByRole("option")
      .elements()
      .map((option) => option.textContent);
    expect(names).toEqual(
      parityData.companies
        .map(({ name }) => name)
        .sort((a, b) => a.localeCompare(b)),
    );
  });

  it("keeps the side menu filter and the owner apart", async () => {
    const { screen, side, readDeals, pick } = await renderSideMenu();
    const all = screen.getByRole("button", { name: "All deals" });
    const mine = screen.getByRole("button", { name: "My deals" });

    await pick("Company", "Clearpath RCM");
    await expect
      .poll(readDeals)
      .toEqual(["Clearpath dispute automation", "Clearpath starter plan"]);
    await expect.element(all).toHaveAttribute("aria-pressed", "true");

    await mine.click();
    await expect.poll(readDeals).toEqual(["Clearpath dispute automation"]);
    await expect.element(mine).toHaveAttribute("aria-pressed", "true");
    const clear = side.getByRole("button", { name: /^Clear/ });
    await expect.element(clear).toHaveTextContent("Clear 1");

    await clear.click();
    await expect
      .element(screen.getByText("8 deals, 6 still open"))
      .toBeVisible();
    await expect.element(mine).toHaveAttribute("aria-pressed", "true");

    await all.click();
    await expect.element(screen.getByText(ALL_DEALS)).toBeVisible();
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
    await expect
      .element(screen.getByText("Acme", { exact: true }))
      .toBeVisible();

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

  it.each([
    {
      name: "no Lost stage",
      dealStages: defaultDealStages.filter(({ value }) => value !== "lost"),
      board: { initial: [1], "in-discussion": [], won: [], lost: [2] },
    },
    {
      name: "no stages",
      dealStages: [],
      board: { initial: [1], lost: [2] },
    },
  ])(
    "keeps each deal in its own stage when the settings have $name",
    async ({ dealStages, board }) => {
      const { screen, readBoard } = await renderBoard(
        [
          buildDeal({ id: 1, stage: "initial" }),
          buildDeal({ id: 2, stage: "lost" }),
        ],
        {
          store: memoryStore({
            [CONFIGURATION_STORE_KEY]: { ...defaultConfiguration, dealStages },
          }),
        },
      );

      expect(readBoard()).toEqual(board);
      const lost = screen.getByRole("region", { name: "Lost" });
      await expect.element(lost.getByText("No longer counted")).toBeVisible();
    },
  );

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

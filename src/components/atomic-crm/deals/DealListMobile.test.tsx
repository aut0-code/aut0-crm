import { memoryStore, type DataProvider } from "ra-core";
import type { ReactNode } from "react";
import { useLocation } from "react-router";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";
import {
  StoryWrapper,
  buildCompany,
  buildDeal,
  buildSale,
  createCrmDb,
} from "@/test/StoryWrapper";

import parityData from "../../../../docs/design/crm-redesign/parity-data.json";
import { i18nProvider } from "../providers/commons/i18nProvider";
import { createDataProvider } from "../providers/fakerest";
import { DEFAULT_USER } from "../providers/fakerest/authProvider";
import type { Db } from "../providers/fakerest/dataGenerator/types";
import { useConfigurationLoader } from "../root/useConfigurationLoader";
import type { Deal } from "../types";

vi.hoisted(() => {
  window._atomicCrmConfig = {
    supabaseUrl: "http://localhost:54321",
    supabasePublishableKey: "test-key",
  };
});

const OTHER_OWNER_ID = 1;
// React Query retries a failed request three times before it reports the error.
const RETRIES_TIMEOUT_MS = 12_000;
const TOUCH_HEIGHT_PX = 44;
const ROUNDING_TOLERANCE_PX = 0.01;

type ParityDeal = Partial<Deal> & {
  company: string;
  sales: string;
  estimate?: Partial<Deal>;
};

const parityDb = {
  companies: parityData.companies.map(({ name }, id) =>
    buildCompany({ id, name }),
  ),
  configuration: [
    {
      id: 1,
      config: {
        dealCategories: [
          { value: "Practice pilot", label: "Practice pilot" },
          { value: "Group rollout", label: "Group rollout" },
        ],
      },
    },
  ] as unknown as Db["configuration"],
  sales: [
    buildSale(),
    buildSale({ id: OTHER_OWNER_ID, user_id: `${OTHER_OWNER_ID}` }),
  ],
  deals: (parityData.deals as ParityDeal[]).map(
    ({ company, sales, estimate, ...deal }, id) =>
      buildDeal({
        categories: [],
        ...deal,
        ...estimate,
        id,
        company_id: parityData.companies.findIndex(
          ({ key }) => key === company,
        ),
        sales_id:
          sales === parityData.viewer ? DEFAULT_USER.id : OTHER_OWNER_ID,
      }),
  ),
};

const BAYLINE_ID = parityData.companies.findIndex(
  ({ name }) => name === "Bayline Surgical",
);

const TestLayout = ({ children }: { children: ReactNode }) => {
  useConfigurationLoader();
  const { pathname, search } = useLocation();
  return (
    <>
      {children}
      <output aria-label="Current address">{pathname + search}</output>
    </>
  );
};

const renderDeals = ({
  data = parityDb,
  path = "/deals",
  ...props
}: { data?: Partial<Db>; path?: string } & Pick<
  React.ComponentProps<typeof StoryWrapper>,
  "dataProvider" | "i18nProvider" | "routing" | "store"
> = {}) =>
  render(
    <StoryWrapper
      data={data}
      initialEntries={[path]}
      layout={TestLayout}
      {...props}
    >
      {null}
    </StoryWrapper>,
  );

type Screen = Awaited<ReturnType<typeof renderDeals>>;

const main = () => page.getByRole("main");

const stageGroup = () => page.getByRole("group", { name: "Stage" });

const stageButton = (name: string, pressed?: boolean) =>
  stageGroup().getByRole("button", { name, exact: true, pressed });

const stageLabels = () =>
  stageGroup()
    .getByRole("button")
    .elements()
    .map(({ textContent }) => textContent);

const cardNames = () =>
  main()
    .getByRole("link")
    .elements()
    .map((card) => (card as HTMLElement).innerText.split("\n")[0]);

const card = (name: string) =>
  main().getByRole("link", { name: new RegExp(`^${name}`) });

const expectAddress = (screen: Screen, address: string) =>
  expect
    .element(screen.getByLabelText("Current address"))
    .toHaveTextContent(address);

const openFilters = () =>
  page.getByRole("button", { name: "Filter deals" }).click();

const confirmFilters = () =>
  page.getByRole("dialog").getByRole("button", { name: "Confirm" }).click();

const pickFilter = async (screen: Screen, group: string, option: string) => {
  await openFilters();
  await screen
    .getByRole("dialog")
    .getByRole("button", { name: group, exact: true })
    .click();
  await screen.getByRole("option", { name: option, exact: true }).click();
  await confirmFilters();
};

const linkWithFilter = (filter: Record<string, unknown>, stage?: string) =>
  `/deals?${new URLSearchParams({ filter: JSON.stringify(filter), ...(stage && { stage }) })}`;

const goTo = (path: string) => {
  window.location.hash = `#${path}`;
};

const expectNoSidewaysScroll = () => {
  for (const element of [document.documentElement, main().element()]) {
    expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth);
  }
};

describe("DealListMobile", () => {
  beforeEach(async () => {
    vi.setSystemTime(parityData.now);
    await page.viewport(390, 844);
    return async () => {
      vi.useRealTimers();
      await page.viewport(1280, 800);
    };
  });

  describe("one stage at a time", () => {
    it("opens In discussion with the count of every stage and the sum of its estimates", async () => {
      await renderDeals();

      await expect
        .poll(stageLabels)
        .toEqual(["Initial 3", "In discussion 3", "Won 3", "Lost 2"]);
      await expect.element(stageButton("In discussion 3", true)).toBeVisible();
      await expect
        .element(page.getByText("3 deals, est. $306K a year", { exact: true }))
        .toBeVisible();
      expect(cardNames()).toEqual([
        "Summit Ortho pilot",
        "Harborview anesthesia",
        "Clearpath dispute automation",
      ]);
    });

    it.each([
      ["Initial 3", "3 deals, est. $82K a year from 2"],
      ["Won 3", "3 deals, est. $207K a year"],
      ["Lost 2", "2 deals, no longer counted"],
    ])("switches to %s and says %s", async (label, summary) => {
      await renderDeals();

      await stageButton(label, false).click();

      await expect.element(stageButton(label, true)).toBeVisible();
      await expect
        .element(page.getByText(summary, { exact: true }))
        .toBeVisible();
      await expect.element(card("Summit Ortho pilot")).not.toBeInTheDocument();
    });

    it("says when no deal of the stage has an estimate", async () => {
      await renderDeals({
        data: {
          deals: [buildDeal({ stage: "in-discussion", amount: null as never })],
        },
      });

      await expect
        .element(page.getByText("1 deal, no estimate yet", { exact: true }))
        .toBeVisible();
    });

    it("opens the first stage when the settings have no In discussion", async () => {
      await renderDeals({
        data: {
          configuration: [
            {
              id: 1,
              config: { dealStages: [{ value: "initial", label: "New" }] },
            },
          ] as unknown as Db["configuration"],
          deals: [buildDeal()],
        },
      });

      await expect.element(stageButton("New 1", true)).toBeVisible();
      await expect.element(card("Acme deal")).toBeVisible();
    });

    it("opens In discussion for a stage that does not exist", async () => {
      await renderDeals({ path: "/deals?stage=unknown" });

      await expect.element(stageButton("In discussion 3", true)).toBeVisible();
    });

    it("places the switch, the summary and the cards as the board does", async () => {
      await renderDeals();
      await expect.element(card("Summit Ortho pilot")).toBeVisible();
      await document.fonts.ready;
      const boxOf = (element: Element) => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return [x, y, width, height];
      };
      const expectBox = (element: Element, box: number[]) =>
        boxOf(element).forEach((value, index) =>
          expect(value).toBeCloseTo(box[index], 0),
        );

      expectBox(stageGroup().element(), [16, 80, 358, 44]);
      expectBox(
        page.getByText("3 deals, est. $306K a year").element(),
        [16, 140, 358, 21.75],
      );
      expectBox(
        card("Summit Ortho pilot").element(),
        [16, 177.75, 358, 147.19],
      );
      expectBox(
        card("Clearpath dispute automation").element(),
        [16, 504.13, 358, 147.19],
      );
      expect(document.querySelector("[data-rfd-draggable-id]")).toBeNull();
    });
  });

  describe("the address", () => {
    it("holds the stage, so Back goes through the stages and from a deal to its stage", async () => {
      window.location.hash = "#/deals";
      const screen = await renderDeals({ routing: "hash" });

      await stageButton("Won 3").click();
      await expectAddress(screen, "/deals?stage=won");
      await stageButton("Lost 2").click();
      await expectAddress(screen, "/deals?stage=lost");
      window.history.back();
      await expect.element(stageButton("Won 3", true)).toBeVisible();

      const [name] = cardNames();
      await card(name).click();
      await expect.element(screen.getByRole("dialog", { name })).toBeVisible();
      window.history.back();

      await expectAddress(screen, "/deals?stage=won");
      await expect.element(stageButton("Won 3", true)).toBeVisible();
      await expect.element(card(name)).toHaveFocus();

      window.history.back();
      await expect.element(stageButton("In discussion 3", true)).toBeVisible();
    });

    it("returns to the stage and to the card with Close deal, also after editing", async () => {
      const screen = await renderDeals({ path: "/deals?stage=initial" });
      await card("Bayline group rollout").click();
      const sheet = screen.getByRole("dialog", {
        name: "Bayline group rollout",
      });
      await sheet.getByRole("link", { name: "Edit" }).click();
      await screen.getByRole("button", { name: "Save" }).click();

      await sheet.getByRole("button", { name: "Close deal" }).click();

      await expectAddress(screen, "/deals?stage=initial");
      await expect.element(card("Bayline group rollout")).toHaveFocus();
    });
  });

  it("moves a deal from its own page and counts it in its new stage", async () => {
    const dataProvider = createDataProvider({
      db: createCrmDb(parityDb),
      latency: 0,
      silent: true,
    });
    vi.stubGlobal("fetch", async (input: RequestInfo, init?: RequestInit) => {
      if (String(input).endsWith("/rpc/move_deal_stage")) {
        const { p_deal_id: id, p_stage: stage } = JSON.parse(`${init?.body}`);
        const { data: deal } = await dataProvider.getOne("deals", { id });
        await dataProvider.update("deals", {
          id,
          data: { stage },
          previousData: deal,
        });
      }
      return Response.json([]);
    });
    onTestFinished(() => void vi.unstubAllGlobals());
    const screen = await renderDeals({
      dataProvider,
      path: "/deals?stage=initial",
    });
    await card("Bayline group rollout").click();
    const sheet = screen.getByRole("dialog", { name: "Bayline group rollout" });

    await sheet.getByRole("button", { name: "Move to In discussion" }).click();
    await expect
      .element(sheet.getByRole("button", { name: "Mark won" }))
      .toBeVisible();
    await sheet.getByRole("button", { name: "Close deal" }).click();

    await expect
      .poll(stageLabels)
      .toEqual(["Initial 2", "In discussion 4", "Won 3", "Lost 2"]);
    await expect.element(card("Bayline group rollout")).not.toBeInTheDocument();
    await stageButton("In discussion 4").click();
    await expect.element(card("Bayline group rollout")).toBeVisible();
  });

  describe("the filter sheet", () => {
    it("filters by company, and Clear filters shows every deal again", async () => {
      const screen = await renderDeals({ path: "/deals?stage=initial" });
      await expect.element(stageButton("Initial 3", true)).toBeVisible();

      await pickFilter(screen, "Company", "Bayline Surgical");

      await expect.poll(cardNames).toEqual(["Bayline group rollout"]);
      await expect
        .element(page.getByRole("button", { name: "Filter deals" }))
        .toHaveAccessibleDescription("1 applied");
      await expectAddress(screen, "/deals?stage=initial");

      await openFilters();
      await screen
        .getByRole("dialog")
        .getByRole("button", { name: "Clear filters" })
        .click();
      await expect.element(stageButton("Initial 3", true)).toBeVisible();
    });

    it("filters by category", async () => {
      const screen = await renderDeals({
        data: {
          ...parityDb,
          deals: parityDb.deals.map((deal) => ({
            ...deal,
            categories:
              deal.name === "Harborview anesthesia" ? ["Practice pilot"] : [],
          })),
        },
      });

      await pickFilter(screen, "Category", "Practice pilot");

      await expect.poll(cardNames).toEqual(["Harborview anesthesia"]);
    });

    it("shows only my deals", async () => {
      await renderDeals({
        data: {
          ...parityDb,
          deals: [
            buildDeal({ id: 1, name: "Mine", stage: "in-discussion" }),
            buildDeal({
              id: 2,
              name: "Theirs",
              stage: "in-discussion",
              sales_id: OTHER_OWNER_ID,
            }),
          ],
        },
      });
      await expect.poll(cardNames).toEqual(["Mine", "Theirs"]);

      await openFilters();
      await page
        .getByRole("dialog", { name: "Filter deals" })
        .getByRole("region", { name: "Account manager" })
        .getByRole("button", { name: "My deals" })
        .click();
      await confirmFilters();

      await expect.poll(cardNames).toEqual(["Mine"]);
    });

    it("filters by the company of a saved link, also after a stage change, until cleared", async () => {
      const screen = await renderDeals({
        path: linkWithFilter({ company_id: BAYLINE_ID }, "initial"),
      });

      await expect
        .poll(stageLabels)
        .toEqual(["Initial 1", "In discussion 0", "Won 0", "Lost 0"]);
      expect(cardNames()).toEqual(["Bayline group rollout"]);

      await stageButton("Won 0").click();
      await expect.element(stageButton("Won 0", true)).toBeVisible();
      await stageButton("Initial 1").click();
      await expect.poll(cardNames).toEqual(["Bayline group rollout"]);
      await openFilters();
      const sheet = screen.getByRole("dialog", { name: "Filter deals" });
      await expect
        .element(
          sheet.getByRole("button", { name: "Company: Bayline Surgical" }),
        )
        .toBeVisible();

      await sheet.getByRole("button", { name: "Clear filters" }).click();

      await expect
        .poll(stageLabels)
        .toEqual(["Initial 3", "In discussion 3", "Won 3", "Lost 2"]);
      await expectAddress(screen, "/deals?stage=initial");
    });

    it("never loads the deals of other companies for a saved link", async () => {
      const dataProvider = createDataProvider({
        db: createCrmDb(parityDb),
        latency: 0,
        silent: true,
      });
      const requested: unknown[] = [];
      const getList = ((resource, params) => {
        if (resource === "deals") requested.push(params.filter);
        return dataProvider.getList(resource, params);
      }) as DataProvider["getList"];

      await renderDeals({
        dataProvider: { ...dataProvider, getList },
        path: linkWithFilter({ company_id: BAYLINE_ID }, "initial"),
      });

      await expect.element(card("Bayline group rollout")).toBeVisible();
      expect(requested).toEqual([
        { "archived_at@is": null, company_id: BAYLINE_ID },
      ]);
    });

    it("applies a saved link opened from the list instead of the filter kept in the browser", async () => {
      goTo("/deals?stage=initial");
      await renderDeals({
        routing: "hash",
        store: memoryStore({
          "deals.phone": { filter: { company_id: 9999 }, page: 1 },
        }),
      });
      await expect.element(stageButton("Initial 0", true)).toBeVisible();

      goTo(linkWithFilter({ company_id: BAYLINE_ID }, "initial"));
      await expect.element(card("Bayline group rollout")).toBeVisible();

      goTo(linkWithFilter({}));
      await expect.element(stageButton("In discussion 3", true)).toBeVisible();
    });

    it("counts and clears a saved filter that has no control on phones", async () => {
      const screen = await renderDeals({
        path: linkWithFilter({ sales_id: OTHER_OWNER_ID }),
      });
      const trigger = screen.getByRole("button", { name: "Filter deals" });
      await expect.element(trigger).toHaveAccessibleDescription("1 applied");
      const ownedCount = parityDb.deals.filter(
        ({ sales_id }) => sales_id === OTHER_OWNER_ID,
      ).length;
      const countShown = () =>
        stageLabels().reduce(
          (sum, label) => sum + Number(label?.match(/\d+$/)),
          0,
        );
      await expect.poll(countShown).toBe(ownedCount);

      await trigger.click();
      await screen.getByRole("button", { name: "Clear filters" }).click();

      await expect.element(stageButton("In discussion 3", true)).toBeVisible();
    });

    it.each(["{broken", "null", '"text"'])(
      "shows every deal for the unreadable filter %s",
      async (filter) => {
        const screen = await renderDeals({
          path: `/deals?${new URLSearchParams({ stage: "won", filter })}`,
        });

        await expect.element(stageButton("Won 3", true)).toBeVisible();
        await expectAddress(screen, "/deals?stage=won");
      },
    );

    it("keeps the stages when no deal matches, and clears the filters from there", async () => {
      const store = memoryStore({
        "deals.phone": {
          filter: { company_id: 9999 },
          order: "DESC",
          page: 1,
          perPage: 100,
          sort: "index",
        },
      });
      await renderDeals({ store });

      await expect
        .element(
          page.getByRole("heading", { name: "No deals match these filters" }),
        )
        .toBeVisible();
      expect(stageLabels()).toEqual([
        "Initial 0",
        "In discussion 0",
        "Won 0",
        "Lost 0",
      ]);

      await main().getByRole("button", { name: "Clear filters" }).click();

      await expect.element(stageButton("In discussion 3", true)).toBeVisible();
    });
  });

  describe("the actions in the filter sheet", () => {
    const archivedDeal = buildDeal({
      id: 50,
      name: "Shelved pilot",
      archived_at: "2026-01-01T00:00:00Z",
    });
    const filterSheet = () =>
      page.getByRole("dialog", { name: "Filter deals" });

    it("offers what the desktop toolbar does, at touch size", async () => {
      await renderDeals();

      await openFilters();

      const actions = [
        filterSheet().getByRole("button", { name: "Import CSV" }),
        filterSheet().getByRole("button", { name: "New deal" }),
        filterSheet().getByRole("button", { name: "Export" }),
        filterSheet().getByRole("button", { name: "Archived deals" }),
      ];
      for (const action of actions) {
        await expect.element(action).toBeVisible();
        expect(action.element().getBoundingClientRect().height).toBeGreaterThan(
          TOUCH_HEIGHT_PX - ROUNDING_TOLERANCE_PX,
        );
      }
    });

    it("opens an archived deal and returns to the stage", async () => {
      const screen = await renderDeals({
        data: { ...parityDb, deals: [...parityDb.deals, archivedDeal] },
        path: "/deals?stage=initial",
      });
      await expect.element(stageButton("Initial 3", true)).toBeVisible();

      await openFilters();
      await filterSheet()
        .getByRole("button", { name: "Archived deals" })
        .click();
      const archive = screen.getByRole("dialog", { name: "Archived Deals" });
      await expect.element(filterSheet()).not.toBeInTheDocument();
      await archive.getByText("Shelved pilot").click();
      const sheet = screen.getByRole("dialog", { name: "Shelved pilot" });
      await expect.element(sheet.getByText("Archived Deal")).toBeVisible();
      await sheet.getByRole("button", { name: "Close deal" }).click();

      await expectAddress(screen, "/deals?stage=initial");
    });

    it("reaches the archived deals when no active deal is left", async () => {
      const screen = await renderDeals({ data: { deals: [archivedDeal] } });
      await expect.element(stageGroup()).not.toBeInTheDocument();

      await openFilters();
      await filterSheet()
        .getByRole("button", { name: "Archived deals" })
        .click();

      await expect
        .element(
          screen
            .getByRole("dialog", { name: "Archived Deals" })
            .getByText("Shelved pilot"),
        )
        .toBeVisible();
    });

    it("exports the filtered deals of every stage as a CSV file", async () => {
      const files: Blob[] = [];
      vi.spyOn(URL, "createObjectURL").mockImplementation((file) => {
        files.push(file as Blob);
        return "blob:export";
      });
      vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
        () => {},
      );
      onTestFinished(() => void vi.restoreAllMocks());
      await renderDeals({
        path: linkWithFilter({ company_id: BAYLINE_ID }),
      });
      await expect.element(stageButton("Initial 1")).toBeVisible();

      await openFilters();
      await filterSheet().getByRole("button", { name: "Export" }).click();

      await expect.poll(() => files.length).toBe(1);
      const csv = await files[0].text();
      expect(csv).toContain("Bayline group rollout");
      expect(csv).not.toContain("Summit Ortho pilot");
    });

    it("opens the New deal form", async () => {
      const screen = await renderDeals();

      await openFilters();
      await filterSheet().getByRole("button", { name: "New deal" }).click();

      await expect
        .element(screen.getByRole("heading", { name: "New deal" }))
        .toBeVisible();
      await expect.element(filterSheet()).not.toBeInTheDocument();
    });
  });

  describe("states", () => {
    it("says when a stage has no deals", async () => {
      await renderDeals({ data: { deals: [buildDeal({ stage: "initial" })] } });

      await expect
        .element(page.getByRole("heading", { name: "No deals in this stage" }))
        .toBeVisible();
      await expect.element(stageButton("In discussion 0", true)).toBeVisible();
    });

    it("offers to create a deal when there is none at all", async () => {
      const { contacts } = createCrmDb({
        contacts: [{ id: 1, first_name: "Ada", last_name: "Lovelace" }],
      } as unknown as Partial<Db>);
      await renderDeals({ data: { contacts, deals: [] } });

      await expect.element(page.getByText("No deals found")).toBeVisible();
      await expect
        .element(page.getByRole("link", { name: "Create deal" }))
        .toBeVisible();
    });

    it("shows an error with Retry, which loads the deals again", async () => {
      const dataProvider = createDataProvider({
        db: createCrmDb(parityDb),
        latency: 0,
        silent: true,
      });
      let isOffline = true;
      const getList = ((resource, params) =>
        isOffline && resource === "deals"
          ? Promise.reject(new Error("Offline"))
          : dataProvider.getList(resource, params)) as DataProvider["getList"];
      await renderDeals({ dataProvider: { ...dataProvider, getList } });
      const alert = page
        .getByRole("alert")
        .filter({ hasText: "Deals could not be loaded." });
      await expect
        .element(alert, { timeout: RETRIES_TIMEOUT_MS })
        .toBeVisible();

      isOffline = false;
      await alert.getByRole("button", { name: "Retry" }).click();

      await expect.element(card("Summit Ortho pilot")).toBeVisible();
    });

    it("never presents a partial count as the total when some deals are not loaded", async () => {
      await renderDeals({
        data: {
          companies: [buildCompany()],
          deals: Array.from({ length: 101 }, (_, id) =>
            buildDeal({ id, index: id, stage: "in-discussion" }),
          ),
        },
      });

      await expect
        .element(page.getByText(/^Showing 100 of 101 deals\./))
        .toBeVisible();
      await expect
        .element(page.getByText(/^100 deals shown, est\./))
        .toBeVisible();
    });
  });

  it.each([
    ["en", 320],
    ["en", 767],
    ["fr", 320],
    ["fr", 390],
  ])("scrolls nothing sideways in %s at %i px", async (locale, width) => {
    await page.viewport(width, 844);
    await renderDeals({
      i18nProvider,
      store: memoryStore({ locale }),
      data: {
        ...parityDb,
        deals: [
          ...parityDb.deals,
          buildDeal({
            id: 99,
            name: "Wolfeschlegelsteinhausenbergerdorff-Featherstonehaugh Family Practice",
            stage: "in-discussion",
          }),
        ],
      },
    });
    await expect.element(card("Wolfeschlegel")).toBeVisible();

    expectNoSidewaysScroll();
    for (const button of main().getByRole("button").elements()) {
      expect(button.getBoundingClientRect().height).toBe(44);
    }
  });
});

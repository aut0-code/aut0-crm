import { useQueryClient } from "@tanstack/react-query";
import { memoryStore, type GetListParams } from "ra-core";
import type { ReactNode } from "react";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import {
  buildDeal,
  buildDealWithRequiredFieldsOnly,
  createCrmDb,
  StoryWrapper,
} from "@/test/StoryWrapper";
import { Layout } from "../layout/Layout";
import { i18nProvider } from "../providers/commons/i18nProvider";
import { createDataProvider } from "../providers/fakerest";
import { CONFIGURATION_STORE_KEY } from "../root/ConfigurationContext";
import {
  defaultConfiguration,
  defaultDealStages,
} from "../root/defaultConfiguration";
import type { Deal, DealStage } from "../types";
import { PipelineSummary } from "./PipelineSummary";

const deal = (id: number, stage: string, amount: number | null) =>
  buildDealWithRequiredFieldsOnly({ id, stage, amount: amount as number });

const SAMPLE_DEALS = [
  deal(1, "initial", 64_000),
  deal(2, "initial", 18_000),
  deal(3, "initial", null),
  deal(4, "in-discussion", 90_720),
  deal(5, "in-discussion", 140_000),
  deal(6, "in-discussion", 75_000),
  deal(7, "won", 110_000),
  deal(8, "won", 45_000),
  deal(9, "won", 52_000),
  deal(10, "lost", null),
  deal(11, "lost", null),
];

const createServer = (deals: Deal[]) => {
  const { getList } = createDataProvider({
    db: createCrmDb({ deals }),
    silent: true,
  });
  const readDeals = vi.fn((params: GetListParams) => getList("deals", params));
  const dataProvider = {
    getList: (resource: string, params: GetListParams) =>
      resource === "deals" ? readDeals(params) : getList(resource, params),
  };
  return { readDeals, dataProvider: dataProvider as never };
};

const WithoutQueryRetries = ({ children }: { children: ReactNode }) => {
  const queryClient = useQueryClient();
  const defaults = queryClient.getDefaultOptions();
  queryClient.setDefaultOptions({
    ...defaults,
    queries: { ...defaults.queries, retry: false },
  });
  return children;
};

const renderCard = (
  { dataProvider } = createServer(SAMPLE_DEALS),
  {
    layout,
    dealStages = defaultDealStages,
  }: { layout?: typeof Layout; dealStages?: DealStage[] } = {},
) =>
  render(
    <StoryWrapper
      dataProvider={dataProvider}
      i18nProvider={i18nProvider}
      layout={layout}
      store={memoryStore({
        [CONFIGURATION_STORE_KEY]: { ...defaultConfiguration, dealStages },
      })}
    >
      <WithoutQueryRetries>
        <PipelineSummary />
      </WithoutQueryRetries>
    </StoryWrapper>,
  );

const card = () =>
  document.querySelector<HTMLElement>('[data-region="pipeline"]')!;
const rows = () =>
  [...card().querySelectorAll("li")].map((row) =>
    [...row.querySelectorAll("span")].map(({ textContent }) => textContent),
  );
const rowOf = (stage: string) => rows().find(([label]) => label === stage);
const bars = () =>
  [...card().querySelectorAll("li")].map((row) =>
    row.querySelector<HTMLElement>("[aria-hidden] > *")!,
  );
const loadError = () => page.getByText("The pipeline could not be loaded.");
const noDeals = () => page.getByText(/^No deals yet\./);
const expectRow = (stage: string, summary: string) =>
  expect.poll(() => rowOf(stage)).toEqual([stage, summary]);

beforeEach(async () => {
  await page.viewport(1280, 800);
});

afterEach(async () => {
  await i18nProvider.changeLocale("en");
});

describe("PipelineSummary", () => {
  it("shows the number of deals and the sum of the estimates of each stage in order", async () => {
    await renderCard();

    await expect.poll(rows).toEqual([
      ["Initial", "3 deals, est. $82K from 2"],
      ["In discussion", "3 deals, est. $306K"],
      ["Won", "3 deals, est. $207K"],
      ["Lost", "2 deals"],
    ]);
    await expect
      .element(page.getByRole("heading", { level: 2, name: "Pipeline" }))
      .toBeVisible();
  });

  it("shows only the number of deals when no deal of a stage has an estimate", async () => {
    await renderCard(
      createServer([deal(1, "initial", null), deal(2, "initial", 0)]),
    );

    await expectRow("Initial", "2 deals");
    await expectRow("Won", "0 deals");
  });

  it("shows no money for Lost, even when a lost deal has an estimate", async () => {
    await renderCard(createServer([deal(1, "lost", 50_000)]));

    await expectRow("Lost", "1 deal");
  });

  it("keeps lost deals in Lost, without money, when the settings have no Lost stage", async () => {
    await renderCard(
      createServer([deal(1, "lost", 50_000), deal(2, "initial", 64_000)]),
      { dealStages: defaultDealStages.filter(({ value }) => value !== "lost") },
    );

    await expect.poll(rows).toEqual([
      ["Initial", "1 deal, est. $64K"],
      ["In discussion", "0 deals"],
      ["Won", "0 deals"],
      ["Lost", "1 deal"],
    ]);
  });

  it("shows the stages of the deals when the settings have no stages", async () => {
    await renderCard(
      createServer([
        deal(1, "older-stage", 5_000),
        deal(2, "won", 45_000),
        deal(3, "initial", 64_000),
      ]),
      { dealStages: [] },
    );

    await expect.poll(rows).toEqual([
      ["Initial", "1 deal, est. $64K"],
      ["Won", "1 deal, est. $45K"],
      ["older-stage", "1 deal, est. $5K"],
    ]);
  });

  it("keeps the order and labels of the settings", async () => {
    await renderCard(createServer([deal(1, "initial", 64_000)]), {
      dealStages: [
        { value: "won", label: "Signed" },
        { value: "initial", label: "New" },
      ],
    });

    await expect.poll(rows).toEqual([
      ["Signed", "0 deals"],
      ["New", "1 deal, est. $64K"],
    ]);
  });

  it("leaves out archived deals", async () => {
    await renderCard(
      createServer([
        deal(1, "initial", 64_000),
        buildDeal({
          id: 2,
          amount: 18_000,
          archived_at: "2026-12-01T09:00:00.000Z",
        }),
      ]),
    );

    await expectRow("Initial", "1 deal, est. $64K");
  });

  it("draws each bar in proportion to the stage with most deals, in its theme color", async () => {
    await renderCard(
      createServer(SAMPLE_DEALS.filter(({ stage }) => stage !== "won")),
    );
    await expectRow("Won", "0 deals");

    const widths = bars().map(
      (bar) => bar.offsetWidth / bar.parentElement!.offsetWidth,
    );
    const tokenColor = (token: string) => {
      const probe = document.createElement("i");
      probe.style.color = `var(${token})`;
      card().append(probe);
      const { color } = getComputedStyle(probe);
      probe.remove();
      return color;
    };

    expect(widths.map((width) => Math.round(width * 100))).toEqual([
      100, 100, 0, 67,
    ]);
    expect(bars().map((bar) => getComputedStyle(bar).backgroundColor)).toEqual(
      ["--selected-border", "--brand", "--chip-green-fg", "--input"].map(
        tokenColor,
      ),
    );
    expect(bars().map(({ offsetHeight }) => offsetHeight)).toEqual([
      6, 6, 6, 6,
    ]);
  });

  it("links to the deals board", async () => {
    await renderCard();

    await expect
      .element(page.getByRole("link", { name: "Open deals" }))
      .toHaveAttribute("href", "/deals");
  });

  it("says when there are no deals, with the link that adds one", async () => {
    await renderCard(createServer([]));

    await expect.element(noDeals()).toBeVisible();
    expect(rows()).toEqual([]);
    await expect
      .element(page.getByRole("link", { name: "Add a deal" }))
      .toHaveAttribute("href", "/deals/create");
  });

  it("shows placeholder rows while the deals load", async () => {
    const server = createServer([]);
    server.readDeals.mockReturnValue(new Promise(() => {}));

    await renderCard(server);

    await expect
      .element(page.getByRole("status", { name: "Loading the pipeline" }))
      .toHaveAttribute("aria-busy", "true");
    await expect.element(noDeals()).not.toBeInTheDocument();
  });

  it("loads the deals again with Retry and keeps the keyboard focus in the card", async () => {
    const server = createServer(SAMPLE_DEALS);
    server.readDeals.mockRejectedValue(new Error("offline"));
    await renderCard(server);
    await expect.element(loadError()).toBeVisible();
    await expect.element(noDeals()).not.toBeInTheDocument();

    server.readDeals.mockReset();
    server.readDeals.mockImplementation(createServer(SAMPLE_DEALS).readDeals);
    page.getByRole("button", { name: "Retry" }).element().focus();
    await userEvent.keyboard("{Enter}");

    await expectRow("Won", "3 deals, est. $207K");
    await expect.element(loadError()).not.toBeInTheDocument();
    expect(card().contains(document.activeElement)).toBe(true);
  });

  it("keeps the last numbers and offers Retry after a failed refresh", async () => {
    const server = createServer(SAMPLE_DEALS);
    await renderCard(server, { layout: Layout });
    await expectRow("Lost", "2 deals");

    server.readDeals.mockRejectedValue(new Error("offline"));
    await page.getByRole("button", { name: "Refresh" }).click();

    await expect.element(loadError()).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Retry" }))
      .toBeVisible();
    await expectRow("Lost", "2 deals");
  });

  it.each([320, 768, 1440, 1920])(
    "never scrolls sideways at %i px",
    async (width) => {
      await page.viewport(width, 800);

      await renderCard(
        createServer([deal(99, "initial", 999_999_999_000), ...SAMPLE_DEALS]),
      );

      await expect.poll(rows).toHaveLength(4);
      const { scrollWidth, clientWidth } = document.documentElement;
      expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
    },
  );

  it("speaks French", async () => {
    await i18nProvider.changeLocale("fr");

    await renderCard();

    await expect
      .poll(() => rows()[0]?.[1]?.replaceAll(/\s/g, " "))
      .toBe("3 affaires, est. 82 k $ sur 2");
    await expect
      .element(page.getByRole("link", { name: "Ouvrir les affaires" }))
      .toBeVisible();
  });
});

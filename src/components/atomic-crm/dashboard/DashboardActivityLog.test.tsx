import { useQueryClient } from "@tanstack/react-query";
import type { GetListParams } from "ra-core";
import type { ReactNode } from "react";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import {
  buildCompany,
  buildContact,
  buildDeal,
  buildSale,
  createCrmDb,
  StoryWrapper,
} from "@/test/StoryWrapper";
import { i18nProvider } from "../providers/commons/i18nProvider";
import { createDataProvider } from "../providers/fakerest";
import type { Db } from "../providers/fakerest/dataGenerator/types";
import { getDataProvider } from "../providers/supabase/dataProvider";
import { DashboardActivityLog } from "./DashboardActivityLog";

vi.hoisted(() => {
  window._atomicCrmConfig = {
    supabaseUrl: "http://crm.invalid",
    supabasePublishableKey: "test-key",
  };
});
vi.mock("../providers/supabase/supabase", () => ({
  getSupabaseClient: () => ({
    auth: { getSession: async () => ({ data: { session: null } }) },
  }),
}));

const VIEWER = buildSale({ id: 0, first_name: "Riley", last_name: "Chen" });
const TEAMMATE = buildSale({ id: 1, first_name: "Sam", last_name: "Patel" });
const NOON = new Date();
NOON.setHours(12, 0, 0, 0);
const hoursBeforeNoon = (hours: number) =>
  new Date(NOON.getTime() - hours * 3_600_000).toISOString();

const lena = buildContact({
  id: 1,
  first_name: "Lena",
  last_name: "Ortiz",
  company_id: 1,
  sales_id: VIEWER.id,
  first_seen: hoursBeforeNoon(73),
});
const summit = buildCompany({
  id: 1,
  name: "Summit Ortho",
  sales_id: VIEWER.id,
  created_at: hoursBeforeNoon(74),
});
const pilot = buildDeal({
  id: 1,
  name: "Summit pilot",
  company_id: 1,
  sales_id: VIEWER.id,
  created_at: hoursBeforeNoon(24),
});
const noteOnLena = {
  id: 1,
  contact_id: 1,
  sales_id: TEAMMATE.id,
  text: "Front office\nconfirmed.",
  date: hoursBeforeNoon(3),
  status: "warm",
};
const noteOnPilot = {
  id: 1,
  deal_id: 1,
  sales_id: TEAMMATE.id,
  text: "Contract sent.",
  date: hoursBeforeNoon(72),
};

const SAMPLE = {
  sales: [VIEWER, TEAMMATE],
  companies: [summit],
  contacts: [lena],
  contact_notes: [noteOnLena],
  deals: [pilot],
  deal_notes: [noteOnPilot],
} as Partial<Db>;

const withDeals = (count: number) =>
  ({
    sales: [VIEWER],
    deals: Array.from({ length: count }, (_, index) =>
      buildDeal({
        id: index + 1,
        name: `Deal ${index + 1}`,
        sales_id: VIEWER.id,
        created_at: hoursBeforeNoon(index + 1),
      }),
    ),
  }) as Partial<Db>;

const createServer = (data: Partial<Db>) => {
  const provider = createDataProvider({ db: createCrmDb(data), silent: true });
  const readActivity = vi.fn((params: GetListParams) =>
    provider.getList("activity_log", params),
  );
  const dataProvider = {
    ...provider,
    getList: (resource: string, params: GetListParams) =>
      resource === "activity_log"
        ? readActivity(params)
        : provider.getList(resource, params),
  };
  return { readActivity, dataProvider: dataProvider as never };
};

/**
 * Answers like PostgREST over deals imported in one batch, which all have the
 * same date. Postgres may return rows that the requested order leaves tied in a
 * different order for each limit, so this server reverses them past the first two.
 */
const stubImportedDeals = (count: number) => {
  const imported = Array.from({ length: count }, (_, index) => ({
    id: `deal.${index + 1}.created`,
    type: "deal.created",
    date: hoursBeforeNoon(1),
    sales_id: VIEWER.id,
    deal: { id: index + 1, name: `Deal ${index + 1}` },
  }));
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const { pathname, searchParams } = new URL(String(input));
    if (!pathname.endsWith("/activity_log")) return Response.json([VIEWER]);
    const limit = Number(searchParams.get("limit"));
    const isOrderedById = /(^|,)id\./.test(searchParams.get("order") ?? "");
    const found =
      isOrderedById || limit > 2 ? [...imported].reverse() : imported;
    return Response.json(found.slice(0, limit), {
      headers: { "Content-Range": `0-${limit - 1}/${count}` },
    });
  });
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

const renderCard = ({
  dataProvider,
}: Pick<ReturnType<typeof createServer>, "dataProvider">) =>
  render(
    <StoryWrapper dataProvider={dataProvider} i18nProvider={i18nProvider}>
      <WithoutQueryRetries>
        <DashboardActivityLog />
      </WithoutQueryRetries>
    </StoryWrapper>,
  );

const card = () =>
  document.querySelector<HTMLElement>('[data-region="latest-activity"]')!;
const rows = () =>
  [...card().querySelectorAll("li")].map((row) =>
    [...row.querySelectorAll("div > span, p, div + span")].map(
      ({ textContent }) => textContent,
    ),
  );
const sentences = () => rows().map(([sentence]) => sentence);
const showMore = () => page.getByRole("button", { name: "Show more" });
const loadError = () =>
  page.getByText("The latest activity could not be loaded.");

afterEach(async () => {
  vi.unstubAllGlobals();
  await i18nProvider.changeLocale("en");
});

describe("DashboardActivityLog", () => {
  it("shows the two newest entries with who, what and when", async () => {
    await renderCard(createServer(SAMPLE));

    await expect.poll(rows).toEqual([
      [
        "Sam Patel added a note about Lena Ortiz",
        "Front office\nconfirmed.",
        "9:00 AM",
      ],
      ["Riley Chen added the deal Summit pilot", "", "Yesterday"],
    ]);
    await expect
      .element(page.getByRole("heading", { level: 2, name: "Latest activity" }))
      .toBeVisible();
  });

  it("names every kind of entry after Show more", async () => {
    await renderCard(createServer(SAMPLE));

    await showMore().click();

    await expect
      .poll(sentences)
      .toEqual([
        "Sam Patel added a note about Lena Ortiz",
        "Riley Chen added the deal Summit pilot",
        "Sam Patel added a note about the deal Summit pilot",
        "Riley Chen added the contact Lena Ortiz",
        "Riley Chen added the company Summit Ortho",
      ]);
  });

  it("adds ten entries with each Show more until all are shown", async () => {
    await renderCard(createServer(withDeals(15)));
    await expect.poll(rows).toHaveLength(2);

    await showMore().click();
    await expect.poll(rows).toHaveLength(12);

    await showMore().click();
    await expect.poll(rows).toHaveLength(15);
    await expect.element(showMore()).not.toBeInTheDocument();
    expect(sentences().at(-1)).toBe("Riley Chen added the deal Deal 15");
  });

  it("keeps the shown entries after Show more when an import gave them all the same date", async () => {
    stubImportedDeals(21);
    await renderCard({ dataProvider: getDataProvider() as never });
    await expect.poll(rows).toHaveLength(2);
    const shownFirst = sentences();

    await showMore().click();
    await expect.poll(rows).toHaveLength(12);
    const shownSecond = sentences();
    expect(shownSecond.slice(0, 2)).toEqual(shownFirst);

    await showMore().click();
    await expect.poll(rows).toHaveLength(21);
    expect(sentences().slice(0, 12)).toEqual(shownSecond);
  });

  it("shows a contact that has no date without a time", async () => {
    await renderCard(
      createServer({
        sales: [VIEWER],
        contacts: [{ ...lena, first_seen: null as never }],
      }),
    );

    await expect
      .poll(rows)
      .toEqual([["Riley Chen added the contact Lena Ortiz", "", ""]]);
  });

  it("offers no Show more when every entry is shown", async () => {
    await renderCard(createServer(withDeals(2)));

    await expect.poll(rows).toHaveLength(2);
    await expect.element(showMore()).not.toBeInTheDocument();
  });

  it("keeps the shown entries while and after Show more fails, and can try again", async () => {
    const server = createServer(withDeals(15));
    await renderCard(server);
    await expect.poll(rows).toHaveLength(2);
    let failRequest = (_error: Error) => {};
    server.readActivity.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        failRequest = reject;
      }),
    );

    await showMore().click();
    await expect.poll(() => server.readActivity.mock.calls.length).toBe(2);
    expect(rows()).toHaveLength(2);
    failRequest(new Error("offline"));

    await expect.element(loadError()).toBeVisible();
    expect(rows()).toHaveLength(2);
    await showMore().click();
    await expect.poll(rows).toHaveLength(12);
  });

  it("says when there is no activity, with the link that adds a contact", async () => {
    await renderCard(createServer({}));

    await expect.element(page.getByText(/^No activity yet\./)).toBeVisible();
    await expect
      .element(page.getByRole("link", { name: "Add a contact" }))
      .toHaveAttribute("href", "/contacts/create");
  });

  it("shows placeholder rows while the activity loads", async () => {
    const server = createServer({});
    server.readActivity.mockReturnValue(new Promise(() => {}));

    await renderCard(server);

    await expect
      .element(
        page.getByRole("status", { name: "Loading the latest activity" }),
      )
      .toHaveAttribute("aria-busy", "true");
  });

  it("loads the activity again with Retry and keeps the keyboard focus in the card", async () => {
    const server = createServer(SAMPLE);
    server.readActivity.mockRejectedValueOnce(new Error("offline"));
    await renderCard(server);
    await expect.element(loadError()).toBeVisible();

    page.getByRole("button", { name: "Retry" }).element().focus();
    await userEvent.keyboard("{Enter}");

    await expect.poll(rows).toHaveLength(2);
    await expect.element(loadError()).not.toBeInTheDocument();
    expect(card().contains(document.activeElement)).toBe(true);
  });

  it.each([320, 768, 1440, 1920])(
    "never scrolls sideways at %i px",
    async (width) => {
      await page.viewport(width, 800);

      await renderCard(
        createServer({
          sales: [VIEWER],
          deals: [buildDeal({ name: "Long".repeat(60), sales_id: VIEWER.id })],
        }),
      );

      await expect.poll(rows).toHaveLength(1);
      const { scrollWidth, clientWidth } = document.documentElement;
      expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
    },
  );

  it("speaks French", async () => {
    await i18nProvider.changeLocale("fr");

    await renderCard(createServer(SAMPLE));

    await expect
      .poll(() => sentences()[0])
      .toBe("Sam Patel a ajouté une note sur Lena Ortiz");
    await expect
      .element(page.getByRole("button", { name: "Afficher plus" }))
      .toBeVisible();
  });
});

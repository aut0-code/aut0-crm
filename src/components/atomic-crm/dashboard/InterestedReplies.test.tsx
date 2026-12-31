import { QueryClient, useQueryClient } from "@tanstack/react-query";
import { subDays, subHours } from "date-fns";
import {
  CoreAdminContext,
  type DataProvider,
  type GetListParams,
} from "ra-core";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import {
  buildCompany,
  buildContact,
  createTestAuthProvider,
  StoryWrapper,
} from "@/test/StoryWrapper";
import { Layout } from "../layout/Layout";
import { i18nProvider } from "../providers/commons/i18nProvider";
import { getDataProvider } from "../providers/supabase/dataProvider";
import { config } from "../root/config";
import { Dashboard } from "./Dashboard";
import { InterestedReplies } from "./InterestedReplies";
import { MobileDashboard } from "./MobileDashboard";

vi.hoisted(() => {
  window._atomicCrmConfig = {
    supabaseUrl: "http://crm.invalid",
    supabasePublishableKey: "test-key",
  };
});
vi.mock("../providers/supabase/approval-queue", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchApprovalQueue: async () => ({ pending: [], decided: [] }),
}));

const ALLOWED_COLUMNS = "id,contact_id,company_id,interest,occurred_at,summary";

type Event = {
  id: number;
  contact_id: number | null;
  company_id: number | null;
  interest: string | null;
  occurred_at: string;
  summary: string;
};

const NOW = new Date(2026, 11, 30, 10, 5);

const hoursAgo = (hours: number) => subHours(new Date(), hours).toISOString();

const buildEvent = (id: number, overrides: Partial<Event> = {}): Event => ({
  id,
  contact_id: id,
  company_id: null,
  interest: "expressed",
  occurred_at: hoursAgo(id),
  summary: `Summary ${id}`,
  ...overrides,
});

const RECORDS: Record<string, { id: unknown }[]> = {
  contacts: [
    buildContact({ id: 1, first_name: "Lena", last_name: "Ortiz" }),
    buildContact({ id: 2, first_name: "Priya", last_name: "Nair" }),
    buildContact({ id: 3, first_name: "Marcus", last_name: "Webb" }),
    buildContact({ id: 4, first_name: "", last_name: "" }),
  ],
  companies: [
    buildCompany({ id: 1, name: "Summit Ortho" }),
    buildCompany({ id: 2, name: "Clearpath RCM" }),
  ],
  contact_notes: [
    { id: 1, contact_id: 1, date: hoursAgo(1), text: "Called" } as never,
  ],
};

const readEvents = (
  events: Event[],
  { filter, pagination }: GetListParams,
): Event[] => {
  const { page: pageNumber, perPage } = pagination!;
  const interests: string[] = filter["interest@in"].slice(1, -1).split(",");
  return events
    .filter(
      ({ interest, occurred_at }) =>
        interests.includes(interest ?? "") &&
        occurred_at >= filter["occurred_at@gte"],
    )
    .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at))
    .slice((pageNumber - 1) * perPage, pageNumber * perPage);
};

const server = {
  events: [] as Event[],
  readEvents: vi.fn<(params: GetListParams) => Promise<Event[]>>(),
};

const dataProvider = {
  getList: async (resource: string, params: GetListParams) => {
    const data =
      resource === "crm_activity_events"
        ? await server.readEvents(params)
        : (RECORDS[resource] ?? []);
    return { data, total: data.length };
  },
  getMany: async (resource: string, { ids }: { ids: unknown[] }) => ({
    data: RECORDS[resource].filter(({ id }) => ids.includes(id)),
  }),
} as unknown as DataProvider;

const withoutRetries = { queries: { retry: false } };

const WithoutQueryRetries = ({ children }: { children: ReactNode }) => {
  const queryClient = useQueryClient();
  const defaults = queryClient.getDefaultOptions();
  queryClient.setDefaultOptions({
    ...defaults,
    queries: { ...defaults.queries, ...withoutRetries.queries },
  });
  return children;
};

const renderCard = (provider = dataProvider) =>
  render(
    <MemoryRouter>
      <CoreAdminContext
        i18nProvider={i18nProvider}
        authProvider={createTestAuthProvider()}
        dataProvider={provider}
        queryClient={new QueryClient({ defaultOptions: withoutRetries })}
      >
        <InterestedReplies />
      </CoreAdminContext>
    </MemoryRouter>,
  );

const title = () => page.getByRole("heading", { name: "Interested replies" });
const rows = () => page.getByRole("link");
const targets = () =>
  rows()
    .elements()
    .map((row) => row.getAttribute("href"));

const rowTexts = () =>
  rows()
    .elements()
    .map((row) => row.textContent);

beforeEach(async () => {
  vi.setSystemTime(NOW);
  await page.viewport(1280, 800);
  server.events = [];
  server.readEvents
    .mockReset()
    .mockImplementation(async (params) => readEvents(server.events, params));
});

afterEach(async () => {
  vi.useRealTimers();
  config.isDemo = undefined;
  await i18nProvider.changeLocale("en");
});

describe("InterestedReplies", () => {
  it("shows the two newest replies with person, time, summary and chip", async () => {
    server.events = [
      buildEvent(1, {
        interest: "meeting_accepted",
        occurred_at: new Date().toISOString(),
      }),
      buildEvent(2, { occurred_at: subDays(new Date(), 1).toISOString() }),
      buildEvent(3, { occurred_at: subDays(new Date(), 2).toISOString() }),
    ];

    await renderCard();

    await expect.element(title()).toBeVisible();
    await expect
      .poll(targets)
      .toEqual(["/contacts/1/show", "/contacts/2/show"]);
    await expect
      .poll(() => rowTexts()[0])
      .toMatch(/^LOLena Ortiz\d+:\d\d [AP]MSummary 1Meeting accepted$/);
    expect(rowTexts()[1]).toBe("PNPriya NairYesterdaySummary 2Interested");
  });

  it("shows one row per person, with their newest reply", async () => {
    server.events = [
      buildEvent(10, { contact_id: 1 }),
      buildEvent(11, { contact_id: 1 }),
      buildEvent(12, { contact_id: 2 }),
    ];

    await renderCard();

    await expect
      .poll(targets)
      .toEqual(["/contacts/1/show", "/contacts/2/show"]);
    await expect.poll(() => rowTexts()[0]).toMatch(/Summary 10(?!\d)/);
    await expect.element(page.getByText("Summary 11")).not.toBeInTheDocument();
  });

  it("finds the second person behind more than a page of replies from the first", async () => {
    const chatty = Array.from({ length: 60 }, (_, index) =>
      buildEvent(100 + index, { contact_id: 1 }),
    );
    server.events = [...chatty, buildEvent(500, { contact_id: 2 })];

    await renderCard();

    await expect
      .poll(targets)
      .toEqual(["/contacts/1/show", "/contacts/2/show"]);
    await expect.poll(() => rowTexts()[0]).toMatch(/Summary 100(?!\d)/);
  });

  it("leaves out replies older than 30 days and activity without interest", async () => {
    server.events = [
      buildEvent(1, { interest: null }),
      buildEvent(2, { occurred_at: subDays(new Date(), 29).toISOString() }),
      buildEvent(3, { occurred_at: subDays(new Date(), 31).toISOString() }),
    ];

    await renderCard();

    await expect.poll(targets).toEqual(["/contacts/2/show"]);
  });

  it("shows no card when nobody replied with interest in the last 30 days", async () => {
    server.events = [
      buildEvent(1, { occurred_at: subDays(new Date(), 31).toISOString() }),
    ];

    const { container } = await renderCard();

    await expect.poll(() => container.childElementCount).toBe(0);
    expect(server.readEvents).toHaveBeenCalled();
  });

  it("shows and opens the company when a reply has no contact, once per company", async () => {
    server.events = [
      buildEvent(1, { contact_id: null, company_id: 1 }),
      buildEvent(2, { contact_id: null, company_id: 1 }),
      buildEvent(3, { contact_id: 1, company_id: 1 }),
    ];

    await renderCard();

    await expect
      .poll(targets)
      .toEqual(["/companies/1/show", "/contacts/1/show"]);
    await expect
      .poll(() => rowTexts()[0])
      .toMatch(/^SOSummit Ortho.*Summary 1Interested$/);
  });

  it("names a contact without a name by its record number", async () => {
    server.events = [buildEvent(4)];

    await renderCard();

    await expect
      .element(page.getByText("Contact #4", { exact: true }))
      .toBeVisible();
  });

  it("requests the stored summary and no other text of the message", async () => {
    const requests: URL[] = [];
    const answers: Record<string, unknown[]> = {
      crm_activity_events: [buildEvent(1)],
      contacts_summary: RECORDS.contacts.slice(0, 1),
    };
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = new URL(input instanceof Request ? input.url : input);
      requests.push(url);
      return Response.json(answers[url.pathname.split("/").at(-1)!] ?? [], {
        headers: { "Content-Range": "0-0/1" },
      });
    });
    onTestFinished(() => void vi.unstubAllGlobals());

    await renderCard(getDataProvider());

    await expect.poll(() => rowTexts()[0]).toMatch(/Summary 1(?!\d)/);
    const events = requests.filter(({ pathname }) =>
      pathname.endsWith("/crm_activity_events"),
    );
    expect(events).toHaveLength(1);
    const { occurred_at: since, ...query } = Object.fromEntries(
      events[0].searchParams,
    );
    expect(query).toEqual({
      select: ALLOWED_COLUMNS,
      interest: "in.(expressed,meeting_accepted)",
      order: "occurred_at.desc,id.desc.nullslast",
      offset: "0",
      limit: "50",
    });
    const age = Date.now() - Date.parse(since.replace("gte.", ""));
    expect(age / 86_400_000).toBeCloseTo(30, 1);
  });

  it("shows placeholder rows while the replies load", async () => {
    server.readEvents.mockReturnValue(new Promise(() => {}));

    await renderCard();

    await expect
      .element(page.getByRole("status", { name: "Loading interested replies" }))
      .toHaveAttribute("aria-busy", "true");
    await expect.element(title()).not.toBeInTheDocument();
  });

  it("loads the replies again with Retry and keeps the keyboard focus", async () => {
    server.events = [buildEvent(1)];
    server.readEvents.mockRejectedValueOnce(new Error("offline"));
    const { container } = await renderCard();
    await expect
      .element(page.getByText("Interested replies could not be loaded."))
      .toBeVisible();

    await userEvent.tab();
    await userEvent.keyboard("{Enter}");

    await expect.element(title()).toBeVisible();
    await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
    expect(container.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(document.body);
  });

  it("asks nothing and shows nothing with demo data", async () => {
    config.isDemo = true;
    server.events = [buildEvent(1)];

    const { container } = await renderCard();

    expect(container.childElementCount).toBe(0);
    expect(server.readEvents).not.toHaveBeenCalled();
  });

  it.each([320, 768, 1440, 1920])(
    "wraps long text without sideways scrolling at %i px",
    async (width) => {
      await page.viewport(width, 800);
      server.events = [
        buildEvent(1, { summary: "Unbroken".repeat(60) }),
        buildEvent(2, { interest: "meeting_accepted" }),
      ];

      await renderCard();

      await expect.element(title()).toBeVisible();
      const { scrollWidth, clientWidth } = document.documentElement;
      expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
    },
  );

  it("speaks French", async () => {
    await i18nProvider.changeLocale("fr");
    server.events = [buildEvent(1, { interest: "meeting_accepted" })];

    await renderCard();

    await expect
      .element(page.getByRole("heading", { name: "Réponses intéressées" }))
      .toBeVisible();
    await expect.element(page.getByText("Rendez-vous accepté")).toBeVisible();
  });
});

describe("Today", () => {
  const level2 = (name: string) =>
    page.getByRole("heading", { level: 2, name });
  const renderToday = (Page: typeof Dashboard, layout?: typeof Layout) =>
    render(
      <StoryWrapper dataProvider={dataProvider as never} layout={layout}>
        <WithoutQueryRetries>
          <Page />
        </WithoutQueryRetries>
      </StoryWrapper>,
    );

  it("puts the card above Pipeline and Hot Contacts", async () => {
    server.events = [buildEvent(1)];

    await renderToday(Dashboard);

    await expect.element(title()).toBeVisible();
    await expect.element(level2("Hot Contacts")).toBeVisible();
    const headings = page
      .getByRole("heading", { level: 2 })
      .elements()
      .map((element) => element.textContent);
    const first = headings.indexOf("Interested replies");
    expect(headings.slice(first, first + 3)).toEqual([
      "Interested replies",
      "Pipeline",
      "Hot Contacts",
    ]);
  });

  it("keeps the last replies and offers Retry after a failed refresh", async () => {
    server.events = [buildEvent(1)];
    await renderToday(Dashboard, Layout);
    await expect.element(title()).toBeVisible();

    server.readEvents.mockRejectedValue(new Error("offline"));
    await page.getByRole("button", { name: "Refresh" }).click();

    await expect
      .element(page.getByText("Interested replies could not be loaded."))
      .toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Retry" }))
      .toBeVisible();
    await expect.element(page.getByText("Summary 1")).toBeVisible();
  });

  it("shows no card on a phone", async () => {
    await page.viewport(390, 844);
    server.events = [buildEvent(1)];

    await renderToday(MobileDashboard);

    await expect
      .element(page.getByRole("heading", { name: "Latest Activity" }))
      .toBeVisible();
    await expect.element(title()).not.toBeInTheDocument();
    expect(server.readEvents).not.toHaveBeenCalled();
  });
});

import type { Identifier } from "ra-core";
import { useLocation } from "react-router";
import { page } from "vitest/browser";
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
import { getDataProvider } from "../providers/supabase/dataProvider";
import type { CompanyTimelineEntry, ContactNote, DealNote } from "../types";

const { serve } = vi.hoisted(() => {
  window._atomicCrmConfig = {
    supabaseUrl: "http://crm.invalid",
    supabasePublishableKey: "test-key",
  };
  return { serve: vi.fn<(url: URL) => Response | Promise<Response>>() };
});
vi.mock("../providers/supabase/supabase", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  const client = createClient("http://crm.invalid", "test-key", {
    auth: { persistSession: false },
    global: { fetch: async (input) => serve(new URL(String(input))) },
  });
  return { getSupabaseClient: () => client };
});

const RILEY = 0;
const SAM = 3;
const LENAS_REPLY = 1;
const COPIED_REPLY = 2;
const ID_OF_BOTH_NOTES = 7;
const QUERY_RETRIES_TIMEOUT_MS = 20000;

const SUMMIT = buildCompany({ id: 1, name: "Summit Ortho" });
const LENA = buildContact({
  id: 1,
  company_id: 1,
  first_name: "Lena",
  last_name: "Ortiz",
});
const JANE = buildContact({
  id: 2,
  first_name: "Jane",
  last_name: "Synthetic",
});
const PILOT = buildDeal({ id: 5, company_id: 1, name: "Summit Ortho pilot" });
const DATA = {
  companies: [SUMMIT],
  contacts: [LENA, JANE],
  deals: [PILOT],
  sales: [
    buildSale({ id: RILEY, first_name: "Riley", last_name: "Chen" }),
    buildSale({ id: SAM, first_name: "Sam", last_name: "Patel" }),
  ],
  contact_notes: [
    {
      id: ID_OF_BOTH_NOTES,
      contact_id: 1,
      text: "Disputes are handled in house",
      date: "2026-01-31T11:00:00Z",
      sales_id: SAM,
      status: "warm",
    } as ContactNote,
  ],
  deal_notes: [
    {
      id: ID_OF_BOTH_NOTES,
      deal_id: 5,
      text: "Wants a pilot first",
      date: "2026-01-31T08:00:00Z",
      sales_id: RILEY,
    } as DealNote,
  ],
};
const EVENTS = [
  { id: LENAS_REPLY, contact_id: LENA.id },
  { id: COPIED_REPLY, contact_id: JANE.id },
];

const buildEntry = (
  overrides: Partial<CompanyTimelineEntry> & { id: string },
): CompanyTimelineEntry => ({
  company_id: 1,
  contact_id: null,
  occurred_at: "2026-01-31T12:00:00Z",
  entry_kind: "email",
  entry_group: "outreach",
  actor_kind: null,
  actor_sales_id: null,
  direction: null,
  summary: null,
  interest: null,
  outcome: null,
  source_url: null,
  note_id: null,
  draft_id: null,
  deal_id: null,
  event_id: null,
  inbox_address: null,
  subject: null,
  ...overrides,
});
const by = (id: Identifier) =>
  ({ actor_kind: "person", actor_sales_id: id }) as const;

const REPLY = buildEntry({
  id: "event.1.1",
  contact_id: 1,
  direction: "inbound",
  event_id: LENAS_REPLY,
});
const NOTE = buildEntry({
  id: "contact_note.7.1",
  ...by(SAM),
  occurred_at: "2026-01-31T11:00:00Z",
  entry_kind: "note",
  entry_group: "note",
  contact_id: 1,
  note_id: ID_OF_BOTH_NOTES,
  summary: "Disputes are handled in house",
});
const DRAFT = buildEntry({
  id: "draft.6.1",
  ...by(SAM),
  occurred_at: "2026-01-31T10:00:00Z",
  entry_kind: "draft",
  contact_id: 1,
  draft_id: 6,
  summary: "Following up",
});
const CALL = buildEntry({
  id: "event.12.1",
  ...by(RILEY),
  occurred_at: "2026-01-31T09:00:00Z",
  entry_kind: "call",
  direction: "outbound",
  contact_id: 1,
  event_id: 12,
});
const DEAL_NOTE = buildEntry({
  id: "deal_note.7.1",
  ...by(RILEY),
  occurred_at: "2026-01-31T08:00:00Z",
  entry_kind: "deal_note",
  entry_group: "note",
  note_id: ID_OF_BOTH_NOTES,
  deal_id: 5,
  summary: "Wants a pilot first",
});
const TEXT = buildEntry({
  ...CALL,
  id: "event.13.1",
  occurred_at: "2026-01-31T07:00:00Z",
  entry_kind: "text",
  event_id: 13,
});
const MEETING = buildEntry({
  ...CALL,
  id: "event.14.1",
  occurred_at: "2026-01-31T06:00:00Z",
  entry_kind: "meeting",
  event_id: 14,
});
const DEAL = buildEntry({
  id: "deal.5.1",
  ...by(RILEY),
  occurred_at: "2026-01-31T05:00:00Z",
  entry_kind: "deal_added",
  entry_group: "record",
  deal_id: 5,
  summary: "Summit Ortho pilot",
});
const ADDED = buildEntry({
  id: "company.1.1",
  ...by(SAM),
  occurred_at: "2026-01-31T04:00:00Z",
  entry_kind: "company_added",
  entry_group: "record",
});
const OLDEST_FIRST = [
  ADDED,
  DEAL,
  MEETING,
  TEXT,
  DEAL_NOTE,
  CALL,
  DRAFT,
  NOTE,
  REPLY,
];
const TITLES = [
  "Lena Ortiz replied by email",
  "Sam Patel added a note about Lena Ortiz",
  "Sam Patel prepared a draft for Lena Ortiz",
  "Riley Chen called Lena Ortiz",
  "Riley Chen added a note about the deal Summit Ortho pilot",
  "Riley Chen sent a text to Lena Ortiz",
  "Riley Chen had a meeting with Lena Ortiz",
  "Riley Chen added the deal Summit Ortho pilot",
  "Sam Patel added the company",
];

const answerTimeline = (
  entries: CompanyTimelineEntry[],
  searchParams: URLSearchParams,
) => {
  const group = searchParams.get("entry_group")?.replace("eq.", "");
  const leftOut = searchParams
    .get("entry_kind")
    ?.match(/^not\.in\.\((.*)\)$/)?.[1]
    .split(",");
  const matches = entries.filter(
    ({ company_id, entry_group, entry_kind }) =>
      searchParams.get("company_id") === `eq.${company_id}` &&
      (!group || entry_group === group) &&
      !leftOut?.includes(entry_kind),
  );
  const sorted = searchParams.get("order")?.startsWith("occurred_at.desc")
    ? [...matches].sort((a, b) => b.occurred_at.localeCompare(a.occurred_at))
    : matches;
  const offset = Number(searchParams.get("offset") ?? 0);
  const rows = sorted.slice(offset, offset + Number(searchParams.get("limit")));
  return Response.json(rows, {
    headers: {
      "Content-Range": `${offset}-${offset + rows.length - 1}/${sorted.length}`,
    },
  });
};

const serveTimeline = (entries: CompanyTimelineEntry[]) =>
  serve.mockImplementation(({ pathname, searchParams }) =>
    pathname === "/rest/v1/company_timeline"
      ? answerTimeline(entries, searchParams)
      : Response.json([]),
  );

const openCompany = async (
  path: string,
  { locale }: { locale?: string } = {},
) => {
  if (locale) await i18nProvider.changeLocale(locale);
  const base = createDataProvider({
    db: createCrmDb(DATA),
    latency: 0,
    silent: true,
  });
  await render(
    <StoryWrapper
      dataProvider={{
        ...base,
        getList: (resource: string, params: any): Promise<any> =>
          (resource === "company_timeline" ? getDataProvider() : base).getList(
            resource,
            params,
          ),
        getMany: async (resource: string, params: any): Promise<any> =>
          resource === "crm_activity_events"
            ? { data: EVENTS.filter(({ id }) => params.ids.includes(id)) }
            : base.getMany(resource, params),
      }}
      initialEntries={[path]}
      layout={({ children }) => (
        <>
          {children}
          <output>{useLocation().pathname}</output>
        </>
      )}
      {...(locale && { i18nProvider })}
    >
      {null}
    </StoryWrapper>,
  );
};

const openActivityTab = (
  entries: CompanyTimelineEntry[],
  options?: { locale?: string },
) => {
  serveTimeline(entries);
  return openCompany("/companies/1/show/activity", options);
};
const openOverview = () => openCompany("/companies/1/show");

const timeline = () =>
  page.elementLocator(document.querySelector('[data-region="timeline"]')!);
const items = () => page.getByRole("list").getByRole("listitem");
const readTitle = (item: Element) =>
  item.querySelector("b")?.parentElement?.textContent;
const readTitles = () => items().elements().map(readTitle);
const readCardTitles = () =>
  [...document.querySelectorAll('[data-region="recent-activity"] li')].map(
    readTitle,
  );
const chooseFilter = (name: string) =>
  page.getByRole("button", { name, exact: true }).click();

describe("CompanyActivity", () => {
  beforeEach(async () => {
    await page.viewport(1280, 900);
    serve.mockReset();
    const { fetch } = window;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: object) => {
      const url = new URL(
        input instanceof Request ? input.url : input,
        window.location.href,
      );
      return url.origin === "http://crm.invalid"
        ? serve(url)
        : fetch(input, init);
    });
    return async () => {
      vi.unstubAllGlobals();
      await i18nProvider.changeLocale("en");
    };
  });

  it("the Activity tab lists every kind newest first", async () => {
    await openActivityTab(OLDEST_FIRST);

    await expect.poll(readTitles).toEqual(TITLES);
    await expect
      .element(timeline().getByRole("heading", { name: "Activity" }))
      .toBeVisible();
  });

  it("the Notes filter shows only notes", async () => {
    await openActivityTab(OLDEST_FIRST);
    await expect.poll(readTitles).toEqual(TITLES);

    await chooseFilter("Notes");
    await expect.poll(readTitles).toEqual([TITLES[1], TITLES[4]]);

    await chooseFilter("Outreach");
    await expect
      .poll(readTitles)
      .toEqual([0, 2, 3, 5, 6].map((index) => TITLES[index]));

    await chooseFilter("All");
    await expect.poll(readTitles).toEqual(TITLES);
  });

  it("Show more loads the next page", async () => {
    const calls = Array.from({ length: 21 }, (_, index) =>
      buildEntry({
        ...CALL,
        id: `event.${100 + index}.1`,
        occurred_at: new Date(Date.UTC(2026, 0, 31, 12, -index)).toISOString(),
        summary: `Call ${index}`,
      }),
    );
    const readCalls = () =>
      items()
        .elements()
        .map(({ textContent }) => textContent?.match(/Call \d+/)?.[0]);
    const summaries = calls.map(({ summary }) => summary);
    await openActivityTab(calls);
    await expect.poll(readCalls).toEqual(summaries.slice(0, 20));

    await page.getByRole("button", { name: "Show more" }).click();

    await expect.poll(readCalls).toEqual(summaries);
    await expect
      .element(page.getByRole("button", { name: "Show more" }))
      .not.toBeInTheDocument();
  });

  it.each<[string, string, Partial<CompanyTimelineEntry>]>([
    [
      "a shared inbox reply names its address",
      "frontdesk@example.com replied by email",
      { inbox_address: "frontdesk@example.com" },
    ],
    [
      "a shared inbox reply without an address says Shared inbox",
      "Shared inbox replied by email",
      {},
    ],
    [
      "a shared inbox reply that a teammate logged still names the inbox",
      "Shared inbox replied by email",
      by(RILEY),
    ],
  ])("%s", async (_case, title, overrides) => {
    await openActivityTab([
      buildEntry({ ...REPLY, contact_id: null, event_id: 404, ...overrides }),
    ]);

    await expect.poll(readTitles).toEqual([title]);
    expect(items().getByRole("link").elements()).toHaveLength(0);
  });

  it.each<[string, Partial<CompanyTimelineEntry>]>([
    [
      "the practice has an email address",
      { inbox_address: "desk@example.invalid" },
    ],
    ["the practice has no email address", {}],
    [
      "a teammate logged it",
      { ...by(RILEY), inbox_address: "desk@example.invalid" },
    ],
  ])(
    "a text to the practice from an unknown sender names nobody: %s",
    async (_case, overrides) => {
      await openActivityTab([
        buildEntry({
          ...REPLY,
          entry_kind: "text",
          contact_id: null,
          event_id: 404,
          summary: "Asked for a call back",
          ...overrides,
        }),
      ]);

      await expect.poll(readTitles).toEqual(["Incoming text"]);
      await expect
        .element(items().getByText("Asked for a call back"))
        .toBeVisible();
      await expect
        .element(page.getByText("desk@example.invalid"))
        .not.toBeInTheDocument();
    },
  );

  it.each([
    ["Lena Ortiz replied by text", REPLY],
    ["Lena Ortiz texted", { ...REPLY, ...by(RILEY) }],
  ])(
    "names and links the contact who sent a text: %s",
    async (title, reply) => {
      await openActivityTab([buildEntry({ ...reply, entry_kind: "text" })]);

      await expect.poll(readTitles).toEqual([title]);
      await expect
        .element(items().getByRole("link", { name: "Lena Ortiz" }))
        .toHaveAttribute("href", "/contacts/1/show");
    },
  );

  it.each([
    ["a reply", REPLY],
    ["a reply that a teammate logged", { ...REPLY, ...by(RILEY) }],
    ["a note", NOTE],
    ["a draft", DRAFT],
    ["a call", CALL],
    ["a text", TEXT],
    ["a meeting", MEETING],
  ])("each entry about a person opens that contact: %s", async (_, entry) => {
    await openActivityTab([entry]);

    await items().getByRole("link", { name: "Lena Ortiz" }).click();

    await expect
      .element(page.getByText("/contacts/1/show", { exact: true }))
      .toBeInTheDocument();
  });

  it.each<[string, Partial<CompanyTimelineEntry>]>([
    ["Lena Ortiz replied by email", {}],
    ["Lena Ortiz called", { entry_kind: "call" }],
    ["Riley Chen had a meeting with Lena Ortiz", { entry_kind: "meeting" }],
  ])(
    "says who did what when a teammate logged an inbound event: %s",
    async (title, overrides) => {
      await openActivityTab([
        buildEntry({ ...REPLY, ...by(RILEY), ...overrides }),
      ]);

      await expect.poll(readTitles).toEqual([title]);
    },
  );

  it("names and links the sender of a reply that a person here was copied on", async () => {
    await openActivityTab([buildEntry({ ...REPLY, event_id: COPIED_REPLY })]);

    await expect.poll(readTitles).toEqual(["Jane Synthetic replied by email"]);
    await expect
      .element(items().getByRole("link", { name: "Jane Synthetic" }))
      .toHaveAttribute("href", "/contacts/2/show");
  });

  it("shows a deal note's own text and leaves its editing to the deal", async () => {
    await openActivityTab([DEAL_NOTE]);

    await expect
      .element(items().getByText("Wants a pilot first"))
      .toBeVisible();
    expect(items().getByRole("button").elements()).toHaveLength(0);
  });

  it("reads the list again after a contact note is deleted here", async () => {
    await openActivityTab([NOTE, ADDED]);
    await page.getByRole("button", { name: "More note actions" }).click();

    await page.getByRole("menuitem", { name: "Delete note" }).click();

    await expect.poll(readTitles).toEqual(["Sam Patel added the company"]);
  });

  it("keeps the French word order around the contact's name", async () => {
    await openActivityTab(OLDEST_FIRST, { locale: "fr" });

    await expect
      .poll(readTitles)
      .toEqual([
        "Lena Ortiz a répondu par e-mail",
        "Sam Patel a ajouté une note sur Lena Ortiz",
        "Sam Patel a préparé un brouillon pour Lena Ortiz",
        "Riley Chen a appelé Lena Ortiz",
        "Riley Chen a ajouté une note sur l'affaire Summit Ortho pilot",
        "Riley Chen a envoyé un SMS à Lena Ortiz",
        "Riley Chen a eu un rendez-vous avec Lena Ortiz",
        "Riley Chen a ajouté l'affaire Summit Ortho pilot",
        "Sam Patel a ajouté l'entreprise",
      ]);
  });

  it("the Overview card leaves out drafts, deals and deal notes", async () => {
    serveTimeline([
      ADDED,
      CALL,
      { ...DEAL, occurred_at: "2026-01-31T14:00:00Z" },
      { ...DEAL_NOTE, occurred_at: "2026-01-31T13:00:00Z" },
      DRAFT,
      NOTE,
      REPLY,
    ]);

    await openOverview();

    await expect
      .poll(readCardTitles)
      .toEqual([TITLES[0], TITLES[1], TITLES[3]]);
    await expect
      .element(page.getByRole("heading", { name: "Recent activity" }))
      .toBeVisible();
  });

  it("the Overview card offers Retry when the activity does not load", async () => {
    serve.mockImplementation(({ pathname }) =>
      pathname === "/rest/v1/company_timeline"
        ? Response.json({ message: "refused" }, { status: 400 })
        : Response.json([]),
    );
    await openOverview();
    await expect
      .element(page.getByText("The activity could not be loaded."), {
        timeout: QUERY_RETRIES_TIMEOUT_MS,
      })
      .toBeVisible();

    serveTimeline([NOTE]);
    await page.getByRole("button", { name: "Retry" }).click();

    await expect.poll(readCardTitles).toEqual([TITLES[1]]);
    await expect
      .element(page.getByText("The activity could not be loaded."))
      .not.toBeInTheDocument();
  });

  it("the Overview card says when there is no activity yet", async () => {
    serveTimeline([DRAFT, DEAL, DEAL_NOTE]);

    await openOverview();

    await expect.element(page.getByText("No activity yet")).toBeVisible();
  });

  it("says that a company has no activity yet", async () => {
    await openActivityTab([]);

    await expect.element(page.getByText("No activity yet")).toBeVisible();
  });

  it.each([320, 1920])(
    "shows the same entries without sideways scroll %i px wide",
    async (width) => {
      await page.viewport(width, 900);
      await openActivityTab(
        OLDEST_FIRST.map((entry) => ({
          ...entry,
          note_id: entry.entry_kind === "note" ? null : entry.note_id,
          summary: entry.summary && `${entry.summary} ${"unbroken".repeat(40)}`,
          subject: entry.entry_kind === "email" ? "unbroken".repeat(25) : null,
        })),
      );
      await expect.poll(() => items().elements().length).toBe(9);

      const { scrollWidth, clientWidth } = document.documentElement;
      expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
    },
  );
});

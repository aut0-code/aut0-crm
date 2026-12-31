import type { GetListParams } from "ra-core";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import {
  buildContact,
  buildSale,
  createCrmDb,
  StoryWrapper,
} from "@/test/StoryWrapper";
import { createDataProvider } from "../providers/fakerest";
import { config } from "../root/config";
import type { ContactNote, ContactTimelineEntry } from "../types";
import { RecordTimeline } from "./RecordTimeline";

const { serve } = vi.hoisted(() => ({
  serve: vi.fn<(url: URL) => Response>(),
}));
vi.mock("../providers/supabase/supabase", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  const client = createClient("http://crm.invalid", "test-key", {
    auth: { persistSession: false },
    global: { fetch: async (input) => serve(new URL(String(input))) },
  });
  return { getSupabaseClient: () => client };
});

const LENA = buildContact({
  id: 1,
  first_name: "Lena",
  last_name: "Ortiz",
  email_jsonb: [{ email: "lena@example.com", type: "Work" }],
  phone_jsonb: [{ number: "(555) 010-0142", type: "Work" }],
  linkedin_url: "https://www.linkedin.com/in/lena",
});
const MEMBERS = [
  buildSale({ id: 0, first_name: "Riley", last_name: "Chen" }),
  buildSale({ id: 2, first_name: "Grok", last_name: "Bot" }),
];

const minutesBefore = (minutes: number) =>
  new Date(Date.UTC(2026, 0, 31, 12, 0) - minutes * 60_000).toISOString();

const buildEntry = (
  overrides: Partial<ContactTimelineEntry> & { id: string },
): ContactTimelineEntry => ({
  contact_id: 1,
  occurred_at: minutesBefore(0),
  entry_kind: "email",
  entry_group: "outreach",
  actor_kind: null,
  actor_sales_id: null,
  direction: "inbound",
  summary: null,
  interest: null,
  source_url: null,
  note_id: null,
  draft_id: null,
  deal_id: null,
  event_id: null,
  ...overrides,
});

const buildNoteEntry = ({ id, text, date }: ContactNote) =>
  buildEntry({
    id: `contact_note.${id}.1`,
    occurred_at: date,
    entry_kind: "note",
    entry_group: "note",
    actor_kind: "person",
    actor_sales_id: 0,
    direction: null,
    summary: text,
    note_id: id,
  });

const NOTE: ContactNote = {
  id: 7,
  contact_id: 1,
  text: "Met at the fair",
  date: minutesBefore(0),
  sales_id: 0,
  status: "warm",
  attachments: [
    { src: "http://127.0.0.1/agenda.pdf", title: "agenda.pdf" },
  ] as ContactNote["attachments"],
};

const EACH_GROUP = [
  buildEntry({ id: "event.1.1", summary: "Asked about offers" }),
  buildNoteEntry({ ...NOTE, date: minutesBefore(1) }),
  buildEntry({
    id: "deal.5.1",
    occurred_at: minutesBefore(2),
    entry_kind: "deal_added",
    entry_group: "record",
    actor_kind: "person",
    actor_sales_id: 0,
    direction: null,
    summary: "Summit Ortho pilot",
    deal_id: 5,
  }),
  buildEntry({
    id: "contact.1.1",
    occurred_at: minutesBefore(3),
    entry_kind: "contact_added",
    entry_group: "record",
    direction: null,
  }),
];

const readTimeline = (
  entries: ContactTimelineEntry[],
  { filter, pagination }: GetListParams,
) => {
  const matches = entries.filter(
    ({ contact_id, entry_group, entry_kind }) =>
      contact_id === filter.contact_id &&
      (!filter.entry_group || entry_group === filter.entry_group) &&
      entry_kind !== filter["entry_kind@neq"],
  );
  const { page: number, perPage } = pagination!;
  return {
    data: matches.slice((number - 1) * perPage, number * perPage),
    total: matches.length,
  };
};

const createBase = () =>
  createDataProvider({
    db: createCrmDb({
      contacts: [LENA],
      contact_notes: [NOTE],
      sales: MEMBERS,
    }),
    latency: 0,
    silent: true,
  });

const renderTimeline = async (
  entries: ContactTimelineEntry[],
  {
    base = createBase(),
    read = async (params) => readTimeline(entries, params),
  }: {
    base?: ReturnType<typeof createBase>;
    read?: (
      params: GetListParams,
    ) => Promise<{ data: ContactTimelineEntry[]; total: number }>;
  } = {},
) => {
  const { container } = await render(
    <StoryWrapper
      dataProvider={{
        ...base,
        getList: (resource: string, params: any): Promise<any> =>
          resource === "contact_timeline"
            ? read(params)
            : base.getList(resource, params),
      }}
    >
      <RecordTimeline contact={LENA} />
    </StoryWrapper>,
  );
  return { container, base };
};

const items = () => page.getByRole("listitem");
const readTitles = () =>
  items()
    .elements()
    .map((item) => item.querySelector("b")?.parentElement?.textContent);
const chooseFilter = (name: string) =>
  page.getByRole("button", { name, exact: true }).click();

describe("RecordTimeline", () => {
  beforeEach(async () => {
    await page.viewport(1280, 900);
    serve.mockReset().mockImplementation(() => Response.json([]));
    config.supabaseUrl = "http://crm.invalid";
    return () => {
      delete config.supabaseUrl;
    };
  });

  it("filters by notes and outreach, and shows added deals under All only", async () => {
    await renderTimeline(EACH_GROUP);
    const all = [
      "Lena Ortiz replied by email",
      "Riley Chen added a note",
      "Riley Chen added the deal Summit Ortho pilot",
    ];
    await expect.poll(readTitles).toEqual(all);

    await chooseFilter("Notes");
    await expect.poll(readTitles).toEqual(["Riley Chen added a note"]);
    await expect
      .element(page.getByRole("button", { name: "Notes", exact: true }))
      .toHaveAttribute("aria-pressed", "true");

    await chooseFilter("Outreach");
    await expect.poll(readTitles).toEqual(["Lena Ortiz replied by email"]);

    await chooseFilter("All");
    await expect.poll(readTitles).toEqual(all);
  });

  it("leaves the entry for the contact being added out of a full page of 20", async () => {
    const calls = Array.from({ length: 20 }, (_, index) =>
      buildEntry({ id: `event.${index}.1`, summary: `Call ${index}` }),
    );
    await renderTimeline([EACH_GROUP[3], ...calls]);

    await expect.poll(() => items().elements().length).toBe(20);
    await expect
      .element(page.getByRole("button", { name: "Show more" }))
      .not.toBeInTheDocument();
  });

  it("shows more after 20 entries and repeats none when a new one arrives between", async () => {
    const summaries = Array.from(
      { length: 25 },
      (_, index) => `Reply ${index}`,
    );
    let entries = summaries.map((summary, index) =>
      buildEntry({
        id: `event.${index}.1`,
        occurred_at: minutesBefore(index),
        summary,
      }),
    );
    const { container } = await renderTimeline([], {
      read: async (params) => readTimeline(entries, params),
    });
    const readSummaries = () =>
      Array.from(
        container.querySelectorAll("li"),
        (item) => item.textContent?.match(/Reply \d+/)?.[0],
      );
    await expect.poll(readSummaries).toEqual(summaries.slice(0, 20));

    entries = [buildEntry({ id: "event.99.1", summary: "Newest" }), ...entries];
    await page.getByRole("button", { name: "Show more" }).click();

    await expect.poll(readSummaries).toEqual(summaries);
    await expect
      .element(page.getByRole("button", { name: "Show more" }))
      .not.toBeInTheDocument();
  });

  it.each<[string, Partial<ContactTimelineEntry>]>([
    ["Lena Ortiz replied by email", {}],
    ["Lena Ortiz replied by text", { entry_kind: "text" }],
    ["Lena Ortiz called", { entry_kind: "call" }],
    ["Someone sent an email", { direction: "outbound" }],
    ["Someone sent a text", { entry_kind: "text", direction: "outbound" }],
    [
      "Riley Chen called",
      {
        entry_kind: "call",
        direction: "outbound",
        actor_kind: "person",
        actor_sales_id: 0,
      },
    ],
    [
      "Someone had a meeting",
      {
        entry_kind: "meeting",
        direction: "outbound",
        actor_kind: "person",
        actor_sales_id: 404,
      },
    ],
    [
      "Someone added a deal",
      { entry_kind: "deal_added", entry_group: "record", direction: null },
    ],
    [
      "SomeoneAgent replied by email",
      { actor_kind: "agent", actor_sales_id: null },
    ],
    [
      "Grok BotAgent prepared a draft",
      {
        entry_kind: "draft",
        direction: null,
        actor_kind: "agent",
        actor_sales_id: 2,
      },
    ],
  ])("says who did what: %s", async (title, overrides) => {
    await renderTimeline([buildEntry({ id: "entry.1", ...overrides })]);

    await expect.poll(readTitles).toEqual([title]);
  });

  it("shows the interest of a reply and the decision on each draft", async () => {
    serve.mockImplementation(() =>
      Response.json([
        { draft_id: 1, decision: null },
        { draft_id: 2, decision: "approved" },
        { draft_id: 3, decision: "rejected" },
      ]),
    );
    const buildDraft = (id: number) =>
      buildEntry({
        id: `draft.${id}.1`,
        entry_kind: "draft",
        direction: null,
        summary: `Subject ${id}`,
        draft_id: id,
      });

    await renderTimeline([
      buildEntry({ id: "event.1.1", interest: "meeting_accepted" }),
      buildEntry({ id: "event.2.1", interest: "expressed" }),
      ...[1, 2, 3, 4].map(buildDraft),
    ]);

    const chips = [
      /Meeting accepted$/,
      /Interested$/,
      /Subject 1Pending approval$/,
      /Subject 2Approved$/,
      /Subject 3Rejected$/,
      /Subject 4$/,
    ];
    for (const [index, chip] of chips.entries()) {
      await expect.element(items().nth(index)).toMatchTextContent(chip);
    }
  });

  it("links only the entry that has its own source, never the contact's page", async () => {
    const source = "https://mail.google.com/mail/#all/abc";
    const { container } = await renderTimeline([
      buildEntry({ id: "event.1.1", source_url: source }),
      buildEntry({ id: "event.2.1" }),
      buildEntry({ id: "event.3.1", source_url: "javascript:alert(1)" }),
    ]);

    await expect
      .element(items().nth(0).getByRole("link", { name: "Open the original" }))
      .toHaveAttribute("href", source);
    expect(container.querySelectorAll("a")).toHaveLength(1);
  });

  it("asks for a draft's decision only, and shows no address or message", async () => {
    serve.mockImplementation(() =>
      Response.json([{ draft_id: 5, decision: null }]),
    );
    const { container } = await renderTimeline([
      buildEntry({
        id: "draft.5.1",
        entry_kind: "draft",
        direction: null,
        summary: "Following up on our call",
        draft_id: 5,
      }),
      ...EACH_GROUP,
    ]);
    await expect.element(page.getByText("Pending approval")).toBeVisible();

    const requests = serve.mock.calls.map(([url]) => [
      url.pathname,
      Object.fromEntries(url.searchParams),
    ]);
    expect(requests).toEqual([
      [
        "/rest/v1/crm_outreach_approval_state",
        { select: "draft_id,decision", draft_id: "in.(5)" },
      ],
    ]);
    expect(container.textContent).not.toMatch(/lena@example|010-0142/);
  });

  describe("notes", () => {
    const openActions = async () => {
      await page.getByRole("button", { name: "More note actions" }).click();
    };

    it("shows the note's attachments", async () => {
      await renderTimeline([buildNoteEntry(NOTE)]);

      await expect
        .element(page.getByRole("link", { name: "agenda.pdf" }))
        .toBeVisible();
    });

    it("saves an edited note and reads the timeline again", async () => {
      const read = vi.fn(async (params: GetListParams) =>
        readTimeline([buildNoteEntry(NOTE)], params),
      );
      const { base } = await renderTimeline([], { read });
      await openActions();
      await page.getByRole("menuitem", { name: "Edit note" }).click();
      const readsBefore = read.mock.calls.length;

      await page.getByRole("textbox").first().fill("Met at the conference");
      await page.getByRole("button", { name: "Update note" }).click();

      await expect
        .element(page.getByText("Met at the conference"))
        .toBeVisible();
      await expect
        .element(page.getByRole("button", { name: "Update note" }))
        .not.toBeInTheDocument();
      const { data } = await base.getOne("contact_notes", { id: 7 });
      expect(data.text).toBe("Met at the conference");
      await expect
        .poll(() => read.mock.calls.length)
        .toBeGreaterThan(readsBefore);
    });

    it("removes a deleted note at once and brings it back with Undo", async () => {
      await renderTimeline([buildNoteEntry(NOTE), EACH_GROUP[2]]);
      await openActions();

      await page.getByRole("menuitem", { name: "Delete note" }).click();

      await expect
        .element(page.getByText("Met at the fair"))
        .not.toBeInTheDocument();
      await expect
        .element(page.getByRole("button", { name: "All", exact: true }))
        .toHaveFocus();
      await page.getByRole("button", { name: "Undo" }).click();
      await expect.element(page.getByText("Met at the fair")).toBeVisible();
    });

    it("says that no activity is left once the only note is deleted for good", async () => {
      const base = createBase();
      await renderTimeline([], {
        base,
        read: async (params) => {
          const { data } = await base.getList("contact_notes", {
            filter: { contact_id: 1 },
            pagination: { page: 1, perPage: 10 },
            sort: { field: "id", order: "ASC" },
          });
          return readTimeline(
            data.map((note) => buildNoteEntry(note as ContactNote)),
            params,
          );
        },
      });
      await openActions();

      await page.getByRole("menuitem", { name: "Delete note" }).click();

      // The deletion is sent when its Undo message closes.
      await expect
        .poll(() => page.getByText("No activity yet").query(), {
          timeout: 12_000,
        })
        .not.toBeNull();
    });

    it("offers no edit or delete for a note that is only a logged activity", async () => {
      await renderTimeline([
        buildEntry({
          id: "event.8.1",
          entry_kind: "note",
          entry_group: "note",
          summary: "Logged by an agent",
          event_id: 8,
        }),
      ]);

      await expect.element(page.getByText("Logged by an agent")).toBeVisible();
      expect(
        page.getByRole("button", { name: "More note actions" }).query(),
      ).toBeNull();
    });
  });

  it("shows a placeholder while it loads", async () => {
    await renderTimeline([], { read: () => new Promise(() => {}) });

    await expect
      .element(page.getByRole("status", { name: "Loading the timeline" }))
      .toBeVisible();
  });

  it("says when it could not load, and loads on Retry", async () => {
    let isOffline = true;
    await renderTimeline([], {
      read: async (params) => {
        if (isOffline) throw new Error("Failed to fetch");
        return readTimeline(EACH_GROUP, params);
      },
    });
    await expect
      .element(page.getByRole("alert"))
      .toMatchTextContent("The timeline could not be loaded.");

    isOffline = false;
    await page.getByRole("button", { name: "Retry" }).click();

    await expect.poll(() => items().elements().length).toBe(3);
    await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
  });

  it("explains an empty timeline, and an empty filter with a way back", async () => {
    await renderTimeline([EACH_GROUP[2]]);
    await expect.poll(() => items().elements().length).toBe(1);

    await chooseFilter("Outreach");
    await expect
      .element(page.getByText("No entries match this filter"))
      .toBeVisible();
    await page.getByRole("button", { name: "Show all" }).click();

    await expect.poll(() => items().elements().length).toBe(1);
  });

  it("says that a contact has no activity yet", async () => {
    await renderTimeline([EACH_GROUP[3]]);

    await expect.element(page.getByText("No activity yet")).toBeVisible();
  });

  it.each([320, 768, 1440, 1920])(
    "does not scroll sideways %i px wide",
    async (width) => {
      await page.viewport(width, 900);
      await renderTimeline(
        EACH_GROUP.map((entry) => ({
          ...entry,
          summary: "unbroken".repeat(60),
        })),
      );
      await expect.poll(() => items().elements().length).toBe(3);

      const { scrollWidth, clientWidth } = document.documentElement;
      expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
    },
  );
});

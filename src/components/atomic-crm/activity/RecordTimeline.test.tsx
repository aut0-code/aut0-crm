import pick from "lodash/pick";
import type { GetListParams } from "ra-core";
import { commands, page } from "vitest/browser";
import { render } from "vitest-browser-react";

import {
  buildContact,
  buildSale,
  createCrmDb,
  StoryWrapper,
} from "@/test/StoryWrapper";
import { createDataProvider } from "../providers/fakerest";
import { getDataProvider } from "../providers/supabase/dataProvider";
import type { Contact, ContactNote, ContactTimelineEntry } from "../types";
import { RecordTimeline } from "./RecordTimeline";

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

const LENA = buildContact({
  id: 1,
  first_name: "Lena",
  last_name: "Ortiz",
  email_jsonb: [{ email: "lena@example.com", type: "Work" }],
  phone_jsonb: [{ number: "(555) 010-0142", type: "Work" }],
  linkedin_url: "https://www.linkedin.com/in/lena",
});
const JANE = buildContact({
  id: 2,
  first_name: "Jane",
  last_name: "Synthetic",
  email_jsonb: [{ email: "jane@example.com", type: "Work" }],
});
const MEMBERS = [
  buildSale({ id: 0, first_name: "Riley", last_name: "Chen" }),
  buildSale({ id: 2, first_name: "Grok", last_name: "Bot" }),
];

const LENAS_EVENT = 1;
const JANES_EVENT = 2;
const EVENT_WITHOUT_CONTACT = 3;

type Rows = Record<string, Record<string, unknown>[]>;

const TABLES: Rows = {
  sales: MEMBERS,
  contacts_summary: [LENA, JANE],
  crm_activity_events: [
    { id: LENAS_EVENT, contact_id: LENA.id, summary: "Asked about offers" },
    { id: JANES_EVENT, contact_id: JANE.id, summary: "Asked about offers" },
    { id: EVENT_WITHOUT_CONTACT, contact_id: null, summary: "Asked" },
  ],
};

/** Answers as PostgREST does: whole rows, unless the request names its columns. */
const answerFrom =
  (tables: Rows) =>
  ({ pathname, searchParams }: URL) => {
    const ids = searchParams.get("id")?.match(/\d+/g);
    const select = searchParams.get("select");
    const columns = select?.includes("(") ? undefined : select?.split(",");
    const rows = (tables[pathname.split("/").at(-1)!] ?? []).filter(
      ({ id }) => !ids || ids.includes(String(id)),
    );
    return Response.json(
      columns ? rows.map((row) => pick(row, columns)) : rows,
    );
  };

const readRequests = (table: string) =>
  serve.mock.calls
    .filter(([{ pathname }]) => pathname === `/rest/v1/${table}`)
    .map(([{ searchParams }]) => Object.fromEntries(searchParams));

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
  outcome: null,
  source_url: null,
  note_id: null,
  draft_id: null,
  deal_id: null,
  event_id: LENAS_EVENT,
  subject: null,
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
    event_id: null,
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
    contact = LENA,
    base = createBase(),
    read = async (params) => readTimeline(entries, params),
  }: {
    contact?: Contact;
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
        getMany: (resource: string, params: any): Promise<any> =>
          (resource === "contact_notes" ? base : getDataProvider()).getMany(
            resource,
            params,
          ),
      }}
    >
      <RecordTimeline subject={{ kind: "contact", record: contact }} />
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
    serve.mockReset().mockImplementation(answerFrom(TABLES));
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
    return () => vi.unstubAllGlobals();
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

    await expect.poll(readSummaries).toEqual([undefined, ...summaries]);
    await expect.element(items().first()).toMatchTextContent(/Newest$/);
    await expect
      .element(page.getByRole("button", { name: "Show more" }))
      .not.toBeInTheDocument();
  });

  it.each([
    ["and the next page still has entries", 21],
    ["and the next page is gone", 20],
  ])(
    "shows every entry that is left when a teammate deletes one before Show more, %s",
    async (_case, replyCount) => {
      const replies = Array.from({ length: replyCount }, (_, index) =>
        buildEntry({ id: `event.${index}.1`, summary: `Reply ${index}` }),
      );
      let entries = [
        buildEntry({ id: "event.99.1", summary: "Soon deleted" }),
        ...replies,
      ];
      const { container } = await renderTimeline([], {
        read: async (params) => readTimeline(entries, params),
      });
      await expect.poll(() => items().elements().length).toBe(20);

      entries = replies;
      await page.getByRole("button", { name: "Show more" }).click();

      const readSummaries = () =>
        Array.from(
          container.querySelectorAll("li"),
          (item) => item.textContent?.match(/Reply \d+/)?.[0],
        );
      await expect
        .poll(readSummaries)
        .toEqual(entries.map(({ summary }) => summary));
      await expect
        .element(page.getByRole("button", { name: "Show more" }))
        .not.toBeInTheDocument();
    },
  );

  it.each<[string, Partial<ContactTimelineEntry>]>([
    ["Lena Ortiz replied by email", {}],
    ["Jane Synthetic replied by email", { event_id: JANES_EVENT }],
    ["Someone replied by email", { event_id: EVENT_WITHOUT_CONTACT }],
    ["Lena Ortiz replied by text", { entry_kind: "text" }],
    [
      "Lena Ortiz texted",
      { entry_kind: "text", actor_kind: "person", actor_sales_id: 0 },
    ],
    ["Lena Ortiz called", { entry_kind: "call" }],
    [
      "Riley Chen received a call",
      { entry_kind: "call", actor_kind: "person", actor_sales_id: 0 },
    ],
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
    const drafts = [
      { draft_id: 1, id: 10, decisions: [] },
      { draft_id: 2, id: 20, decisions: [{ decision: "approved" }] },
      { draft_id: 3, id: 30, decisions: [{ decision: "rejected" }] },
    ];
    serve.mockImplementation(
      answerFrom({
        ...TABLES,
        crm_outreach_draft_revisions: drafts,
        crm_outreach_approval_state: drafts.map(({ id }) => ({
          current_revision_id: id,
        })),
      }),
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

  it("asks for names and decisions only, and shows no address or message", async () => {
    serve.mockImplementation(
      answerFrom({
        ...TABLES,
        crm_outreach_draft_revisions: [{ draft_id: 5, id: 50, decisions: [] }],
        crm_outreach_approval_state: [{ current_revision_id: 50 }],
      }),
    );
    const { container } = await renderTimeline([
      buildEntry({
        id: "draft.5.1",
        entry_kind: "draft",
        direction: null,
        summary: "Following up on our call",
        draft_id: 5,
        event_id: null,
      }),
      buildEntry({
        id: "event.4.1",
        direction: "outbound",
        actor_kind: "agent",
        actor_sales_id: 2,
      }),
      buildEntry({ id: "event.2.1", event_id: JANES_EVENT }),
      ...EACH_GROUP,
    ]);
    await expect.element(page.getByText("Pending approval")).toBeVisible();
    await expect.element(page.getByText("Grok Bot")).toBeVisible();
    await expect.element(page.getByText("Jane Synthetic")).toBeVisible();

    const selected = serve.mock.calls.map(
      ([{ pathname, searchParams }]) =>
        `${pathname.replace("/rest/v1/", "")}: ${searchParams.get("select")}`,
    );
    expect([...new Set(selected)].sort()).toEqual([
      "contacts_summary: id,first_name,last_name",
      "crm_activity_events: id,contact_id",
      "crm_outreach_approval_state: current_revision_id",
      "crm_outreach_draft_revisions: id,draft_id,decisions:crm_outreach_approval_decisions(decision),recipients:crm_outreach_draft_recipients!inner()",
      "sales: id,first_name,last_name",
    ]);
    expect(readRequests("crm_outreach_draft_revisions")).toEqual([
      expect.objectContaining({
        "recipients.contact_id": "eq.1",
        draft_id: "in.(5)",
      }),
    ]);
    expect(container.textContent).not.toMatch(/@example|010-0142/);
  });

  describe("a draft that is revised, read from the real tables", () => {
    const TAYLOR = "00000000-0000-4000-8000-000000003821";
    const APPROVER = "00000000-0000-4000-8000-000000003822";
    const JORDAN = buildContact({ id: 3821, first_name: "Jordan" });
    const MORGAN = buildContact({ id: 3822, first_name: "Morgan" });
    type Draft = Record<"draft_id" | "revision_id" | "content_hash", unknown>;

    const call = async (userId: string, name: string, args: object) => {
      const { status, body } = await commands.requestCrm(
        userId,
        `/rest/v1/rpc/${name}`,
        JSON.stringify(args),
      );
      expect(status, JSON.stringify(body)).toBe(200);
      return (body as Draft[])[0];
    };
    const writeTo = ({ id }: Contact, subject: string) => ({
      contact_id: id,
      recipient_address: `prospect-${id}@example.invalid`,
      subject,
      body: "Would a short walkthrough help?",
    });
    const prepare = (...recipients: object[]) =>
      call(TAYLOR, "create_outreach_draft", {
        p_draft: { channel: "email", recipients },
      });
    const revise = (draft: Draft, ...recipients: object[]) =>
      call(TAYLOR, "revise_outreach_draft", {
        p_draft_id: draft.draft_id,
        p_expected_revision_id: draft.revision_id,
        p_recipients: recipients,
      });
    const decide = (draft: Draft, decision: string) =>
      call(APPROVER, "decide_outreach_draft", {
        p_draft_id: draft.draft_id,
        p_revision_id: draft.revision_id,
        p_content_hash: draft.content_hash,
        p_decision: decision,
        p_reason: null,
      });
    const openTimelineOf = async (contact: Contact) => {
      const { body } = await commands.requestCrm(
        TAYLOR,
        `/rest/v1/contact_timeline?contact_id=eq.${contact.id}&entry_kind=eq.draft`,
        null,
      );
      await renderTimeline(body as ContactTimelineEntry[], { contact });
      await expect
        .poll(() => readRequests("crm_outreach_approval_state").length)
        .toBeGreaterThan(0);
      await expect
        .element(items().first())
        .toMatchTextContent(/Taylor Teammate prepared a draft/);
    };

    beforeEach(async () => {
      await commands.resetApprovals();
      serve.mockImplementation(async ({ pathname, search }) => {
        const { status, body } = await commands.requestCrm(
          TAYLOR,
          `${pathname}${search}`,
          null,
        );
        return Response.json(body, { status });
      });
    }, 120_000);

    it.each([
      ["the person it dropped", JORDAN, /First proposalRejected$/],
      ["the person it added", MORGAN, /New proposalApproved$/],
    ])("shows its own decision to %s", async (_case, contact, chip) => {
      const first = await prepare(writeTo(JORDAN, "First proposal"));
      await decide(first, "rejected");
      const second = await revise(first, writeTo(MORGAN, "New proposal"));
      await decide(second, "approved");

      await openTimelineOf(contact);

      await expect.element(items().first()).toMatchTextContent(chip);
    });

    it.each([
      ["another person", MORGAN],
      ["the same person", JORDAN],
    ])(
      "shows no decision on a version that was replaced by one for %s",
      async (_case, contact) => {
        const first = await prepare(writeTo(JORDAN, "First proposal"));
        const second = await revise(first, writeTo(contact, "New proposal"));
        await decide(second, "approved");
        // Decided and still current, so its chip shows when the decisions are in.
        await decide(await prepare(writeTo(JORDAN, "Other")), "approved");

        await openTimelineOf(JORDAN);

        await expect.element(page.getByText("Approved").first()).toBeVisible();
        const texts = items()
          .elements()
          .map(({ textContent }) => textContent);
        expect(texts).toEqual(
          expect.arrayContaining([
            expect.stringMatching(/First proposal$/),
            expect.stringMatching(/OtherApproved$/),
          ]),
        );
      },
    );

    it("shows a version that still waits for its decision as pending", async () => {
      await prepare(writeTo(JORDAN, "First proposal"));

      await openTimelineOf(JORDAN);

      await expect
        .element(items().first())
        .toMatchTextContent(/First proposalPending approval$/);
    });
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

  it("adds no page to entries it could not refresh, and offers Show more again after Retry", async () => {
    const replies = Array.from({ length: 21 }, (_, index) =>
      buildEntry({ id: `event.${index}.1`, summary: `Reply ${index}` }),
    );
    let isOffline = false;
    await renderTimeline([], {
      read: async (params) => {
        if (isOffline && params.pagination?.page === 1) {
          throw new Error("Failed to fetch");
        }
        return readTimeline(replies, params);
      },
    });
    await expect.poll(() => items().elements().length).toBe(20);

    isOffline = true;
    await page.getByRole("button", { name: "Show more" }).click();
    await expect.element(page.getByRole("alert")).toBeVisible();
    expect(items().elements()).toHaveLength(20);

    isOffline = false;
    await page.getByRole("button", { name: "Retry" }).click();
    await page.getByRole("button", { name: "Show more" }).click();

    await expect.poll(() => items().elements().length).toBe(21);
  });

  it("loads the failed page on Retry and keeps the entries already shown", async () => {
    const replies = Array.from({ length: 21 }, (_, index) =>
      buildEntry({ id: `event.${index}.1`, summary: `Reply ${index}` }),
    );
    let isOffline = true;
    await renderTimeline([], {
      read: async (params) => {
        if (isOffline && params.pagination?.page === 2) {
          throw new Error("Failed to fetch");
        }
        return readTimeline(replies, params);
      },
    });
    await expect.poll(() => items().elements().length).toBe(20);
    await page.getByRole("button", { name: "Show more" }).click();
    await expect
      .element(page.getByRole("alert"), { timeout: 12_000 })
      .toBeVisible();
    expect(items().elements()).toHaveLength(20);

    isOffline = false;
    await page.getByRole("button", { name: "Retry" }).click();

    await expect.poll(() => items().elements().length).toBe(21);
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

  it.each([320, 390, 768, 1280, 1440, 1920])(
    "does not scroll sideways %i px wide",
    async (width) => {
      await page.viewport(width, 900);
      await renderTimeline(
        EACH_GROUP.map((entry) => ({
          ...entry,
          summary: "unbroken".repeat(60),
          subject: entry.entry_kind === "email" ? "unbroken".repeat(25) : null,
        })),
      );
      await expect.poll(() => items().elements().length).toBe(3);

      const { scrollWidth, clientWidth } = document.documentElement;
      expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
    },
  );
});

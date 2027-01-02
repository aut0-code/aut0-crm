import { render } from "vitest-browser-react";
import { commands, page, userEvent } from "vitest/browser";

import { useIsMobile } from "@/hooks/use-mobile";
import { buildCompany, buildContact, StoryWrapper } from "@/test/StoryWrapper";
import { RecordTimeline } from "../activity/RecordTimeline";
import { i18nProvider } from "../providers/commons/i18nProvider";
import type { ContactTimelineEntry } from "../types";
import { Dashboard } from "./Dashboard";
import { MobileDashboard } from "./MobileDashboard";
import { ReplyReview } from "./ReplyReview";

const session = vi.hoisted(() => {
  window._atomicCrmConfig = {
    supabaseUrl: "http://crm.invalid",
    supabasePublishableKey: "test-key",
  };
  return {
    isServerDown: false,
    dropsNextInterest: false,
    countsRead: [] as string[],
  };
});
vi.mock("../providers/supabase/supabase", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  const client = createClient("http://crm.invalid", "test-key", {
    auth: { persistSession: false },
    global: {
      fetch: async (input, init) => {
        if (session.isServerDown) return new Response(null, { status: 403 });
        const { pathname, search } = new URL(String(input));
        const { status, body } = await commands.requestCrm(
          TAYLOR,
          `${pathname}${search}`,
          init?.body ? String(init.body) : null,
        );
        if (
          session.dropsNextInterest &&
          pathname.endsWith("/log_crm_interest")
        ) {
          session.dropsNextInterest = false;
          throw new TypeError("Failed to fetch");
        }
        if (init?.method === "HEAD") {
          const headers = {
            "Content-Range": `*/${(body as unknown[]).length}`,
          };
          session.countsRead.push(pathname.split("/").at(-1)!);
          return new Response(null, { status, headers });
        }
        return Response.json(body, { status });
      },
    },
  });
  return { getSupabaseClient: () => client };
});

const TAYLOR = "00000000-0000-4000-8000-000000003821";
const HARBORVIEW = 3820;
const JORDAN = 3821;
// The approval tests write drafts to the same database, but never to Devon.
const DEVON = 3825;
const DATABASE_START_MS = 120_000;

const GROUP_REPLY = "Asked how onboarding works";
const OTHER_REPLY = "Wants to talk next week";
const ROUTINE_REPLY = "Thanked us for the update";
const GROUP_SUBJECT = "Onboarding questions";
const GROUP_TEXT = `${GROUP_SUBJECT}. ${GROUP_REPLY}`;

const VIEWPORTS = [
  { surface: "desktop", width: 1280, height: 800 },
  { surface: "mobile", width: 390, height: 844 },
];

const Today = () => (useIsMobile() ? <MobileDashboard /> : <Dashboard />);

const open = (
  path = ReplyReview.path,
  identity = {},
  { hasNotes = true } = {},
) =>
  render(
    <StoryWrapper
      initialEntries={[path]}
      i18nProvider={i18nProvider}
      authProvider={{
        getIdentity: async () => ({ id: 1, fullName: "Taylor", ...identity }),
      }}
      data={{
        companies: [
          buildCompany({ id: HARBORVIEW, name: "Harborview Office" }),
          buildCompany({ id: 3829, name: "Northside Office" }),
        ],
        contacts: [
          buildContact({
            id: JORDAN,
            first_name: "Jordan",
            last_name: "Prospect",
          }),
        ],
        contact_notes: hasNotes
          ? [
              {
                id: 1,
                contact_id: JORDAN,
                text: "Called",
                date: "2026-01-05T09:00:00.000Z",
                sales_id: 0,
                status: "warm",
              },
            ]
          : [],
      }}
    >
      <Today />
    </StoryWrapper>,
  );

const callAsTaylor = (name: string, args: object) =>
  commands.requestCrm(TAYLOR, `/rest/v1/rpc/${name}`, JSON.stringify(args));

const logReply = (
  id: string,
  summary: string,
  { occurredAt = new Date(), contactId = JORDAN } = {},
) =>
  callAsTaylor("log_crm_activity", {
    p_event: {
      source: "manual",
      source_event_id: id,
      channel: "email",
      direction: "inbound",
      occurred_at: occurredAt.toISOString(),
      summary,
      contact_id: contactId,
    },
  });

const readEvents = () =>
  commands.readSavedRows(
    `select source_event_id, contact_id::int, company_id::int, interest, deal_id
     from public.crm_activity_events order by id`,
  );

const readDeals = () =>
  commands.readSavedRows(
    "select id::int, stage, contact_ids::int[] from public.deals order by id",
  );

const readOutboundCounts = () =>
  commands.readSavedRows(
    `select count(distinct recipient.id)::int as drafts, count(distinct attempt.id)::int as attempts
     from public.crm_outreach_draft_recipients as recipient
     left join public.crm_delivery_attempts as attempt using (revision_id)
     where recipient.contact_id = ${DEVON}`,
  );

const openJordansTimeline = async () => {
  const { body } = await commands.requestCrm(
    TAYLOR,
    `/rest/v1/contact_timeline?contact_id=eq.${JORDAN}&event_id=not.is.null`,
    null,
  );
  const data = body as ContactTimelineEntry[];
  const jordan = buildContact({
    id: JORDAN,
    first_name: "Jordan",
    last_name: "Prospect",
  });
  return render(
    <StoryWrapper
      dataProvider={{
        getList: async (): Promise<any> => ({ data, total: data.length }),
        getMany: async (): Promise<any> => ({
          data: data.map(({ event_id, contact_id }) => ({
            id: event_id,
            contact_id,
          })),
        }),
      }}
    >
      <RecordTimeline subject={{ kind: "contact", record: jordan }} />
    </StoryWrapper>,
  );
};

const expectNoSidewaysScroll = () => {
  const { scrollWidth, clientWidth } = document.documentElement;
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
};

const region = (name: string) =>
  page.getByRole("region", { name, exact: true });
const button = (name: string) =>
  page.getByRole("button", { name, exact: true });
const row = (section: string, summary: string) =>
  region(section).getByRole("listitem").filter({ hasText: summary });

const openMatch = (summary: string) =>
  row("Needs a match", summary).getByRole("button", { name: "Match" }).click();

const choose = async (field: string, option: string | RegExp) => {
  await page.getByRole("combobox", { name: new RegExp(`^${field}`) }).click();
  await page.getByRole("option", { name: option }).click();
};

beforeEach(async () => {
  session.isServerDown = false;
  session.dropsNextInterest = false;
  session.countsRead = [];
  await page.viewport(1280, 800);
  await commands.resetHeldReplies([
    { sourceEventId: "reply-1", summary: GROUP_REPLY },
    { sourceEventId: "reply-2", summary: OTHER_REPLY },
  ]);
}, DATABASE_START_MS);

describe.each(VIEWPORTS)("ReplyReview on $surface", ({ width, height }) => {
  it("resolves a held reply to the chosen practice and shows it as activity only", async () => {
    await page.viewport(width, height);
    const first = await open();

    await openMatch(GROUP_REPLY);
    await choose("Practice", "Harborview Office");
    await page.getByLabelText(/^Reason/).fill("The sender named this office");
    await button("Save match").click();

    await expect
      .element(row("Recently matched", GROUP_REPLY))
      .toBeInTheDocument();
    await expect.element(region("Recently matched")).toHaveFocus();
    await first.unmount();
    await open();

    const matched = row("Recently matched", GROUP_REPLY);
    await expect
      .element(matched.getByRole("link", { name: "Harborview Office" }))
      .toHaveAttribute("href", `/companies/${HARBORVIEW}/show`);
    await expect.element(matched).toMatchTextContent("Logged as activity");
    expect(matched.getByRole("link").elements()).toHaveLength(1);
    await expect.element(row("Needs a match", OTHER_REPLY)).toBeInTheDocument();
    expect(row("Needs a match", GROUP_REPLY).elements()).toHaveLength(0);
    expect(await readEvents()).toEqual([
      {
        source_event_id: "reply-1",
        contact_id: null,
        company_id: HARBORVIEW,
        interest: null,
        deal_id: null,
      },
    ]);
    expect(await commands.readSavedRows("select id from public.deals")).toEqual(
      [],
    );
  });

  it("shows the subject of a held email before its summary, and keeps it on the matched contact", async () => {
    await commands.resetHeldReplies([
      {
        sourceEventId: "reply-1",
        summary: GROUP_REPLY,
        subject: GROUP_SUBJECT,
      },
      { sourceEventId: "reply-2", summary: OTHER_REPLY },
    ]);
    await page.viewport(width, height);
    const review = await open();
    const expectSubjectIn = async (section: string) => {
      const reply = row(section, GROUP_TEXT);
      await expect
        .element(reply.getByText(GROUP_SUBJECT, { exact: true }))
        .toHaveStyle({ fontWeight: "500" });
    };

    await expectSubjectIn("Needs a match");
    await expect
      .element(
        row("Needs a match", GROUP_TEXT).getByRole("button", { name: "Match" }),
      )
      .toHaveAccessibleDescription(GROUP_TEXT);
    await expect
      .element(
        row("Needs a match", OTHER_REPLY).getByRole("button", {
          name: "Match",
        }),
      )
      .toHaveAccessibleDescription(OTHER_REPLY);
    expectNoSidewaysScroll();

    await openMatch(GROUP_REPLY);
    await button("Person").click();
    await choose("Person", /Jordan Prospect/);
    await page.getByLabelText(/^Reason/).fill("Jordan signed the message");
    await button("Save match").click();
    await expectSubjectIn("Recently matched");
    await expectSubjectIn("Replies");

    const reply = row("Replies", GROUP_TEXT);
    await reply.getByRole("button", { name: "Mark interested" }).click();
    await expect
      .element(reply.getByRole("link", { name: "Agreement" }))
      .toBeVisible();
    await expectSubjectIn("Replies");
    await review.unmount();

    await openJordansTimeline();
    const entry = page.getByRole("listitem");
    await expect.element(entry).toMatchTextContent(GROUP_TEXT);
    await expect
      .element(entry.getByText(GROUP_SUBJECT, { exact: true }))
      .toHaveStyle({ fontWeight: "500" });
    expectNoSidewaysScroll();
  });

  it("opens one initial agreement when the first response is lost", async () => {
    await page.viewport(width, height);
    await logReply("devon", ROUTINE_REPLY, { contactId: DEVON });
    session.dropsNextInterest = true;
    const first = await open();
    const reply = row("Replies", ROUTINE_REPLY);

    await reply.getByRole("button", { name: "Mark interested" }).click();
    await expect
      .element(reply.getByRole("alert"))
      .toMatchTextContent("The interest could not be confirmed.");
    await reply.getByRole("button", { name: "Retry" }).click();

    await expect
      .element(reply.getByText("Interested", { exact: true }))
      .toBeVisible();
    await first.unmount();
    await open();

    const deals = await readDeals();
    expect(deals).toEqual([
      { id: expect.any(Number), stage: "initial", contact_ids: [DEVON] },
    ]);
    const [{ id }] = deals as { id: number }[];
    await expect
      .element(reply.getByRole("link", { name: "Agreement" }))
      .toHaveAttribute("href", `/deals/${id}/show`);
    await expect
      .element(reply.getByRole("link", { name: "Evidence" }))
      .toHaveAttribute("href", `/contacts/${DEVON}/show`);
    expect(reply.getByRole("button").elements()).toHaveLength(0);
    expect(await readEvents()).toMatchObject([
      { source_event_id: "devon", interest: "expressed", deal_id: id },
    ]);
    expect(await readOutboundCounts()).toEqual([{ drafts: 0, attempts: 0 }]);
  });
});

describe("ReplyReview", () => {
  it("matches a reply to one person with the keyboard", async () => {
    await open();
    const toggle = row("Needs a match", GROUP_REPLY).getByRole("button", {
      name: "Match",
    });
    await expect.element(toggle).toBeVisible();

    (toggle.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    (button("Person").element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    (
      page.getByRole("combobox", { name: /^Person/ }).element() as HTMLElement
    ).focus();
    await userEvent.keyboard("{Enter}");
    await expect
      .element(page.getByRole("option", { name: /Jordan Prospect/ }))
      .toBeVisible();
    await userEvent.keyboard("{Enter}");
    await page.getByLabelText(/^Reason/).fill("Jordan signed the message");
    (button("Save match").element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");

    await expect
      .element(
        row("Recently matched", GROUP_REPLY).getByRole("link", {
          name: "Jordan Prospect",
        }),
      )
      .toHaveAttribute("href", `/contacts/${JORDAN}/show`);
    expect(await readEvents()).toMatchObject([
      { contact_id: JORDAN, company_id: null, interest: null, deal_id: null },
    ]);
  });

  it("asks for a target and a reason before it saves", async () => {
    await open();
    await openMatch(GROUP_REPLY);

    await button("Save match").click();

    await expect
      .poll(() => page.getByText("Required").elements())
      .toHaveLength(2);
    expect(await readEvents()).toEqual([]);
  });

  it("keeps the choice when the server refuses a sensitive reason", async () => {
    await open();
    await openMatch(GROUP_REPLY);
    await choose("Practice", "Harborview Office");
    await page.getByLabelText(/^Reason/).fill("About claim 12345");

    await button("Save match").click();

    await expect
      .element(page.getByRole("alert"))
      .toMatchTextContent("without patient, claim or account details");
    await page.getByLabelText(/^Reason/).fill("The sender named this office");
    await button("Save match").click();
    await expect
      .element(row("Recently matched", GROUP_REPLY))
      .toBeInTheDocument();
  });

  it("says when a teammate already matched the reply to another record", async () => {
    await open();
    await openMatch(GROUP_REPLY);
    await choose("Practice", "Harborview Office");
    await page.getByLabelText(/^Reason/).fill("The sender named this office");
    const [{ id }] = (await commands.readSavedRows(
      "select id::int from public.crm_match_queue where source_event_id = 'reply-1'",
    )) as { id: number }[];
    await callAsTaylor("resolve_crm_match", {
      p_item_id: id,
      p_contact_id: JORDAN,
      p_company_id: null,
      p_reason: "Jordan signed the message",
    });

    await button("Save match").click();

    await expect
      .element(page.getByRole("alert"))
      .toMatchTextContent("A teammate already matched this reply");
    await button("Reload replies").click();
    await expect
      .element(row("Recently matched", GROUP_REPLY))
      .toMatchTextContent("Jordan Prospect");
    expect(await readEvents()).toHaveLength(1);
  });

  it("keeps an unmarked reply from a known contact as activity only", async () => {
    await logReply("routine", ROUTINE_REPLY);
    await logReply("old", "Said hello last quarter", {
      occurredAt: new Date(Date.now() - 31 * 24 * 3600 * 1000),
    });

    await open();

    const reply = row("Replies", ROUTINE_REPLY);
    await expect.element(reply).toMatchTextContent("Jordan Prospect");
    await expect.element(reply).toMatchTextContent("Logged as activity");
    await expect
      .element(reply.getByRole("button", { name: "Mark interested" }))
      .toBeVisible();
    await expect
      .element(reply.getByRole("button", { name: "Meeting accepted" }))
      .toBeVisible();
    expect(
      reply.getByRole("link", { name: "Agreement" }).elements(),
    ).toHaveLength(0);
    expect(await readDeals()).toEqual([]);
    expect(page.getByText("Said hello last quarter").elements()).toHaveLength(
      0,
    );
  });

  it("marks an accepted meeting with the keyboard", async () => {
    await logReply("devon", ROUTINE_REPLY);
    await open();
    const reply = row("Replies", ROUTINE_REPLY);
    const action = reply.getByRole("button", { name: "Meeting accepted" });
    await expect.element(action).toBeVisible();

    (action.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");

    await expect
      .element(reply.getByRole("link", { name: "Agreement" }))
      .toBeVisible();
    expect(reply.element().contains(document.activeElement)).toBe(true);
    expect(await readEvents()).toMatchObject([
      { source_event_id: "devon", interest: "meeting_accepted" },
    ]);
    expect(await readDeals()).toHaveLength(1);
  });

  it("links no agreement when the contact already has several open deals", async () => {
    await logReply("devon", ROUTINE_REPLY);
    await commands.readSavedRows(
      `insert into public.deals (name, stage, contact_ids, index)
       select name, 'initial', array[${JORDAN}], 0
       from unnest(array['First', 'Second']) as name`,
    );
    await open();
    const reply = row("Replies", ROUTINE_REPLY);

    await reply.getByRole("button", { name: "Mark interested" }).click();

    await expect
      .element(reply.getByRole("link", { name: "Evidence" }))
      .toBeVisible();
    await expect
      .element(reply.getByText("Interested", { exact: true }))
      .toBeVisible();
    expect(
      reply.getByRole("link", { name: "Agreement" }).elements(),
    ).toHaveLength(0);
    expect(await readDeals()).toHaveLength(2);
  });

  it("names the agreement without a stage when the open deal is already past Initial", async () => {
    await logReply("devon", ROUTINE_REPLY);
    await commands.readSavedRows(
      `insert into public.deals (name, stage, contact_ids, index)
       values ('Open deal', 'in-discussion', array[${JORDAN}], 0)`,
    );
    const [{ id }] = (await readDeals()) as { id: number }[];
    await open();
    const reply = row("Replies", ROUTINE_REPLY);

    await reply.getByRole("button", { name: "Mark interested" }).click();

    await expect
      .element(reply.getByRole("link", { name: "Agreement", exact: true }))
      .toHaveAttribute("href", `/deals/${id}/show`);
    expect(await readDeals()).toHaveLength(1);
  });

  it("gives an agent session a note instead of the match and interest actions", async () => {
    await logReply("devon", ROUTINE_REPLY);
    await open(ReplyReview.path, { actorType: "agent" });

    await expect
      .element(
        page.getByText("Agent sessions cannot match replies.", {
          exact: false,
        }),
      )
      .toBeVisible();
    await expect.element(page.getByText(GROUP_REPLY)).toBeVisible();
    await expect.element(row("Replies", ROUTINE_REPLY)).toBeVisible();
    expect(button("Match").elements()).toHaveLength(0);
    expect(button("Mark interested").elements()).toHaveLength(0);
    expect(button("Meeting accepted").elements()).toHaveLength(0);
  });

  it("says that nothing needs a match", async () => {
    await commands.resetHeldReplies([]);

    await open();

    await expect
      .element(region("Needs a match"))
      .toMatchTextContent("No replies need a match.");
  });

  it("offers a retry when the replies cannot be loaded", async () => {
    session.isServerDown = true;
    await open();
    await expect
      .element(page.getByRole("alert"))
      .toMatchTextContent("Replies could not be loaded.");

    session.isServerDown = false;
    await button("Retry").click();

    await expect.element(page.getByText(GROUP_REPLY)).toBeVisible();
  });
});

describe.each(VIEWPORTS)("Today on $surface", ({ width, height }) => {
  beforeEach(async () => {
    await page.viewport(width, height);
  });

  it("counts held and routine replies and opens the review", async () => {
    await logReply("routine", ROUTINE_REPLY);

    await open("/");

    await expect.element(page.getByText("3 replies to review")).toBeVisible();
    await page.getByRole("link", { name: "Review replies" }).click();
    await expect.element(region("Needs a match")).toBeVisible();
  });

  it("offers the held replies beside the setup steps before the first note", async () => {
    await open("/", {}, { hasNotes: false });

    await expect.element(page.getByText("2 replies to review")).toBeVisible();
    await expect.element(page.getByText("What's next?")).toBeVisible();
    await page.getByRole("link", { name: "Review replies" }).click();
    await expect.element(region("Needs a match")).toBeVisible();
  });

  it("shows only the setup steps before the first note when no reply is held", async () => {
    await commands.resetHeldReplies([]);

    await open("/", {}, { hasNotes: false });

    await expect
      .poll(() => session.countsRead)
      .toEqual(
        expect.arrayContaining(["crm_match_queue", "crm_activity_events"]),
      );
    await expect.element(page.getByText("What's next?")).toBeVisible();
    expect(
      page.getByRole("link", { name: "Review replies" }).elements(),
    ).toHaveLength(0);
  });

  it("has no reply card when there is nothing to review", async () => {
    await commands.resetHeldReplies([]);

    await open("/");

    await expect
      .poll(() => session.countsRead)
      .toEqual(
        expect.arrayContaining(["crm_match_queue", "crm_activity_events"]),
      );
    await expect
      .element(page.getByRole("heading", { name: "Today" }))
      .toBeVisible();
    expect(
      page.getByRole("link", { name: "Review replies" }).elements(),
    ).toHaveLength(0);
  });
});

import { render } from "vitest-browser-react";
import { commands, page, userEvent } from "vitest/browser";

import { useIsMobile } from "@/hooks/use-mobile";
import { buildCompany, buildContact, StoryWrapper } from "@/test/StoryWrapper";
import { i18nProvider } from "../providers/commons/i18nProvider";
import { Dashboard } from "./Dashboard";
import { MobileDashboard } from "./MobileDashboard";
import { ReplyReview } from "./ReplyReview";

const session = vi.hoisted(() => {
  window._atomicCrmConfig = {
    supabaseUrl: "http://crm.invalid",
    supabasePublishableKey: "test-key",
  };
  return { isServerDown: false, countsRead: [] as string[] };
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
const DATABASE_START_MS = 120_000;

const GROUP_REPLY = "Asked how onboarding works";
const OTHER_REPLY = "Wants to talk next week";

const VIEWPORTS = [
  { surface: "desktop", width: 1280, height: 800 },
  { surface: "mobile", width: 390, height: 844 },
];

const Today = () => (useIsMobile() ? <MobileDashboard /> : <Dashboard />);

const open = (path = ReplyReview.path, identity = {}) =>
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
        contact_notes: [
          {
            id: 1,
            contact_id: JORDAN,
            text: "Called",
            date: "2026-01-05T09:00:00.000Z",
            sales_id: 0,
            status: "warm",
          },
        ],
      }}
    >
      <Today />
    </StoryWrapper>,
  );

const callAsTaylor = (name: string, args: object) =>
  commands.requestCrm(TAYLOR, `/rest/v1/rpc/${name}`, JSON.stringify(args));

const logReply = (id: string, summary: string, occurredAt = new Date()) =>
  callAsTaylor("log_crm_activity", {
    p_event: {
      source: "manual",
      source_event_id: id,
      channel: "email",
      direction: "inbound",
      occurred_at: occurredAt.toISOString(),
      summary,
      contact_id: JORDAN,
    },
  });

const readEvents = () =>
  commands.readSavedRows(
    `select source_event_id, contact_id::int, company_id::int, interest, deal_id
     from public.crm_activity_events order by id`,
  );

const region = (name: string) =>
  page.getByRole("region", { name, exact: true });
const button = (name: string) =>
  page.getByRole("button", { name, exact: true });
const row = (section: string, summary: string) =>
  region(section).getByRole("listitem").filter({ hasText: summary });

const openMatch = (summary: string) =>
  row("Needs a match", summary).getByRole("button", { name: "Match" }).click();

const choose = async (field: string, option: string) => {
  await page.getByRole("combobox", { name: new RegExp(`^${field}`) }).click();
  await page.getByRole("option", { name: option }).click();
};

beforeEach(async () => {
  session.isServerDown = false;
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

  it("lists a routine reply from a known contact as activity only", async () => {
    await logReply("routine", "Thanked us for the update");
    await logReply(
      "old",
      "Said hello last quarter",
      new Date(Date.now() - 31 * 24 * 3600 * 1000),
    );

    await open();

    const reply = row("Replies", "Thanked us for the update");
    await expect.element(reply).toMatchTextContent("Jordan Prospect");
    await expect.element(reply).toMatchTextContent("Logged as activity");
    expect(reply.getByRole("button").elements()).toHaveLength(0);
    expect(page.getByText("Said hello last quarter").elements()).toHaveLength(
      0,
    );
  });

  it("gives an agent session a note instead of the match action", async () => {
    await open(ReplyReview.path, { actorType: "agent" });

    await expect
      .element(
        page.getByText("Agent sessions cannot match replies.", {
          exact: false,
        }),
      )
      .toBeVisible();
    await expect.element(page.getByText(GROUP_REPLY)).toBeVisible();
    expect(button("Match").elements()).toHaveLength(0);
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
    await logReply("routine", "Thanked us for the update");

    await open("/");

    await expect.element(page.getByText("3 replies to review")).toBeVisible();
    await page.getByRole("link", { name: "Review replies" }).click();
    await expect.element(region("Needs a match")).toBeVisible();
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

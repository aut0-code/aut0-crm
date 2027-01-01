import { render } from "vitest-browser-react";
import { commands, page } from "vitest/browser";

import { buildCompany, buildContact, StoryWrapper } from "@/test/StoryWrapper";
import { i18nProvider } from "../providers/commons/i18nProvider";
import { Dashboard } from "./Dashboard";
import { ReplyReview } from "./ReplyReview";

vi.hoisted(() => {
  window._atomicCrmConfig = {
    supabaseUrl: "http://crm.invalid",
    supabasePublishableKey: "test-key",
  };
});
vi.mock("../providers/supabase/supabase", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  const client = createClient("http://crm.invalid", "test-key", {
    auth: { persistSession: false },
    global: {
      fetch: async (input, init) => {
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

const EMAIL = "Asked how onboarding works";
const MEETING_TIME =
  "2027-01-05 10:00 GMT+01:00 to 2027-01-05 10:30 GMT+01:00 (Europe/Paris)";
const MEETING = `Meeting accepted: ${MEETING_TIME}`;
const MEETING_URL =
  "https://calendar.google.com/calendar/event?eid=c3ludGhldGlj";

const open = (path = ReplyReview.path) =>
  render(
    <StoryWrapper
      initialEntries={[path]}
      i18nProvider={i18nProvider}
      authProvider={{
        getIdentity: async () => ({ id: 1, fullName: "Taylor" }),
      }}
      data={{
        companies: [
          buildCompany({ id: HARBORVIEW, name: "Harborview Office" }),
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
      <Dashboard />
    </StoryWrapper>,
  );

const row = (section: string, summary: string) =>
  page
    .getByRole("region", { name: section, exact: true })
    .getByRole("listitem")
    .filter({ hasText: summary });

const openMatch = (summary: string) =>
  row("Needs a match", summary).getByRole("button", { name: "Match" }).click();

beforeEach(async () => {
  await page.viewport(1280, 800);
  await commands.resetHeldReplies([
    { sourceEventId: "reply-1", summary: EMAIL },
  ]);
  await commands.holdMeeting(MEETING);
}, DATABASE_START_MS);

describe("ReplyReview with a held meeting", () => {
  it("counts a held meeting we organize on Today", async () => {
    await open("/");

    await expect.element(page.getByText("2 replies to review")).toBeVisible();
  });

  it("lists a held meeting we organize beside a held email, with its time and a Google Calendar link", async () => {
    await open();

    const meeting = row("Needs a match", MEETING);
    await expect.element(meeting).toMatchTextContent(MEETING_TIME);
    await expect
      .element(meeting.getByRole("link"))
      .toMatchTextContent("Open in Google Calendar");
    await expect
      .element(meeting.getByRole("link"))
      .toHaveAttribute("href", MEETING_URL);
    await expect.element(row("Needs a match", EMAIL)).toBeVisible();
    expect(
      row("Needs a match", EMAIL).getByRole("link").elements(),
    ).toHaveLength(0);
  });

  it("matches a held meeting to one person and logs it once on their timeline", async () => {
    const first = await open();
    await openMatch(MEETING);
    const person = page.getByRole("combobox", { name: /^Person/ });
    await expect.element(person).toBeVisible();
    expect(
      page.getByRole("button", { name: /^(Practice|Person)$/ }).elements(),
    ).toHaveLength(0);

    await person.click();
    await page.getByRole("option", { name: /Jordan Prospect/ }).click();
    await page.getByLabelText(/^Reason/).fill("Jordan confirmed the meeting");
    await page.getByRole("button", { name: "Save match" }).click();

    const matched = row("Recently matched", MEETING);
    await expect.element(matched).toBeInTheDocument();
    await first.unmount();
    await open();
    await expect
      .element(matched.getByRole("link", { name: "Jordan Prospect" }))
      .toHaveAttribute("href", `/contacts/${JORDAN}/show`);
    await expect
      .element(matched.getByRole("link", { name: "Open in Google Calendar" }))
      .toHaveAttribute("href", MEETING_URL);
    await expect.element(row("Needs a match", EMAIL)).toBeVisible();
    expect(row("Needs a match", MEETING).elements()).toHaveLength(0);

    const events = (await commands.readSavedRows(
      `select id::int, source, contact_id::int, interest
       from public.crm_activity_events`,
    )) as { id: number }[];
    expect(events).toEqual([
      {
        id: expect.any(Number),
        source: "google_calendar",
        contact_id: JORDAN,
        interest: "meeting_accepted",
      },
    ]);
    const [{ id }] = events;
    expect(
      await commands.readSavedRows(
        `select event_id::int, entry_kind from public.contact_timeline
         where contact_id = ${JORDAN} and event_id is not null`,
      ),
    ).toEqual([{ event_id: id, entry_kind: "meeting" }]);
    expect(
      await commands.readSavedRows(
        `select event_id::int, resolved_contact_id::int from public.crm_match_queue
         where source = 'google_calendar'`,
      ),
    ).toEqual([{ event_id: id, resolved_contact_id: JORDAN }]);
  });

  it("keeps the practice choice for a held email next to a held meeting", async () => {
    await open();

    await openMatch(EMAIL);

    await expect
      .element(page.getByRole("button", { name: "Practice", exact: true }))
      .toHaveAttribute("aria-pressed", "true");
    await expect
      .element(page.getByRole("button", { name: "Person", exact: true }))
      .toBeVisible();
    await expect
      .element(page.getByRole("combobox", { name: /^Practice/ }))
      .toBeVisible();
  });
});

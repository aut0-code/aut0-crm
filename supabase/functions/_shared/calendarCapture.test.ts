import type { PGlite } from "@electric-sql/pglite";
import { createTestDatabase } from "../mcp/testDatabase.ts";
import {
  captureCalendarPage,
  type CalendarPage,
  type HeldMeeting,
  type UpdateReview,
} from "./calendarCapture.ts";
import { toAccountId } from "./googleConsent.ts";
import { createSqlSyncCursorStore, runGoogleSync } from "./googleSync.ts";
import { validateSalesSummary } from "./salesPrivacy.ts";

const SALES = "sales@example.test";
const FOUNDER = "founder@example.test";
const JANE = "jane@clinic.example.test";
const OMAR = "omar@clinic.example.test";
const FRONT_DESK = "frontdesk@clinic.example.test";
const STRANGER = "stranger@elsewhere.example.test";
const MARKER = "SYNTH-SENSITIVE";
const JANE_ID = 101;
const OMAR_ID = 102;
const SALE_ID = 201;
const SERIES = "synthseries";
const INSTANCE = `${SERIES}_20260305T140000Z`;
const LINK_ID = "c3ludGhldGljLWV2ZW50";
const SOURCE_URL = `https://calendar.google.com/calendar/event?eid=${LINK_ID}`;
const DESIGNATED = [SALES, FOUNDER];
const NEW_YORK = "America/New_York";

const MARCH_5 = "2026-03-05 09:00 GMT-05:00 to 2026-03-05 09:30 GMT-05:00";
const MARCH_10 = "2026-03-10 14:00 GMT-04:00 to 2026-03-10 14:30 GMT-04:00";
const DETAILS = ` (${NEW_YORK}); team member IDs ${SALE_ID}`;

type Fields = Record<string, unknown> & {
  organizer?: string;
  guests?: Record<string, string>;
};

const meeting = ({
  organizer = SALES,
  guests = { [JANE]: "needsAction" },
  ...overrides
}: Fields = {}) => ({
  id: INSTANCE,
  recurringEventId: SERIES,
  iCalUID: `${MARKER}@google.test`,
  status: "confirmed",
  updated: "2026-01-05T10:00:00.000Z",
  htmlLink: `https://www.google.com/calendar/event?eid=${LINK_ID}`,
  summary: `${MARKER} claim #998877`,
  description: `${MARKER} patient: Synthetic Person`,
  location: `${MARKER} room`,
  hangoutLink: `https://meet.example.test/${MARKER}`,
  attachments: [{ title: `${MARKER}.pdf`, fileUrl: MARKER }],
  organizer: { email: organizer, displayName: MARKER },
  start: { dateTime: "2026-03-05T09:00:00-05:00", timeZone: NEW_YORK },
  end: { dateTime: "2026-03-05T09:30:00-05:00", timeZone: NEW_YORK },
  attendees: [
    { email: organizer, organizer: true, responseStatus: "accepted" },
    ...Object.entries(guests).map(([email, responseStatus]) => ({
      email,
      responseStatus,
      displayName: MARKER,
      comment: MARKER,
    })),
  ],
  ...overrides,
});

const accepted = (fields: Fields = {}) =>
  meeting({
    guests: { [JANE]: "accepted" },
    updated: "2026-01-05T11:00:00.000Z",
    ...fields,
  });

const moved = (fields: Fields = {}) =>
  meeting({
    updated: "2026-01-06T09:00:00.000Z",
    // The calendar can answer in another offset than the event's own zone.
    start: { dateTime: "2026-03-10T18:00:00Z", timeZone: NEW_YORK },
    end: { dateTime: "2026-03-10T18:30:00Z", timeZone: NEW_YORK },
    ...fields,
  });

const cancelled = (fields: Fields = {}) => ({
  id: INSTANCE,
  recurringEventId: SERIES,
  originalStartTime: { dateTime: "2026-03-05T09:00:00-05:00" },
  status: "cancelled",
  updated: "2026-01-07T09:00:00.000Z",
  ...fields,
});

const LIFECYCLE = [meeting(), accepted(), moved(), cancelled()];

const pageOf = async (
  payloads: unknown[],
  accountEmail = SALES,
): Promise<CalendarPage> => ({
  stream: {
    accountEmail,
    accountId: await toAccountId(accountEmail),
    source: "calendar",
  },
  events: payloads.map((payload, index) => ({
    eventKey: `key-${index}`,
    providerItemId: `item-${index}`,
    payload,
  })),
  designatedAccounts: DESIGNATED,
});

let database: PGlite;
let review: Map<string, HeldMeeting>;

const query = (text: string, params: unknown[]) => database.query(text, params);

beforeAll(async () => {
  database = await createTestDatabase();
  await database.exec(`
    insert into public.companies (id, name, logo) values (301, 'Synthetic Clinic', '{}');
    insert into public.contacts (id, first_name, last_name, company_id, email_jsonb) values
      (${JANE_ID}, 'Jane', 'Synthetic', 301, '[{"email": "${JANE}", "type": "Work"}]'),
      (${OMAR_ID}, 'Omar', 'Synthetic', 301, '[{"email": "${OMAR}", "type": "Work"}]');
    insert into public.contact_channels (company_id, kind, value) values (301, 'email', '${FRONT_DESK}');
    insert into auth.users (id, email) values ('00000000-0000-4000-8000-000000000201', '${SALES}');
    update public.sales set id = ${SALE_ID} where email = '${SALES}';
  `);
}, 120_000);

afterAll(() => database?.close());

beforeEach(async () => {
  review = new Map();
  await database.exec(
    `delete from public.crm_activity_events; delete from public.deals;
     delete from public.crm_calendar_copies;`,
  );
});

const updateReview: UpdateReview = async (change) => {
  if ("held" in change) {
    review.set(change.held.meeting_key, change.held);
    return;
  }
  const { meeting_key, account_key } = change.released;
  if (review.get(meeting_key)?.account_key === account_key) {
    review.delete(meeting_key);
  }
};

const capture = async (payloads: unknown[], accountEmail = SALES) =>
  captureCalendarPage(
    await pageOf(payloads, accountEmail),
    query,
    updateReview,
  );

const captureEach = async (payloads: unknown[], accountEmail = SALES) => {
  for (const payload of payloads) await capture([payload], accountEmail);
};

const readTimeline = async (contactId = JANE_ID) =>
  (
    await database.query<Record<string, unknown> & { source_event_id: string }>(
      "select * from public.crm_activity_events where contact_id = $1 order by occurred_at, id",
      [contactId],
    )
  ).rows;

const readSummaries = async (contactId = JANE_ID) =>
  (await readTimeline(contactId)).map(({ summary }) => summary);

const readDeals = async () =>
  (
    await database.query<Record<string, unknown>>(
      "select id, stage, contact_ids from public.deals order by id",
    )
  ).rows;

const countInterest = async () =>
  (await readTimeline()).filter(({ interest }) => interest !== null).length;

describe("captureCalendarPage meeting state", () => {
  it("follows a recurring instance from invitation to cancellation", async () => {
    await captureEach(LIFECYCLE);

    const timeline = await readTimeline();
    const common = {
      source: "google_calendar",
      channel: "meeting",
      direction: "outbound",
      contact_id: JANE_ID,
      source_url: SOURCE_URL,
      actor_type: "system",
    };
    expect(timeline).toMatchObject([
      {
        ...common,
        occurred_at: new Date("2026-01-05T10:00:00Z"),
        summary: `Meeting invitation pending: ${MARCH_5}${DETAILS}`,
      },
      {
        ...common,
        occurred_at: new Date("2026-01-05T11:00:00Z"),
        summary: `Meeting accepted: ${MARCH_5}${DETAILS}`,
      },
      {
        ...common,
        occurred_at: new Date("2026-01-06T09:00:00Z"),
        summary: `Meeting invitation pending: ${MARCH_10}${DETAILS}`,
      },
      {
        ...common,
        occurred_at: new Date("2026-01-07T09:00:00Z"),
        summary: `Meeting cancelled: ${MARCH_10}${DETAILS}`,
      },
    ]);
    const identities = timeline.map(({ source_event_id }) =>
      source_event_id.split(".").slice(0, 2).join("."),
    );
    expect(new Set(identities).size).toBe(1);
  });

  it("adds nothing when the same or older versions are delivered again", async () => {
    await captureEach(LIFECYCLE);
    const before = await readTimeline();
    const dealsBefore = await readDeals();

    await captureEach(LIFECYCLE);
    await capture([...LIFECYCLE, ...LIFECYCLE]);

    expect(await readTimeline()).toEqual(before);
    expect(await readDeals()).toEqual(dealsBefore);
  });

  it("gives the same result when one page holds every version", async () => {
    const report = await capture(LIFECYCLE);

    expect(report).toMatchObject({ logged: 4, interest: 1 });
    expect(await readTimeline()).toHaveLength(4);
  });

  it("adds nothing when only the text of a meeting changes", async () => {
    await capture([meeting()]);

    const report = await capture([
      meeting({ updated: "2026-01-05T12:00:00Z", description: "Changed" }),
    ]);

    expect(report).toMatchObject({ logged: 0, unchanged: 1 });
    expect(await readTimeline()).toHaveLength(1);
  });

  it("keeps two instances of one series apart", async () => {
    await capture([
      meeting(),
      moved({ id: `${SERIES}_20260310T180000Z` }),
      cancelled(),
    ]);

    expect(await readSummaries()).toEqual([
      `Meeting invitation pending: ${MARCH_5}${DETAILS}`,
      `Meeting invitation pending: ${MARCH_10}${DETAILS}`,
      `Meeting cancelled: ${MARCH_5}${DETAILS}`,
    ]);
  });

  it.each([undefined, "0000-12-29T00:00:00.000Z"])(
    "records a cancellation once when its change time is %s",
    async (updated) => {
      await capture([meeting()]);

      await captureEach([cancelled({ updated }), cancelled({ updated })]);

      expect(await readSummaries()).toEqual([
        `Meeting invitation pending: ${MARCH_5}${DETAILS}`,
        `Meeting cancelled: ${MARCH_5}${DETAILS}`,
      ]);
    },
  );

  it("tracks a cancelled meeting again when it is restored", async () => {
    await captureEach([
      meeting(),
      cancelled(),
      meeting({ updated: "2026-01-08T09:00:00Z" }),
    ]);

    expect((await readSummaries()).at(-1)).toBe(
      `Meeting invitation pending: ${MARCH_5}${DETAILS}`,
    );
  });

  it("records an all-day meeting by date", async () => {
    await capture([
      meeting({ start: { date: "2026-03-05" }, end: { date: "2026-03-06" } }),
    ]);

    expect(await readSummaries()).toEqual([
      `Meeting invitation pending: 2026-03-05 to 2026-03-06 (all day, last date excluded); team member IDs ${SALE_ID}`,
    ]);
  });

  it("keeps each contact's own response and closes only the one who leaves", async () => {
    await captureEach([
      meeting({ guests: { [JANE]: "tentative", [OMAR]: "declined" } }),
      meeting({
        guests: { [JANE]: "tentative" },
        attendeesOmitted: true,
        updated: "2026-01-05T11:00:00Z",
      }),
    ]);
    expect(await readSummaries(OMAR_ID)).toHaveLength(1);

    await capture([
      meeting({
        guests: { [JANE]: "tentative" },
        updated: "2026-01-05T12:00:00Z",
      }),
    ]);

    expect(await readSummaries()).toEqual([
      `Meeting tentatively accepted: ${MARCH_5}${DETAILS}`,
    ]);
    expect(await readSummaries(OMAR_ID)).toEqual([
      `Meeting declined: ${MARCH_5}${DETAILS}`,
      expect.stringMatching(/^Meeting no longer tracked/),
    ]);
  });

  it("follows the organizer's copy when two designated accounts hold the meeting", async () => {
    const fields = { guests: { [JANE]: "needsAction", [FOUNDER]: "accepted" } };

    const guestCopy = await capture([meeting(fields)], FOUNDER);
    await capture([meeting(fields)]);
    await capture([cancelled()], FOUNDER);

    expect(guestCopy).toMatchObject({ logged: 0, other_copy: 1 });
    expect(await readSummaries()).toEqual([
      `Meeting invitation pending: ${MARCH_5}${DETAILS}`,
    ]);

    await capture([cancelled()]);

    expect(await readSummaries()).toHaveLength(2);
  });
});

describe("captureCalendarPage versions", () => {
  const PENDING = `Meeting invitation pending: ${MARCH_5}${DETAILS}`;
  const ACCEPTED = `Meeting accepted: ${MARCH_5}${DETAILS}`;
  const CANCELLED = `Meeting cancelled: ${MARCH_5}${DETAILS}`;
  const restored = () => accepted({ updated: "2026-01-08T09:00:00Z" });

  it.each(["2026-01-07T09:00:00Z", undefined, "0000-12-29T00:00:00.000Z"])(
    "keeps a restored meeting when the page is replayed and its cancellation is dated %s",
    async (updated) => {
      const page = [meeting(), cancelled({ updated }), restored()];

      await capture(page);
      const firstPass = await readTimeline();
      await capture(page);
      await captureEach(page);

      expect(firstPass.map(({ summary }) => summary)).toEqual([
        PENDING,
        CANCELLED,
        ACCEPTED,
      ]);
      expect(await readTimeline()).toEqual(firstPass);
    },
  );

  it("still cancels a restored meeting on a newer cancellation", async () => {
    await capture([meeting(), cancelled(), restored()]);

    await capture([cancelled({ updated: "2026-01-09T09:00:00Z" })]);

    expect((await readSummaries()).at(-1)).toBe(CANCELLED);
  });

  it("keeps a meeting cancelled without a date when its last version is replayed", async () => {
    await captureEach([
      accepted(),
      cancelled({ updated: undefined }),
      accepted(),
    ]);

    expect(await readSummaries()).toEqual([ACCEPTED, CANCELLED]);
  });

  it.each<[string, unknown]>([
    ["private", moved({ visibility: "private" })],
    ["cancelled", cancelled()],
    ["unrelated", moved({ guests: { [STRANGER]: "accepted" } })],
    ["unreadable", moved({ end: null })],
  ])(
    "ignores an acceptance older than a %s version that logged nothing",
    async (_case, newer) => {
      await captureEach([newer, accepted()]);

      expect(await readTimeline()).toEqual([]);
      expect(await readDeals()).toEqual([]);
    },
  );

  it("captures an acceptance newer than a private version", async () => {
    await captureEach([
      moved({ visibility: "private" }),
      moved({
        guests: { [JANE]: "accepted" },
        updated: "2026-01-06T10:00:00Z",
      }),
    ]);

    expect(await readTimeline()).toHaveLength(1);
    expect(await readDeals()).toHaveLength(1);
  });

  it("ignores an acceptance older than a version that changed nothing", async () => {
    await captureEach([
      meeting(),
      meeting({ updated: "2026-01-06T10:00:00Z" }),
      accepted(),
    ]);

    expect(await readSummaries()).toEqual([PENDING]);
    expect(await readDeals()).toEqual([]);
  });

  it("closes its version records to every API role", async () => {
    const { rows } = await database.query(
      `select role from unnest(array['anon', 'authenticated', 'service_role']) as role
       where has_table_privilege(role, 'public.crm_calendar_copies', 'select, insert, update, delete')`,
    );

    expect(rows).toEqual([]);
  });
});

describe("captureCalendarPage copies", () => {
  const copy = (fields: Fields = {}) =>
    meeting({
      organizer: JANE,
      guests: { [SALES]: "accepted", [FOUNDER]: "accepted" },
      ...fields,
    });
  const OPEN = /^Meeting accepted/;
  const CLOSED = /^Meeting cancelled/;
  const WITHDRAWN = /^Meeting no longer tracked/;

  it.each([
    [SALES, FOUNDER],
    [FOUNDER, SALES],
  ])(
    "stays open until every copy is cancelled when %s is read before %s",
    async (first, second) => {
      await capture([copy()], first);
      await capture([copy()], second);

      await capture([cancelled()], SALES);
      await capture([copy()], FOUNDER);
      const afterOne = await readSummaries();
      await capture([cancelled()], FOUNDER);

      expect(afterOne).toEqual([expect.stringMatching(OPEN)]);
      expect(await readSummaries()).toEqual([
        expect.stringMatching(OPEN),
        expect.stringMatching(CLOSED),
      ]);
    },
  );

  it("is open again when another active copy is first read after a cancellation", async () => {
    await captureEach([copy(), cancelled()], SALES);

    await captureEach([copy(), copy()], FOUNDER);
    await captureEach([copy(), cancelled()], SALES);

    expect(await readSummaries()).toEqual([
      expect.stringMatching(OPEN),
      expect.stringMatching(CLOSED),
      expect.stringMatching(OPEN),
    ]);
  });

  it("ignores another account's older version", async () => {
    await capture([copy({ updated: "2026-01-06T09:00:00Z" })], SALES);

    await capture(
      [copy({ start: { date: "2026-03-05" }, end: { date: "2026-03-06" } })],
      FOUNDER,
    );

    expect(await readTimeline()).toHaveLength(1);
  });

  it("stays withdrawn while any copy is private", async () => {
    await capture([copy()], FOUNDER);

    await capture(
      [copy({ visibility: "private", updated: "2026-01-06T09:00:00Z" })],
      SALES,
    );
    await capture([copy()], FOUNDER);

    expect(await readSummaries()).toEqual([
      expect.stringMatching(OPEN),
      expect.stringMatching(WITHDRAWN),
    ]);

    await capture([copy({ updated: "2026-01-07T10:00:00Z" })], FOUNDER);
    await capture([copy({ updated: "2026-01-07T09:00:00Z" })], SALES);

    expect((await readSummaries()).at(-1)).toMatch(OPEN);
  });
});

describe("captureCalendarPage interest", () => {
  it("opens no deal for an invitation and one Initial deal for its acceptance", async () => {
    await capture([meeting()]);
    const afterInvitation = await readDeals();

    await captureEach([accepted(), accepted()]);

    expect(afterInvitation).toEqual([]);
    expect(await readDeals()).toMatchObject([
      { stage: "initial", contact_ids: [JANE_ID] },
    ]);
    expect(await countInterest()).toBe(1);
  });

  it("records a series' acceptance once, also after its deal is closed", async () => {
    await capture([accepted()]);
    await database.exec(
      "update public.deals set stage = 'lost', lost_reason = 'No budget'",
    );

    await captureEach([
      moved(),
      moved({
        guests: { [JANE]: "accepted" },
        updated: "2026-01-06T10:00:00Z",
      }),
      accepted({ id: `${SERIES}_20260312T130000Z` }),
    ]);

    expect(await readTimeline()).toHaveLength(4);
    expect(await countInterest()).toBe(1);
    expect(await readDeals()).toMatchObject([{ stage: "lost" }]);
  });

  it.each<[string, Fields]>([
    [
      "a teammate accepts and the contact does not",
      { guests: { [FOUNDER]: "accepted", [JANE]: "needsAction" } },
    ],
    [
      "an unrelated guest accepts",
      { guests: { [STRANGER]: "accepted", [JANE]: "needsAction" } },
    ],
    ["the contact answers maybe", { guests: { [JANE]: "tentative" } }],
    ["the contact declines", { guests: { [JANE]: "declined" } }],
    [
      "the contact invites us",
      { organizer: JANE, guests: { [SALES]: "accepted" } },
    ],
    [
      "the contact accepts someone else's invitation",
      {
        organizer: STRANGER,
        guests: { [SALES]: "accepted", [JANE]: "accepted" },
      },
    ],
  ])("logs the meeting without interest when %s", async (_case, fields) => {
    const report = await capture([meeting(fields)]);

    expect(report).toMatchObject({ logged: 1, interest: 0 });
    expect(await readTimeline()).toHaveLength(1);
    expect(await countInterest()).toBe(0);
    expect(await readDeals()).toEqual([]);
  });

  it("treats a teammate's secondary address as internal", async () => {
    await database.exec(`
      insert into public.user_invitations (user_id) values ('00000000-0000-4000-8000-000000000202');
      insert into auth.users (id, email) values ('00000000-0000-4000-8000-000000000202', '${FOUNDER}');
      update public.sales set secondary_emails = '["${OMAR}"]' where email = '${FOUNDER}';
    `);
    try {
      const guests = { [JANE]: "needsAction", [OMAR]: "accepted" };

      const report = await capture([meeting({ guests })]);
      const dealsAfterTeammate = await readDeals();
      await capture([
        accepted({ guests: { [JANE]: "accepted", [OMAR]: "accepted" } }),
      ]);

      expect(report).toMatchObject({ logged: 1, interest: 0 });
      expect(dealsAfterTeammate).toEqual([]);
      expect(await readTimeline(OMAR_ID)).toEqual([]);
      expect(await readDeals()).toMatchObject([{ contact_ids: [JANE_ID] }]);
    } finally {
      await database.exec(
        `delete from public.sales where email = '${FOUNDER}'; delete from auth.users where email = '${FOUNDER}';`,
      );
    }
  });

  it("marks a meeting that a contact organizes as inbound", async () => {
    await capture([
      meeting({
        organizer: JANE,
        attendees: [{ email: SALES, responseStatus: "needsAction" }],
      }),
    ]);

    expect(await readTimeline()).toMatchObject([
      { direction: "inbound", contact_id: JANE_ID },
    ]);
  });
});

describe("captureCalendarPage review", () => {
  const shared = (fields: Fields = {}) =>
    meeting({ guests: { [FRONT_DESK]: "accepted" }, ...fields });

  it("holds an acceptance from a shared address without a person or a deal", async () => {
    const report = await capture([shared(), shared()]);

    expect(report).toMatchObject({ logged: 0, held: 2, interest: 0 });
    const held = [...review.values()];
    expect(held).toEqual([
      {
        meeting_key: expect.stringMatching(/^[0-9a-f]{32}$/),
        account_key: expect.stringMatching(/^[0-9a-f]{32}$/),
        source_event_id: expect.stringMatching(/^[0-9a-f.]{131}$/),
        direction: "outbound",
        occurred_at: "2026-01-05T10:00:00.000Z",
        source_url: SOURCE_URL,
        summary: `Meeting accepted: ${MARCH_5}${DETAILS}`,
        interest: "meeting_accepted",
        participant_ids: [{ kind: "sale", id: SALE_ID }],
      },
    ]);
    const { direction, occurred_at, participant_ids, source_url, summary } =
      held[0];
    expect(
      validateSalesSummary({
        direction,
        occurred_at,
        participant_ids,
        source_url,
        summary,
      }).status,
    ).toBe("accepted");
    expect(await readDeals()).toEqual([]);
  });

  it("drops a held meeting when its own account sees it cancelled", async () => {
    await capture([shared()]);

    await capture([cancelled()], FOUNDER);
    const afterOtherAccount = review.size;
    await capture([cancelled()]);

    expect(afterOtherAccount).toBe(1);
    expect(review.size).toBe(0);
  });

  it.each([SALES, FOUNDER])(
    "keeps the newest held response when %s delivers an older one",
    async (account) => {
      const external = (fields: Fields) =>
        meeting({
          organizer: "partner@example.test",
          guests: { [FRONT_DESK]: "needsAction" },
          ...fields,
        });
      const invitation = external({});
      const acceptance = external({
        guests: { [FRONT_DESK]: "accepted" },
        updated: "2026-01-05T11:00:00Z",
      });
      await captureEach([invitation, acceptance]);
      const [held] = review.values();

      await capture([invitation], account);

      expect(held.summary).toMatch(/^Meeting accepted/);
      expect([...review.values()]).toEqual([held]);
    },
  );

  it("keeps a held acceptance as interest when its invitation is replayed", async () => {
    const invitation = shared({ guests: { [FRONT_DESK]: "needsAction" } });

    await captureEach([
      invitation,
      shared({ updated: "2026-01-05T11:00:00Z" }),
      invitation,
    ]);

    expect([...review.values()]).toMatchObject([
      { interest: "meeting_accepted" },
    ]);
  });

  it("drops a held meeting when its last active copy is cancelled", async () => {
    const copy = shared({ organizer: STRANGER });
    await capture([copy], SALES);
    await capture([copy], FOUNDER);

    await capture([cancelled()], FOUNDER);
    const afterOne = review.size;
    await capture([cancelled()], SALES);

    expect(afterOne).toBe(1);
    expect(review.size).toBe(0);
  });

  it("keeps a contact linked by hand while the shared guest stays unmatched", async () => {
    await capture([shared()]);
    const [held] = review.values();
    await query("select public.log_crm_activity($1::text::jsonb)", [
      JSON.stringify({
        source: "google_calendar",
        source_event_id: held.source_event_id,
        channel: "meeting",
        direction: held.direction,
        occurred_at: held.occurred_at,
        summary: held.summary,
        source_url: held.source_url,
        contact_id: JANE_ID,
      }),
    ]);

    await captureEach([
      shared({ updated: "2026-01-05T12:00:00Z" }),
      cancelled(),
    ]);

    expect(await readSummaries()).toEqual([
      `Meeting accepted: ${MARCH_5}${DETAILS}`,
      `Meeting cancelled: ${MARCH_5}${DETAILS}`,
    ]);
  });
});

describe("captureCalendarPage privacy", () => {
  const LEAK =
    /SYNTH-SENSITIVE|patient|claim|\.pdf|example\.test|synthseries|@/i;

  it.each(["private", "confidential"])(
    "stores nothing from a %s event",
    async (visibility) => {
      const report = await capture([accepted({ visibility })]);

      expect(report).toMatchObject({ private: 1, logged: 0, interest: 0 });
      expect(await readTimeline()).toEqual([]);
      expect(await readDeals()).toEqual([]);
      expect(review.size).toBe(0);
    },
  );

  it("stops tracking a meeting that becomes private, without its new time", async () => {
    await captureEach([
      meeting(),
      moved({ visibility: "private" }),
      moved({ visibility: "private", updated: "2026-01-06T10:00:00Z" }),
    ]);

    expect(await readSummaries()).toEqual([
      `Meeting invitation pending: ${MARCH_5}${DETAILS}`,
      expect.stringMatching(/^Meeting no longer tracked for this contact/),
    ]);
  });

  it("stores, holds and reports no content, address or unrelated guest", async () => {
    const report = await capture([
      accepted({ guests: { [JANE]: "accepted", [STRANGER]: "accepted" } }),
      meeting({
        id: "front-desk",
        guests: { [FRONT_DESK]: "accepted", [STRANGER]: "declined" },
      }),
      meeting({ id: "stranger-only", guests: { [STRANGER]: "accepted" } }),
    ]);

    const timeline = await readTimeline();
    expect(report).toMatchObject({ logged: 1, held: 1, unrelated: 1 });
    expect(
      JSON.stringify([timeline, [...review.values()], report]),
    ).not.toMatch(LEAK);
    const { rows } = await database.query<{ total: number }>(
      "select count(*)::int as total from public.crm_activity_events",
    );
    expect(rows).toEqual([{ total: 1 }]);
  });

  it("skips malformed events and still captures the rest of the page", async () => {
    const report = await capture([
      null,
      { summary: MARKER },
      meeting({ start: { dateTime: "2026-03-05T09:00:00" } }),
      meeting({ htmlLink: `https://example.test/${MARKER}` }),
      meeting({ updated: "2999-01-01T00:00:00Z" }),
      meeting({ id: SERIES, recurrence: ["RRULE:FREQ=WEEKLY"] }),
      accepted(),
    ]);

    expect(report).toMatchObject({ invalid: 6, logged: 1 });
    expect(await readTimeline()).toHaveLength(1);
  });

  it.each(["database", "review queue"])(
    "hides the text of a %s failure",
    async (failing) => {
      const fail = async () => {
        throw new Error(`${MARKER} ${JANE}`);
      };
      const isDatabase = failing === "database";

      const error = await captureCalendarPage(
        await pageOf([meeting()]),
        isDatabase ? fail : query,
        isDatabase ? updateReview : fail,
      ).catch((thrown: unknown) => thrown);

      expect(error).toEqual(new Error("Calendar capture failed"));
      expect((error as Error).cause).toBeUndefined();
    },
  );

  it("refuses a Gmail page", async () => {
    const page = await pageOf([accepted()]);

    await expect(
      captureCalendarPage(
        { ...page, stream: { ...page.stream, source: "gmail" } },
        query,
        updateReview,
      ),
    ).rejects.toThrow("Calendar capture failed");
    expect(await readTimeline()).toEqual([]);
  });
});

describe("captureCalendarPage in the sync loop", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("captures each change once and sends nothing to the network", async () => {
    const network = vi.fn(() => Promise.reject(new Error("no network")));
    vi.stubGlobal("fetch", network);
    const sync = (payloads: { id: string }[]) =>
      runGoogleSync(
        {
          accounts: [SALES],
          selection: {
            gmail: { labelIds: ["Label_sales"] },
            calendar: { calendarId: "sales-calendar" },
          },
          leaseSeconds: 300,
          maxPagesPerRun: 5,
        },
        {
          config: {
            designatedAccounts: DESIGNATED,
            allowedRedirectUris: [],
            clientId: "synthetic-client",
            authorizationEndpoint: "https://accounts.example.test/auth",
          },
          reader: {
            readPage: async ({ stream }) => ({
              ok: true,
              items: (stream.source === "calendar" ? payloads : []).map(
                (payload) => ({ providerItemId: payload.id, payload }),
              ),
              nextPageToken: null,
              checkpoint: "synthetic-checkpoint",
            }),
          },
          access: { connectionStatus: async () => "connected" },
          sink: {
            processPage: async (stream, events, transactionQuery) => {
              if (stream.source !== "calendar") return;
              await captureCalendarPage(
                { stream, events, designatedAccounts: DESIGNATED },
                transactionQuery,
                updateReview,
              );
            },
          },
          cursors: createSqlSyncCursorStore(query, (run) =>
            database.transaction((transaction) =>
              run((text, params) => transaction.query(text, params)),
            ),
          ),
        },
      );

    for (const version of [...LIFECYCLE, cancelled()]) {
      const reports = await sync([version]);
      expect(reports.map(({ outcome }) => outcome)).toEqual([
        "completed",
        "completed",
      ]);
    }

    expect(await readTimeline()).toHaveLength(4);
    expect(await readDeals()).toHaveLength(1);
    expect(network).not.toHaveBeenCalled();
  });
});

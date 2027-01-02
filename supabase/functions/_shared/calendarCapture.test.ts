import type { PGlite } from "@electric-sql/pglite";
import { createTestDatabase } from "../mcp/testDatabase.ts";
import {
  captureCalendarPage,
  type HeldMeeting,
  type UpdateReview,
} from "./calendarCapture.ts";
import { recordCopy, type CopyStatus } from "./calendarCopies.ts";
import { toAccountId } from "./googleConsent.ts";
import { createSqlSyncCursorStore, runGoogleSync } from "./googleSync.ts";

const MEETING = "a".repeat(32);
const OTHER_MEETING = "b".repeat(32);
const SALES = "1".repeat(32);
const FOUNDER = "2".repeat(32);

let database: PGlite;

const query = (text: string, params: unknown[]) => database.query(text, params);

const record = (
  account: string,
  status: CopyStatus,
  version: number | null,
  meeting = MEETING,
) =>
  recordCopy(
    { meeting, account },
    { status, version, isCancelled: status === "cancelled" },
    query,
  );

const storedCopies = async () => {
  const { rows } = await database.query(
    `select account_key as account, status, version::int as version,
       private_version::int as "privateVersion",
       undated_closures as "undatedClosures", is_cancelled as "isCancelled"
     from public.crm_calendar_copies where meeting_key = $1 order by account_key`,
    [MEETING],
  );
  return rows;
};

const copy = (
  account: string,
  status: CopyStatus,
  version: number,
  undatedClosures: CopyStatus[] = [],
  privateVersion = status === "private" ? version : null,
  isCancelled = status === "cancelled",
) => ({
  account,
  status,
  version,
  privateVersion,
  undatedClosures,
  isCancelled,
});

beforeAll(async () => {
  database = await createTestDatabase();
}, 120_000);

afterAll(() => database?.close());

beforeEach(() =>
  database.exec(
    `delete from public.crm_activity_events; delete from public.deals;
     delete from public.crm_calendar_copies;
     delete from crm_private.calendar_guest_lists;`,
  ),
);

describe("crm_calendar_copies", () => {
  it("enables row level security without any policy", async () => {
    const { rows } = await database.query(
      `select c.relrowsecurity as "hasRls",
         (select count(*)::int from pg_policy p where p.polrelid = c.oid) as policies
       from pg_class c where c.oid = 'public.crm_calendar_copies'::regclass`,
    );

    expect(rows).toEqual([{ hasRls: true, policies: 0 }]);
  });

  it.each(["anon", "authenticated", "service_role"])(
    "grants %s no privilege",
    async (role) => {
      const { rows } = await database.query(
        `select privilege from unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE',
           'TRUNCATE', 'REFERENCES', 'TRIGGER']) as privilege
         where has_table_privilege($1, 'public.crm_calendar_copies', privilege)`,
        [role],
      );

      expect(rows).toEqual([]);
    },
  );

  it.each([
    ["an unhashed meeting key", "meeting_key", { meeting: "synthetic-event" }],
    ["an unhashed account key", "account_key", { account: "a@example.test" }],
    ["an unknown status", "status", { status: "confirmed" }],
    ["a negative version", "version", { version: -1 }],
    ["an undated open copy", "undated_closures", { undated: ["open"] }],
  ])("rejects %s", async (_label, column, overrides) => {
    const row = {
      meeting: MEETING,
      account: SALES,
      status: "open",
      version: 1000,
      undated: [] as string[],
      ...overrides,
    };

    const insert = query(
      `insert into public.crm_calendar_copies
         (meeting_key, account_key, status, version, undated_closures)
       values ($1, $2, $3, $4, $5::text[])`,
      [row.meeting, row.account, row.status, row.version, row.undated],
    );

    await expect(insert).rejects.toThrow(`crm_calendar_copies_${column}_check`);
  });
});

describe("recordCopy", () => {
  it("shows a newer private copy to an older copy of another account", async () => {
    await record(SALES, "private", 2000);

    const recorded = await record(FOUNDER, "open", 1000);

    expect(recorded?.copies).toEqual([
      copy(SALES, "private", 2000),
      copy(FOUNDER, "open", 1000),
    ]);
  });

  it("returns only every account's latest copy and whether the version is new", async () => {
    await record(FOUNDER, "open", 1000);
    await record(SALES, "private", 2000);

    const recorded = await record(SALES, "open", 3000);

    expect(recorded).toStrictEqual({
      copies: [copy(FOUNDER, "open", 1000), copy(SALES, "open", 3000)],
      isNewVersion: true,
    });
  });

  it("leaves out the copies of other meetings", async () => {
    await record(SALES, "private", 2000, OTHER_MEETING);

    const recorded = await record(SALES, "open", 1000);

    expect(recorded?.copies).toEqual([copy(SALES, "open", 1000)]);
  });

  it.each(["private", "open"] as const)(
    "keeps a single account's %s version when it is unchanged or older",
    async (status) => {
      const first = await record(SALES, status, 2000);
      const unchanged = await record(SALES, status, 2000);
      const older = await record(SALES, "open", 1000);

      expect(first?.isNewVersion).toBe(true);
      expect(unchanged).toEqual({
        copies: [copy(SALES, status, 2000)],
        isNewVersion: false,
      });
      expect(older).toBeNull();
      expect(await storedCopies()).toEqual([copy(SALES, status, 2000)]);
    },
  );

  it.each([
    ["private", "open"],
    ["private", "deferred"],
    ["cancelled", "open"],
    ["cancelled", "deferred"],
  ] as const)(
    "does not reopen a %s copy with an equally old %s one",
    async (closed, reopened) => {
      await record(SALES, closed, 2000);

      expect(await record(SALES, reopened, 2000)).toBeNull();
      expect(await storedCopies()).toEqual([copy(SALES, closed, 2000)]);
    },
  );

  it.each(["cancelled", "private"] as const)(
    "closes an open copy with an equally old %s one",
    async (status) => {
      await record(SALES, "open", 2000);

      const recorded = await record(SALES, status, 2000);

      expect(recorded).toEqual({
        copies: [copy(SALES, status, 2000)],
        isNewVersion: false,
      });
    },
  );

  it("keeps a restore when its older dated cancellation is replayed", async () => {
    await record(SALES, "cancelled", 1000);
    await record(SALES, "open", 2000);

    expect(await record(SALES, "cancelled", 1000)).toBeNull();
    expect(await storedCopies()).toEqual([copy(SALES, "open", 2000)]);
  });

  it.each(["cancelled", "private"] as const)(
    "keeps a restore when its undated %s closure is repeated",
    async (status) => {
      await record(SALES, "open", 1000);
      const closed = await record(SALES, status, null);
      const restored = await record(SALES, "open", 2000);

      expect(closed?.copies).toEqual([copy(SALES, status, 1000, [status])]);
      expect(restored?.isNewVersion).toBe(true);
      expect(await record(SALES, status, null)).toBeNull();
      expect(await storedCopies()).toEqual([
        copy(SALES, "open", 2000, [status]),
      ]);
    },
  );

  it("stores an undated closure of an unseen meeting with an unknown version", async () => {
    await record(SALES, "cancelled", null);

    expect(await storedCopies()).toEqual([
      copy(SALES, "cancelled", 0, ["cancelled"]),
    ]);
  });

  it.each([
    ["a dated", 2000, copy(SALES, "private", 2000, [], 1000, true)],
    [
      "an undated",
      null,
      copy(SALES, "private", 1000, ["cancelled"], 1000, true),
    ],
  ])(
    "keeps a private copy private after %s cancellation",
    async (_label, version, expected) => {
      await record(SALES, "private", 1000);

      const recorded = await record(SALES, "cancelled", version);

      expect(recorded?.copies).toEqual([expected]);
      expect(await storedCopies()).toEqual([expected]);
    },
  );

  it("keeps a private copy cancelled until a newer private version", async () => {
    await record(SALES, "private", 1000);
    await record(SALES, "cancelled", null);

    const replayed = await record(SALES, "private", 1000);
    const renewed = await record(SALES, "private", 2000);

    expect(replayed?.copies).toMatchObject([{ isCancelled: true }]);
    expect(renewed?.copies).toMatchObject([{ isCancelled: false }]);
  });

  it("dates an undated private copy no later than its cancellation", async () => {
    await record(SALES, "private", null);

    await record(SALES, "cancelled", 2000);
    await record(SALES, "cancelled", 3000);

    expect(await storedCopies()).toEqual([
      copy(SALES, "private", 3000, ["private"], 2000, true),
    ]);
  });

  it("leaves another account's open copy alone when one account cancels", async () => {
    await record(SALES, "open", 1000);
    await record(FOUNDER, "open", 1000);

    const recorded = await record(SALES, "cancelled", 2000);

    const expected = [
      copy(SALES, "cancelled", 2000),
      copy(FOUNDER, "open", 1000),
    ];
    expect(recorded?.copies).toHaveLength(2);
    expect(recorded?.copies).toEqual(expect.arrayContaining(expected));
    expect(await storedCopies()).toEqual(expected);
  });
});

describe("captureCalendarPage", () => {
  const SALES_EMAIL = "sales@example.test";
  const FOUNDER_EMAIL = "founder@example.test";
  const TEAMMATE_ALIAS = "alias@teammate.example.test";
  const JANE = "jane@clinic.example.test";
  const NINA = "nina@clinic.example.test";
  const FRONT_DESK = "frontdesk@clinic.example.test";
  const SECOND_DESK = "second@clinic.example.test";
  const STRANGER = "stranger@elsewhere.example.test";
  const MARKER = "SYNTH-SENSITIVE";
  const JANE_ID = 101;
  const NINA_ID = 103;
  const DESIGNATED = [SALES_EMAIL, FOUNDER_EMAIL];
  const PENDING = /^Meeting invitation pending: 2026-03-05/;
  const ACCEPTED = /^Meeting accepted: 2026-03-05/;
  const ACCEPTED_NEW_TIME = /^Meeting accepted: 2026-03-10/;
  const PENDING_NEW_TIME = /^Meeting invitation pending: 2026-03-10/;
  const CANCELLED_NEW_TIME = /^Meeting cancelled: 2026-03-10/;
  const CANCELLED = /^Meeting cancelled: 2026-03-05/;
  const WITHDRAWN = /^Meeting no longer tracked\D*$/;

  type Fields = Record<string, unknown> & {
    organizer?: string;
    guests?: Record<string, string>;
  };

  const meeting = ({
    organizer = SALES_EMAIL,
    guests = { [JANE]: "needsAction" },
    day = "2026-03-05",
    ...overrides
  }: Fields = {}) => ({
    id: "synthseries_1",
    recurringEventId: "synthseries",
    status: "confirmed",
    updated: "2026-01-05T10:00:00Z",
    htmlLink: "https://www.google.com/calendar/event?eid=c3ludGhldGlj",
    summary: `${MARKER} claim`,
    description: `${MARKER} notes`,
    organizer: { email: organizer, displayName: MARKER },
    start: { dateTime: `${day}T14:00:00Z`, timeZone: "UTC" },
    end: { dateTime: `${day}T14:30:00Z`, timeZone: "UTC" },
    attendees: Object.entries(guests).map(([email, responseStatus]) => ({
      email,
      responseStatus,
      comment: MARKER,
    })),
    ...overrides,
  });

  const accepted = (fields: Fields = {}) =>
    meeting({
      guests: { [JANE]: "accepted" },
      updated: "2026-01-05T11:00:00Z",
      ...fields,
    });

  const moved = (fields: Fields = {}) =>
    meeting({ day: "2026-03-10", updated: "2026-01-06T09:00:00Z", ...fields });

  const cancelled = (updated?: string) => ({
    id: "synthseries_1",
    recurringEventId: "synthseries",
    status: "cancelled",
    updated,
  });

  const contactOrganizedCopy = (fields: Fields = {}) =>
    meeting({
      organizer: JANE,
      guests: { [SALES_EMAIL]: "accepted", [FOUNDER_EMAIL]: "accepted" },
      ...fields,
    });

  let review: Map<string, HeldMeeting>;

  const updateReview: UpdateReview = async (meetingKey, update) => {
    const item = await update(review.get(meetingKey) ?? null);
    if (item) review.set(meetingKey, item);
    else review.delete(meetingKey);
  };

  const capture = async (
    payloads: unknown[],
    accountEmail = SALES_EMAIL,
    runQuery: typeof query = query,
  ) =>
    captureCalendarPage(
      {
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
      },
      runQuery,
      updateReview,
    );

  const captureEach = async (payloads: unknown[]) => {
    for (const payload of payloads) await capture([payload]);
  };

  const readTimeline = async () =>
    (
      await database.query<{
        source_event_id: string;
        summary: string;
        occurred_at: Date;
        interest: string | null;
        fixture_run_id: string | null;
      }>("select * from public.crm_activity_events order by occurred_at, id")
    ).rows;

  const readSummaries = async () =>
    (await readTimeline()).map(({ summary }) => summary);

  const readSummariesOf = async (contactId: number) =>
    (
      await database.query<{ summary: string }>(
        "select summary from public.crm_activity_events where contact_id = $1 order by occurred_at, id",
        [contactId],
      )
    ).rows.map(({ summary }) => summary);

  const readDeals = async () =>
    (await database.query("select stage, contact_ids from public.deals")).rows;

  const matching = (...patterns: RegExp[]) =>
    patterns.map((pattern) => expect.stringMatching(pattern));

  beforeAll(() =>
    database.exec(`
      insert into public.companies (id, name, logo) values (301, 'Synthetic Clinic', '{}');
      insert into public.contacts (id, first_name, last_name, company_id, email_jsonb) values
        (${JANE_ID}, 'Jane', 'Synthetic', 301, '[{"email": "${JANE}", "type": "Work"}]'),
        (102, 'Omar', 'Synthetic', 301, '[{"email": "${TEAMMATE_ALIAS}", "type": "Work"}]'),
        (${NINA_ID}, 'Nina', 'Synthetic', 301, '[{"email": "${NINA}", "type": "Work"}]');
      insert into public.contact_channels (company_id, kind, value) values
        (301, 'email', '${FRONT_DESK}'), (301, 'email', '${SECOND_DESK}');
      insert into auth.users (id, email) values ('00000000-0000-4000-8000-000000000201', '${SALES_EMAIL}');
      update public.sales set secondary_emails = '["${TEAMMATE_ALIAS}"]' where email = '${SALES_EMAIL}';
    `),
  );

  beforeEach(() => {
    review = new Map();
  });

  it.each([
    ["newer and moved", moved],
    ["equally old", accepted],
  ])(
    "ignores the organizer's acceptance when a guest account's private copy is %s",
    async (_label, toCopy) => {
      const guests = { [JANE]: "accepted", [FOUNDER_EMAIL]: "accepted" };
      const report = await capture(
        [toCopy({ guests, visibility: "private" })],
        FOUNDER_EMAIL,
      );

      await capture([accepted({ guests })]);

      expect(report).toMatchObject({ private: 1, other_copy: 0 });
      expect(await readTimeline()).toEqual([]);
      expect(await readDeals()).toEqual([]);
    },
  );

  it("saves the newest public time on the first pass after another account's older private copy", async () => {
    const newest = contactOrganizedCopy({
      day: "2026-03-10",
      updated: "2026-01-07T10:00:00Z",
    });
    await capture([contactOrganizedCopy()], FOUNDER_EMAIL);
    await capture([
      contactOrganizedCopy({
        visibility: "private",
        updated: "2026-01-06T09:00:00Z",
      }),
    ]);

    await capture([newest], FOUNDER_EMAIL);
    const firstPass = await readTimeline();
    await capture([contactOrganizedCopy({ updated: "2026-01-07T09:00:00Z" })]);
    await capture([newest], FOUNDER_EMAIL);

    expect(firstPass.map(({ summary }) => summary)).toEqual(
      matching(ACCEPTED, WITHDRAWN, ACCEPTED_NEW_TIME),
    );
    expect(await readTimeline()).toEqual(firstPass);
  });

  it.each<[string, Fields]>([
    ["complete", {}],
    ["incomplete", { end: null }],
  ])(
    "keeps a public meeting when another account's %s private copy is older",
    async (_label, fields) => {
      await capture(
        [contactOrganizedCopy({ updated: "2026-01-07T10:00:00Z" })],
        FOUNDER_EMAIL,
      );

      const report = await capture([
        contactOrganizedCopy({
          visibility: "private",
          updated: "2026-01-06T09:00:00Z",
          ...fields,
        }),
      ]);

      expect(report).toMatchObject({ unchanged: 1, private: 0 });
      expect(await readSummaries()).toEqual(matching(ACCEPTED));
    },
  );

  it("withdraws a meeting on the first pass when its last open copy defers to a private one", async () => {
    const privateCopy = contactOrganizedCopy({ visibility: "private" });
    await capture([privateCopy]);
    await capture(
      [contactOrganizedCopy({ updated: "2026-01-06T10:00:00Z" })],
      FOUNDER_EMAIL,
    );

    const report = await capture(
      [
        accepted({
          guests: { [JANE]: "accepted", [FOUNDER_EMAIL]: "accepted" },
          updated: "2026-01-07T10:00:00Z",
        }),
      ],
      FOUNDER_EMAIL,
    );
    const firstPass = await readTimeline();
    await capture([privateCopy]);

    expect(report).toMatchObject({ logged: 1, other_copy: 0 });
    expect(firstPass.map(({ summary }) => summary)).toEqual(
      matching(ACCEPTED, WITHDRAWN),
    );
    expect(await readTimeline()).toEqual(firstPass);
  });

  it("keeps a meeting when its last open copy defers to an organizer's copy that is not private", async () => {
    await capture([contactOrganizedCopy()], FOUNDER_EMAIL);

    const report = await capture(
      [accepted({ updated: "2026-01-07T10:00:00Z" })],
      FOUNDER_EMAIL,
    );

    expect(report).toMatchObject({ other_copy: 1 });
    expect(await readSummaries()).toEqual(matching(ACCEPTED));
  });

  it("skips an acceptance older than a private version", async () => {
    await captureEach([moved({ visibility: "private" }), accepted()]);

    expect(await readTimeline()).toEqual([]);
    expect(await readDeals()).toEqual([]);
  });

  it("skips an acceptance older than a version that changed nothing", async () => {
    await captureEach([
      meeting(),
      meeting({ updated: "2026-01-06T10:00:00Z" }),
      accepted(),
    ]);

    expect(await readSummaries()).toEqual(matching(PENDING));
    expect(await readDeals()).toEqual([]);
  });

  it.each(["2026-01-07T09:00:00Z", undefined])(
    "keeps a restored meeting on replay when its cancellation is dated %s",
    async (cancelledAt) => {
      const page = [
        meeting(),
        cancelled(cancelledAt),
        accepted({ updated: "2026-01-08T09:00:00Z" }),
      ];
      await capture(page);
      const firstPass = await readTimeline();

      await capture(page);

      expect(firstPass.map(({ summary }) => summary)).toEqual(
        matching(PENDING, CANCELLED, ACCEPTED),
      );
      expect(await readTimeline()).toEqual(firstPass);
    },
  );

  it.each([
    [SALES_EMAIL, FOUNDER_EMAIL],
    [FOUNDER_EMAIL, SALES_EMAIL],
  ])(
    "cancels a meeting only when every account's copy is cancelled, reading %s before %s",
    async (first, second) => {
      await capture([contactOrganizedCopy()], first);
      await capture([contactOrganizedCopy()], second);

      await capture([cancelled("2026-01-07T09:00:00Z")]);
      await capture([contactOrganizedCopy()], FOUNDER_EMAIL);
      const afterOne = await readSummaries();
      await capture([cancelled("2026-01-07T09:00:00Z")], FOUNDER_EMAIL);

      expect(afterOne).toEqual(matching(ACCEPTED));
      expect(await readSummaries()).toEqual(matching(ACCEPTED, CANCELLED));
    },
  );

  describe("when an account cancels its older private copy", () => {
    const privateCopy = contactOrganizedCopy({ visibility: "private" });
    const cancellation = cancelled("2026-01-07T10:00:00Z");
    const publicCopy = (updated: string) =>
      contactOrganizedCopy({ day: "2026-03-10", updated });

    it.each(["before", "after"])(
      "keeps another account's newer public copy seen %s the cancellation",
      async (order) => {
        const newer = publicCopy("2026-01-06T10:00:00Z");
        await capture([privateCopy]);
        if (order === "before") await capture([newer], FOUNDER_EMAIL);
        await capture([cancellation]);
        if (order === "after") await capture([newer], FOUNDER_EMAIL);
        await capture([cancellation]);

        expect(await readSummaries()).toEqual(matching(ACCEPTED_NEW_TIME));
      },
    );

    it("still ignores another account's public copy older than the private one", async () => {
      const older = publicCopy("2026-01-05T09:00:00Z");
      await capture([privateCopy]);
      await capture([older], FOUNDER_EMAIL);
      await capture([cancellation]);

      await capture([older], FOUNDER_EMAIL);

      expect(await readTimeline()).toEqual([]);
      expect(await readDeals()).toEqual([]);
    });
  });

  it.each([
    ["keeps", "incomplete", true, ["meeting_accepted"]],
    ["drops", "complete", false, []],
  ])(
    "%s a held acceptance when a newer %s guest list leaves it out",
    async (_verb, _label, attendeesOmitted, expected) => {
      await capture([
        meeting({
          guests: { [FRONT_DESK]: "accepted", [JANE]: "needsAction" },
        }),
      ]);

      await capture([
        meeting({ updated: "2026-01-06T10:00:00Z", attendeesOmitted }),
      ]);

      expect([...review.values()].map(({ interest }) => interest)).toEqual(
        expected,
      );
    },
  );

  describe("when a newer guest list names a second shared address", () => {
    const readInterests = () =>
      [...review.values()].map(({ interest }) => interest);

    const newerList = (guests: Record<string, string>, fields: Fields = {}) =>
      meeting({
        guests,
        updated: "2026-01-06T10:00:00Z",
        attendeesOmitted: true,
        ...fields,
      });

    const firstList = (fields: Fields = {}) =>
      meeting({
        guests: { [FRONT_DESK]: "accepted", [SECOND_DESK]: "needsAction" },
        ...fields,
      });

    beforeEach(() => capture([firstList()]));

    it("keeps the held acceptance that an incomplete list leaves out", async () => {
      const partial = newerList(
        { [SECOND_DESK]: "needsAction" },
        { day: "2026-03-10" },
      );

      const report = await capture([partial, partial]);

      expect(report).toMatchObject({ held: 2 });
      expect([...review.values()]).toMatchObject([
        {
          interest: "meeting_accepted",
          summary: expect.stringMatching(ACCEPTED_NEW_TIME),
        },
      ]);
    });

    it("keeps it across accounts until the account that saw it sends a complete list", async () => {
      const shared = { id: "shared", organizer: TEAMMATE_ALIAS };
      review.clear();
      await capture([firstList(shared)]);

      await capture(
        [newerList({ [SECOND_DESK]: "needsAction" }, shared)],
        FOUNDER_EMAIL,
      );
      const afterPartial = readInterests();
      await capture([meeting({ ...shared, updated: "2026-01-07T10:00:00Z" })]);

      expect(afterPartial).toEqual(["meeting_accepted"]);
      expect(review.size).toBe(0);
    });

    it("drops the held acceptance when an incomplete list shows that guest declined", async () => {
      await capture([
        newerList({ [FRONT_DESK]: "declined", [SECOND_DESK]: "needsAction" }),
      ]);

      expect(readInterests()).toEqual([null]);
    });

    it("drops the held acceptance when a complete list leaves it out", async () => {
      await capture([
        newerList({ [SECOND_DESK]: "needsAction" }),
        newerList(
          { [SECOND_DESK]: "needsAction" },
          { updated: "2026-01-07T10:00:00Z", attendeesOmitted: false },
        ),
      ]);

      expect(readInterests()).toEqual([null]);
    });

    it("keeps the first acceptance after the second guest accepts and then declines", async () => {
      await capture([
        newerList({ [SECOND_DESK]: "accepted" }),
        newerList(
          { [SECOND_DESK]: "declined" },
          { updated: "2026-01-07T10:00:00Z" },
        ),
      ]);

      expect(readInterests()).toEqual(["meeting_accepted"]);
    });
  });

  it("keeps a held acceptance on replay and drops it when the meeting is cancelled", async () => {
    const invitation = meeting({ guests: { [FRONT_DESK]: "needsAction" } });
    await capture([
      invitation,
      accepted({ guests: { [FRONT_DESK]: "accepted" } }),
      invitation,
    ]);
    const held = [...review.values()];

    await capture([cancelled("2026-01-07T09:00:00Z")]);

    expect(held).toMatchObject([
      {
        interest: "meeting_accepted",
        summary: expect.stringMatching(ACCEPTED),
      },
    ]);
    expect(review.size).toBe(0);
    expect(await readDeals()).toEqual([]);
  });

  it("keeps a held acceptance when another account delivers the older invitation", async () => {
    const shared = {
      organizer: TEAMMATE_ALIAS,
      guests: { [FRONT_DESK]: "needsAction" },
    };
    await capture([
      accepted({ ...shared, guests: { [FRONT_DESK]: "accepted" } }),
    ]);
    const held = [...review.values()];

    const report = await capture([meeting(shared)], FOUNDER_EMAIL);

    expect(report).toMatchObject({ unchanged: 1, held: 0 });
    expect(held).toMatchObject([{ interest: "meeting_accepted" }]);
    expect([...review.values()]).toEqual(held);
  });

  it("opens no deal when a teammate's secondary address accepts", async () => {
    const guests = { [JANE]: "needsAction", [TEAMMATE_ALIAS]: "accepted" };

    const report = await capture([meeting({ guests })]);

    expect(report).toMatchObject({ logged: 1, unrelated: 0, interest: 0 });
    expect(await readDeals()).toEqual([]);
  });

  describe("beside a fixture run", () => {
    const FIXTURE_CONTACT_ID = 909;

    const withFixtureContact = async (
      address: string,
      run: () => Promise<void>,
    ) => {
      await database.exec(`begin;
        insert into public.fixture_runs (run_id) values ('other-run');
        insert into public.contacts (id, first_name, last_name, email_jsonb, fixture_run_id) values
          (${FIXTURE_CONTACT_ID}, 'Fixture', 'Synthetic', '[{"email": "${address}", "type": "Work"}]', 'other-run');`);
      try {
        await run();
      } finally {
        await database.exec("rollback");
      }
    };

    it("does not match a fixture contact", () =>
      withFixtureContact(STRANGER, async () => {
        const report = await capture([
          accepted({ guests: { [STRANGER]: "accepted" } }),
        ]);

        expect(report).toMatchObject({ unrelated: 1, logged: 0, interest: 0 });
        expect(await readTimeline()).toEqual([]);
        expect(await readDeals()).toEqual([]);
      }));

    it("still matches a contact whose address a fixture contact shares", () =>
      withFixtureContact(JANE, async () => {
        await capture([accepted()]);

        expect(await readTimeline()).toMatchObject([
          { contact_id: JANE_ID, fixture_run_id: null },
        ]);
      }));

    it("does not treat a fixture run's sales member as a teammate", () =>
      withFixtureContact(STRANGER, async () => {
        await database.exec(
          `update public.sales set fixture_run_id = 'other-run' where email = '${SALES_EMAIL}'`,
        );

        await capture([accepted()]);

        expect(await readSummaries()).toEqual([
          expect.not.stringContaining("team member IDs"),
        ]);
      }));

    it("does not close a fixture run's copy of the meeting", () =>
      withFixtureContact(STRANGER, async () => {
        await capture([accepted()]);
        const [{ source_event_id, summary, occurred_at }] =
          await readTimeline();
        await query("select public.log_crm_activity($1::text::jsonb)", [
          JSON.stringify({
            source: "google_calendar",
            source_event_id,
            channel: "meeting",
            direction: "outbound",
            occurred_at: occurred_at.toISOString(),
            summary,
            contact_id: FIXTURE_CONTACT_ID,
          }),
        ]);

        await capture([cancelled("2026-01-07T09:00:00Z")]);

        const fixtureActivities = (await readTimeline()).filter(
          ({ fixture_run_id }) => fixture_run_id === "other-run",
        );
        expect(fixtureActivities).toMatchObject([{ summary }]);
      }));
  });

  it("takes the capture lock before it reads or writes anything", async () => {
    const statements: string[] = [];
    await capture([meeting()], SALES_EMAIL, (text, params) => {
      statements.push(text);
      return query(text, params);
    });

    expect(statements[0]).toContain("pg_advisory_xact_lock");
  });

  it("records interest once for a series, and not for its invitation", async () => {
    await capture([meeting()]);
    const afterInvitation = await readDeals();

    const report = await capture([
      accepted(),
      accepted({ id: "synthseries_2" }),
    ]);

    expect(afterInvitation).toEqual([]);
    expect(report).toMatchObject({ logged: 2, interest: 1 });
    expect(await readDeals()).toEqual([
      { stage: "initial", contact_ids: [JANE_ID] },
    ]);
  });

  it("stores no event content or address and never uses the network", async () => {
    const network = vi.fn(() => Promise.reject(new Error("no network")));
    vi.stubGlobal("fetch", network);
    try {
      const report = await capture([
        accepted({ guests: { [JANE]: "accepted", [STRANGER]: "accepted" } }),
        meeting({
          id: "front-desk",
          guests: { [FRONT_DESK]: "accepted", [STRANGER]: "declined" },
        }),
        { summary: MARKER },
      ]);

      expect(report).toMatchObject({ logged: 1, held: 1, invalid: 1 });
      expect(
        JSON.stringify([await readTimeline(), [...review.values()], report]),
      ).not.toMatch(/SYNTH-SENSITIVE|claim|example\.test|synthseries|@/i);
      expect(network).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("hides the text of a failure", async () => {
    const error = await capture([meeting()], SALES_EMAIL, () =>
      Promise.reject(new Error(`${MARKER} ${JANE}`)),
    ).catch((thrown: unknown) => thrown);

    expect(error).toEqual(new Error("Calendar capture failed"));
    expect((error as Error).cause).toBeUndefined();
  });

  describe("meeting lifecycle", () => {
    const LIFECYCLE = [
      meeting(),
      accepted(),
      moved(),
      cancelled("2026-01-07T09:00:00Z"),
    ];

    it("follows a recurring instance from invitation to cancellation", async () => {
      for (const version of LIFECYCLE) await capture([version]);

      const common = {
        source: "google_calendar",
        channel: "meeting",
        direction: "outbound",
        contact_id: JANE_ID,
        source_url:
          "https://calendar.google.com/calendar/event?eid=c3ludGhldGlj",
      };
      expect(await readTimeline()).toMatchObject([
        {
          ...common,
          occurred_at: new Date("2026-01-05T10:00:00Z"),
          summary: expect.stringMatching(PENDING),
        },
        {
          ...common,
          occurred_at: new Date("2026-01-05T11:00:00Z"),
          summary: expect.stringMatching(ACCEPTED),
        },
        {
          ...common,
          occurred_at: new Date("2026-01-06T09:00:00Z"),
          summary: expect.stringMatching(PENDING_NEW_TIME),
        },
        {
          ...common,
          occurred_at: new Date("2026-01-07T09:00:00Z"),
          summary: expect.stringMatching(CANCELLED_NEW_TIME),
        },
      ]);
    });

    it("gives the same timeline when one page holds every version and is replayed", async () => {
      const report = await capture(LIFECYCLE);
      const firstPass = await readTimeline();
      const deals = await readDeals();

      const replay = await capture([...LIFECYCLE, ...LIFECYCLE]);

      expect(report).toMatchObject({ logged: 4, interest: 1 });
      expect(replay).toMatchObject({ logged: 0, unchanged: 8, interest: 0 });
      expect(await readTimeline()).toEqual(firstPass);
      expect(await readDeals()).toEqual(deals);
    });

    it("cancels only the cancelled instance of a series", async () => {
      await capture([
        meeting(),
        moved({ id: "synthseries_2" }),
        cancelled("2026-01-07T09:00:00Z"),
      ]);

      expect(await readSummaries()).toEqual(
        matching(PENDING, PENDING_NEW_TIME, CANCELLED),
      );
    });

    it.each([undefined, "0000-12-29T00:00:00.000Z"])(
      "records a cancellation once when it is dated %s",
      async (cancelledAt) => {
        await capture([meeting()]);

        await capture([cancelled(cancelledAt), cancelled(cancelledAt)]);
        await capture([meeting()]);

        expect(await readSummaries()).toEqual(matching(PENDING, CANCELLED));
      },
    );

    it("cancels a restored meeting again on a newer cancellation", async () => {
      await capture([
        meeting(),
        cancelled("2026-01-07T09:00:00Z"),
        accepted({ updated: "2026-01-08T09:00:00Z" }),
        cancelled("2026-01-09T09:00:00Z"),
      ]);

      expect(await readSummaries()).toEqual(
        matching(PENDING, CANCELLED, ACCEPTED, CANCELLED),
      );
    });

    it("records an all-day meeting by date", async () => {
      await capture([
        meeting({ start: { date: "2026-03-05" }, end: { date: "2026-03-06" } }),
      ]);

      expect(await readSummaries()).toEqual([
        expect.stringContaining(
          "2026-03-05 to 2026-03-06 (all day, last date excluded)",
        ),
      ]);
    });

    it("keeps each contact's own response and withdraws only the one who leaves", async () => {
      const withoutNina = (fields: Fields) =>
        meeting({ guests: { [JANE]: "tentative" }, ...fields });
      await capture([
        meeting({ guests: { [JANE]: "tentative", [NINA]: "declined" } }),
        withoutNina({
          attendeesOmitted: true,
          updated: "2026-01-05T11:00:00Z",
        }),
      ]);
      const afterIncompleteList = await readSummariesOf(NINA_ID);

      await capture([withoutNina({ updated: "2026-01-05T12:00:00Z" })]);

      expect(afterIncompleteList).toEqual(matching(/^Meeting declined/));
      expect(await readSummariesOf(NINA_ID)).toEqual(
        matching(/^Meeting declined/, WITHDRAWN),
      );
      expect(await readSummariesOf(JANE_ID)).toEqual(
        matching(/^Meeting tentatively accepted/),
      );
    });

    it.each<[string, unknown]>([
      ["cancelled", cancelled("2026-01-07T09:00:00Z")],
      ["unrelated", moved({ guests: { [STRANGER]: "accepted" } })],
    ])(
      "ignores an older acceptance when the newer version is %s and stored no activity",
      async (_label, newer) => {
        await capture([newer]);

        const report = await capture([accepted()]);

        expect(report).toMatchObject({ unchanged: 1, interest: 0 });
        expect(await readTimeline()).toEqual([]);
        expect(await readDeals()).toEqual([]);
      },
    );

    it("captures a readable version after an unreadable one, which stores nothing (#408 f-1)", async () => {
      await capture([moved({ end: null })]);
      const copies = await query(
        "select 1 from public.crm_calendar_copies",
        [],
      );

      await capture([accepted()]);

      expect(copies.rows).toEqual([]);
      expect(await readSummaries()).toEqual(matching(ACCEPTED));
    });
  });

  describe("organizer and guest copies", () => {
    const guests = { [JANE]: "accepted", [FOUNDER_EMAIL]: "accepted" };
    const cancellation = cancelled("2026-01-07T09:00:00Z");

    it.each([
      ["before", [FOUNDER_EMAIL, SALES_EMAIL]],
      ["after", [SALES_EMAIL, FOUNDER_EMAIL]],
    ])(
      "logs only the organizer's copy when the guest's is read %s it",
      async (_order, accounts) => {
        const reports = new Map<string, unknown>();
        for (const account of accounts) {
          reports.set(account, await capture([accepted({ guests })], account));
        }

        expect(reports.get(FOUNDER_EMAIL)).toMatchObject({
          other_copy: 1,
          logged: 0,
          interest: 0,
        });
        expect(reports.get(SALES_EMAIL)).toMatchObject({
          other_copy: 0,
          logged: 1,
          interest: 1,
        });
        expect(await readSummaries()).toEqual(matching(ACCEPTED));
        expect(await readDeals()).toHaveLength(1);
      },
    );

    it("follows the organizer's cancellation and not the guest's", async () => {
      await capture([accepted({ guests })]);
      await capture([accepted({ guests })], FOUNDER_EMAIL);

      await capture([cancellation], FOUNDER_EMAIL);
      const afterGuest = await readSummaries();
      await capture([cancellation]);

      expect(afterGuest).toEqual(matching(ACCEPTED));
      expect(await readSummaries()).toEqual(matching(ACCEPTED, CANCELLED));
    });

    it("opens a cancelled meeting again when another account's active copy is first read", async () => {
      await capture([contactOrganizedCopy(), cancellation]);

      await capture([contactOrganizedCopy()], FOUNDER_EMAIL);
      await capture([contactOrganizedCopy(), cancellation]);

      expect(await readSummaries()).toEqual(
        matching(ACCEPTED, CANCELLED, ACCEPTED),
      );
    });
  });

  describe("interest", () => {
    it.each<[string, Fields]>([
      [
        "a designated teammate accepts and the contact does not",
        { guests: { [FOUNDER_EMAIL]: "accepted", [JANE]: "needsAction" } },
      ],
      [
        "an unrelated guest accepts and the contact does not",
        { guests: { [STRANGER]: "accepted", [JANE]: "needsAction" } },
      ],
      ["the contact answers maybe", { guests: { [JANE]: "tentative" } }],
      ["the contact declines", { guests: { [JANE]: "declined" } }],
      [
        "the contact invites us",
        { organizer: JANE, guests: { [SALES_EMAIL]: "accepted" } },
      ],
      [
        "the contact accepts someone else's invitation",
        {
          organizer: STRANGER,
          guests: { [SALES_EMAIL]: "accepted", [JANE]: "accepted" },
        },
      ],
    ])("logs the meeting without interest when %s", async (_label, fields) => {
      const report = await capture([meeting(fields)]);

      expect(report).toMatchObject({ logged: 1, interest: 0 });
      expect(await readTimeline()).toMatchObject([
        { contact_id: JANE_ID, interest: null },
      ]);
      expect(await readDeals()).toEqual([]);
    });

    it("records a series' acceptance once, also after its deal is lost", async () => {
      await capture([accepted()]);
      await database.exec(
        "update public.deals set stage = 'lost', lost_reason = 'No budget'",
      );

      const report = await capture([
        moved(),
        moved({
          guests: { [JANE]: "accepted" },
          updated: "2026-01-06T10:00:00Z",
        }),
        accepted({ id: "synthseries_2" }),
      ]);

      expect(report).toMatchObject({ logged: 3, interest: 0 });
      expect(await readDeals()).toMatchObject([{ stage: "lost" }]);
    });

    it("opens a deal for the contact only, when another teammate's secondary address also accepts", async () => {
      await database.exec(`begin;
        insert into public.user_invitations (user_id) values ('00000000-0000-4000-8000-000000000202');
        insert into auth.users (id, email) values ('00000000-0000-4000-8000-000000000202', 'teammate@example.test');
        update public.sales set secondary_emails = '[]' where email = '${SALES_EMAIL}';
        update public.sales set secondary_emails = '["${TEAMMATE_ALIAS}"]' where email = 'teammate@example.test';`);
      try {
        const invitation = await capture([
          meeting({
            guests: { [JANE]: "needsAction", [TEAMMATE_ALIAS]: "accepted" },
          }),
        ]);
        const afterTeammate = await readDeals();
        await capture([
          accepted({
            guests: { [JANE]: "accepted", [TEAMMATE_ALIAS]: "accepted" },
          }),
        ]);

        expect(invitation).toMatchObject({ logged: 1, interest: 0 });
        expect(afterTeammate).toEqual([]);
        expect(await readDeals()).toEqual([
          { stage: "initial", contact_ids: [JANE_ID] },
        ]);
        expect(await readTimeline()).toMatchObject([
          { contact_id: JANE_ID, interest: null },
          { contact_id: JANE_ID, interest: "meeting_accepted" },
        ]);
      } finally {
        await database.exec("rollback");
      }
    });
  });

  describe("privacy", () => {
    const sharedGuests = { [JANE]: "accepted", [FRONT_DESK]: "accepted" };

    it.each(["private", "confidential"])(
      "stores nothing from a %s event",
      async (visibility) => {
        const report = await capture([
          accepted({ visibility, guests: sharedGuests }),
        ]);

        expect(report).toMatchObject({ private: 1, logged: 0, held: 0 });
        expect(await readTimeline()).toEqual([]);
        expect(await readDeals()).toEqual([]);
        expect(review.size).toBe(0);
      },
    );

    it("withdraws a meeting that becomes private and names no time", async () => {
      await capture([meeting({ guests: sharedGuests })]);
      const heldBefore = review.size;

      await capture([moved({ visibility: "private", guests: sharedGuests })]);

      expect(heldBefore).toBe(1);
      expect(review.size).toBe(0);
      expect(await readSummaries()).toEqual(matching(ACCEPTED, WITHDRAWN));
    });

    it("tracks a private meeting again once a newer version is public", async () => {
      await capture([
        moved({ visibility: "private" }),
        moved({
          guests: { [JANE]: "accepted" },
          updated: "2026-01-06T10:00:00Z",
        }),
      ]);

      expect(await readSummaries()).toEqual(matching(ACCEPTED_NEW_TIME));
      expect(await readDeals()).toHaveLength(1);
    });

    it("stores nothing about a meeting with only unrelated guests", async () => {
      const report = await capture([
        accepted({ guests: { [STRANGER]: "accepted" } }),
      ]);

      expect(report).toMatchObject({ unrelated: 1, logged: 0, held: 0 });
      expect(await readTimeline()).toEqual([]);
      expect(await readDeals()).toEqual([]);
      expect(review.size).toBe(0);
    });

    it("skips malformed events and still captures the rest of the page", async () => {
      const report = await capture([
        null,
        meeting({
          id: "no-offset",
          start: { dateTime: "2026-03-05T09:00:00" },
        }),
        meeting({ id: "foreign-link", htmlLink: `https://x.test/${MARKER}` }),
        meeting({ id: "far-future", updated: "2999-01-01T00:00:00Z" }),
        meeting({ id: "synthseries", recurrence: ["RRULE:FREQ=WEEKLY"] }),
        accepted(),
      ]);

      expect(report).toMatchObject({ invalid: 5, logged: 1 });
      expect(await readSummaries()).toEqual(matching(ACCEPTED));
    });
  });

  describe("in the sync loop", () => {
    const network = vi.fn(() => Promise.reject(new Error("no network")));

    beforeEach(async () => {
      network.mockClear();
      vi.stubGlobal("fetch", network);
      await database.exec("delete from public.crm_google_sync_cursors");
    });

    afterEach(() => vi.unstubAllGlobals());

    const sync = async (
      calendars: Record<string, unknown[]>,
      storeReview: UpdateReview = updateReview,
    ) => {
      const reports = await runGoogleSync(
        {
          accounts: Object.keys(calendars),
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
              items: (stream.source === "calendar"
                ? calendars[stream.accountEmail]
                : []
              ).map((payload, index) => ({
                providerItemId: `item-${index}`,
                payload,
              })),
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
                storeReview,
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
      return reports
        .filter(({ source }) => source === "calendar")
        .map(({ outcome }) => outcome);
    };

    it("captures each change of two accounts once and sends nothing", async () => {
      const guests = { [JANE]: "needsAction", [FOUNDER_EMAIL]: "accepted" };
      const versions = [
        meeting({ guests }),
        accepted({ guests: { ...guests, [JANE]: "accepted" } }),
        moved({ guests }),
        cancelled("2026-01-07T09:00:00Z"),
      ];

      const outcomes: string[] = [];
      for (const version of [...versions, ...versions]) {
        outcomes.push(
          ...(await sync({
            [FOUNDER_EMAIL]: [version],
            [SALES_EMAIL]: [version],
          })),
        );
      }

      expect(new Set(outcomes)).toEqual(new Set(["completed"]));
      expect(await readSummaries()).toEqual(
        matching(PENDING, ACCEPTED, PENDING_NEW_TIME, CANCELLED_NEW_TIME),
      );
      expect(await readDeals()).toEqual([
        { stage: "initial", contact_ids: [JANE_ID] },
      ]);
      const { rows } = await database.query(
        `select (select count(*)::int from public.crm_outreach_drafts) as drafts,
           (select count(*)::int from public.crm_delivery_attempts) as deliveries`,
      );
      expect(rows).toEqual([{ drafts: 0, deliveries: 0 }]);
      expect(network).not.toHaveBeenCalled();
    });

    it("keeps no part of a failed page and captures it on the next run", async () => {
      const page = [
        accepted(),
        meeting({ id: "front-desk", guests: { [FRONT_DESK]: "accepted" } }),
      ];
      const failingReview: UpdateReview = async (meetingKey, update) => {
        if (await update(null)) throw new Error(`${MARKER} ${meetingKey}`);
      };

      const failed = await sync({ [SALES_EMAIL]: page }, failingReview);
      const afterFailure = {
        timeline: await readTimeline(),
        deals: await readDeals(),
        copies: (await query("select 1 from public.crm_calendar_copies", []))
          .rows,
      };
      await database.exec("delete from public.crm_google_sync_cursors");
      const retried = await sync({ [SALES_EMAIL]: page });

      expect(failed).toEqual(["failed"]);
      expect(afterFailure).toEqual({ timeline: [], deals: [], copies: [] });
      expect(retried).toEqual(["completed"]);
      expect(await readSummaries()).toEqual(matching(ACCEPTED));
      expect(await readDeals()).toHaveLength(1);
      expect(review.size).toBe(1);
    });
  });
});

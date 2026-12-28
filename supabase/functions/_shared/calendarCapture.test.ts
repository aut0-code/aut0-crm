import type { PGlite } from "@electric-sql/pglite";
import { createTestDatabase } from "../mcp/testDatabase.ts";
import {
  captureCalendarPage,
  type HeldMeeting,
  type UpdateReview,
} from "./calendarCapture.ts";
import { recordCopy, type CopyStatus } from "./calendarCopies.ts";
import { toAccountId } from "./googleConsent.ts";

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
) => recordCopy({ meeting, account }, { status, version }, query);

const storedCopies = async () => {
  const { rows } = await database.query(
    `select account_key as account, status, version::int as version,
       private_version::int as "privateVersion",
       undated_closures as "undatedClosures"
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
) => ({ account, status, version, privateVersion, undatedClosures });

beforeAll(async () => {
  database = await createTestDatabase();
}, 120_000);

afterAll(() => database?.close());

beforeEach(() =>
  database.exec(
    `delete from public.crm_activity_events; delete from public.deals;
     delete from public.crm_calendar_copies;`,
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
    ["a dated", 2000, copy(SALES, "private", 2000, [], 1000)],
    ["an undated", null, copy(SALES, "private", 1000, ["cancelled"])],
  ])(
    "keeps a private copy private after %s cancellation",
    async (_label, version, expected) => {
      await record(SALES, "private", 1000);

      const recorded = await record(SALES, "cancelled", version);

      expect(recorded?.copies).toEqual([expected]);
      expect(await storedCopies()).toEqual([expected]);
    },
  );

  it("dates an undated private copy no later than its cancellation", async () => {
    await record(SALES, "private", null);

    await record(SALES, "cancelled", 2000);
    await record(SALES, "cancelled", 3000);

    expect(await storedCopies()).toEqual([
      copy(SALES, "private", 3000, ["private"], 2000),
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
  const FRONT_DESK = "frontdesk@clinic.example.test";
  const SECOND_DESK = "second@clinic.example.test";
  const STRANGER = "stranger@elsewhere.example.test";
  const MARKER = "SYNTH-SENSITIVE";
  const JANE_ID = 101;
  const DESIGNATED = [SALES_EMAIL, FOUNDER_EMAIL];
  const PENDING = /^Meeting invitation pending: 2026-03-05/;
  const ACCEPTED = /^Meeting accepted: 2026-03-05/;
  const ACCEPTED_NEW_TIME = /^Meeting accepted: 2026-03-10/;
  const CANCELLED = /^Meeting cancelled: 2026-03-05/;
  const WITHDRAWN = /^Meeting no longer tracked/;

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

  const readDeals = async () =>
    (await database.query("select stage, contact_ids from public.deals")).rows;

  const matching = (...patterns: RegExp[]) =>
    patterns.map((pattern) => expect.stringMatching(pattern));

  beforeAll(() =>
    database.exec(`
      insert into public.companies (id, name, logo) values (301, 'Synthetic Clinic', '{}');
      insert into public.contacts (id, first_name, last_name, company_id, email_jsonb) values
        (${JANE_ID}, 'Jane', 'Synthetic', 301, '[{"email": "${JANE}", "type": "Work"}]'),
        (102, 'Omar', 'Synthetic', 301, '[{"email": "${TEAMMATE_ALIAS}", "type": "Work"}]');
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
    ["newer", "2026-01-06T09:00:00Z"],
    ["equally old", "2026-01-05T11:00:00Z"],
  ])(
    "ignores the organizer's acceptance when a guest account's private copy is %s",
    async (_label, updated) => {
      const guests = { [JANE]: "accepted", [FOUNDER_EMAIL]: "accepted" };
      const report = await capture(
        [accepted({ guests, updated, visibility: "private" })],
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
    await capture([
      meeting({ visibility: "private", updated: "2026-01-06T09:00:00Z" }),
      accepted(),
    ]);

    expect(await readTimeline()).toEqual([]);
    expect(await readDeals()).toEqual([]);
  });

  it("skips an acceptance older than a version that changed nothing", async () => {
    await capture([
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

  it("cancels a meeting only when every account's copy is cancelled", async () => {
    await capture([contactOrganizedCopy()]);
    await capture([contactOrganizedCopy()], FOUNDER_EMAIL);

    await capture([cancelled("2026-01-07T09:00:00Z")]);
    const afterOne = await readSummaries();
    await capture([cancelled("2026-01-07T09:00:00Z")], FOUNDER_EMAIL);

    expect(afterOne).toEqual(matching(ACCEPTED));
    expect(await readSummaries()).toEqual(matching(ACCEPTED, CANCELLED));
  });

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
});

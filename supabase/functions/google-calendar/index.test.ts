// @vitest-environment node
import type { PGlite } from "@electric-sql/pglite";
import { captureCalendarPage } from "../_shared/calendarCapture.ts";
import { toKey } from "../_shared/calendarGuestList.ts";
import { createCalendarReader } from "../_shared/calendarReader.ts";
import {
  cancelMeeting,
  checkAvailability,
  createGoogleCalendarClient,
  deriveGoogleEventId,
  moveMeeting,
  type CalendarWriterDeps,
  type ChangeMeetingResult,
  type MoveMeetingInput,
} from "../_shared/calendarWriter.ts";
import {
  createMeeting,
  type CreateMeetingInput,
} from "../_shared/createMeeting.ts";
import {
  GOOGLE_CAPABILITIES,
  type GoogleCapability,
} from "../_shared/googleCapabilities.ts";
import { toAccountId } from "../_shared/googleConsent.ts";
import { holdMeetingForReview } from "../_shared/matchActivity.ts";
import type { AgentPrincipal } from "../_shared/principal.ts";
import { createTestDatabase } from "../mcp/testDatabase.ts";
import {
  CALLER_BUSY,
  createFakeGoogle,
  DELETE_EVENT,
  FREE_BUSY,
  GET_EVENT,
  INSERT_EVENT,
  interceptFirst,
  interceptFirstInsert,
  LIST_EVENTS,
  loseAnswer,
  loseRequest,
  MARKER,
  PATCH_EVENT,
  RANGE,
  refuse,
  TEAMMATE_BUSY,
  type Intercept,
  type NewEvent,
  type RecordedRequest,
} from "./fakeGoogle.ts";

const RUN = "synthetic-run";
const CALLER = "caller@example.invalid";
const TEAMMATE = "teammate@example.invalid";
const OUTSIDER = "outsider@example.invalid";
const DISABLED = "disabled@example.invalid";
const MAIL_ONLY = "mail-only@example.invalid";
const TEAMMATE_SECOND = "teammate-second@example.invalid";

const PEOPLE: { email: string; run: string | null; can: GoogleCapability }[] = [
  { email: CALLER, run: RUN, can: "read_calendar" },
  { email: TEAMMATE, run: RUN, can: "write_calendar" },
  { email: OUTSIDER, run: null, can: "read_calendar" },
  { email: DISABLED, run: RUN, can: "read_calendar" },
  { email: MAIL_ONLY, run: RUN, can: "send_mail" },
];

let database: PGlite;
let saleIds: Map<string, number>;
let userIds: Map<string, string>;
let emailsByAccount: Map<string, string>;

const addAccount = async (
  email: string,
  ownerEmail: string,
  capability: GoogleCapability,
) => {
  const accountId = await toAccountId(email);
  await database.query(
    `insert into public.crm_google_accounts
       (account_id, account_email, owner_sales_id, capabilities, status, connected_at, fixture_run_id)
     select $1, $2, id, $3, 'connected', now(), fixture_run_id
     from public.sales where id = $4`,
    [
      accountId,
      email,
      [GOOGLE_CAPABILITIES[capability]],
      saleIds.get(ownerEmail),
    ],
  );
  emailsByAccount = new Map([...emailsByAccount, [accountId, email]]);
};

const open = ({
  failing = [],
  intercept,
  env = {},
}: {
  failing?: readonly string[];
  intercept?: Intercept;
  env?: Record<string, string>;
} = {}) => {
  const { requests, events, changeEvent, fakeFetch } = createFakeGoogle(
    failing,
    intercept,
  );
  const queries: string[] = [];
  const query: CalendarWriterDeps["query"] = (text, params) => {
    queries.push(text);
    return database.query(text, params);
  };
  const deps: CalendarWriterDeps = {
    query,
    transaction: async (run) => {
      await database.exec("savepoint calendar_writer");
      try {
        const result = await run(query);
        await database.exec("release savepoint calendar_writer");
        return result;
      } catch (error) {
        await database.exec("rollback to savepoint calendar_writer");
        throw error;
      }
    },
    calendarFor: (capability) =>
      createGoogleCalendarClient({
        getAccess: async (accountId) =>
          `${capability} ${emailsByAccount.get(accountId)}`,
        fetch: fakeFetch,
      }),
    getEnv: (name) => env[name],
    designatedAccounts: [],
    now: () => new Date(RANGE.timeMin),
  };
  return { deps, requests, events, changeEvent, queries };
};

const agent: AgentPrincipal = {
  kind: "agent",
  userId: "00000000-0000-4000-8000-000000000001",
  client: "mcp",
  agentId: "synthetic-agent",
  role: "agent",
  scopes: [],
  permissions: { read: true, edit: true, approve: false },
};

const person = (email: string) => ({
  kind: "human",
  userId: userIds.get(email),
  saleId: saleIds.get(email),
});

beforeAll(async () => {
  database = await createTestDatabase();
  emailsByAccount = new Map();
  await database.query("insert into public.fixture_runs (run_id) values ($1)", [
    RUN,
  ]);
  userIds = new Map(PEOPLE.map(({ email }) => [email, crypto.randomUUID()]));
  saleIds = new Map();
  for (const { email, run, can } of PEOPLE) {
    await database.query(
      "insert into auth.users (id, email, is_sso_user) values ($1, $2, true)",
      [userIds.get(email), email],
    );
    const { rows } = await database.query<{ id: number }>(
      `update public.sales set fixture_run_id = $2, disabled = $3
       where user_id = $1 returning id::float8 as id`,
      [userIds.get(email), run, email === DISABLED],
    );
    saleIds = new Map([...saleIds, [email, rows[0].id]]);
    await addAccount(email, email, can);
  }
}, 120_000);

afterAll(() => database?.close());

beforeEach(async () => {
  await database.exec("begin");
});
afterEach(async () => {
  await database.exec("rollback");
});

describe("checkAvailability", () => {
  it("returns caller and teammate busy times without any title or guest", async () => {
    const { deps, requests } = open();

    const result = await checkAvailability(person(CALLER), RANGE, deps);

    expect(result).toEqual({
      caller: CALLER_BUSY,
      teammates: [{ salesId: saleIds.get(TEAMMATE), busy: TEAMMATE_BUSY }],
    });
    expect(JSON.stringify(result)).not.toContain(MARKER);
    expect(
      requests
        .map(({ owner, capability, call }) => [owner, capability, call])
        .sort(),
    ).toEqual([
      [CALLER, "read_calendar", FREE_BUSY],
      [TEAMMATE, "write_calendar", LIST_EVENTS],
    ]);
  });

  it("keeps people of a fixture run out of everyone else's answer", async () => {
    const { deps } = open();

    expect(await checkAvailability(person(OUTSIDER), RANGE, deps)).toEqual({
      caller: CALLER_BUSY,
      teammates: [],
    });
  });

  it("gives a teammate whose read fails busy null and still returns the caller", async () => {
    const { deps } = open({ failing: [TEAMMATE] });

    expect(await checkAvailability(person(CALLER), RANGE, deps)).toEqual({
      caller: CALLER_BUSY,
      teammates: [{ salesId: saleIds.get(TEAMMATE), busy: null }],
    });
  });

  it("fails when the caller's own calendar cannot be read", async () => {
    const { deps } = open({ failing: [CALLER] });

    await expect(
      checkAvailability(person(CALLER), RANGE, deps),
    ).rejects.toMatchObject({ code: "calendar_unavailable" });
  });

  it("counts every connected calendar of a person, and none when one cannot be read", async () => {
    await addAccount(TEAMMATE_SECOND, TEAMMATE, "read_calendar");
    const salesId = saleIds.get(TEAMMATE);

    const all = await checkAvailability(person(CALLER), RANGE, open().deps);
    const partial = await checkAvailability(
      person(CALLER),
      RANGE,
      open({ failing: [TEAMMATE_SECOND] }).deps,
    );

    expect(all.teammates).toEqual([
      { salesId, busy: [CALLER_BUSY[0], ...TEAMMATE_BUSY, CALLER_BUSY[1]] },
    ]);
    expect(partial.teammates).toEqual([{ salesId, busy: null }]);
  });

  it("asks Google for exactly the window of up to 14 days", async () => {
    const { deps, requests } = open();

    await checkAvailability(
      person(CALLER),
      {
        timeMin: "2027-03-01T00:00:00-05:00",
        timeMax: "2027-03-15T00:00:00-05:00",
      },
      deps,
    );

    const window = {
      timeMin: "2027-03-01T05:00:00.000Z",
      timeMax: "2027-03-15T05:00:00.000Z",
    };
    const freeBusy = requests.find(({ call }) => call === FREE_BUSY);
    const listEvents = requests.find(({ call }) => call === LIST_EVENTS);
    expect(freeBusy?.body).toMatchObject(window);
    expect(listEvents?.query).toMatchObject(window);
  });

  it.each([
    [
      "longer than 14 days",
      { ...RANGE, timeMax: "2027-03-15T00:00:00.001Z" },
      "availability_window_too_long",
    ],
    [
      "that ends before it starts",
      { timeMin: RANGE.timeMax, timeMax: RANGE.timeMin },
      "invalid_request",
    ],
    [
      "that is empty",
      { timeMin: RANGE.timeMin, timeMax: RANGE.timeMin },
      "invalid_request",
    ],
    [
      "without an offset",
      { ...RANGE, timeMin: "2027-03-01T00:00:00" },
      "invalid_request",
    ],
  ])("refuses a window %s before any read", async (_case, range, code) => {
    const { deps, requests, queries } = open();

    await expect(
      checkAvailability(person(CALLER), range, deps),
    ).rejects.toMatchObject({ code, status: 400 });

    expect(requests).toEqual([]);
    expect(queries).toEqual([]);
  });

  it.each([
    ["an agent", () => agent],
    ["an agent that names a salesperson", () => ({ ...agent, saleId: 1 })],
    ["the scheduled caller", () => ({ kind: "scheduled" })],
    ["nobody", () => null],
    [
      "a person without a sale",
      () => ({ ...person(CALLER), saleId: undefined }),
    ],
  ])("refuses %s before any read", async (_case, actor) => {
    const { deps, requests, queries } = open();

    await expect(checkAvailability(actor(), RANGE, deps)).rejects.toMatchObject(
      { code: "human_required", status: 403 },
    );

    expect(requests).toEqual([]);
    expect(queries).toEqual([]);
  });

  it.each([
    ["whose account was removed", CALLER, CALLER],
    ["who is disabled", DISABLED, null],
    ["who did not connect a calendar", MAIL_ONLY, null],
  ])("refuses a caller %s", async (_case, email, removed) => {
    await database.query(
      "delete from public.crm_google_accounts where account_email = $1",
      [removed],
    );
    const { deps, requests } = open();

    await expect(
      checkAvailability(person(email), RANGE, deps),
    ).rejects.toMatchObject({ code: "calendar_account_missing", status: 403 });

    expect(requests).toEqual([]);
  });

  it("refuses a sale that belongs to another user", async () => {
    const { deps, requests } = open();

    await expect(
      checkAvailability(
        { ...person(CALLER), saleId: saleIds.get(TEAMMATE) },
        RANGE,
        deps,
      ),
    ).rejects.toMatchObject({ code: "calendar_account_missing" });

    expect(requests).toEqual([]);
  });
});

describe("createMeeting", () => {
  const LIVE = { GOOGLE_CALENDAR_WRITE_MODE: "live" };
  const TEST = {
    GOOGLE_CALENDAR_WRITE_MODE: "test",
    GOOGLE_CALENDAR_TEST_ALLOWLIST: "ann@example.invalid,bob@example.invalid",
  };
  const ANN = 1;
  const BOB = 2;
  const DO_NOT_CONTACT = 3;
  const OFFICE_ONLY = 4;
  const INPUT: CreateMeetingInput = {
    requestId: "request-1",
    title: "Synthetic intro call",
    start: "2027-03-02T15:00",
    end: "2027-03-02T15:30",
    timeZone: "America/New_York",
    guestContactIds: [ANN, BOB],
    addMeet: true,
  };

  const INVITED = [
    { email: "ann@example.invalid" },
    { email: "bob@example.invalid" },
  ];

  let accountId: string;
  let eventId: string;

  beforeEach(async () => {
    accountId = await toAccountId(CALLER);
    eventId = await deriveGoogleEventId(accountId, INPUT.requestId);
    await database.query(
      "update public.crm_google_accounts set capabilities = $2 where account_id = $1",
      [accountId, [GOOGLE_CAPABILITIES.write_calendar]],
    );
    await database.exec(`
      insert into public.companies (id, name, fixture_run_id) overriding system value
      values (1, 'Synthetic Practice', '${RUN}');
      insert into public.contact_channels (company_id, kind, value)
      values (1, 'email', 'office@example.invalid');
      insert into public.contacts (id, last_name, company_id, email_jsonb, fixture_run_id) overriding system value
      values
        (${ANN}, 'Ann', null, '[{"email": "ann@example.invalid"}]', '${RUN}'),
        (${BOB}, 'Bob', null, '[{"email": "bob@example.invalid"}]', '${RUN}'),
        (${DO_NOT_CONTACT}, 'Refused', null, '[{"email": "refused@example.invalid"}]', '${RUN}'),
        (${OFFICE_ONLY}, 'Office', 1, '[]', '${RUN}');
      insert into public.contact_restrictions (contact_id, source, reason_code)
      values (${DO_NOT_CONTACT}, 'manual', 'requested');
    `);
  });

  const create = (deps: CalendarWriterDeps, changes: object = {}) =>
    createMeeting(person(CALLER), { ...INPUT, ...changes }, deps);

  const callsOf = (requests: readonly RecordedRequest[]) =>
    requests.map(({ call }) => call);

  const loadRows = async (sql: string) =>
    (await database.query<Record<string, unknown>>(sql, [RUN])).rows;

  const loadMeetings = () =>
    loadRows(
      `select meeting_key, title, meet_url, time_zone, starts_at, source_version::float8 as version,
         (select array_agg(contact_id::int order by contact_id) from public.crm_meeting_guests
          where meeting_id = meeting.id and contact_id is not null) as guests
       from public.crm_meetings as meeting where fixture_run_id = $1`,
    );

  /** Google's list endpoint sends only the event fields that the reader asks for. */
  const syncCalendar = async (
    { query, now }: CalendarWriterDeps,
    events: readonly Record<string, unknown>[],
  ) => {
    const stream = {
      accountEmail: CALLER,
      accountId,
      source: "calendar",
    } as const;
    const page = await createCalendarReader({
      getAccess: async () => "synthetic-access",
      fetch: async (input) => {
        const { searchParams } = new URL(String(input));
        const requested = /items\((.*)\)$/.exec(
          searchParams.get("fields") ?? "",
        )?.[1];
        const names = requested?.replace(/\(.*?\)+/g, "").split(",") ?? [];
        return Response.json({
          items: events.map((event) =>
            Object.fromEntries(
              Object.entries(event).filter(([name]) => names.includes(name)),
            ),
          ),
          nextSyncToken: "sync-1",
        });
      },
      now,
    }).readPage({
      stream,
      selection: {
        gmail: { labelIds: [] },
        calendar: { calendarId: "primary" },
      },
      checkpoint: null,
      pageToken: null,
    });
    if (!page.ok) throw new Error(page.reason);
    return captureCalendarPage(
      {
        stream,
        events: page.items.map((item) => ({
          ...item,
          eventKey: item.providerItemId,
        })),
        designatedAccounts: [CALLER],
      },
      query,
      holdMeetingForReview,
    );
  };

  const loadRequests = () =>
    loadRows(
      `select state, failure_code, google_event_id, meeting_key, meeting_id::float8 as meeting_id
       from crm_private.calendar_write_requests where fixture_run_id = $1`,
    );

  it("creates one Google event and one meeting for a request ID sent twice", async () => {
    const { deps, requests } = open({ env: LIVE });

    const first = await create(deps);
    const second = await create(deps, { guestContactIds: [BOB, ANN] });

    const meetingKey = await toKey(eventId);
    expect(first).toEqual({
      outcome: "succeeded",
      meeting: {
        meetingId: expect.any(Number),
        version: Date.parse("2026-12-01T10:00:00.000Z"),
        startsAt: "2027-03-02T20:00:00.000Z",
        endsAt: "2027-03-02T20:30:00.000Z",
        timeZone: "America/New_York",
        status: "confirmed",
        title: INPUT.title,
        meetUrl: "https://meet.google.com/abc-defg-hij",
        calendarUrl:
          "https://calendar.google.com/calendar/event?eid=c3ludGhldGlj",
      },
    });
    expect(second).toEqual(first);
    expect(callsOf(requests)).toEqual([INSERT_EVENT]);
    expect(requests[0].body).toMatchObject({ id: eventId });
    expect(await loadMeetings()).toMatchObject([
      { meeting_key: meetingKey, title: INPUT.title, guests: [ANN, BOB] },
    ]);
    expect(await loadRequests()).toEqual([
      {
        state: "succeeded",
        failure_code: null,
        google_event_id: eventId,
        meeting_key: meetingKey,
        meeting_id: first.outcome === "succeeded" && first.meeting?.meetingId,
      },
    ]);
    expect(
      await loadRows(
        `select meeting_key, account_id, google_event_id, google_etag
         from crm_private.calendar_meeting_links where fixture_run_id = $1`,
      ),
    ).toEqual([
      {
        meeting_key: meetingKey,
        account_id: accountId,
        google_event_id: eventId,
        google_etag: '"1"',
      },
    ]);
  });

  it("reconciles a lost create answer by reading the event before any retry", async () => {
    const { deps, requests } = open({
      env: LIVE,
      intercept: interceptFirstInsert(loseAnswer),
    });

    const lost = await create(deps);
    const stateAfterLoss = await loadRequests();
    const meetingsAfterLoss = await loadMeetings();
    const retried = await create(deps);

    expect(lost).toEqual({ outcome: "unknown" });
    expect(stateAfterLoss).toMatchObject([
      { state: "unknown", failure_code: "google_unknown", meeting_id: null },
    ]);
    expect(meetingsAfterLoss).toEqual([]);
    expect(retried).toMatchObject({
      outcome: "succeeded",
      meeting: { title: INPUT.title },
    });
    expect(callsOf(requests)).toEqual([INSERT_EVENT, GET_EVENT + eventId]);
    expect(await loadMeetings()).toHaveLength(1);
  });

  it.each([
    ["Google refuses it", refuse],
    ["its answer is lost too", loseRequest],
  ])(
    "sends no second create while the reconciling read fails because %s",
    async (_case, failRead) => {
      let isReadable = false;
      const { deps, requests } = open({
        env: LIVE,
        intercept: (call, answer) => {
          if (call === INSERT_EVENT) return loseAnswer(call, answer);
          return isReadable ? answer() : failRead();
        },
      });
      await create(deps);

      await create(deps).catch(() => undefined);
      const [afterRead] = await loadRequests();
      isReadable = true;
      const reconciled = await create(deps);

      expect(afterRead).toMatchObject({ state: "unknown" });
      expect(reconciled).toMatchObject({ outcome: "succeeded" });
      expect(callsOf(requests)).toEqual([
        INSERT_EVENT,
        GET_EVENT + eventId,
        GET_EVENT + eventId,
      ]);
    },
  );

  it("inserts once when the reconciling read finds no event", async () => {
    const { deps, requests } = open({
      env: LIVE,
      intercept: interceptFirstInsert(loseRequest),
    });
    await create(deps);

    const result = await create(deps);

    expect(result).toMatchObject({ outcome: "succeeded" });
    expect(callsOf(requests)).toEqual([
      INSERT_EVENT,
      GET_EVENT + eventId,
      INSERT_EVENT,
    ]);
    expect(await loadMeetings()).toHaveLength(1);
  });

  it("reads the event back when Google answers 409", async () => {
    const { deps, requests } = open({
      env: LIVE,
      intercept: interceptFirstInsert((_call, answer) => {
        answer();
        return answer();
      }),
    });

    const result = await create(deps);

    expect(result).toMatchObject({ outcome: "succeeded" });
    expect(callsOf(requests)).toEqual([INSERT_EVENT, GET_EVENT + eventId]);
    expect(await loadMeetings()).toHaveLength(1);
  });

  it("stores no meeting when the event was cancelled in Google after a lost answer", async () => {
    const { deps, events } = open({
      env: LIVE,
      intercept: interceptFirstInsert(loseAnswer),
    });
    await create(deps);
    events.set(eventId, {
      ...events.get(eventId),
      id: eventId,
      status: "cancelled",
    });

    await expect(create(deps)).rejects.toMatchObject({
      code: "calendar_write_rejected",
    });

    expect(await loadMeetings()).toEqual([]);
    expect(await loadRequests()).toMatchObject([
      { state: "failed", failure_code: "event_cancelled" },
    ]);
  });

  it("refuses a reused request ID with different fields", async () => {
    const { deps, requests } = open({ env: LIVE });
    await create(deps);

    await expect(create(deps, { title: "Another call" })).rejects.toMatchObject(
      { code: "request_id_conflict", status: 409 },
    );

    expect(callsOf(requests)).toEqual([INSERT_EVENT]);
    expect(await loadMeetings()).toMatchObject([{ title: INPUT.title }]);
  });

  it("retries a failed request once", async () => {
    const { deps, requests } = open({
      env: LIVE,
      intercept: interceptFirstInsert(refuse),
    });

    await expect(create(deps)).rejects.toMatchObject({
      code: "calendar_write_rejected",
      status: 502,
    });
    const stateAfterRefusal = await loadRequests();
    const retried = await create(deps);

    expect(stateAfterRefusal).toMatchObject([
      { state: "failed", failure_code: "google_forbidden" },
    ]);
    expect(retried).toMatchObject({ outcome: "succeeded" });
    expect(callsOf(requests)).toEqual([INSERT_EVENT, INSERT_EVENT]);
    expect(await loadMeetings()).toHaveLength(1);
  });

  it("claims the request before calling Google", async () => {
    const claims: unknown[] = [];
    const { deps } = open({
      env: LIVE,
      intercept: async (_call, answer) => {
        claims.push(...(await loadRequests()));
        return answer();
      },
    });

    await create(deps);

    expect(claims).toMatchObject([
      { state: "pending", google_event_id: eventId },
    ]);
  });

  it("refuses a fresh pending request, and reads the event once it is stale", async () => {
    const { deps, requests } = open({ env: LIVE });
    const at = (ms: number) => ({
      ...deps,
      now: () => new Date(Date.parse(RANGE.timeMin) + ms),
    });
    await database.exec(
      "alter table crm_private.calendar_meeting_links add constraint synthetic_failure check (false)",
    );
    await expect(create(at(0))).rejects.toThrow("synthetic_failure");
    const meetingsAfterFailure = await loadMeetings();
    await database.exec(
      "alter table crm_private.calendar_meeting_links drop constraint synthetic_failure",
    );

    await expect(create(at(59_999))).rejects.toMatchObject({
      code: "calendar_write_in_progress",
      status: 409,
    });
    const callsWhileFresh = callsOf(requests);
    const retried = await create(at(60_000));

    expect(meetingsAfterFailure).toEqual([]);
    expect(callsWhileFresh).toEqual([INSERT_EVENT]);
    expect(retried).toMatchObject({ outcome: "succeeded" });
    expect(callsOf(requests)).toEqual([INSERT_EVENT, GET_EVENT + eventId]);
    expect(await loadMeetings()).toHaveLength(1);
  });

  it("keeps the success of a later call when an earlier one gets no answer", async () => {
    const { deps } = open({
      env: LIVE,
      intercept: interceptFirstInsert(async (call, answer) => {
        await create({ ...deps, now: () => new Date(RANGE.timeMax) });
        return loseAnswer(call, answer);
      }),
    });

    const earlier = await create(deps);

    expect(earlier).toEqual({ outcome: "unknown" });
    expect(await loadRequests()).toMatchObject([{ state: "succeeded" }]);
    expect(await loadMeetings()).toHaveLength(1);
  });

  it.each<[string, Intercept | undefined]>([
    ["a direct answer", undefined],
    ["a lost answer", interceptFirstInsert(loseAnswer)],
  ])(
    "leaves the next sync finding nothing new after %s",
    async (_case, intercept) => {
      const { deps, events } = open({ env: LIVE, intercept });
      await create(deps);
      const created = await create(deps);
      const stored = await loadMeetings();

      const report = await syncCalendar(deps, [...events.values()]);

      expect(report).toMatchObject({ unchanged: 1, logged: 0, held: 0 });
      expect(stored).toMatchObject([
        {
          title: INPUT.title,
          meet_url: "https://meet.google.com/abc-defg-hij",
        },
      ]);
      expect(await loadMeetings()).toEqual(stored);
      expect(await create(deps)).toEqual(created);
    },
  );

  it("keeps the title and Meet link when a later sync brings a guest's answer", async () => {
    const { deps, events } = open({ env: LIVE });
    await create(deps);
    const [stored] = await loadMeetings();

    await syncCalendar(
      deps,
      [...events.values()].map((event) => ({
        ...event,
        updated: "2026-12-02T10:00:00.000Z",
        attendees: [
          { email: "ann@example.invalid", responseStatus: "accepted" },
          { email: "bob@example.invalid", responseStatus: "needsAction" },
        ],
      })),
    );

    expect(await loadMeetings()).toEqual([
      { ...stored, version: Date.parse("2026-12-02T10:00:00.000Z") },
    ]);
  });

  describe("when a guest's address changes between two calls", () => {
    const moveAnnTo = (email: string) =>
      database.query(
        "update public.contacts set email_jsonb = $2::jsonb where id = $1",
        [ANN, JSON.stringify([{ email }])],
      );

    it.each([
      ["the first create never reached Google", loseRequest, [GET_EVENT]],
      ["Google refused the first create", refuse, []],
    ])(
      "invites nobody new after %s",
      async (_case, failInsert, readsBeforeRefusal) => {
        const { deps, requests } = open({
          env: LIVE,
          intercept: interceptFirstInsert(failInsert),
        });
        await create(deps).catch(() => undefined);
        await moveAnnTo("new@example.invalid");

        await expect(create(deps)).rejects.toMatchObject({
          code: "guest_address_changed",
          status: 409,
        });
        const callsAfterChange = callsOf(requests);
        const meetingsAfterChange = await loadMeetings();
        await moveAnnTo("ann@example.invalid");
        const confirmed = await create(deps);

        expect(callsAfterChange).toEqual([
          INSERT_EVENT,
          ...readsBeforeRefusal.map((call) => call + eventId),
        ]);
        expect(meetingsAfterChange).toEqual([]);
        expect(confirmed).toMatchObject({ outcome: "succeeded" });
        expect(
          requests
            .filter(({ call }) => call === INSERT_EVENT)
            .map(({ body }) => (body as NewEvent).attendees),
        ).toEqual([INVITED, INVITED]);
      },
    );

    it("invites the new address under a new request ID", async () => {
      const { deps, requests } = open({
        env: LIVE,
        intercept: interceptFirstInsert(refuse),
      });
      await create(deps).catch(() => undefined);
      await moveAnnTo("new@example.invalid");

      const result = await create(deps, { requestId: "request-2" });

      expect(result).toMatchObject({ outcome: "succeeded" });
      expect(requests.at(-1)?.body).toMatchObject({
        attendees: [
          { email: "new@example.invalid" },
          { email: "bob@example.invalid" },
        ],
      });
    });

    it.each<[string, Intercept | undefined, string[]]>([
      ["the meeting was stored", undefined, []],
      [
        "only the answer was lost",
        interceptFirstInsert(loseAnswer),
        [GET_EVENT],
      ],
    ])(
      "still returns the created meeting when %s",
      async (_case, intercept, reads) => {
        const { deps, requests } = open({ env: LIVE, intercept });
        await create(deps);
        await moveAnnTo("new@example.invalid");

        const result = await create(deps);

        expect(result).toMatchObject({
          outcome: "succeeded",
          meeting: { title: INPUT.title },
        });
        expect(callsOf(requests)).toEqual([
          INSERT_EVENT,
          ...reads.map((call) => call + eventId),
        ]);
      },
    );
  });

  it.each([
    ["2027-03-14", "-04:00", "2027-03-14T13:00:00.000Z"],
    ["2027-11-07", "-05:00", "2027-11-07T14:00:00.000Z"],
  ])(
    "keeps the local time when creating on a DST change day: %s",
    async (day, offset, startsAt) => {
      const { deps, requests } = open({ env: LIVE });

      await create(deps, { start: `${day}T09:00`, end: `${day}T09:30` });

      expect(requests[0].body).toMatchObject({
        start: {
          dateTime: `${day}T09:00:00${offset}`,
          timeZone: "America/New_York",
        },
      });
      expect(await loadMeetings()).toMatchObject([
        { starts_at: new Date(startsAt), time_zone: "America/New_York" },
      ]);
    },
  );

  it.each([true, false])(
    "invites the guests' own addresses, with a Meet link: %s",
    async (addMeet) => {
      const { deps, requests } = open({ env: LIVE });

      await create(deps, { addMeet, guestEmails: ["other@example.invalid"] });

      const [{ query, body }] = requests;
      const { attendees, conferenceData } = body as NewEvent;
      expect(query.sendUpdates).toBe("all");
      expect(query.conferenceDataVersion).toBe(addMeet ? "1" : undefined);
      expect(Boolean(conferenceData?.createRequest.requestId)).toBe(addMeet);
      expect(attendees).toEqual(INVITED);
    },
  );

  it.each<[string, string, object?, Record<string, string>?, (() => unknown)?]>(
    [
      ["when calendar changes are off", "calendar_write_disabled", {}, {}],
      ["an agent", "human_required", {}, LIVE, () => agent],
      [
        "the scheduled caller",
        "human_required",
        {},
        LIVE,
        () => ({ kind: "scheduled" }),
      ],
      [
        "a person without calendar write access",
        "calendar_account_missing",
        {},
        LIVE,
        () => person(MAIL_ONLY),
      ],
      [
        "a do-not-contact guest",
        "guest_do_not_contact",
        { guestContactIds: [ANN, DO_NOT_CONTACT] },
      ],
      [
        "a guest with only an office address",
        "guest_shared_address_not_allowed",
        { guestContactIds: [OFFICE_ONLY] },
      ],
      [
        "a guest who is not on the test list",
        "guest_not_allowlisted",
        {},
        {
          GOOGLE_CALENDAR_WRITE_MODE: "test",
          GOOGLE_CALENDAR_TEST_ALLOWLIST:
            "ann@example.invalid,x@example.invalid",
        },
      ],
      [
        "11 guests",
        "too_many_guests",
        {
          guestContactIds: Array.from({ length: 11 }, (_, index) => index + 1),
        },
      ],
      ["an empty title", "invalid_title", { title: " " }],
      ["a title of two lines", "invalid_title", { title: "One\nTwo" }],
      ["a request ID of two lines", "invalid_request", { requestId: "a\nb" }],
    ],
  )(
    "refuses %s before Google",
    async (
      _case,
      code,
      changes = {},
      env = LIVE,
      actor = () => person(CALLER),
    ) => {
      const { deps, requests } = open({ env });

      await expect(
        createMeeting(actor(), { ...INPUT, ...changes }, deps),
      ).rejects.toMatchObject({ code });

      expect(requests).toEqual([]);
      expect(await loadRequests()).toEqual([]);
    },
  );

  describe("changing the created meeting", () => {
    type Fields = Partial<MoveMeetingInput>;
    type FakeCalendar = Pick<ReturnType<typeof open>, "events" | "changeEvent">;
    type Change = {
      call: string;
      run: (
        deps: CalendarWriterDeps,
        fields: Fields,
        actor?: unknown,
      ) => Promise<ChangeMeetingResult>;
    };

    const NEW_TIME = {
      start: "2027-03-04T10:00",
      end: "2027-03-04T10:45",
      timeZone: "America/New_York",
    };
    const THIRD_PARTY_TIME = {
      start: {
        dateTime: "2027-03-09T11:00:00-05:00",
        timeZone: "America/New_York",
      },
      end: {
        dateTime: "2027-03-09T11:30:00-05:00",
        timeZone: "America/New_York",
      },
    };
    const MOVE: Change = {
      call: PATCH_EVENT,
      run: (deps, fields, actor = person(CALLER)) =>
        moveMeeting(
          actor,
          { requestId: "change-1", ...NEW_TIME, ...fields },
          deps,
        ),
    };
    const CANCEL: Change = {
      call: DELETE_EVENT,
      run: (deps, fields, actor = person(CALLER)) =>
        cancelMeeting(actor, { requestId: "change-1", ...fields }, deps),
    };
    const BOTH: [string, Change][] = [
      ["moveMeeting", MOVE],
      ["cancelMeeting", CANCEL],
    ];

    const openWithMeeting = async ({
      intercept,
      env = LIVE,
      changes,
    }: {
      intercept?: Intercept;
      env?: Record<string, string>;
      changes?: object;
    } = {}) => {
      const opened = open({ env: LIVE, intercept });
      const created = await create(opened.deps, changes);
      if (created.outcome !== "succeeded" || !created.meeting) {
        throw new Error("The synthetic meeting was not created");
      }
      opened.requests.length = 0;
      const { meetingId, version } = created.meeting;
      return {
        ...opened,
        deps: { ...opened.deps, getEnv: (name: string) => env[name] },
        shown: { meetingId, expectedVersion: version },
      };
    };

    const readCall = () => GET_EVENT + eventId;

    const loadChanges = () =>
      loadRows(
        `select action, state, failure_code from crm_private.calendar_write_requests
         where fixture_run_id = $1 and action <> 'create' order by id`,
      );

    const loadStored = async () => {
      const [stored] = await loadRows(
        `select meeting.status, meeting.starts_at, meeting.source_version::float8 as version,
           link.google_etag as etag
         from public.crm_meetings as meeting
         join crm_private.calendar_meeting_links as link using (meeting_key)
         where meeting.fixture_run_id = $1`,
      );
      return stored;
    };

    /** The caller's calendar is write-only, so the teammate's copy is not deferred to it. */
    const syncTeammate = async (
      { query }: CalendarWriterDeps,
      event: object | undefined,
      changes: object = {},
    ) =>
      captureCalendarPage(
        {
          stream: {
            accountEmail: TEAMMATE,
            accountId: await toAccountId(TEAMMATE),
            source: "calendar",
          },
          events: [
            {
              providerItemId: eventId,
              eventKey: eventId,
              payload: { ...event, organizer: { email: CALLER }, ...changes },
            },
          ],
          designatedAccounts: [CALLER, TEAMMATE],
          syncedCalendars: [TEAMMATE],
        },
        query,
        holdMeetingForReview,
      );

    it("moves the event once, tells the guests and stores the new time", async () => {
      const { deps, requests, events, shown } = await openWithMeeting();

      const moved = await MOVE.run(deps, shown);
      const calls = [...requests];
      const report = await syncCalendar(deps, [...events.values()]);
      const repeated = await MOVE.run(deps, shown);

      expect(moved).toMatchObject({
        outcome: "succeeded",
        meeting: {
          meetingId: shown.meetingId,
          startsAt: "2027-03-04T15:00:00.000Z",
          endsAt: "2027-03-04T15:45:00.000Z",
          status: "confirmed",
          title: INPUT.title,
        },
      });
      expect(callsOf(calls)).toEqual([readCall(), PATCH_EVENT + eventId]);
      expect(calls[1]).toMatchObject({
        ifMatch: '"1"',
        query: { sendUpdates: "all" },
      });
      expect(await loadStored()).toEqual({
        status: "confirmed",
        starts_at: new Date("2027-03-04T15:00:00.000Z"),
        version: Date.parse(String(events.get(eventId)?.updated)),
        etag: '"2"',
      });
      expect(report).toMatchObject({ unchanged: 1, logged: 0, held: 0 });
      expect(repeated).toEqual(moved);
      expect(requests).toHaveLength(calls.length);
    });

    it("cancels the event once, tells the guests and stores the cancelled copy", async () => {
      const { deps, requests, events, shown } = await openWithMeeting();

      const cancelled = await CANCEL.run(deps, shown);
      const calls = [...requests];
      const report = await syncCalendar(deps, [...events.values()]);
      const repeated = await CANCEL.run(deps, shown);

      expect(cancelled).toMatchObject({
        outcome: "succeeded",
        meeting: { meetingId: shown.meetingId, status: "cancelled" },
      });
      expect(callsOf(calls)).toEqual([
        readCall(),
        DELETE_EVENT + eventId,
        readCall(),
      ]);
      expect(calls[1]).toMatchObject({
        ifMatch: '"1"',
        query: { sendUpdates: "all" },
      });
      expect(await loadStored()).toMatchObject({
        status: "cancelled",
        etag: '"2"',
      });
      expect(report).toMatchObject({ unchanged: 1, logged: 0, held: 0 });
      expect(repeated).toEqual(cancelled);
      expect(requests).toHaveLength(calls.length);
    });

    describe.each(BOTH)("%s", (_name, change) => {
      const writesOf = (requests: readonly RecordedRequest[]) =>
        callsOf(requests).filter((call) => call.startsWith(change.call));

      it.each([
        [
          "moved",
          THIRD_PARTY_TIME,
          { status: "confirmed", startsAt: "2027-03-09T16:00:00.000Z" },
        ],
        ["cancelled", { status: "cancelled" }, { status: "cancelled" }],
      ])(
        "writes nothing and returns the current meeting when someone else %s it before the read",
        async (_case, thirdPartyChange, expected) => {
          const { deps, requests, events, changeEvent, shown } =
            await openWithMeeting();
          changeEvent(eventId, thirdPartyChange);
          const theirs = events.get(eventId);

          const result = await change.run(deps, shown);

          expect(result).toMatchObject({
            outcome: "conflict",
            current: expected,
          });
          expect(callsOf(requests)).toEqual([readCall()]);
          expect(events.get(eventId)).toEqual(theirs);
          expect(await loadStored()).toMatchObject({
            status: expected.status,
            etag: '"2"',
          });
          expect(await loadChanges()).toMatchObject([
            { state: "failed", failure_code: "version_conflict" },
          ]);
        },
      );

      it.each([
        [
          "moved",
          THIRD_PARTY_TIME,
          { status: "confirmed", startsAt: "2027-03-09T16:00:00.000Z" },
        ],
        ["cancelled", { status: "cancelled" }, { status: "cancelled" }],
      ])(
        "overwrites nothing when someone else %s it between the read and the write",
        async (_case, thirdPartyChange, expected) => {
          const opened = await openWithMeeting({
            intercept: interceptFirst(change.call, (_call, answer) => {
              opened.changeEvent(eventId, thirdPartyChange);
              return answer();
            }),
          });
          const { deps, requests, events, shown } = opened;

          const result = await change.run(deps, shown);

          expect(result).toMatchObject({
            outcome: "conflict",
            current: expected,
          });
          expect(callsOf(requests)).toEqual([
            readCall(),
            change.call + eventId,
            readCall(),
          ]);
          expect(events.get(eventId)).toMatchObject({
            ...thirdPartyChange,
            etag: '"2"',
          });
          expect(await loadStored()).toMatchObject({
            status: expected.status,
            etag: '"2"',
          });
          expect(await loadChanges()).toMatchObject([
            { state: "failed", failure_code: "version_conflict" },
          ]);
        },
      );

      it("returns no old meeting as the current one when the read after a 412 fails", async () => {
        let reads = 0;
        const opened = await openWithMeeting({
          intercept: (call, answer) => {
            if (call.startsWith(GET_EVENT) && ++reads === 2) loseRequest();
            if (call.startsWith(change.call)) {
              opened.changeEvent(eventId, THIRD_PARTY_TIME);
            }
            return answer();
          },
        });
        const { deps, requests, shown } = opened;

        await expect(change.run(deps, shown)).rejects.toMatchObject({
          code: "calendar_unavailable",
        });
        const retried = await change.run(deps, shown);

        expect(retried).toMatchObject({
          outcome: "conflict",
          current: { startsAt: "2027-03-09T16:00:00.000Z" },
        });
        expect(writesOf(requests)).toHaveLength(1);
      });

      it.each<[string, Fields, string]>([
        ["version", { expectedVersion: 1 }, "confirmed"],
        ["etag", { expectedEtag: '"0"' }, "confirmed"],
        ["view of a cancelled meeting", {}, "cancelled"],
      ])(
        "refuses a stale %s without calling Google",
        async (_case, fields, status) => {
          const { deps, requests, shown } = await openWithMeeting();
          await database.query(
            "update public.crm_meetings set status = $2 where id = $1",
            [shown.meetingId, status],
          );

          const result = await change.run(deps, { ...shown, ...fields });

          expect(result).toMatchObject({
            outcome: "conflict",
            current: {
              meetingId: shown.meetingId,
              version: shown.expectedVersion,
              status,
            },
          });
          expect(requests).toEqual([]);
          expect(await loadChanges()).toEqual([]);
        },
      );

      it("accepts the version that a sync stored after a guest answered", async () => {
        const { deps, events, changeEvent, shown } = await openWithMeeting();
        changeEvent(eventId, {
          attendees: [
            { email: "ann@example.invalid", responseStatus: "accepted" },
            { email: "bob@example.invalid", responseStatus: "needsAction" },
          ],
        });
        await syncCalendar(deps, [...events.values()]);
        const stored = await loadStored();

        const result = await change.run(deps, {
          ...shown,
          expectedVersion: Number(stored?.version),
        });

        expect(stored).toMatchObject({ etag: '"1"' });
        expect(result).toMatchObject({ outcome: "succeeded" });
      });

      it("accepts a version that came from a teammate's later copy", async () => {
        const { deps, requests, events, shown } = await openWithMeeting();
        const updated = "2026-12-01T10:00:30.000Z";
        await syncTeammate(deps, events.get(eventId), { updated });
        const expectedVersion = Date.parse(updated);

        const result = await change.run(deps, { ...shown, expectedVersion });

        expect(result).toMatchObject({ outcome: "succeeded" });
        expect(writesOf(requests)).toHaveLength(1);
      });

      it.each<[string, (opened: FakeCalendar) => void]>([
        [
          "was cancelled",
          ({ changeEvent }) => changeEvent(eventId, { status: "cancelled" }),
        ],
        [
          "was cancelled and names no organizer",
          ({ changeEvent }) =>
            changeEvent(eventId, { status: "cancelled", organizer: undefined }),
        ],
        ["is gone", ({ events }) => events.delete(eventId)],
      ])(
        "returns and stores a cancelled meeting when the event %s and a teammate's copy is open",
        async (_case, endEvent) => {
          const opened = await openWithMeeting();
          const { deps, events, requests, shown } = opened;
          const seenByTeammate = events.get(eventId);
          await syncTeammate(deps, seenByTeammate);
          endEvent(opened);

          const result = await change.run(deps, shown);
          const stored = await loadStored();
          await syncTeammate(deps, seenByTeammate);

          expect(result).toMatchObject({
            outcome: "conflict",
            current: { meetingId: shown.meetingId, status: "cancelled" },
          });
          expect(writesOf(requests)).toEqual([]);
          expect(stored).toMatchObject({ status: "cancelled" });
          expect(await loadStored()).toMatchObject({ status: "cancelled" });
        },
      );

      it("keeps a teammate's open meeting when only the caller's guest copy was cancelled", async () => {
        const { deps, events, changeEvent, shown } = await openWithMeeting();
        await syncTeammate(deps, events.get(eventId));
        changeEvent(eventId, {
          status: "cancelled",
          organizer: { email: TEAMMATE },
        });

        const result = await change.run(deps, shown);

        expect(result).toMatchObject({
          outcome: "conflict",
          current: { status: "confirmed" },
        });
        expect(await loadStored()).toMatchObject({ status: "confirmed" });
      });

      it("checks a change whose answer was lost before it reports success", async () => {
        const { deps, requests, shown } = await openWithMeeting({
          intercept: interceptFirst(change.call, loseAnswer),
        });

        const lost = await change.run(deps, shown);
        const stateAfterLoss = await loadChanges();
        requests.length = 0;
        const retried = await change.run(deps, shown);

        expect(lost).toEqual({ outcome: "unknown" });
        expect(stateAfterLoss).toMatchObject([
          { state: "unknown", failure_code: "google_unknown" },
        ]);
        expect(retried).toMatchObject({ outcome: "succeeded" });
        expect(callsOf(requests)).toEqual([readCall()]);
        expect(await loadStored()).toMatchObject({ etag: '"2"' });
        expect(await loadChanges()).toMatchObject([{ state: "succeeded" }]);
      });

      it("sends a lost request again only after it read the unchanged event", async () => {
        const { deps, requests, shown } = await openWithMeeting({
          intercept: interceptFirst(change.call, loseRequest),
        });
        await change.run(deps, shown);
        requests.length = 0;

        const retried = await change.run(deps, shown);

        expect(retried).toMatchObject({ outcome: "succeeded" });
        expect(callsOf(requests).slice(0, 2)).toEqual([
          readCall(),
          change.call + eventId,
        ]);
        expect(writesOf(requests)).toHaveLength(1);
      });

      it("keeps someone else's change that came after a lost request", async () => {
        const { deps, requests, events, changeEvent, shown } =
          await openWithMeeting({
            intercept: interceptFirst(change.call, loseRequest),
          });
        await change.run(deps, shown);
        changeEvent(eventId, THIRD_PARTY_TIME);
        requests.length = 0;

        const retried = await change.run(deps, shown);

        expect(retried).toMatchObject({
          outcome: "conflict",
          current: { startsAt: "2027-03-09T16:00:00.000Z" },
        });
        expect(callsOf(requests)).toEqual([readCall()]);
        expect(events.get(eventId)).toMatchObject(THIRD_PARTY_TIME);
      });

      it.each([
        ["Google refuses it", refuse],
        ["its answer is lost too", loseRequest],
      ])(
        "sends nothing again while the reconciling read fails because %s",
        async (_case, failRead) => {
          let isReadable = true;
          const { deps, requests, shown } = await openWithMeeting({
            intercept: (call, answer) => {
              if (call.startsWith(change.call)) return loseAnswer(call, answer);
              return isReadable ? answer() : failRead();
            },
          });
          await change.run(deps, shown);
          isReadable = false;

          await change.run(deps, shown).catch(() => undefined);
          const afterRead = await loadChanges();
          isReadable = true;
          const reconciled = await change.run(deps, shown);

          expect(afterRead).toMatchObject([{ state: "unknown" }]);
          expect(reconciled).toMatchObject({ outcome: "succeeded" });
          expect(writesOf(requests)).toHaveLength(1);
        },
      );

      it("sends nothing when the event cannot be read first, and lets the person try again", async () => {
        const { deps, requests, shown } = await openWithMeeting({
          intercept: interceptFirst(GET_EVENT, loseRequest),
        });

        await expect(change.run(deps, shown)).rejects.toMatchObject({
          code: "calendar_unavailable",
          status: 503,
        });
        const writesAfterFailure = writesOf(requests);
        const retried = await change.run(deps, shown);

        expect(writesAfterFailure).toEqual([]);
        expect(retried).toMatchObject({ outcome: "succeeded" });
      });

      it("refuses a fresh pending request, and reads the event once it is stale", async () => {
        const { deps, requests, shown } = await openWithMeeting();
        const at = (ms: number) => ({
          ...deps,
          now: () => new Date(Date.parse(RANGE.timeMin) + ms),
        });
        await database.exec(
          `alter table crm_private.calendar_meeting_links
           add constraint synthetic_failure check (google_etag = '"1"')`,
        );
        await expect(change.run(at(0), shown)).rejects.toThrow(
          "synthetic_failure",
        );
        await database.exec(
          "alter table crm_private.calendar_meeting_links drop constraint synthetic_failure",
        );

        await expect(change.run(at(59_999), shown)).rejects.toMatchObject({
          code: "calendar_write_in_progress",
        });
        const retried = await change.run(at(60_000), shown);

        expect(retried).toMatchObject({ outcome: "succeeded" });
        expect(writesOf(requests)).toHaveLength(1);
      });

      it("refuses a reused request ID with different fields", async () => {
        const { deps, requests, shown } = await openWithMeeting();
        await change.run(deps, shown);
        requests.length = 0;

        await expect(
          change.run(deps, { ...shown, expectedEtag: '"1"' }),
        ).rejects.toMatchObject({ code: "request_id_conflict", status: 409 });

        expect(requests).toEqual([]);
      });

      it.each<[string, object]>([
        [
          "a guest who is not on the test list",
          { attendees: [...INVITED, { email: "other@example.invalid" }] },
        ],
        [
          "a room",
          {
            attendees: [{ email: "ann@example.invalid", resource: true }],
          },
        ],
        ["guests that Google left out", { attendeesOmitted: true }],
      ])(
        "tells nobody in test mode about an event with %s",
        async (_case, details) => {
          const { deps, requests, events, shown } = await openWithMeeting({
            env: TEST,
          });
          const event = events.get(eventId);
          if (!event) throw new Error("The synthetic event is missing");
          events.set(eventId, { ...event, ...details });

          await expect(change.run(deps, shown)).rejects.toMatchObject({
            code: "guest_not_allowlisted",
            status: 403,
          });

          expect(callsOf(requests)).toEqual([readCall()]);
          expect(await loadChanges()).toMatchObject([
            { state: "failed", failure_code: "guest_not_allowlisted" },
          ]);
        },
      );

      it("works in test mode when every guest is on the test list", async () => {
        const { deps, shown } = await openWithMeeting({ env: TEST });

        expect(await change.run(deps, shown)).toMatchObject({
          outcome: "succeeded",
        });
      });

      it.each<
        [
          string,
          string,
          {
            fields?: Fields;
            env?: Record<string, string>;
            actor?: () => unknown;
          },
        ]
      >([
        [
          "when calendar changes are off",
          "calendar_write_disabled",
          { env: {} },
        ],
        ["an agent", "human_required", { actor: () => agent }],
        [
          "the scheduled caller",
          "human_required",
          { actor: () => ({ kind: "scheduled" }) },
        ],
        [
          "a person without calendar write access",
          "calendar_account_missing",
          { actor: () => person(MAIL_ONLY) },
        ],
        [
          "a colleague's meeting",
          "meeting_not_found",
          { actor: () => person(TEAMMATE) },
        ],
        [
          "a meeting of another fixture run",
          "meeting_not_found",
          { actor: () => person(OUTSIDER) },
        ],
        [
          "a missing meeting",
          "meeting_not_found",
          { fields: { meetingId: 999_999 } },
        ],
        [
          "a request ID of two lines",
          "invalid_request",
          { fields: { requestId: "a\nb" } },
        ],
      ])(
        "refuses %s before Google",
        async (_case, code, { fields, env, actor }) => {
          await database.query(
            "update public.crm_google_accounts set capabilities = $2 where account_id = $1",
            [await toAccountId(OUTSIDER), [GOOGLE_CAPABILITIES.write_calendar]],
          );
          const { deps, requests, shown } = await openWithMeeting({ env });

          await expect(
            change.run(deps, { ...shown, ...fields }, actor?.()),
          ).rejects.toMatchObject({ code });

          expect(requests).toEqual([]);
          expect(await loadChanges()).toEqual([]);
        },
      );
    });

    /** The record's only guest is unknown and older than the 30 days that it is kept. */
    const expireGuest = async (
      { events }: FakeCalendar,
      meetingId: number,
    ): Promise<void> => {
      const event = events.get(eventId);
      if (!event) throw new Error("The synthetic event is missing");
      events.set(eventId, {
        ...event,
        attendees: [{ email: "stranger@example.invalid" }],
      });
      await database.query(
        "update public.crm_meetings set kind = 'unknown_guest' where id = $1",
        [meetingId],
      );
      await database.query(
        "delete from public.crm_meeting_guests where meeting_id = $1",
        [meetingId],
      );
      await database.query(
        `insert into public.crm_meeting_guests
           (meeting_id, email, response, fixture_run_id, created_at)
         values ($1, 'stranger@example.invalid', 'needsAction', $2, now() - interval '31 days')`,
        [meetingId, RUN],
      );
    };

    it("repeats a cancellation without a meeting when it deleted the expired record", async () => {
      const opened = await openWithMeeting();
      const { deps, requests, shown } = opened;
      await expireGuest(opened, shown.meetingId);

      const cancelled = await CANCEL.run(deps, shown);
      const calls = requests.length;
      const repeated = await CANCEL.run(deps, shown);

      expect(cancelled).toEqual({ outcome: "succeeded", meeting: null });
      expect(repeated).toEqual(cancelled);
      expect(requests).toHaveLength(calls);
    });

    it("repeats a move with the meeting that replaced the expired record", async () => {
      const opened = await openWithMeeting();
      const { deps, requests, shown } = opened;
      await expireGuest(opened, shown.meetingId);

      const moved = await MOVE.run(deps, shown);
      const calls = requests.length;
      const repeated = await MOVE.run(deps, shown);
      await database.exec("delete from public.crm_meetings");
      const afterDeletion = await MOVE.run(deps, shown);

      expect(moved).toMatchObject({
        outcome: "succeeded",
        meeting: { startsAt: "2027-03-04T15:00:00.000Z" },
      });
      expect(repeated).toEqual(moved);
      expect(afterDeletion).toEqual({ outcome: "succeeded", meeting: null });
      expect(requests).toHaveLength(calls);
    });

    it("cancels the stored meeting while a teammate's copy is still open", async () => {
      const { deps, events, shown } = await openWithMeeting();
      const seenByTeammate = events.get(eventId);
      await syncTeammate(deps, seenByTeammate);

      const cancelled = await CANCEL.run(deps, shown);
      const stored = await loadStored();
      await syncTeammate(deps, seenByTeammate);
      const repeated = await CANCEL.run(deps, shown);

      expect(cancelled).toMatchObject({
        outcome: "succeeded",
        meeting: { meetingId: shown.meetingId, status: "cancelled" },
      });
      expect(stored).toMatchObject({ status: "cancelled" });
      expect(repeated).toEqual(cancelled);
    });

    it("opens the cancelled meeting again when a teammate's copy is restored later", async () => {
      const { deps, events, shown } = await openWithMeeting();
      const seenByTeammate = events.get(eventId);
      await syncTeammate(deps, seenByTeammate);
      await CANCEL.run(deps, shown);

      await syncTeammate(deps, seenByTeammate, {
        updated: "2026-12-01T12:00:00.000Z",
      });

      expect(await loadStored()).toMatchObject({ status: "confirmed" });
    });

    it("sends no second move when the lost one landed without a later version", async () => {
      const { deps, requests, events, shown } = await openWithMeeting({
        intercept: interceptFirst(PATCH_EVENT, loseAnswer),
      });
      const before = events.get(eventId);
      await MOVE.run(deps, shown);
      const landed = events.get(eventId);
      if (!before || !landed) throw new Error("The synthetic event is missing");
      events.set(eventId, { ...landed, updated: before.updated });
      requests.length = 0;

      const retried = await MOVE.run(deps, shown);

      expect(retried).toMatchObject({
        outcome: "succeeded",
        meeting: { startsAt: "2027-03-04T15:00:00.000Z" },
      });
      expect(callsOf(requests)).toEqual([readCall()]);
      expect(await loadChanges()).toMatchObject([{ state: "succeeded" }]);
    });

    it.each([
      ["leaves out the time zone", undefined, "succeeded"],
      ["names another zone", "Europe/London", "conflict"],
    ])(
      "checks a lost move to a UTC time when Google %s",
      async (_case, timeZone, outcome) => {
        const { deps, requests, changeEvent, shown } = await openWithMeeting({
          intercept: interceptFirst(PATCH_EVENT, loseAnswer),
        });
        const toUtc = { ...shown, timeZone: "UTC" };
        await MOVE.run(deps, toUtc);
        changeEvent(eventId, {
          start: { dateTime: "2027-03-04T10:00:00Z", timeZone },
          end: { dateTime: "2027-03-04T10:45:00Z", timeZone },
        });
        requests.length = 0;

        const retried = await MOVE.run(deps, toUtc);

        expect(retried).toMatchObject({ outcome });
        expect(callsOf(requests)).toEqual([readCall()]);
        expect(await loadMeetings()).toMatchObject([
          {
            starts_at: new Date("2027-03-04T10:00:00.000Z"),
            time_zone: timeZone ?? "UTC",
          },
        ]);
      },
    );

    it("reads the cancelled copy on a retry when the read after the delete was lost", async () => {
      let reads = 0;
      const { deps, requests, shown } = await openWithMeeting({
        intercept: (call, answer) =>
          call.startsWith(GET_EVENT) && ++reads === 2
            ? loseRequest()
            : answer(),
      });

      const lost = await CANCEL.run(deps, shown);
      requests.length = 0;
      const retried = await CANCEL.run(deps, shown);

      expect(lost).toEqual({ outcome: "unknown" });
      expect(retried).toMatchObject({
        outcome: "succeeded",
        meeting: { status: "cancelled" },
      });
      expect(callsOf(requests)).toEqual([readCall()]);
    });

    it.each([
      ["spring", "2027-03-12", "2027-03-15", "-04:00", "13:00"],
      ["autumn", "2027-11-05", "2027-11-08", "-05:00", "14:00"],
    ])(
      "keeps the local time when moving across the %s DST change",
      async (_case, from, to, offset, utcTime) => {
        const { deps, requests, events, shown } = await openWithMeeting({
          changes: { start: `${from}T09:00`, end: `${from}T09:30` },
        });

        const moved = await MOVE.run(deps, {
          ...shown,
          start: `${to}T09:00`,
          end: `${to}T09:30`,
        });

        const startsAt = `${to}T${utcTime}:00.000Z`;
        expect(requests.at(-1)?.body).toEqual({
          start: {
            dateTime: `${to}T09:00:00${offset}`,
            timeZone: "America/New_York",
          },
          end: {
            dateTime: `${to}T09:30:00${offset}`,
            timeZone: "America/New_York",
          },
        });
        expect(moved).toMatchObject({
          outcome: "succeeded",
          meeting: { startsAt, timeZone: "America/New_York" },
        });
        expect(await loadMeetings()).toMatchObject([
          { starts_at: new Date(startsAt), time_zone: "America/New_York" },
        ]);
        await syncCalendar(deps, [...events.values()]);
        expect(await loadMeetings()).toMatchObject([
          { starts_at: new Date(startsAt), time_zone: "America/New_York" },
        ]);
      },
    );

    it("refuses to move to a local time that the clocks skip", async () => {
      const { deps, requests, shown } = await openWithMeeting();

      await expect(
        MOVE.run(deps, {
          ...shown,
          start: "2027-03-14T02:30",
          end: "2027-03-14T03:30",
        }),
      ).rejects.toMatchObject({ code: "invalid_local_time" });

      expect(requests).toEqual([]);
    });
  });
});

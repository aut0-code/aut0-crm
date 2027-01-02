// @vitest-environment node
import type { PGlite } from "@electric-sql/pglite";
import { captureCalendarPage } from "../_shared/calendarCapture.ts";
import { toKey } from "../_shared/calendarGuestList.ts";
import { createCalendarReader } from "../_shared/calendarReader.ts";
import {
  checkAvailability,
  createGoogleCalendarClient,
  deriveGoogleEventId,
  type CalendarWriterDeps,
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
  FREE_BUSY,
  GET_EVENT,
  INSERT_EVENT,
  interceptFirstInsert,
  LIST_EVENTS,
  loseAnswer,
  loseRequest,
  MARKER,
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
  const { requests, events, fakeFetch } = createFakeGoogle(failing, intercept);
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
  return { deps, requests, events, queries };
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
});

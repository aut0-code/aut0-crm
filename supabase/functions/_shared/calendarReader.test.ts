import { createCalendarReader } from "./calendarReader.ts";
import {
  GoogleConsentError,
  type GoogleConsentErrorCode,
} from "./googleConsent.ts";
import type { ReadPageRequest, ReadPageResult } from "./googleSync.ts";

const NOW = new Date("2027-03-15T09:30:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;
const ACCOUNT_ID = "a".repeat(64);
const INITIAL_TOKEN = "synthetic-access-1";
const REFRESHED_TOKEN = "synthetic-access-2";
const MEET_URL = "https://meet.google.com/abc-defg-hij";
const PRIVATE_MARKER = "synthetic private agenda";
const STORED_TOKEN_PATTERN = /^[A-Za-z0-9._~+/=-]+$/;
const MAX_TOKEN_LENGTH = 1024;
const WINDOW_PREFIX_LENGTH = 28;
const LONGEST_GOOGLE_PAGE_TOKEN = MAX_TOKEN_LENGTH - WINDOW_PREFIX_LENGTH;

const daysFromNow = (days: number, now = NOW) =>
  new Date(now.getTime() + days * DAY_MS).toISOString();

const buildMeeting = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  status: "confirmed",
  updated: daysFromNow(-1),
  summary: "Synthetic intro call",
  htmlLink: `https://www.google.com/calendar/event?eid=${id}`,
  hangoutLink: MEET_URL,
  conferenceData: {
    entryPoints: [{ entryPointType: "video", uri: MEET_URL }],
  },
  start: { dateTime: daysFromNow(1), timeZone: "UTC" },
  end: { dateTime: daysFromNow(1.5), timeZone: "UTC" },
  organizer: { email: "owner@example.invalid", self: true },
  attendees: [
    { email: "owner@example.invalid", self: true, responseStatus: "accepted" },
    { email: "guest@example.invalid", responseStatus: "needsAction" },
  ],
  ...overrides,
});

const withPrivateFields = (meeting: ReturnType<typeof buildMeeting>) => ({
  ...meeting,
  description: PRIVATE_MARKER,
  location: PRIVATE_MARKER,
  conferenceData: {
    ...meeting.conferenceData,
    notes: PRIVATE_MARKER,
    entryPoints: meeting.conferenceData.entryPoints.map((entryPoint) => ({
      ...entryPoint,
      passcode: PRIVATE_MARKER,
    })),
  },
  organizer: { ...meeting.organizer, displayName: PRIVATE_MARKER },
  attendees: meeting.attendees.map((guest) => ({
    ...guest,
    comment: PRIVATE_MARKER,
  })),
});

const googleError = (
  status: number,
  reason = "backendError",
  headers: Record<string, string> = {},
) =>
  Response.json(
    {
      error: { code: status, message: PRIVATE_MARKER, errors: [{ reason }] },
    },
    { status, headers },
  );

type FakeCalendar = {
  pagesByToken?: Record<string, object>;
  expiredSyncTokens?: readonly string[];
  rejectedAccessTokens?: readonly string[];
  respond?: (init: RequestInit) => Response | Promise<Response>;
};

const createFakeCalendar = ({
  pagesByToken = {},
  expiredSyncTokens = [],
  rejectedAccessTokens = [],
  respond,
}: FakeCalendar) => {
  const requests: {
    url: URL;
    params: Record<string, string>;
    authorization: string | null;
    redirect: RequestInit["redirect"];
  }[] = [];

  const fetch = async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const params = Object.fromEntries(url.searchParams);
    const authorization = new Headers(init.headers).get("Authorization");
    requests.push({ url, params, authorization, redirect: init.redirect });

    if (
      rejectedAccessTokens.some((token) => authorization === `Bearer ${token}`)
    ) {
      return googleError(401, "authError");
    }
    if (respond) return respond(init);
    const { syncToken, pageToken, timeMin, timeMax } = params;
    if (syncToken && (timeMin || timeMax)) return googleError(400, "invalid");
    if (expiredSyncTokens.includes(syncToken)) {
      return googleError(410, "fullSyncRequired");
    }
    const page = pagesByToken[pageToken ?? syncToken ?? "first"];
    return page ? Response.json(page) : googleError(400, "invalid");
  };

  return { fetch, requests };
};

const hangUntilAborted = ({ signal }: RequestInit) =>
  new Promise<Response>((_resolve, reject) => {
    signal?.addEventListener("abort", () => reject(signal.reason));
  });

const getSyntheticAccess = async (_accountId: string, rejected?: string) =>
  rejected === INITIAL_TOKEN ? REFRESHED_TOKEN : INITIAL_TOKEN;

const buildReader = (
  calendar: ReturnType<typeof createFakeCalendar>,
  overrides: Partial<Parameters<typeof createCalendarReader>[0]> = {},
) =>
  createCalendarReader({
    getAccess: getSyntheticAccess,
    fetch: calendar.fetch,
    now: () => NOW,
    ...overrides,
  });

const buildRequest = (
  overrides: Partial<ReadPageRequest> = {},
): ReadPageRequest => ({
  stream: {
    accountEmail: "owner@example.invalid",
    accountId: ACCOUNT_ID,
    source: "calendar",
  },
  selection: {
    gmail: { labelIds: ["INBOX"] },
    calendar: { calendarId: "primary" },
  },
  checkpoint: null,
  pageToken: null,
  ...overrides,
});

const expectPage = (result: ReadPageResult) => {
  if (!result.ok) throw new Error(`Expected a page, got ${result.reason}`);
  return result;
};

let logs: string[];

beforeEach(() => {
  logs = [];
  for (const method of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((...line) => {
      logs.push(line.map((part) => String(part?.stack ?? part)).join(" "));
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  expect(logs).toEqual([]);
});

describe("first run", () => {
  it("a first run over two pages returns expanded instances only and ends with the sync token", async () => {
    const instance = buildMeeting("series_20270316", {
      recurringEventId: "series",
    });
    const allDay = buildMeeting("all-day", {
      start: { date: "2027-03-20" },
      end: { date: "2027-03-21" },
      attendeesOmitted: true,
    });
    const calendar = createFakeCalendar({
      pagesByToken: {
        first: {
          items: [
            withPrivateFields(instance),
            buildMeeting("series", { recurrence: ["RRULE:FREQ=DAILY"] }),
          ],
          nextPageToken: "google-page-2",
        },
        "google-page-2": {
          items: [withPrivateFields(allDay)],
          nextSyncToken: "sync-1==",
        },
      },
    });
    let now = NOW;
    const reader = buildReader(calendar, { now: () => now });

    const first = expectPage(await reader.readPage(buildRequest()));
    now = new Date(NOW.getTime() + DAY_MS);
    const last = expectPage(
      await reader.readPage(buildRequest({ pageToken: first.nextPageToken })),
    );

    expect(first).toEqual({
      ok: true,
      items: [{ providerItemId: "series_20270316", payload: instance }],
      nextPageToken: expect.stringMatching(STORED_TOKEN_PATTERN),
      checkpoint: null,
    });
    expect(last).toEqual({
      ok: true,
      items: [{ providerItemId: "all-day", payload: allDay }],
      nextPageToken: null,
      checkpoint: "sync-1==",
    });
    const window = {
      timeMin: daysFromNow(-30),
      timeMax: daysFromNow(90),
      singleEvents: "true",
      showDeleted: "true",
      maxAttendees: "100",
    };
    expect(calendar.requests.map(({ params }) => params)).toEqual([
      expect.objectContaining(window),
      expect.objectContaining({ ...window, pageToken: "google-page-2" }),
    ]);
    expect(calendar.requests[0].params).not.toHaveProperty("pageToken");
  });

  it("asks Google only for the fields that capture reads, without following redirects", async () => {
    const calendar = createFakeCalendar({
      pagesByToken: { first: { nextSyncToken: "sync-1" } },
    });

    const result = await buildReader(calendar).readPage(buildRequest());

    expect(expectPage(result).items).toEqual([]);
    const [{ url, params, authorization, redirect }] = calendar.requests;
    expect(url.origin + url.pathname).toBe(
      "https://www.googleapis.com/calendar/v3/calendars/primary/events",
    );
    expect(params.fields).toBe(
      "timeZone,nextPageToken,nextSyncToken,items(id,recurringEventId,status,visibility,updated,recurrence,summary,htmlLink,hangoutLink,start,end,conferenceData(entryPoints(entryPointType,uri)),organizer(email,self),attendees(email,self,resource,responseStatus),attendeesOmitted)",
    );
    expect(authorization).toBe(`Bearer ${INITIAL_TOKEN}`);
    expect(redirect).toBe("error");
  });

  it.each([
    [
      "another calendar",
      {
        selection: {
          gmail: { labelIds: ["INBOX"] },
          calendar: { calendarId: "team@example.invalid" },
        },
      },
    ],
    [
      "a Gmail stream",
      { stream: { ...buildRequest().stream, source: "gmail" as const } },
    ],
  ])(
    "reads only the primary calendar: refuses %s without a request",
    async (_name, overrides) => {
      const calendar = createFakeCalendar({});

      const result = await buildReader(calendar).readPage(
        buildRequest(overrides),
      );

      expect(result).toEqual({ ok: false, reason: "provider_unavailable" });
      expect(calendar.requests).toEqual([]);
    },
  );

  it("emits the longest page token that the cursor store can hold", async () => {
    const googleToken = "p".repeat(LONGEST_GOOGLE_PAGE_TOKEN);
    const calendar = createFakeCalendar({
      pagesByToken: {
        first: { nextPageToken: googleToken },
        [googleToken]: { nextSyncToken: "sync-1" },
      },
    });
    const reader = buildReader(calendar);

    const { nextPageToken } = expectPage(await reader.readPage(buildRequest()));
    const last = await reader.readPage(
      buildRequest({ pageToken: nextPageToken }),
    );

    expect(nextPageToken).toHaveLength(MAX_TOKEN_LENGTH);
    expect(expectPage(last).checkpoint).toBe("sync-1");
  });
});

describe("later runs", () => {
  it("a later run with the sync token alone returns moved, declined, and cancelled meetings and drops events beyond 400 days", async () => {
    const moved = buildMeeting("moved", {
      start: { dateTime: daysFromNow(200), timeZone: "UTC" },
      end: { dateTime: daysFromNow(200.5), timeZone: "UTC" },
    });
    const declined = buildMeeting("declined", {
      attendees: [
        {
          email: "owner@example.invalid",
          self: true,
          responseStatus: "declined",
        },
      ],
    });
    const cancelled = { id: "cancelled", status: "cancelled" };
    const calendar = createFakeCalendar({
      pagesByToken: {
        first: { nextSyncToken: "sync-1" },
        "sync-1": {
          items: [
            moved,
            buildMeeting("too-far", {
              start: { dateTime: daysFromNow(401), timeZone: "UTC" },
            }),
            buildMeeting("too-far-all-day", { start: { date: "2028-04-20" } }),
          ],
          nextPageToken: "changes-2",
        },
        "changes-2": {
          items: [declined, cancelled],
          nextSyncToken: "sync-2",
        },
      },
    });
    const reader = buildReader(calendar);
    const { checkpoint } = expectPage(await reader.readPage(buildRequest()));

    const first = expectPage(
      await reader.readPage(buildRequest({ checkpoint })),
    );
    const last = expectPage(
      await reader.readPage(
        buildRequest({ checkpoint, pageToken: first.nextPageToken }),
      ),
    );

    expect([...first.items, ...last.items]).toEqual([
      { providerItemId: "moved", payload: moved },
      { providerItemId: "declined", payload: declined },
      { providerItemId: "cancelled", payload: cancelled },
    ]);
    expect(first.checkpoint).toBeNull();
    expect(last).toMatchObject({ nextPageToken: null, checkpoint: "sync-2" });
    const laterParams = calendar.requests.slice(1).map(({ params }) => params);
    expect(laterParams).toEqual([
      expect.objectContaining({ syncToken: "sync-1", singleEvents: "true" }),
      expect.objectContaining({ syncToken: "sync-1", pageToken: "changes-2" }),
    ]);
    for (const params of laterParams) {
      expect(params).not.toHaveProperty("timeMin");
      expect(params).not.toHaveProperty("timeMax");
    }
  });

  type LimitCase = {
    name: string;
    start: { dateTime?: string; date?: string; timeZone?: string };
    startsAt: string;
    calendarZone?: string;
  };

  it.each<LimitCase>([
    {
      name: "an all-day start in a calendar behind UTC",
      start: { date: "2028-02-05" },
      calendarZone: "America/Los_Angeles",
      startsAt: "2028-02-05T08:00:00Z",
    },
    {
      name: "an all-day start in a calendar ahead of UTC",
      start: { date: "2028-02-06" },
      calendarZone: "Asia/Tokyo",
      startsAt: "2028-02-05T15:00:00Z",
    },
    {
      name: "an all-day start in daylight saving time",
      start: { date: "2028-07-01" },
      calendarZone: "America/Los_Angeles",
      startsAt: "2028-07-01T07:00:00Z",
    },
    {
      name: "an all-day start whose midnight the clocks skip",
      start: { date: "2028-09-03" },
      calendarZone: "America/Santiago",
      startsAt: "2028-09-03T04:00:00Z",
    },
    {
      name: "a local time in the event's own zone",
      start: { dateTime: "2028-02-05T00:00:00", timeZone: "Asia/Tokyo" },
      calendarZone: "America/Los_Angeles",
      startsAt: "2028-02-04T15:00:00Z",
    },
    {
      name: "a local time without a zone of its own",
      start: { dateTime: "2028-02-05T00:00:00" },
      calendarZone: "America/Los_Angeles",
      startsAt: "2028-02-05T08:00:00Z",
    },
    {
      name: "a local time that the clocks repeat",
      start: { dateTime: "2028-11-05T01:30:00" },
      calendarZone: "America/Los_Angeles",
      startsAt: "2028-11-05T08:30:00Z",
    },
    {
      name: "a time with its own offset",
      start: {
        dateTime: "2028-02-05T00:00:00-08:00",
        timeZone: "America/Los_Angeles",
      },
      calendarZone: "Asia/Tokyo",
      startsAt: "2028-02-05T08:00:00Z",
    },
    {
      name: "an all-day start, at its earliest, when the calendar zone is missing",
      start: { date: "2028-02-05" },
      startsAt: "2028-02-04T10:00:00Z",
    },
    {
      name: "a local time, at its earliest, when its zone is unknown",
      start: { dateTime: "2028-02-05T00:00:00", timeZone: "Synthetic/Zone" },
      calendarZone: "America/Los_Angeles",
      startsAt: "2028-02-04T10:00:00Z",
    },
  ])(
    "keeps $name at 400 days and drops it one millisecond beyond",
    async ({ start, calendarZone, startsAt }) => {
      const calendar = createFakeCalendar({
        pagesByToken: {
          "sync-1": {
            timeZone: calendarZone,
            items: [buildMeeting("edge", { start })],
            nextSyncToken: "sync-2",
          },
        },
      });
      const readAt = async (now: Date) => {
        const result = await buildReader(calendar, {
          now: () => now,
        }).readPage(buildRequest({ checkpoint: "sync-1" }));
        return expectPage(result).items.map((item) => item.providerItemId);
      };
      const limitMs = Date.parse(startsAt) - 400 * DAY_MS;

      const atLimit = await readAt(new Date(limitMs));
      const beyondLimit = await readAt(new Date(limitMs - 1));

      expect(atLimit).toEqual(["edge"]);
      expect(beyondLimit).toEqual([]);
    },
  );

  it.each([
    ["in the year 0", { date: "0000-12-30" }],
    ["that is not a date", { date: "soon" }],
    ["that is empty", {}],
  ])("keeps a cancelled meeting with a start %s", async (_name, start) => {
    const cancelled = { id: "cancelled", status: "cancelled", start };
    const calendar = createFakeCalendar({
      pagesByToken: {
        "sync-1": {
          timeZone: "America/Los_Angeles",
          items: [cancelled],
          nextSyncToken: "sync-2",
        },
      },
    });

    const result = await buildReader(calendar).readPage(
      buildRequest({ checkpoint: "sync-1" }),
    );

    expect(expectPage(result).items).toEqual([
      { providerItemId: "cancelled", payload: cancelled },
    ]);
  });

  it("an expired sync token returns cursor_expired and the next read restarts the first-run window", async () => {
    const calendar = createFakeCalendar({
      pagesByToken: { first: { nextSyncToken: "sync-2" } },
      expiredSyncTokens: ["sync-1"],
    });
    const restartedAt = new Date(NOW.getTime() + 10 * DAY_MS);
    const reader = buildReader(calendar, { now: () => restartedAt });

    const expired = await reader.readPage(
      buildRequest({ checkpoint: "sync-1" }),
    );
    const restarted = await reader.readPage(buildRequest());

    expect(expired).toEqual({ ok: false, reason: "cursor_expired" });
    expect(expectPage(restarted).checkpoint).toBe("sync-2");
    expect(calendar.requests[1].params).toMatchObject({
      timeMin: daysFromNow(-30, restartedAt),
      timeMax: daysFromNow(90, restartedAt),
    });
    expect(calendar.requests[1].params).not.toHaveProperty("syncToken");
  });
});

describe("failures", () => {
  type FailureCase = {
    name: string;
    respond: NonNullable<FakeCalendar["respond"]>;
    expected: Omit<Extract<ReadPageResult, { ok: false }>, "ok">;
    request?: Partial<ReadPageRequest>;
  };

  const rateLimited = { reason: "rate_limited" } as const;
  const revoked = { reason: "access_revoked" } as const;
  const unavailable = { reason: "provider_unavailable" } as const;
  const expired = { reason: "cursor_expired" } as const;
  const answer = (body: object) => () => Response.json(body);

  it.each<FailureCase>([
    {
      name: "410",
      respond: () => googleError(410, "fullSyncRequired"),
      request: { checkpoint: "sync-1" },
      expected: expired,
    },
    {
      name: "400 to a page token",
      respond: () => googleError(400, "invalid"),
      request: { checkpoint: "sync-1", pageToken: "stale" },
      expected: expired,
    },
    {
      name: "429 with a delay",
      respond: () =>
        googleError(429, "rateLimitExceeded", { "Retry-After": "120" }),
      expected: { ...rateLimited, retryAfterSeconds: 120 },
    },
    {
      name: "429 with a date",
      respond: () =>
        googleError(429, "rateLimitExceeded", {
          "Retry-After": new Date(NOW.getTime() + 90_000).toUTCString(),
        }),
      expected: { ...rateLimited, retryAfterSeconds: 90 },
    },
    {
      name: "429 without a retry time",
      respond: () => googleError(429),
      expected: rateLimited,
    },
    {
      name: "429 with an unreadable retry time",
      respond: () =>
        googleError(429, "rateLimitExceeded", { "Retry-After": "soon" }),
      expected: rateLimited,
    },
    ...[
      "rateLimitExceeded",
      "userRateLimitExceeded",
      "quotaExceeded",
      "dailyLimitExceeded",
    ].map((reason) => ({
      name: `403 ${reason}`,
      respond: () => googleError(403, reason, { "Retry-After": "30" }),
      expected: { ...rateLimited, retryAfterSeconds: 30 },
    })),
    {
      name: "403 for another reason",
      respond: () => googleError(403, "insufficientPermissions"),
      expected: revoked,
    },
    ...[400, 404, 500, 503].map((status) => ({
      name: String(status),
      respond: () => googleError(status),
      expected: unavailable,
    })),
    {
      name: "a timeout",
      respond: hangUntilAborted,
      expected: unavailable,
    },
    {
      name: "a network error",
      respond: () => Promise.reject(new TypeError(PRIVATE_MARKER)),
      expected: unavailable,
    },
    {
      name: "invalid JSON",
      respond: () => new Response(PRIVATE_MARKER),
      expected: unavailable,
    },
    {
      name: "an event without an id",
      respond: answer({
        items: [{ status: "confirmed" }],
        nextSyncToken: "sync-1",
      }),
      expected: unavailable,
    },
    {
      name: "a last page without a sync token",
      respond: answer({ items: [] }),
      expected: unavailable,
    },
    {
      name: "a sync token the cursor store would refuse",
      respond: answer({ nextSyncToken: "not storable" }),
      expected: unavailable,
    },
    {
      name: "a page token too long for the cursor store",
      respond: answer({
        nextPageToken: "p".repeat(LONGEST_GOOGLE_PAGE_TOKEN + 1),
      }),
      expected: unavailable,
    },
  ])(
    "returns $expected.reason for $name",
    async ({ respond, request, expected }) => {
      const calendar = createFakeCalendar({ respond });

      const result = await buildReader(calendar, { timeoutMs: 20 }).readPage(
        buildRequest(request),
      );

      expect(result).toEqual({ ok: false, ...expected });
      expect(calendar.requests).toHaveLength(1);
    },
  );

  it("returns cursor_expired for an unreadable first-run page token without a request", async () => {
    const calendar = createFakeCalendar({});

    const result = await buildReader(calendar).readPage(
      buildRequest({ pageToken: "garbled" }),
    );

    expect(result).toEqual({ ok: false, reason: "cursor_expired" });
    expect(calendar.requests).toEqual([]);
  });

  it("a 401 recovers after one refresh", async () => {
    const calendar = createFakeCalendar({
      pagesByToken: { first: { nextSyncToken: "sync-1" } },
      rejectedAccessTokens: [INITIAL_TOKEN],
    });

    const result = await buildReader(calendar).readPage(buildRequest());

    expect(expectPage(result).checkpoint).toBe("sync-1");
    const [rejected, retried] = calendar.requests;
    expect(retried.url.href).toBe(rejected.url.href);
    expect(retried.authorization).toBe(`Bearer ${REFRESHED_TOKEN}`);
  });

  it("returns access_revoked when Google also refuses the refreshed token", async () => {
    const calendar = createFakeCalendar({
      rejectedAccessTokens: [INITIAL_TOKEN, REFRESHED_TOKEN],
    });

    const result = await buildReader(calendar).readPage(buildRequest());

    expect(result).toEqual({ ok: false, reason: "access_revoked" });
    expect(calendar.requests.map(({ authorization }) => authorization)).toEqual(
      [`Bearer ${INITIAL_TOKEN}`, `Bearer ${REFRESHED_TOKEN}`],
    );
  });

  it.each<[GoogleConsentErrorCode, string]>([
    ["reconnect_required", "access_revoked"],
    ["capability_missing", "access_revoked"],
    ["connection_missing", "access_revoked"],
    ["connection_disconnected", "access_revoked"],
    ["account_not_designated", "access_revoked"],
    ["provider_unavailable", "provider_unavailable"],
    ["storage_error", "provider_unavailable"],
  ])("when access fails with %s, returns %s", async (code, reason) => {
    const calendar = createFakeCalendar({});
    const getAccess = () => Promise.reject(new GoogleConsentError(code));

    const result = await buildReader(calendar, { getAccess }).readPage(
      buildRequest(),
    );

    expect(result).toEqual({ ok: false, reason });
    expect(calendar.requests).toEqual([]);
  });
});

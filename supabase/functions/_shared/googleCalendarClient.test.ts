import { resolveMeetingWindow } from "./calendarTime.ts";
import { createGoogleCalendarClient } from "./googleCalendarClient.ts";
import { GoogleConsentError } from "./googleConsent.ts";

const ACCOUNT_ID = "a".repeat(64);
const EVENT_ID = "synthetic0event";
const ETAG = '"3181161784712000"';
const STALE_TOKEN = "synthetic-access-1";
const REFRESHED_TOKEN = "synthetic-access-2";
const PRIVATE_MARKER = "synthetic private agenda";
const RANGE = {
  timeMin: "2027-03-01T00:00:00Z",
  timeMax: "2027-03-15T00:00:00Z",
};
const BUSY = {
  start: "2027-03-02T15:00:00-05:00",
  end: "2027-03-02T15:30:00-05:00",
};
const WINDOW = resolveMeetingWindow({
  start: "2027-03-15T10:00",
  end: "2027-03-15T10:30",
  timeZone: "America/New_York",
});
const EVENT_TIMES = {
  start: {
    dateTime: "2027-03-15T10:00:00-04:00",
    timeZone: "America/New_York",
  },
  end: { dateTime: "2027-03-15T10:30:00-04:00", timeZone: "America/New_York" },
};
const NEW_EVENT = {
  ...WINDOW,
  eventId: EVENT_ID,
  title: "Intro call",
  guestEmails: ["guest@example.invalid"],
  addMeet: true,
};
const GOOGLE_EVENT = {
  id: EVENT_ID,
  etag: ETAG,
  status: "confirmed",
  updated: "2027-03-01T00:00:00.000Z",
  hangoutLink: "https://meet.google.com/abc-defg-hij",
  ...EVENT_TIMES,
};

type Answer = Response | ((init: RequestInit) => Response | Promise<Response>);

const googleError = (status: number, reason = "backendError") =>
  Response.json(
    { error: { code: status, message: PRIVATE_MARKER, errors: [{ reason }] } },
    { status },
  );

const lostAnswer = (): never => {
  throw new TypeError("connection reset");
};

const hangUntilAborted = ({ signal }: RequestInit) =>
  new Promise<Response>((_resolve, reject) => {
    signal?.addEventListener("abort", () => reject(signal.reason));
  });

const connect = (...answers: Answer[]) => {
  const requests: {
    method: string | undefined;
    path: string;
    params: Record<string, string>;
    headers: Headers;
    redirect: RequestInit["redirect"];
    body: unknown;
  }[] = [];
  const client = createGoogleCalendarClient({
    getAccess: async (_accountId, rejectedAccessToken) =>
      rejectedAccessToken === STALE_TOKEN ? REFRESHED_TOKEN : STALE_TOKEN,
    fetch: async (input, init = {}) => {
      const url = new URL(String(input));
      requests.push({
        method: init.method,
        path: url.pathname,
        params: Object.fromEntries(url.searchParams),
        headers: new Headers(init.headers),
        redirect: init.redirect,
        body: init.body && JSON.parse(String(init.body)),
      });
      const answer = answers[requests.length - 1];
      if (!answer) throw new Error("unexpected request");
      return typeof answer === "function" ? answer(init) : answer;
    },
    timeoutMs: 20,
  });
  return { client, requests };
};

type Client = ReturnType<typeof connect>["client"];

const READS: [string, (client: Client) => Promise<unknown>][] = [
  ["readFreeBusy", (client) => client.readFreeBusy(ACCOUNT_ID, RANGE)],
  [
    "listBusyIntervals",
    (client) => client.listBusyIntervals(ACCOUNT_ID, RANGE),
  ],
];
const WRITES: [string, (client: Client) => Promise<unknown>][] = [
  ["insertEvent", (client) => client.insertEvent(ACCOUNT_ID, NEW_EVENT)],
  [
    "patchEvent",
    (client) => client.patchEvent(ACCOUNT_ID, EVENT_ID, ETAG, WINDOW),
  ],
  ["deleteEvent", (client) => client.deleteEvent(ACCOUNT_ID, EVENT_ID, ETAG)],
];
const GET: (typeof WRITES)[number] = [
  "getEvent",
  (client) => client.getEvent(ACCOUNT_ID, EVENT_ID),
];

const withPrivateFields = (fields: object) => ({
  ...fields,
  summary: PRIVATE_MARKER,
  title: PRIVATE_MARKER,
  description: PRIVATE_MARKER,
  location: PRIVATE_MARKER,
  organizer: { email: "owner@example.invalid", displayName: PRIVATE_MARKER },
  attendees: [{ email: "guest@example.invalid", comment: PRIVATE_MARKER }],
});

describe("availability", () => {
  it("returns only the start and end of free/busy answers", async () => {
    const { client, requests } = connect(
      Response.json({
        ...withPrivateFields({}),
        calendars: {
          primary: withPrivateFields({ busy: [withPrivateFields(BUSY)] }),
        },
      }),
    );

    expect(await client.readFreeBusy(ACCOUNT_ID, RANGE)).toEqual([BUSY]);
    expect(requests).toMatchObject([
      {
        method: "POST",
        path: "/calendar/v3/freeBusy",
        body: { ...RANGE, items: [{ id: "primary" }] },
      },
    ]);
  });

  it("returns only the start and end of busy events, from every page", async () => {
    const secondBusy = {
      start: "2027-03-03T15:00:00Z",
      end: "2027-03-03T16:00:00Z",
    };
    const toEvent = ({ start, end }: typeof BUSY, fields = {}) =>
      withPrivateFields({
        start: { dateTime: start, timeZone: PRIVATE_MARKER },
        end: { dateTime: end },
        ...fields,
      });
    const { client, requests } = connect(
      Response.json({
        ...withPrivateFields({ nextPageToken: "page-2" }),
        items: [
          toEvent(BUSY),
          toEvent(BUSY, { status: "cancelled" }),
          toEvent(BUSY, { transparency: "transparent" }),
        ],
      }),
      Response.json({ items: [toEvent(secondBusy, { status: "tentative" })] }),
    );

    expect(await client.listBusyIntervals(ACCOUNT_ID, RANGE)).toEqual([
      BUSY,
      secondBusy,
    ]);
    expect(requests.map(({ params }) => params)).toEqual([
      expect.objectContaining({
        ...RANGE,
        singleEvents: "true",
        fields: "timeZone,nextPageToken,items(start,end,status,transparency)",
      }),
      expect.objectContaining({ ...RANGE, pageToken: "page-2" }),
    ]);
  });

  it.each([
    [
      "America/New_York",
      "2027-03-14",
      "2027-03-15",
      "2027-03-14T05:00:00.000Z",
      "2027-03-15T04:00:00.000Z",
    ],
    [
      // The clocks skip midnight here, so the day starts at 01:00.
      "Africa/Cairo",
      "2027-04-30",
      "2027-05-01",
      "2027-04-29T22:00:00.000Z",
      "2027-04-30T21:00:00.000Z",
    ],
  ])(
    "reads an all-day event as the whole day in %s",
    async (timeZone, startDate, endDate, start, end) => {
      const { client } = connect(
        Response.json({
          timeZone,
          items: [{ start: { date: startDate }, end: { date: endDate } }],
        }),
      );

      expect(await client.listBusyIntervals(ACCOUNT_ID, RANGE)).toEqual([
        { start, end },
      ]);
    },
  );

  it.each([
    {
      name: "in the zone of the event",
      calendarZone: "America/New_York",
      start: { dateTime: "2027-03-04T09:00:00", timeZone: "Asia/Tokyo" },
      end: { dateTime: "2027-03-04T09:30:00", timeZone: "Asia/Tokyo" },
      busy: ["2027-03-04T00:00:00.000Z", "2027-03-04T00:30:00.000Z"],
    },
    {
      name: "with a different zone for each bound",
      calendarZone: "UTC",
      start: { dateTime: "2027-03-04T09:00:00", timeZone: "America/New_York" },
      end: { dateTime: "2027-03-04T09:00:00", timeZone: "America/Los_Angeles" },
      busy: ["2027-03-04T14:00:00.000Z", "2027-03-04T17:00:00.000Z"],
    },
    {
      name: "in the zone of the calendar when the event names none",
      calendarZone: "Asia/Tokyo",
      start: { dateTime: "2027-03-04T09:00:00" },
      end: { dateTime: "2027-03-04T09:30:00" },
      busy: ["2027-03-04T00:00:00.000Z", "2027-03-04T00:30:00.000Z"],
    },
    {
      name: "across the hour that the clocks skip",
      calendarZone: "UTC",
      start: { dateTime: "2027-03-14T01:30:00", timeZone: "America/New_York" },
      end: { dateTime: "2027-03-14T02:30:00", timeZone: "America/New_York" },
      busy: ["2027-03-14T06:30:00.000Z", "2027-03-14T07:30:00.000Z"],
    },
    {
      // 01:45 before the clocks go back, then 01:15 after it.
      name: "as busy for all of a repeated hour that it could mean",
      calendarZone: "UTC",
      start: { dateTime: "2027-11-07T01:45:00", timeZone: "America/New_York" },
      end: { dateTime: "2027-11-07T01:15:00", timeZone: "America/New_York" },
      busy: ["2027-11-07T05:45:00.000Z", "2027-11-07T06:15:00.000Z"],
    },
  ])(
    "reads local times $name",
    async ({ calendarZone, start, end, busy: [busyStart, busyEnd] }) => {
      const { client } = connect(
        Response.json({
          timeZone: calendarZone,
          items: [withPrivateFields({ start, end })],
        }),
      );

      expect(await client.listBusyIntervals(ACCOUNT_ID, RANGE)).toEqual([
        { start: busyStart, end: busyEnd },
      ]);
    },
  );

  it.each([
    ["no zone", {}],
    ["an unknown zone", { timeZone: "Mars/Olympus" }],
  ])("is unavailable when a local time has %s", async (_case, zone) => {
    const time = { dateTime: "2027-03-04T09:00:00", ...zone };
    const { client } = connect(
      Response.json({ items: [{ start: time, end: time }] }),
    );

    await expect(
      client.listBusyIntervals(ACCOUNT_ID, RANGE),
    ).rejects.toMatchObject({ code: "calendar_unavailable" });
  });

  it("does not report free time when Google's answer is incomplete", async () => {
    const calendarError = { errors: [{ reason: "notFound" }], busy: [] };
    const freeBusy = connect(
      Response.json({ calendars: { primary: calendarError } }),
    );
    const list = connect(Response.json({ items: [{ status: "confirmed" }] }));
    const code = "calendar_unavailable";

    await expect(
      freeBusy.client.readFreeBusy(ACCOUNT_ID, RANGE),
    ).rejects.toMatchObject({ code });
    await expect(
      list.client.listBusyIntervals(ACCOUNT_ID, RANGE),
    ).rejects.toMatchObject({ code });
  });

  describe.each(READS)("%s", (_name, read) => {
    it.each([
      [403, "insufficientPermissions", "calendar_access_revoked"],
      [403, "rateLimitExceeded", "calendar_rate_limited"],
      [429, "rateLimitExceeded", "calendar_rate_limited"],
      [500, "backendError", "calendar_unavailable"],
    ])(
      "turns %i %s into %s without Google's text",
      async (status, reason, code) => {
        const { client } = connect(googleError(status, reason));
        const error = await read(client).catch((error) => error);

        expect(error).toMatchObject({ code });
        expect(String(error)).not.toContain(PRIVATE_MARKER);
      },
    );

    it("is unavailable when the answer is lost", async () => {
      await expect(read(connect(lostAnswer).client)).rejects.toMatchObject({
        code: "calendar_unavailable",
      });
    });
  });
});

describe("writes", () => {
  it("creates an event under its own ID, with a Meet link and invitations", async () => {
    const { client, requests } = connect(Response.json(GOOGLE_EVENT));

    expect(await client.insertEvent(ACCOUNT_ID, NEW_EVENT)).toEqual({
      outcome: "created",
      event: GOOGLE_EVENT,
    });
    expect(requests).toMatchObject([
      {
        method: "POST",
        path: "/calendar/v3/calendars/primary/events",
        params: { sendUpdates: "all", conferenceDataVersion: "1" },
        redirect: "error",
      },
    ]);
    expect(requests[0].body).toEqual({
      id: EVENT_ID,
      summary: "Intro call",
      ...EVENT_TIMES,
      attendees: [{ email: "guest@example.invalid" }],
      conferenceData: {
        createRequest: {
          requestId: EVENT_ID,
          conferenceSolutionKey: { type: "hangoutsMeet" },
        },
      },
    });
  });

  it("asks for no conference without a Meet link", async () => {
    const { client, requests } = connect(Response.json(GOOGLE_EVENT));
    await client.insertEvent(ACCOUNT_ID, { ...NEW_EVENT, addMeet: false });

    expect(requests[0].params).not.toHaveProperty("conferenceDataVersion");
    expect(requests[0].body).not.toHaveProperty("conferenceData");
  });

  it("reports an event ID that exists, so the caller can read the event back", async () => {
    const { client, requests } = connect(
      googleError(409, "duplicate"),
      Response.json(GOOGLE_EVENT),
    );

    expect(await client.insertEvent(ACCOUNT_ID, NEW_EVENT)).toEqual({
      outcome: "conflict",
    });
    expect(await client.getEvent(ACCOUNT_ID, EVENT_ID)).toEqual({
      outcome: "found",
      event: GOOGLE_EVENT,
    });
    expect(requests[1]).toMatchObject({
      method: "GET",
      path: `/calendar/v3/calendars/primary/events/${EVENT_ID}`,
    });
  });

  it("moves and cancels only the version that the caller read", async () => {
    const { client, requests } = connect(
      Response.json(GOOGLE_EVENT),
      new Response(null, { status: 204 }),
    );

    expect(
      await client.patchEvent(ACCOUNT_ID, EVENT_ID, ETAG, WINDOW),
    ).toMatchObject({ outcome: "updated", event: { id: EVENT_ID } });
    expect(await client.deleteEvent(ACCOUNT_ID, EVENT_ID, ETAG)).toEqual({
      outcome: "deleted",
    });
    expect(requests.map(({ method }) => method)).toEqual(["PATCH", "DELETE"]);
    expect(requests[0].body).toEqual(EVENT_TIMES);
    for (const { path, params, headers } of requests) {
      expect(path).toBe(`/calendar/v3/calendars/primary/events/${EVENT_ID}`);
      expect(params.sendUpdates).toBe("all");
      expect(headers.get("If-Match")).toBe(ETAG);
    }
  });

  it.each(["", "*", '"1"\r\nX-Header: 1'])(
    "never sends a change with the etag %j",
    async (etag) => {
      const { client, requests } = connect();
      const refusal = { code: "invalid_request" };

      await expect(
        client.patchEvent(ACCOUNT_ID, EVENT_ID, etag, WINDOW),
      ).rejects.toMatchObject(refusal);
      await expect(
        client.deleteEvent(ACCOUNT_ID, EVENT_ID, etag),
      ).rejects.toMatchObject(refusal);
      expect(requests).toEqual([]);
    },
  );

  it("never sends an event ID that changes the path", async () => {
    const { client, requests } = connect();

    await expect(
      client.getEvent(ACCOUNT_ID, "../../other"),
    ).rejects.toMatchObject({ code: "invalid_request" });
    expect(requests).toEqual([]);
  });

  describe.each(WRITES.slice(1))("%s", (_name, write) => {
    it.each([
      [412, "precondition_failed"],
      [404, "not_found"],
      [410, "not_found"],
    ])("turns %i into %s", async (status, outcome) => {
      const { client } = connect(googleError(status));

      expect(await write(client)).toEqual({ outcome });
    });
  });

  describe.each([...WRITES, GET])("%s", (_name, call) => {
    it.each<[string, Answer]>([
      ["a timeout", hangUntilAborted],
      ["a lost connection", lostAnswer],
      ["a 408", googleError(408)],
      ["a 500", googleError(500)],
      ["a 503", googleError(503)],
    ])("is unknown after %s, and does not try again", async (_case, answer) => {
      const { client, requests } = connect(
        typeof answer === "function" ? answer : answer.clone(),
      );

      expect(await call(client)).toEqual({ outcome: "unknown" });
      expect(requests).toHaveLength(1);
    });

    it.each([
      [400, "invalid", "google_rejected"],
      [403, "forbidden", "google_forbidden"],
      [403, "quotaExceeded", "rate_limited"],
      [429, "rateLimitExceeded", "rate_limited"],
    ])("is rejected after %i %s", async (status, reason, failureCode) => {
      const { client } = connect(googleError(status, reason));

      expect(await call(client)).toEqual({ outcome: "rejected", failureCode });
    });

    it("refreshes a refused token once", async () => {
      const recovered = connect(googleError(401), Response.json(GOOGLE_EVENT));
      const refused = connect(googleError(401), googleError(401));

      expect(await call(recovered.client)).not.toMatchObject({
        outcome: "rejected",
      });
      expect(
        recovered.requests.map(({ headers }) => headers.get("Authorization")),
      ).toEqual([`Bearer ${STALE_TOKEN}`, `Bearer ${REFRESHED_TOKEN}`]);
      expect(await call(refused.client)).toEqual({
        outcome: "rejected",
        failureCode: "access_revoked",
      });
      expect(refused.requests).toHaveLength(2);
    });
  });

  it.each(WRITES.slice(0, 2))(
    "%s is unknown when a success cannot be read or names another event",
    async (_name, write) => {
      for (const body of ["not json", "{}", { ...GOOGLE_EVENT, id: "other" }]) {
        const { client } = connect(
          new Response(typeof body === "string" ? body : JSON.stringify(body)),
        );

        expect(await write(client)).toEqual({ outcome: "unknown" });
      }
    },
  );

  it("sends nothing when the account gave no access", async () => {
    const refusal = new GoogleConsentError("capability_missing");
    const fetch = vi.fn();
    const client = createGoogleCalendarClient({
      getAccess: () => Promise.reject(refusal),
      fetch,
    });

    await expect(client.insertEvent(ACCOUNT_ID, NEW_EVENT)).rejects.toBe(
      refusal,
    );
    expect(fetch).not.toHaveBeenCalled();
  });
});

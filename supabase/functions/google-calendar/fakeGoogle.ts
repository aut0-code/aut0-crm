export const MARKER = "SYNTH-SENSITIVE";

export const FREE_BUSY = "POST /calendar/v3/freeBusy";
export const LIST_EVENTS = "GET /calendar/v3/calendars/primary/events";
export const INSERT_EVENT = "POST /calendar/v3/calendars/primary/events";
export const GET_EVENT = "GET /calendar/v3/calendars/primary/events/";
export const PATCH_EVENT = "PATCH /calendar/v3/calendars/primary/events/";
export const DELETE_EVENT = "DELETE /calendar/v3/calendars/primary/events/";

export const RANGE = {
  timeMin: "2027-03-01T00:00:00Z",
  timeMax: "2027-03-15T00:00:00Z",
};
export const CALLER_BUSY = [
  { start: "2027-03-02T15:00:00Z", end: "2027-03-02T15:30:00Z" },
  { start: "2027-03-04T09:00:00Z", end: "2027-03-04T10:00:00Z" },
];
export const TEAMMATE_BUSY = [
  { start: "2027-03-03T09:00:00-05:00", end: "2027-03-03T10:00:00-05:00" },
];

const sensitive = {
  id: `${MARKER}-event`,
  summary: `${MARKER} title`,
  description: `${MARKER} agenda`,
  attendees: [{ email: `${MARKER}@example.invalid` }],
};

const toEvent = ({ start, end }: { start: string; end: string }) => ({
  ...sensitive,
  status: "confirmed",
  start: { dateTime: start },
  end: { dateTime: end },
});

const answerFreeBusy = () =>
  Response.json({
    ...sensitive,
    calendars: {
      primary: {
        busy: CALLER_BUSY.toReversed().map((time) => ({
          ...sensitive,
          ...time,
        })),
      },
    },
  });

const answerEvents = () =>
  Response.json({
    ...sensitive,
    timeZone: "America/New_York",
    items: [
      ...TEAMMATE_BUSY.map(toEvent),
      { ...toEvent(CALLER_BUSY[0]), status: "cancelled" },
      { ...toEvent(CALLER_BUSY[1]), transparency: "transparent" },
    ],
  });

export type RecordedRequest = {
  owner: string;
  capability: string;
  call: string;
  query: Record<string, string>;
  ifMatch: string | null;
  body: unknown;
};

type FakeEvent = Record<string, unknown> & { id: string };

export type NewEvent = {
  id: string;
  summary: string;
  start: { dateTime: string; timeZone: string };
  end: { dateTime: string; timeZone: string };
  attendees: { email: string }[];
  conferenceData?: { createRequest: { requestId: string } };
};

const MINUTE_MS = 60 * 1000;
const toVersion = (version: number) => ({
  etag: `"${version}"`,
  updated: new Date(
    Date.parse("2026-12-01T10:00:00.000Z") + (version - 1) * MINUTE_MS,
  ).toISOString(),
});

const toStoredEvent = (
  { conferenceData, attendees, ...event }: NewEvent,
  owner: string,
): FakeEvent => ({
  ...event,
  ...toVersion(1),
  status: "confirmed",
  htmlLink: "https://www.google.com/calendar/event?eid=c3ludGhldGlj",
  organizer: { email: owner, self: true },
  attendees: attendees.map(({ email }) => ({
    email,
    responseStatus: "needsAction",
  })),
  ...(conferenceData && {
    hangoutLink: "https://meet.google.com/abc-defg-hij",
  }),
});

export type Intercept = (
  call: string,
  answer: () => Response,
) => Response | Promise<Response>;

export const createFakeGoogle = (
  failingOwners: readonly string[],
  intercept: Intercept = (_call, answer) => answer(),
) => {
  const requests: RecordedRequest[] = [];
  const events = new Map<string, FakeEvent>();
  const insertEvent = (event: NewEvent, owner: string) => {
    if (events.has(event.id)) return new Response("{}", { status: 409 });
    events.set(event.id, toStoredEvent(event, owner));
    return Response.json(events.get(event.id));
  };
  const readEvent = (id: string) =>
    events.has(id)
      ? Response.json(events.get(id))
      : new Response("{}", { status: 404 });
  const changeEvent = (id: string, changes: Record<string, unknown>) => {
    const event = events.get(id);
    if (!event) throw new Error(`no such event: ${id}`);
    const version = Number(String(event.etag).slice(1, -1)) + 1;
    events.set(id, { ...event, ...changes, ...toVersion(version) });
  };
  const changeIfMatching = (
    id: string,
    ifMatch: string | null,
    change: () => Response,
  ) => {
    const event = events.get(id);
    if (!event) return new Response("{}", { status: 404 });
    if (event.etag !== ifMatch) return new Response("{}", { status: 412 });
    if (event.status === "cancelled") {
      return new Response("{}", { status: 410 });
    }
    return change();
  };
  const fakeFetch: typeof fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const call = `${init.method} ${url.pathname}`;
    const headers = new Headers(init.headers);
    const ifMatch = headers.get("If-Match");
    const [, capability = "", owner = ""] =
      headers.get("Authorization")?.split(" ") ?? [];
    requests.push({
      owner,
      capability,
      call,
      query: Object.fromEntries(url.searchParams),
      ifMatch,
      body: init.body && JSON.parse(String(init.body)),
    });
    if (failingOwners.includes(owner)) return new Response("", { status: 500 });
    if (call === FREE_BUSY) return answerFreeBusy();
    if (call === LIST_EVENTS) return answerEvents();
    if (call === INSERT_EVENT) {
      return intercept(call, () =>
        insertEvent(JSON.parse(String(init.body)), owner),
      );
    }
    if (call.startsWith(GET_EVENT)) {
      return intercept(call, () => readEvent(call.slice(GET_EVENT.length)));
    }
    if (call.startsWith(PATCH_EVENT)) {
      const id = call.slice(PATCH_EVENT.length);
      return intercept(call, () =>
        changeIfMatching(id, ifMatch, () => {
          changeEvent(id, JSON.parse(String(init.body)));
          return readEvent(id);
        }),
      );
    }
    if (call.startsWith(DELETE_EVENT)) {
      const id = call.slice(DELETE_EVENT.length);
      return intercept(call, () =>
        changeIfMatching(id, ifMatch, () => {
          changeEvent(id, { status: "cancelled" });
          return new Response(null, { status: 204 });
        }),
      );
    }
    throw new Error(`unexpected request: ${call}`);
  };
  return { requests, events, changeEvent, fakeFetch };
};

export const interceptFirst = (
  prefix: string,
  change: Intercept,
): Intercept => {
  let isFirst = true;
  return (call, answer) => {
    if (!call.startsWith(prefix) || !isFirst) return answer();
    isFirst = false;
    return change(call, answer);
  };
};

export const interceptFirstInsert = (change: Intercept): Intercept =>
  interceptFirst(INSERT_EVENT, change);

export const loseRequest = () => {
  throw new TypeError("synthetic connection loss");
};

export const loseAnswer: Intercept = (_call, answer) => {
  answer();
  return loseRequest();
};

export const refuse = () => new Response("{}", { status: 403 });

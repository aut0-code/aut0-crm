import { z } from "../_vendor/esm/zod.js";
import { isQuotaError, UTC_OFFSET_SUFFIX } from "./calendarReader.ts";
import { toInstant, type MeetingWindow } from "./calendarTime.ts";
import {
  CalendarWriteError,
  type CalendarWriteErrorCode,
} from "./calendarWriteError.ts";
import { GoogleConsentError } from "./googleConsent.ts";

const CALENDAR_API_URL = "https://www.googleapis.com/calendar/v3";
const EVENTS_PATH = "/calendars/primary/events";
const BUSY_FIELDS =
  "timeZone,nextPageToken,items(start,end,status,transparency)";
const EVENT_FIELDS =
  "id,etag,recurringEventId,status,visibility,updated,summary,htmlLink,hangoutLink,start,end,conferenceData(entryPoints(entryPointType,uri)),organizer(email,self),attendees(email,self,resource,responseStatus),attendeesOmitted";
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_BUSY_PAGES = 10;
const REQUEST_TIMEOUT_STATUS = 408;
const EVENT_ID = /^[A-Za-z0-9_-]{5,1024}$/;
// Google would let an empty or "*" If-Match overwrite any version of the event.
const ETAG = /^"[\x21\x23-\x7e]{1,254}"$/;

export type GoogleCalendarClientDeps = {
  /**
   * Throws a `GoogleConsentError` when the account gave no access.
   * `rejectedAccessToken` is a token that Google just refused, so it must not be
   * returned again.
   */
  getAccess: (
    accountId: string,
    rejectedAccessToken?: string,
  ) => Promise<string>;
  fetch: typeof fetch;
  timeoutMs?: number;
};

export type BusyInterval = { start: string; end: string };
export type TimeRange = { timeMin: string; timeMax: string };

export type NewCalendarEvent = MeetingWindow & {
  eventId: string;
  title: string;
  guestEmails: readonly string[];
  addMeet: boolean;
};

const instantSchema = z.iso.datetime({ offset: true });
const freeBusySchema = z.object({
  calendars: z.object({
    primary: z.object({
      errors: z.array(z.unknown()).max(0).optional(),
      busy: z.array(z.object({ start: instantSchema, end: instantSchema })),
    }),
  }),
});
const busyTimeSchema = z.object({
  dateTime: z.iso.datetime({ offset: true, local: true }).optional(),
  date: z.iso.date().optional(),
  timeZone: z.string().optional(),
});
const busyPageSchema = z.object({
  timeZone: z.string().optional(),
  nextPageToken: z.string().optional(),
  items: z
    .array(
      z.object({
        status: z.string().optional(),
        transparency: z.string().optional(),
        start: busyTimeSchema.optional(),
        end: busyTimeSchema.optional(),
      }),
    )
    .default([]),
});

const googleEventSchema = z.looseObject({
  id: z.string().regex(EVENT_ID),
  etag: z.string().regex(ETAG),
  status: z.string().optional(),
  updated: z.string().optional(),
});

/** Also holds the other EVENT_FIELDS as Google sent them, unchecked. */
export type GoogleCalendarEvent = z.infer<typeof googleEventSchema>;

/** Google refused the request, so nothing changed. */
type Rejected = {
  outcome: "rejected";
  failureCode:
    "access_revoked" | "google_forbidden" | "rate_limited" | "google_rejected";
};
/** Google's answer was lost, so the event must be read before anything is tried again. */
type Unknown = { outcome: "unknown" };

export type InsertEventResult =
  | { outcome: "created"; event: GoogleCalendarEvent }
  | { outcome: "conflict" }
  | Rejected
  | Unknown;
export type GetEventResult =
  | { outcome: "found"; event: GoogleCalendarEvent }
  | { outcome: "not_found" }
  | Rejected
  | Unknown;
export type PatchEventResult =
  | { outcome: "updated"; event: GoogleCalendarEvent }
  | { outcome: "precondition_failed" | "not_found" }
  | Rejected
  | Unknown;
export type DeleteEventResult =
  | { outcome: "deleted" | "precondition_failed" | "not_found" }
  | Rejected
  | Unknown;

type GoogleRequest = {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  path: string;
  params?: Record<string, string>;
  body?: unknown;
  etag?: string;
};
type GoogleResponse = { status: number; body: string };

const parseJson = <T>(schema: z.ZodType<T>, text: string): T | undefined => {
  try {
    return schema.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
};

const toFailureCode = ({
  status,
  body,
}: GoogleResponse): Rejected["failureCode"] => {
  if (status === 429 || (status === 403 && isQuotaError(body))) {
    return "rate_limited";
  }
  if (status === 401) return "access_revoked";
  return status === 403 ? "google_forbidden" : "google_rejected";
};

const isRefusal = ({ status }: GoogleResponse): boolean =>
  status >= 400 && status < 500 && status !== REQUEST_TIMEOUT_STATUS;

const toFailure = (response: GoogleResponse | null): Rejected | Unknown =>
  response && isRefusal(response)
    ? { outcome: "rejected", failureCode: toFailureCode(response) }
    : { outcome: "unknown" };

const READ_ERRORS = {
  access_revoked: "calendar_access_revoked",
  google_forbidden: "calendar_access_revoked",
  rate_limited: "calendar_rate_limited",
  google_rejected: "calendar_unavailable",
} as const satisfies Record<Rejected["failureCode"], CalendarWriteErrorCode>;

const toReadError = (response: GoogleResponse | null): CalendarWriteError => {
  const failure = toFailure(response);
  return new CalendarWriteError(
    failure.outcome === "rejected"
      ? READ_ERRORS[failure.failureCode]
      : "calendar_unavailable",
  );
};

const requestToken = async (
  getAccess: GoogleCalendarClientDeps["getAccess"],
  ...args: Parameters<GoogleCalendarClientDeps["getAccess"]>
): Promise<string> => {
  try {
    return await getAccess(...args);
  } catch (error) {
    throw error instanceof GoogleConsentError
      ? error
      : new CalendarWriteError("calendar_unavailable");
  }
};

/** Null when Google's answer was lost. */
const send = async (
  { method, path, params, body, etag }: GoogleRequest,
  accessToken: string,
  { fetch, timeoutMs = DEFAULT_TIMEOUT_MS }: GoogleCalendarClientDeps,
): Promise<GoogleResponse | null> => {
  const url = new URL(`${CALENDAR_API_URL}${path}`);
  url.search = new URLSearchParams(params).toString();
  try {
    const response = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(body !== undefined && { "Content-Type": "application/json" }),
        ...(etag !== undefined && { "If-Match": etag }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    return { status: response.status, body: await response.text() };
  } catch {
    return null;
  }
};

const sendWithRefresh = async (
  accountId: string,
  request: GoogleRequest,
  deps: GoogleCalendarClientDeps,
): Promise<GoogleResponse | null> => {
  const accessToken = await requestToken(deps.getAccess, accountId);
  const response = await send(request, accessToken, deps);
  if (response?.status !== 401) return response;
  const refreshedToken = await requestToken(
    deps.getAccess,
    accountId,
    accessToken,
  );
  return send(request, refreshedToken, deps);
};

const toEventPath = (eventId: string): string => {
  if (!EVENT_ID.test(eventId)) throw new CalendarWriteError("invalid_request");
  return `${EVENTS_PATH}/${eventId}`;
};

const toEventTimes = ({ start, end }: MeetingWindow) => ({
  start: { dateTime: start.dateTime, timeZone: start.timeZone },
  end: { dateTime: end.dateTime, timeZone: end.timeZone },
});

const toMissingOrFailure = (
  response: GoogleResponse | null,
): { outcome: "not_found" } | Rejected | Unknown =>
  response?.status === 404 || response?.status === 410
    ? { outcome: "not_found" }
    : toFailure(response);

const readEvent = (
  response: GoogleResponse | null,
  eventId: string,
): GoogleCalendarEvent | undefined => {
  if (response?.status !== 200 && response?.status !== 201) return undefined;
  const event = parseJson(googleEventSchema, response.body);
  return event?.id === eventId ? event : undefined;
};

const toBusyTime = (
  time: z.infer<typeof busyTimeSchema> | undefined,
  calendarTimeZone: string | undefined,
  occurrence: "first" | "last",
): string => {
  const { dateTime, date, timeZone = calendarTimeZone } = time ?? {};
  if (dateTime && UTC_OFFSET_SUFFIX.test(dateTime)) return dateTime;
  try {
    if (dateTime && timeZone) return toInstant(dateTime, timeZone, occurrence);
    if (date && calendarTimeZone) {
      return toInstant(`${date}T00:00:00`, calendarTimeZone);
    }
  } catch {
    // Falls through: a time that cannot be read must not look free.
  }
  throw new CalendarWriteError("calendar_unavailable");
};

/**
 * Talks to the primary calendar of one account. The busy reads return times only,
 * and throw when Google does not answer in full. The event calls return an outcome,
 * and each change asks Google to tell the guests.
 */
export const createGoogleCalendarClient = (deps: GoogleCalendarClientDeps) => {
  const readBusyPage = async <T>(
    accountId: string,
    request: GoogleRequest,
    schema: z.ZodType<T>,
  ): Promise<T> => {
    const response = await sendWithRefresh(accountId, request, deps);
    if (response?.status !== 200) throw toReadError(response);
    const page = parseJson(schema, response.body);
    if (!page) throw new CalendarWriteError("calendar_unavailable");
    return page;
  };

  const changeEvent = (
    accountId: string,
    eventId: string,
    etag: string,
    change: Pick<GoogleRequest, "method" | "params" | "body">,
  ): Promise<GoogleResponse | null> => {
    if (!ETAG.test(etag)) throw new CalendarWriteError("invalid_request");
    return sendWithRefresh(
      accountId,
      {
        ...change,
        path: toEventPath(eventId),
        params: { sendUpdates: "all", ...change.params },
        etag,
      },
      deps,
    );
  };

  return {
    async readFreeBusy(
      accountId: string,
      { timeMin, timeMax }: TimeRange,
    ): Promise<BusyInterval[]> {
      const { calendars } = await readBusyPage(
        accountId,
        {
          method: "POST",
          path: "/freeBusy",
          body: { timeMin, timeMax, items: [{ id: "primary" }] },
        },
        freeBusySchema,
      );
      return calendars.primary.busy;
    },

    async listBusyIntervals(
      accountId: string,
      { timeMin, timeMax }: TimeRange,
    ): Promise<BusyInterval[]> {
      const intervals: BusyInterval[] = [];
      let pageToken: string | undefined;
      for (let page = 0; page < MAX_BUSY_PAGES; page++) {
        const { items, timeZone, nextPageToken } = await readBusyPage(
          accountId,
          {
            method: "GET",
            path: EVENTS_PATH,
            params: {
              singleEvents: "true",
              maxResults: "2500",
              timeMin,
              timeMax,
              fields: BUSY_FIELDS,
              ...(pageToken && { pageToken }),
            },
          },
          busyPageSchema,
        );
        intervals.push(
          ...items
            .filter(
              ({ status, transparency }) =>
                status !== "cancelled" && transparency !== "transparent",
            )
            .map(({ start, end }) => ({
              start: toBusyTime(start, timeZone, "first"),
              // The last one, so that no part of a repeated hour looks free.
              end: toBusyTime(end, timeZone, "last"),
            })),
        );
        if (!nextPageToken) return intervals;
        pageToken = nextPageToken;
      }
      throw new CalendarWriteError("calendar_unavailable");
    },

    async insertEvent(
      accountId: string,
      { eventId, title, guestEmails, addMeet, ...window }: NewCalendarEvent,
    ): Promise<InsertEventResult> {
      if (!EVENT_ID.test(eventId)) {
        throw new CalendarWriteError("invalid_request");
      }
      const response = await sendWithRefresh(
        accountId,
        {
          method: "POST",
          path: EVENTS_PATH,
          params: {
            sendUpdates: "all",
            fields: EVENT_FIELDS,
            ...(addMeet && { conferenceDataVersion: "1" }),
          },
          body: {
            id: eventId,
            summary: title,
            ...toEventTimes(window),
            attendees: guestEmails.map((email) => ({ email })),
            ...(addMeet && {
              conferenceData: {
                createRequest: {
                  requestId: eventId,
                  conferenceSolutionKey: { type: "hangoutsMeet" },
                },
              },
            }),
          },
        },
        deps,
      );
      const event = readEvent(response, eventId);
      if (event) return { outcome: "created", event };
      return response?.status === 409
        ? { outcome: "conflict" }
        : toFailure(response);
    },

    async getEvent(
      accountId: string,
      eventId: string,
    ): Promise<GetEventResult> {
      const response = await sendWithRefresh(
        accountId,
        {
          method: "GET",
          path: toEventPath(eventId),
          params: { fields: EVENT_FIELDS },
        },
        deps,
      );
      const event = readEvent(response, eventId);
      return event ? { outcome: "found", event } : toMissingOrFailure(response);
    },

    async patchEvent(
      accountId: string,
      eventId: string,
      etag: string,
      window: MeetingWindow,
    ): Promise<PatchEventResult> {
      const response = await changeEvent(accountId, eventId, etag, {
        method: "PATCH",
        params: { fields: EVENT_FIELDS },
        body: toEventTimes(window),
      });
      const event = readEvent(response, eventId);
      if (event) return { outcome: "updated", event };
      return response?.status === 412
        ? { outcome: "precondition_failed" }
        : toMissingOrFailure(response);
    },

    async deleteEvent(
      accountId: string,
      eventId: string,
      etag: string,
    ): Promise<DeleteEventResult> {
      const response = await changeEvent(accountId, eventId, etag, {
        method: "DELETE",
      });
      if (response?.status === 204 || response?.status === 200) {
        return { outcome: "deleted" };
      }
      return response?.status === 412
        ? { outcome: "precondition_failed" }
        : toMissingOrFailure(response);
    },
  };
};

export type GoogleCalendarClient = ReturnType<
  typeof createGoogleCalendarClient
>;

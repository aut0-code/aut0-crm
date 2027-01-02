import { z } from "../_vendor/esm/zod.js";
import {
  getGoogleAccess,
  GoogleConsentError,
  type GoogleConsentDeps,
} from "./googleConsent.ts";
import type {
  GoogleSyncReader,
  ReadPageRequest,
  ReadPageResult,
  SyncPosition,
} from "./googleSync.ts";

const EVENTS_URL =
  "https://www.googleapis.com/calendar/v3/calendars/primary/events";
const DEFAULT_TIMEOUT_MS = 10_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const FIRST_RUN_PAST_MS = 30 * DAY_MS;
const FIRST_RUN_AHEAD_MS = 90 * DAY_MS;
const MAX_AHEAD_MS = 400 * DAY_MS;
export const UTC_OFFSET_SUFFIX = /(?:Z|[+-]\d{2}:?\d{2})$/i;
// UTC+14, where a local time comes first. It stands in for a zone that is missing
// or unknown, so that no meeting within the limit is dropped.
const EARLIEST_TIME_ZONE = "Etc/GMT-14";
const EVENT_FIELDS =
  "id,recurringEventId,status,visibility,updated,recurrence,summary,htmlLink,hangoutLink,start,end,conferenceData(entryPoints(entryPointType,uri)),organizer(email,self),attendees(email,self,resource,responseStatus),attendeesOmitted";
const LIST_PARAMS = {
  singleEvents: "true",
  showDeleted: "true",
  maxAttendees: "100",
  maxResults: "250",
  fields: `timeZone,nextPageToken,nextSyncToken,items(${EVENT_FIELDS})`,
};
const MAX_TOKEN_LENGTH = 1024;
const CURSOR_CHARACTERS = /^[A-Za-z0-9._~+/=-]+$/;
const FIRST_RUN_PAGE_TOKEN = /^(\d{13})\.(\d{13})\.(.+)$/;
const QUOTA_REASONS = [
  "rateLimitExceeded",
  "userRateLimitExceeded",
  "quotaExceeded",
  "dailyLimitExceeded",
];
const REVOKED_CONSENT_CODES = [
  "reconnect_required",
  "capability_missing",
  "connection_missing",
  "connection_disconnected",
  "account_not_designated",
];

const eventTimeSchema = z.object({
  dateTime: z.string().optional(),
  date: z.string().optional(),
  timeZone: z.string().optional(),
});
const organizerSchema = z.object({
  email: z.string().optional(),
  self: z.boolean().optional(),
});
const conferenceDataSchema = z.object({
  entryPoints: z
    .array(
      z.object({
        entryPointType: z.string().optional(),
        uri: z.string().optional(),
      }),
    )
    .optional(),
});
const eventSchema = z.object({
  id: z.string().min(1).max(1024),
  recurringEventId: z.string().optional(),
  status: z.string().optional(),
  visibility: z.string().optional(),
  updated: z.string().optional(),
  recurrence: z.array(z.string()).optional(),
  summary: z.string().optional(),
  htmlLink: z.string().optional(),
  hangoutLink: z.string().optional(),
  start: eventTimeSchema.optional(),
  end: eventTimeSchema.optional(),
  conferenceData: conferenceDataSchema.optional(),
  organizer: organizerSchema.optional(),
  attendees: z
    .array(
      organizerSchema.extend({
        resource: z.boolean().optional(),
        responseStatus: z.string().optional(),
      }),
    )
    .optional(),
  attendeesOmitted: z.boolean().optional(),
});
const eventListSchema = z.object({
  timeZone: z.string().optional(),
  items: z.array(eventSchema).default([]),
  nextPageToken: z.string().optional(),
  nextSyncToken: z.string().optional(),
});
const errorSchema = z.object({
  error: z.object({ errors: z.array(z.object({ reason: z.string() })) }),
});

type CalendarEvent = z.infer<typeof eventSchema>;
type EventList = z.infer<typeof eventListSchema>;
type ReadFailure = Omit<Extract<ReadPageResult, { ok: false }>, "ok">;
type CalendarResponse = { status: number; headers: Headers; body: string };
type FirstRunPosition = {
  minMs: number;
  maxMs: number;
  googlePageToken: string | null;
};

export type CalendarReaderDeps = {
  /**
   * Returns an access token for the `read_calendar` capability, and throws a
   * `GoogleConsentError` when there is none. `rejectedAccessToken` is a token that
   * Google just refused, so it must not be returned again.
   */
  getAccess: (
    accountId: string,
    rejectedAccessToken?: string,
  ) => Promise<string>;
  fetch: typeof fetch;
  now: () => Date;
  timeoutMs?: number;
};

export const calendarAccess =
  (consentDeps: GoogleConsentDeps): CalendarReaderDeps["getAccess"] =>
  async (accountId, rejectedAccessToken) => {
    const { accessToken } = await getGoogleAccess(
      accountId,
      "read_calendar",
      consentDeps,
      { rejectedAccessToken },
    );
    return accessToken;
  };

class CalendarReadError extends Error {
  readonly failure: ReadFailure;

  constructor(failure: ReadFailure) {
    super(failure.reason);
    this.failure = failure;
  }
}

const fail = (reason: ReadFailure["reason"]) =>
  new CalendarReadError({ reason });

const parseJson = <T>(schema: z.ZodType<T>, text: string): T | undefined => {
  try {
    return schema.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
};

const toRetryAfterSeconds = (
  value: string | null,
  now: Date,
): number | undefined => {
  if (!value) return undefined;
  if (/^\d+$/.test(value)) return Number(value);
  const seconds = Math.ceil((Date.parse(value) - now.getTime()) / 1000);
  return Number.isNaN(seconds) ? undefined : Math.max(seconds, 0);
};

export const isQuotaError = (body: string): boolean =>
  parseJson(errorSchema, body)?.error.errors.some(({ reason }) =>
    QUOTA_REASONS.includes(reason),
  ) ?? false;

const toReadError = (
  { status, headers, body }: CalendarResponse,
  hasPageToken: boolean,
  now: Date,
): CalendarReadError => {
  if (status === 429 || (status === 403 && isQuotaError(body))) {
    const retryAfterSeconds = toRetryAfterSeconds(
      headers.get("Retry-After"),
      now,
    );
    return new CalendarReadError({
      reason: "rate_limited",
      ...(retryAfterSeconds !== undefined && { retryAfterSeconds }),
    });
  }
  if (status === 401 || status === 403) return fail("access_revoked");
  // Google answers 400 to a page token that it no longer accepts.
  if (status === 410 || (status === 400 && hasPageToken)) {
    return fail("cursor_expired");
  }
  return fail("provider_unavailable");
};

const requestToken = async (
  getAccess: CalendarReaderDeps["getAccess"],
  ...args: Parameters<CalendarReaderDeps["getAccess"]>
): Promise<string> => {
  try {
    return await getAccess(...args);
  } catch (error) {
    const isRevoked =
      error instanceof GoogleConsentError &&
      REVOKED_CONSENT_CODES.includes(error.code);
    throw fail(isRevoked ? "access_revoked" : "provider_unavailable");
  }
};

const send = async (
  url: URL,
  accessToken: string,
  { fetch, timeoutMs = DEFAULT_TIMEOUT_MS }: CalendarReaderDeps,
): Promise<CalendarResponse> => {
  try {
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    const { status, headers } = response;
    return { status, headers, body: await response.text() };
  } catch {
    throw fail("provider_unavailable");
  }
};

const listEvents = async (
  accountId: string,
  params: Record<string, string>,
  googlePageToken: string | null,
  deps: CalendarReaderDeps,
): Promise<EventList> => {
  const url = new URL(EVENTS_URL);
  url.search = new URLSearchParams({
    ...LIST_PARAMS,
    ...params,
    ...(googlePageToken !== null && { pageToken: googlePageToken }),
  }).toString();

  const accessToken = await requestToken(deps.getAccess, accountId);
  const firstResponse = await send(url, accessToken, deps);
  const response =
    firstResponse.status === 401
      ? await send(
          url,
          await requestToken(deps.getAccess, accountId, accessToken),
          deps,
        )
      : firstResponse;

  if (response.status !== 200) {
    throw toReadError(response, googlePageToken !== null, deps.now());
  }
  const list = parseJson(eventListSchema, response.body);
  if (!list) throw fail("provider_unavailable");
  return list;
};

const toStorableToken = (token: string | undefined): string => {
  if (
    !token ||
    token.length > MAX_TOKEN_LENGTH ||
    !CURSOR_CHARACTERS.test(token)
  ) {
    throw fail("provider_unavailable");
  }
  return token;
};

const buildOffsetFormat = (timeZone: string): Intl.DateTimeFormat => {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone,
      timeZoneName: "longOffset",
    });
  } catch {
    return buildOffsetFormat(EARLIEST_TIME_ZONE);
  }
};

const toUtcMs = (localTime: string, timeZone: string): number => {
  const localMs = Date.parse(`${localTime}Z`);
  if (Number.isNaN(localMs)) return NaN;
  const format = buildOffsetFormat(timeZone);
  const atOffsetOf = (instantMs: number): number => {
    const zoneName = format
      .formatToParts(instantMs)
      .find(({ type }) => type === "timeZoneName")?.value;
    // "GMT-08:00", "GMT" at UTC, or "GMT-07:52:58" in the distant past.
    return Date.parse(`${localTime}${zoneName?.slice(3, 9) || "Z"}`);
  };
  // The clocks can change near a local time. One that they repeat is its first
  // instant, and one that they skip moves forward by the skipped time.
  const before = atOffsetOf(localMs - DAY_MS);
  const after = atOffsetOf(localMs + DAY_MS);
  return [before, after].find((ms) => atOffsetOf(ms) === ms) ?? before;
};

const toStartMs = (
  { dateTime, date, timeZone }: NonNullable<CalendarEvent["start"]>,
  calendarTimeZone = EARLIEST_TIME_ZONE,
): number => {
  if (dateTime && UTC_OFFSET_SUFFIX.test(dateTime)) return Date.parse(dateTime);
  if (dateTime) return toUtcMs(dateTime, timeZone ?? calendarTimeZone);
  return date ? toUtcMs(`${date}T00:00:00`, calendarTimeZone) : NaN;
};

const isSyncable = (
  { recurrence, start }: CalendarEvent,
  calendarTimeZone: string | undefined,
  now: Date,
): boolean => {
  if (recurrence) return false;
  // A start that cannot be read is NaN, which keeps the event.
  return !(
    start && toStartMs(start, calendarTimeZone) > now.getTime() + MAX_AHEAD_MS
  );
};

const toPage = (
  { timeZone, items, nextPageToken, nextSyncToken }: EventList,
  toPageToken: (googlePageToken: string) => string,
  now: Date,
): ReadPageResult => {
  const position: SyncPosition = nextPageToken
    ? {
        nextPageToken: toStorableToken(toPageToken(nextPageToken)),
        checkpoint: null,
      }
    : { nextPageToken: null, checkpoint: toStorableToken(nextSyncToken) };
  return {
    ok: true,
    items: items
      .filter((event) => isSyncable(event, timeZone, now))
      .map((event) => ({ providerItemId: event.id, payload: event })),
    ...position,
  };
};

const toFirstRunPosition = (
  pageToken: string | null,
  now: Date,
): FirstRunPosition => {
  if (pageToken === null) {
    return {
      minMs: now.getTime() - FIRST_RUN_PAST_MS,
      maxMs: now.getTime() + FIRST_RUN_AHEAD_MS,
      googlePageToken: null,
    };
  }
  const match = FIRST_RUN_PAGE_TOKEN.exec(pageToken);
  if (!match) throw fail("cursor_expired");
  const [, minMs, maxMs, googlePageToken] = match;
  return { minMs: Number(minMs), maxMs: Number(maxMs), googlePageToken };
};

const readCalendarPage = async (
  { stream, selection, checkpoint, pageToken }: ReadPageRequest,
  deps: CalendarReaderDeps,
): Promise<ReadPageResult> => {
  if (
    stream.source !== "calendar" ||
    selection.calendar.calendarId !== "primary"
  ) {
    throw fail("provider_unavailable");
  }
  const now = deps.now();

  if (checkpoint !== null) {
    // Google refuses a time window together with a sync token.
    const list = await listEvents(
      stream.accountId,
      { syncToken: checkpoint },
      pageToken,
      deps,
    );
    return toPage(list, (token) => token, now);
  }

  const { minMs, maxMs, googlePageToken } = toFirstRunPosition(pageToken, now);
  const list = await listEvents(
    stream.accountId,
    {
      timeMin: new Date(minMs).toISOString(),
      timeMax: new Date(maxMs).toISOString(),
    },
    googlePageToken,
    deps,
  );
  return toPage(list, (token) => `${minMs}.${maxMs}.${token}`, now);
};

/**
 * Reads the primary calendar: meetings from 30 days back to 90 days ahead on a
 * first run, then those changed since the checkpoint. Page tokens carry the first
 * run's window, because Google needs the same window on every page.
 */
export const createCalendarReader = (
  deps: CalendarReaderDeps,
): GoogleSyncReader => ({
  async readPage(request) {
    try {
      return await readCalendarPage(request, deps);
    } catch (error) {
      if (error instanceof CalendarReadError) {
        return { ok: false, ...error.failure };
      }
      throw error;
    }
  },
});

import { z } from "../_vendor/esm/zod.js";
import { captureCalendarPage } from "./calendarCapture.ts";
import { toKey } from "./calendarGuestList.ts";
import {
  CalendarWriteError,
  type CalendarWriteErrorCode,
} from "./calendarWriteError.ts";
import type { CalendarActor, CalendarWriterDeps } from "./calendarWriter.ts";
import type {
  GoogleCalendarEvent,
  InsertEventResult,
} from "./googleCalendarClient.ts";
import { GOOGLE_CAPABILITIES } from "./googleCapabilities.ts";
import { sha256Hex } from "./googleSync.ts";
import { holdMeetingForReview } from "./matchActivity.ts";

type Query = CalendarWriterDeps["query"];

// A claim can wait for three reads or changes, each sent twice and up to 10 seconds long.
export const STALE_PENDING_MS = 60 * 1000;

export const requestIdSchema = z.string().regex(/^\P{Cc}{1,128}$/u);

export type StoredMeetingView = {
  meetingId: number;
  version: number;
  startsAt: string;
  endsAt: string;
  timeZone: string | null;
  status: "confirmed" | "tentative" | "cancelled";
  title: string | null;
  meetUrl: string | null;
  calendarUrl: string | null;
};

export type WriteAccount = {
  accountId: string;
  accountEmail: string;
  fixtureRunId: string | null;
};

export const loadWriteAccount = async (
  { saleId, userId }: CalendarActor,
  query: Query,
): Promise<WriteAccount> => {
  const { rows } = await query(
    `select account.account_id as "accountId", account.account_email as "accountEmail",
       caller.fixture_run_id as "fixtureRunId"
     from public.sales as caller
     join public.crm_google_accounts as account
       on account.owner_sales_id = caller.id
       and account.fixture_run_id is not distinct from caller.fixture_run_id
     where caller.id = $1::bigint
       and caller.user_id = $2::uuid
       and not caller.disabled
       and account.status = 'connected'
       and $3::text = any (account.capabilities)
     order by account.account_id
     limit 1`,
    [saleId, userId, GOOGLE_CAPABILITIES.write_calendar],
  );
  const [account] = rows as WriteAccount[];
  if (!account) throw new CalendarWriteError("calendar_account_missing");
  return account;
};

export const loadMeetingView = async (
  column: "id" | "meeting_key",
  value: number | string | null,
  fixtureRunId: string | null,
  query: Query,
): Promise<StoredMeetingView | null> => {
  const { rows } = await query(
    `select id::float8 as "meetingId", source_version::float8 as version,
       (extract(epoch from starts_at) * 1000)::float8 as "startsAtMs",
       (extract(epoch from ends_at) * 1000)::float8 as "endsAtMs",
       time_zone as "timeZone", status, title, meet_url as "meetUrl", calendar_url as "calendarUrl"
     from public.crm_meetings
     where ${column} = $1 and fixture_run_id is not distinct from $2::text`,
    [value, fixtureRunId],
  );
  const [row] = rows as (Omit<StoredMeetingView, "startsAt" | "endsAt"> & {
    startsAtMs: number;
    endsAtMs: number;
  })[];
  if (!row) return null;
  const { startsAtMs, endsAtMs, ...meeting } = row;
  return {
    ...meeting,
    startsAt: new Date(startsAtMs).toISOString(),
    endsAt: new Date(endsAtMs).toISOString(),
  };
};

export type Claim = { id: number; claimedAtMs: number };

export type Failure = {
  /** Only `failed` lets the next call send the event again without reading it first. */
  state: "failed" | "unknown";
  failureCode: string;
  error: unknown;
};

export const LOST_ANSWER: Failure = {
  state: "unknown",
  failureCode: "google_unknown",
  error: null,
};

export const WRITE_ERRORS = {
  access_revoked: "calendar_access_revoked",
  google_forbidden: "calendar_write_rejected",
  rate_limited: "calendar_rate_limited",
  google_rejected: "calendar_write_rejected",
} as const satisfies Record<
  Extract<InsertEventResult, { outcome: "rejected" }>["failureCode"],
  CalendarWriteErrorCode
>;

// The client throws only when it has no access token, so Google did not run the request.
export const toNoAccess = (error: unknown) => ({
  outcome: "no_access" as const,
  error,
});

export const settleFailureOfLatestClaim = (
  { id, claimedAtMs }: Claim,
  { state, failureCode }: Failure,
  { query, now }: Pick<CalendarWriterDeps, "query" | "now">,
) =>
  query(
    `update crm_private.calendar_write_requests
     set state = $3, failure_code = $4, settled_at = to_timestamp($5::float8 / 1000)
     where id = $1::bigint and state = 'pending' and created_at = to_timestamp($2::float8 / 1000)`,
    [id, claimedAtMs, state, failureCode, now().getTime()],
  );

const organizerSchema = z.object({
  organizer: z.object({ self: z.boolean().optional() }).optional(),
});

// Google can leave the organizer out of a cancelled event. The app stores only events that it
// created on the account's own calendar, so the account organizes one that names nobody else.
const isOrganizedByAccount = (event: unknown): boolean => {
  const { data } = organizerSchema.safeParse(event);
  return (
    data !== undefined && (!data.organizer || data.organizer.self === true)
  );
};

type MissingEvent = { id: string; status: "cancelled"; etag?: undefined };

/** Stores the event as the next sync would. Run it in a transaction. */
export const storeGoogleEvent = async (
  event: GoogleCalendarEvent | MissingEvent,
  { userId }: CalendarActor,
  { accountId, accountEmail, fixtureRunId }: WriteAccount,
  {
    query,
    designatedAccounts,
  }: Pick<CalendarWriterDeps, "query" | "designatedAccounts">,
): Promise<StoredMeetingView | null> => {
  await query("select set_config('request.jwt.claims', $1, true)", [
    JSON.stringify({ sub: userId }),
  ]);
  const report = await captureCalendarPage(
    {
      stream: { accountEmail, accountId, source: "calendar" },
      events: [
        {
          providerItemId: event.id,
          eventKey: await sha256Hex(`${accountId}:calendar:${event.id}`),
          payload: event,
        },
      ],
      designatedAccounts: [...new Set([...designatedAccounts, accountEmail])],
      isOrganizer: isOrganizedByAccount(event),
    },
    query,
    holdMeetingForReview,
  );
  if (report.invalid > 0) throw new Error("The event could not be stored");

  const meetingKey = await toKey(event.id);
  if (event.etag !== undefined) {
    await query(
      `insert into crm_private.calendar_meeting_links
         (fixture_run_id, meeting_key, account_id, google_event_id, google_etag)
       values ($1, $2, $3, $4, $5)
       on conflict on constraint calendar_meeting_links_meeting_account_key do update
       set google_event_id = excluded.google_event_id, google_etag = excluded.google_etag,
         updated_at = now()`,
      [fixtureRunId, meetingKey, accountId, event.id, event.etag],
    );
  }
  return loadMeetingView("meeting_key", meetingKey, fixtureRunId, query);
};

export const settleSuccess = async (
  { id }: Claim,
  googleEventId: string,
  meeting: StoredMeetingView | null,
  { query, now }: Pick<CalendarWriterDeps, "query" | "now">,
) =>
  query(
    `update crm_private.calendar_write_requests
     set state = 'succeeded', failure_code = null, meeting_key = $2, meeting_id = $3::bigint,
       settled_at = to_timestamp($4::float8 / 1000)
     where id = $1::bigint`,
    [
      id,
      await toKey(googleEventId),
      meeting?.meetingId ?? null,
      now().getTime(),
    ],
  );

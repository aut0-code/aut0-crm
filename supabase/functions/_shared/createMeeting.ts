import { z } from "../_vendor/esm/zod.js";
import { captureCalendarPage } from "./calendarCapture.ts";
import { toKey } from "./calendarGuestList.ts";
import { resolveMeetingWindow } from "./calendarTime.ts";
import {
  CalendarWriteError,
  type CalendarWriteErrorCode,
} from "./calendarWriteError.ts";
import {
  deriveGoogleEventId,
  hashCalendarRequest,
  parseCalendarWriteMode,
  requireHumanActor,
  resolveGuestChannels,
  type CalendarActor,
  type CalendarWriterDeps,
} from "./calendarWriter.ts";
import type {
  GoogleCalendarClient,
  GoogleCalendarEvent,
  InsertEventResult,
  NewCalendarEvent,
} from "./googleCalendarClient.ts";
import { GOOGLE_CAPABILITIES } from "./googleCapabilities.ts";
import { sha256Hex } from "./googleSync.ts";
import { holdMeetingForReview } from "./matchActivity.ts";

type Query = CalendarWriterDeps["query"];

// A claim can wait for a read, an insert and another read, each sent twice and up to 10 seconds long.
const STALE_PENDING_MS = 60 * 1000;

const createMeetingSchema = z.object({
  requestId: z.string().regex(/^\P{Cc}{1,128}$/u),
  title: z.string(),
  start: z.string(),
  end: z.string(),
  timeZone: z.string(),
  guestContactIds: z.array(z.number()),
  addMeet: z.boolean(),
});
const titleSchema = z
  .string()
  .trim()
  .regex(/^\P{Cc}{1,200}$/u);

export type CreateMeetingInput = z.infer<typeof createMeetingSchema>;

export type StoredMeetingView = {
  meetingId: number;
  version: number;
  startsAt: string;
  endsAt: string;
  timeZone: string | null;
  title: string | null;
  meetUrl: string | null;
  calendarUrl: string | null;
};

export type CreateMeetingResult =
  /** The meeting is null when its record was deleted after it was created. */
  | { outcome: "succeeded"; meeting: StoredMeetingView | null }
  /** Google's answer was lost. The same request checks the event before it tries again. */
  | { outcome: "unknown" };

const parseCreateInput = (input: unknown) => {
  const { data } = createMeetingSchema.safeParse(input);
  if (!data) throw new CalendarWriteError("invalid_request");
  const title = titleSchema.safeParse(data.title).data;
  if (!title) throw new CalendarWriteError("invalid_title");
  return { ...data, title, window: resolveMeetingWindow(data) };
};

type WriteAccount = {
  accountId: string;
  accountEmail: string;
  fixtureRunId: string | null;
};

const loadWriteAccount = async (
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

const loadMeetingView = async (
  column: "id" | "meeting_key",
  value: number | string | null,
  fixtureRunId: string | null,
  query: Query,
): Promise<StoredMeetingView | null> => {
  const { rows } = await query(
    `select id::float8 as "meetingId", source_version::float8 as version,
       (extract(epoch from starts_at) * 1000)::float8 as "startsAtMs",
       (extract(epoch from ends_at) * 1000)::float8 as "endsAtMs",
       time_zone as "timeZone", title, meet_url as "meetUrl", calendar_url as "calendarUrl"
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

type CreateRequest = {
  actor: CalendarActor;
  account: WriteAccount;
  requestId: string;
  requestHash: string;
  guestEmailsHash: string;
  event: NewCalendarEvent;
};

type Claim = { id: number; claimedAtMs: number };

type ClaimResult =
  | { step: "insert"; claim: Claim }
  | { step: "reconcile"; claim: Claim; hasOriginalGuests: boolean }
  | { step: "replay"; meeting: StoredMeetingView | null };

type StoredRequest = {
  id: number;
  accountId: string;
  requestHash: string;
  guestEmailsHash: string | null;
  state: "pending" | "succeeded" | "failed" | "unknown";
  meetingId: number | null;
  createdAtMs: number;
};

const claimCreate = (
  {
    actor,
    account,
    requestId,
    requestHash,
    guestEmailsHash,
    event,
  }: CreateRequest,
  { transaction, now }: CalendarWriterDeps,
): Promise<ClaimResult> =>
  transaction(async (query) => {
    const claimedAtMs = now().getTime();
    const key = [account.fixtureRunId, actor.saleId, requestId];
    const inserted = await query(
      `insert into crm_private.calendar_write_requests
         (fixture_run_id, owner_sales_id, action, request_id, account_id, request_hash,
          guest_emails_hash, google_event_id, state, created_at)
       values ($1, $2::bigint, 'create', $3, $4, $5, $6, $7, 'pending', to_timestamp($8::float8 / 1000))
       on conflict on constraint calendar_write_requests_request_key do nothing
       returning id::float8 as id`,
      [
        ...key,
        account.accountId,
        requestHash,
        guestEmailsHash,
        event.eventId,
        claimedAtMs,
      ],
    );
    const [created] = inserted.rows as { id: number }[];
    if (created) {
      return { step: "insert", claim: { id: created.id, claimedAtMs } };
    }

    const { rows } = await query(
      `select id::float8 as id, account_id as "accountId", request_hash as "requestHash",
         guest_emails_hash as "guestEmailsHash", state, meeting_id::float8 as "meetingId",
         (extract(epoch from created_at) * 1000)::float8 as "createdAtMs"
       from crm_private.calendar_write_requests
       where fixture_run_id is not distinct from $1::text and owner_sales_id = $2::bigint
         and action = 'create' and request_id = $3
       for update`,
      key,
    );
    const [stored] = rows as StoredRequest[];
    if (
      stored.requestHash !== requestHash ||
      stored.accountId !== account.accountId
    ) {
      throw new CalendarWriteError("request_id_conflict");
    }
    if (stored.state === "succeeded") {
      const meeting = await loadMeetingView(
        "id",
        stored.meetingId,
        account.fixtureRunId,
        query,
      );
      return { step: "replay", meeting };
    }
    if (
      stored.state === "pending" &&
      claimedAtMs - stored.createdAtMs < STALE_PENDING_MS
    ) {
      throw new CalendarWriteError("calendar_write_in_progress");
    }
    const hasOriginalGuests = stored.guestEmailsHash === guestEmailsHash;
    if (stored.state === "failed" && !hasOriginalGuests) {
      throw new CalendarWriteError("guest_address_changed");
    }
    await query(
      `update crm_private.calendar_write_requests
       set state = 'pending', failure_code = null, settled_at = null,
         created_at = to_timestamp($2::float8 / 1000)
       where id = $1::bigint`,
      [stored.id, claimedAtMs],
    );
    const claim = { id: stored.id, claimedAtMs };
    return stored.state === "failed"
      ? { step: "insert", claim }
      : { step: "reconcile", claim, hasOriginalGuests };
  });

type Failure = {
  /** Only `failed` lets the next call send the event again without reading it first. */
  state: "failed" | "unknown";
  failureCode: string;
  error: unknown;
};
type Attempt = { event: GoogleCalendarEvent } | Failure;

const LOST_ANSWER: Failure = {
  state: "unknown",
  failureCode: "google_unknown",
  error: null,
};

const WRITE_ERRORS = {
  access_revoked: "calendar_access_revoked",
  google_forbidden: "calendar_write_rejected",
  rate_limited: "calendar_rate_limited",
  google_rejected: "calendar_write_rejected",
} as const satisfies Record<
  Extract<InsertEventResult, { outcome: "rejected" }>["failureCode"],
  CalendarWriteErrorCode
>;

// The client throws only when it has no access token, so Google did not run the request.
const toNoAccess = (error: unknown) => ({
  outcome: "no_access" as const,
  error,
});

const readCreatedEvent = async (
  calendar: GoogleCalendarClient,
  accountId: string,
  eventId: string,
): Promise<Attempt | null> => {
  const result = await calendar.getEvent(accountId, eventId).catch(toNoAccess);
  switch (result.outcome) {
    case "found":
      return result.event.status === "cancelled"
        ? {
            state: "failed",
            failureCode: "event_cancelled",
            error: new CalendarWriteError("calendar_write_rejected"),
          }
        : { event: result.event };
    case "not_found":
      return null;
    case "unknown":
      return LOST_ANSWER;
    case "rejected":
      return {
        state: "unknown",
        failureCode: result.failureCode,
        error: new CalendarWriteError(WRITE_ERRORS[result.failureCode]),
      };
    case "no_access":
      return {
        state: "unknown",
        failureCode: result.outcome,
        error: result.error,
      };
  }
};

const insertEventOnce = async (
  calendar: GoogleCalendarClient,
  accountId: string,
  event: NewCalendarEvent,
): Promise<Attempt> => {
  const result = await calendar.insertEvent(accountId, event).catch(toNoAccess);
  switch (result.outcome) {
    case "created":
      return { event: result.event };
    case "conflict":
      return (
        (await readCreatedEvent(calendar, accountId, event.eventId)) ??
        LOST_ANSWER
      );
    case "unknown":
      return LOST_ANSWER;
    case "rejected":
      return {
        state: "failed",
        failureCode: result.failureCode,
        error: new CalendarWriteError(WRITE_ERRORS[result.failureCode]),
      };
    case "no_access":
      return {
        state: "failed",
        failureCode: result.outcome,
        error: result.error,
      };
  }
};

// Nobody confirmed an invitation to the new address, so the event is not sent again.
const refuseChangedGuests = (): Failure => ({
  state: "unknown",
  failureCode: "guest_address_changed",
  error: new CalendarWriteError("guest_address_changed"),
});

const attemptCreate = async (
  claimed: Exclude<ClaimResult, { step: "replay" }>,
  { account: { accountId }, event }: CreateRequest,
  calendar: GoogleCalendarClient,
): Promise<Attempt> => {
  if (claimed.step === "reconcile") {
    const existing = await readCreatedEvent(calendar, accountId, event.eventId);
    if (existing) return existing;
    if (!claimed.hasOriginalGuests) return refuseChangedGuests();
  }
  return insertEventOnce(calendar, accountId, event);
};

const settleFailureOfLatestClaim = (
  { id, claimedAtMs }: Claim,
  { state, failureCode }: Failure,
  { query, now }: CalendarWriterDeps,
) =>
  query(
    `update crm_private.calendar_write_requests
     set state = $3, failure_code = $4, settled_at = to_timestamp($5::float8 / 1000)
     where id = $1::bigint and state = 'pending' and created_at = to_timestamp($2::float8 / 1000)`,
    [id, claimedAtMs, state, failureCode, now().getTime()],
  );

// If this fails, the claim stays pending, so that a later call reads the event from Google again.
const storeCreatedMeeting = (
  { id }: Claim,
  event: GoogleCalendarEvent,
  {
    actor,
    account: { accountId, accountEmail, fixtureRunId },
  }: Pick<CreateRequest, "actor" | "account">,
  { transaction, designatedAccounts, now }: CalendarWriterDeps,
): Promise<StoredMeetingView> =>
  transaction(async (query) => {
    await query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ sub: actor.userId }),
    ]);
    await captureCalendarPage(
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
      },
      query,
      holdMeetingForReview,
    );
    const meetingKey = await toKey(event.id);
    const meeting = await loadMeetingView(
      "meeting_key",
      meetingKey,
      fixtureRunId,
      query,
    );
    if (!meeting) throw new Error("The created meeting could not be stored");

    await query(
      `insert into crm_private.calendar_meeting_links
         (fixture_run_id, meeting_key, account_id, google_event_id, google_etag)
       values ($1, $2, $3, $4, $5)
       on conflict on constraint calendar_meeting_links_meeting_account_key do update
       set google_event_id = excluded.google_event_id, google_etag = excluded.google_etag,
         updated_at = now()`,
      [fixtureRunId, meetingKey, accountId, event.id, event.etag],
    );
    await query(
      `update crm_private.calendar_write_requests
       set state = 'succeeded', failure_code = null, meeting_key = $2, meeting_id = $3::bigint,
         settled_at = to_timestamp($4::float8 / 1000)
       where id = $1::bigint`,
      [id, meetingKey, meeting.meetingId, now().getTime()],
    );
    return meeting;
  });

/**
 * Creates a meeting on the caller's own calendar, invites the guests and stores it.
 * Any number of calls with the same request ID make one meeting.
 */
export const createMeeting = async (
  actor: unknown,
  input: unknown,
  deps: CalendarWriterDeps,
): Promise<CreateMeetingResult> => {
  const caller = requireHumanActor(actor);
  const mode = parseCalendarWriteMode(deps.getEnv);
  const { requestId, title, window, guestContactIds, addMeet } =
    parseCreateInput(input);
  const account = await loadWriteAccount(caller, deps.query);
  const { accountId, fixtureRunId } = account;
  const guests = await resolveGuestChannels(
    guestContactIds,
    mode,
    deps.query,
    fixtureRunId,
  );
  const guestEmails = guests.map(({ email }) => email);
  const request: CreateRequest = {
    actor: caller,
    account,
    requestId,
    requestHash: await hashCalendarRequest({
      action: "create",
      title,
      window,
      guestContactIds,
      addMeet,
    }),
    guestEmailsHash: await sha256Hex(JSON.stringify([...guestEmails].sort())),
    event: {
      ...window,
      eventId: await deriveGoogleEventId(accountId, requestId),
      title,
      guestEmails,
      addMeet,
    },
  };

  const claimed = await claimCreate(request, deps);
  if (claimed.step === "replay") {
    return { outcome: "succeeded", meeting: claimed.meeting };
  }
  const { claim } = claimed;
  const attempt = await attemptCreate(
    claimed,
    request,
    deps.calendarFor("write_calendar"),
  );
  if ("event" in attempt) {
    return {
      outcome: "succeeded",
      meeting: await storeCreatedMeeting(claim, attempt.event, request, deps),
    };
  }
  await settleFailureOfLatestClaim(claim, attempt, deps);
  if (attempt.error !== null) throw attempt.error;
  return { outcome: "unknown" };
};

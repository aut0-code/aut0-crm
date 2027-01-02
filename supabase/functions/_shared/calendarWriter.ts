import { z } from "../_vendor/esm/zod.js";
import {
  claimChange,
  type ClaimedChange,
  type LinkedMeeting,
} from "./calendarChangeClaim.ts";
import { resolveMeetingWindow, type MeetingWindow } from "./calendarTime.ts";
import { CalendarWriteError } from "./calendarWriteError.ts";
import {
  LOST_ANSWER,
  requestIdSchema,
  settleFailureOfLatestClaim,
  settleSuccess,
  storeGoogleEvent,
  toNoAccess,
  WRITE_ERRORS,
  type Failure,
  type StoredMeetingView,
  type WriteAccount,
} from "./calendarWriteStore.ts";
import type {
  BusyInterval,
  GoogleCalendarClient,
  GoogleCalendarEvent,
  TimeRange,
} from "./googleCalendarClient.ts";
import { GOOGLE_CAPABILITIES } from "./googleCapabilities.ts";
import { parseAccountEmail } from "./googleConsent.ts";
import { sha256Hex, type GoogleSyncSink } from "./googleSync.ts";
import { eventTimeSchema } from "./meetingStore.ts";
import type { HumanPrincipal } from "./principal.ts";

export * from "./calendarTime.ts";
export * from "./calendarWriteError.ts";
export type { StoredMeetingView } from "./calendarWriteStore.ts";
export * from "./googleCalendarClient.ts";

type Query = Parameters<GoogleSyncSink["processPage"]>[2];

const MAX_GUESTS = 10;
const TEST_ALLOWLIST_SIZE = 2;
const MAX_AVAILABILITY_MS = 14 * 24 * 60 * 60 * 1000;

export type CalendarWriterDeps = {
  query: Query;
  /** Rolls back only the work of `run` when it rejects, also inside another transaction. */
  transaction: <T>(run: (query: Query) => Promise<T>) => Promise<T>;
  calendarFor: (
    capability: "read_calendar" | "write_calendar",
  ) => GoogleCalendarClient;
  getEnv: (name: string) => string | undefined;
  designatedAccounts: readonly string[];
  now: () => Date;
};

export type CalendarActor = Pick<HumanPrincipal, "kind" | "userId" | "saleId">;

const calendarActorSchema = z.object({
  kind: z.literal("human"),
  userId: z.string().min(1),
  saleId: z.int().positive(),
});

export const requireHumanActor = (actor: unknown): CalendarActor => {
  const { data } = calendarActorSchema.safeParse(actor);
  if (!data) throw new CalendarWriteError("human_required");
  return data;
};

/**
 * The same account and request always give the same event ID, so a retry names the
 * same event. Google usually answers 409 then, but does not promise to notice every
 * duplicate ID. It allows only the base32hex characters 0-9 and a-v.
 */
export const deriveGoogleEventId = async (
  accountId: string,
  requestId: string,
): Promise<string> => {
  if (!accountId || !requestId) throw new CalendarWriteError("invalid_request");
  const hash = await sha256Hex(
    JSON.stringify(["crm_calendar_create", accountId, requestId]),
  );
  // Base32 pads the 256 bits with 4 zero bits to fill 52 characters.
  return (BigInt(`0x${hash}`) << 4n).toString(32).padStart(52, "0");
};

export type CalendarWriteRequest = {
  action: "create" | "move" | "cancel";
  title?: string;
  window?: MeetingWindow;
  guestContactIds?: readonly number[];
  addMeet?: boolean;
  meetingId?: number;
  expectedVersion?: number;
  expectedEtag?: string;
};

const sortUnique = (ids: readonly number[]): number[] =>
  [...new Set(ids)].sort((left, right) => left - right);

/** Equal for two requests that ask for the same change, in whatever order they list guests. */
export const hashCalendarRequest = ({
  action,
  title,
  window,
  guestContactIds = [],
  addMeet = false,
  meetingId,
  expectedVersion,
  expectedEtag,
}: CalendarWriteRequest): Promise<string> =>
  sha256Hex(
    JSON.stringify([
      action,
      title?.trim() ?? null,
      window?.start.utcMs ?? null,
      window?.end.utcMs ?? null,
      window?.start.timeZone ?? null,
      sortUnique(guestContactIds),
      addMeet,
      meetingId ?? null,
      expectedVersion ?? null,
      expectedEtag ?? null,
    ]),
  );

export type CalendarWriteMode =
  | { mode: "test"; allowlist: readonly string[] }
  | { mode: "live"; allowlist: null };

const parseAllowlist = (value = ""): string[] => {
  const emails = new Set(value.split(",").map(parseAccountEmail));
  const allowlist = [...emails].filter((email) => email !== null);
  if (emails.size !== TEST_ALLOWLIST_SIZE || allowlist.length !== emails.size) {
    throw new CalendarWriteError("config_invalid");
  }
  return allowlist;
};

/** Throws unless the server explicitly allows calendar changes. */
export const parseCalendarWriteMode = (
  getEnv: (name: string) => string | undefined,
): CalendarWriteMode => {
  const mode = getEnv("GOOGLE_CALENDAR_WRITE_MODE")?.trim();
  if (!mode) throw new CalendarWriteError("calendar_write_disabled");
  if (mode === "live") return { mode, allowlist: null };
  if (mode !== "test") throw new CalendarWriteError("config_invalid");
  return {
    mode,
    allowlist: parseAllowlist(getEnv("GOOGLE_CALENDAR_TEST_ALLOWLIST")),
  };
};

export type GuestChannel = { contactId: number; email: string };

type GuestRow = {
  is_found: boolean;
  is_do_not_contact: boolean;
  email: string | null;
  has_restricted_email: boolean;
  has_shared_email: boolean;
};

const GUEST_CHANNELS_SQL = `
  with listed_email as materialized (
    select
      channel.contact_id,
      channel.scope,
      channel.is_eligible,
      channel.denial,
      lower(btrim(channel.value)) as address
    from public.contact_outreach_eligibility as channel
    where channel.contact_id = any ($1::bigint[]) and channel.kind = 'email'
  ),
  shared_address as materialized (
    select matched.email as address
    from public.email_reply_matches as matched
    where matched.email = any (array(select listed_email.address from listed_email))
      and matched.contact_id is null
      and matched.fixture_run_id is not distinct from $2::text
  ),
  candidate as (
    select
      listed_email.*,
      listed_email.scope = 'shared'
        or listed_email.address in (select shared_address.address from shared_address) as is_shared
    from listed_email
  )
  select
    exists (
      select 1 from public.contacts as contact
      where contact.id = guest.id and contact.fixture_run_id is not distinct from $2::text
    ) as is_found,
    exists (
      select 1 from public.contact_restrictions as restriction
      where restriction.contact_id in (select crm_private.contact_merge_chain(guest.id))
    ) as is_do_not_contact,
    min(candidate.address collate "C") filter (
      where candidate.is_eligible
        and not candidate.is_shared
        and length(candidate.address) <= 254
        and candidate.address ~ '^[^[:space:]@,;<>]+@[^[:space:]@,;<>]+\\.[^[:space:]@,;<>]+$'
    ) as email,
    coalesce(bool_or(candidate.denial = 'channel_restricted'), false) as has_restricted_email,
    coalesce(bool_or(candidate.is_shared), false) as has_shared_email
  from unnest($1::bigint[]) with ordinality as guest(id, position)
  left join candidate on candidate.contact_id = guest.id
  group by guest.id, guest.position
  order by guest.position`;

const toGuestEmail = (
  row: GuestRow,
  { allowlist }: CalendarWriteMode,
): string => {
  if (row.is_do_not_contact) {
    throw new CalendarWriteError("guest_do_not_contact");
  }
  if (!row.is_found) throw new CalendarWriteError("guest_not_found");
  if (row.email === null) {
    if (row.has_restricted_email) {
      throw new CalendarWriteError("guest_channel_restricted");
    }
    throw new CalendarWriteError(
      row.has_shared_email
        ? "guest_shared_address_not_allowed"
        : "guest_no_direct_email",
    );
  }
  if (allowlist && !allowlist.includes(row.email)) {
    throw new CalendarWriteError("guest_not_allowlisted");
  }
  return row.email;
};

/** Picks each guest's own allowed address, and throws if any guest may not be invited. */
export const resolveGuestChannels = async (
  guestContactIds: readonly number[],
  mode: CalendarWriteMode,
  query: Query,
  fixtureRunId: string | null,
): Promise<GuestChannel[]> => {
  if (!guestContactIds.every((id) => Number.isSafeInteger(id) && id > 0)) {
    throw new CalendarWriteError("invalid_request");
  }
  const contactIds = [...new Set(guestContactIds)];
  if (contactIds.length > MAX_GUESTS) {
    throw new CalendarWriteError("too_many_guests");
  }
  if (contactIds.length === 0) return [];

  const { rows } = await query(GUEST_CHANNELS_SQL, [contactIds, fixtureRunId]);
  return (rows as GuestRow[]).map((row, index) => ({
    contactId: contactIds[index],
    email: toGuestEmail(row, mode),
  }));
};

export type Availability = {
  caller: BusyInterval[];
  /** `busy` is null when the teammate's calendar could not be read in full. */
  teammates: { salesId: number; busy: BusyInterval[] | null }[];
};

type CalendarAccount = {
  salesId: number;
  accountId: string;
  canReadFreeBusy: boolean;
};

const CALENDAR_ACCOUNTS_SQL = `
  select
    member.id::float8 as "salesId",
    account.account_id as "accountId",
    $3::text = any (account.capabilities) as "canReadFreeBusy"
  from public.sales as caller
  join public.sales as member
    on member.fixture_run_id is not distinct from caller.fixture_run_id
  join public.crm_google_accounts as account
    on account.owner_sales_id = member.id
    and account.fixture_run_id is not distinct from member.fixture_run_id
  where caller.id = $1::bigint
    and caller.user_id = $2::uuid
    and not caller.disabled
    and not member.disabled
    and account.status = 'connected'
    and account.capabilities && array[$3::text, $4::text]
  order by member.id, account.account_id`;

const timeRangeSchema = z.object({
  timeMin: z.iso.datetime({ offset: true }),
  timeMax: z.iso.datetime({ offset: true }),
});

const parseAvailabilityRange = (range: unknown): TimeRange => {
  const { data } = timeRangeSchema.safeParse(range);
  if (!data) throw new CalendarWriteError("invalid_request");
  const startMs = Date.parse(data.timeMin);
  const endMs = Date.parse(data.timeMax);
  if (!(startMs < endMs)) throw new CalendarWriteError("invalid_request");
  if (endMs - startMs > MAX_AVAILABILITY_MS) {
    throw new CalendarWriteError("availability_window_too_long");
  }
  return {
    timeMin: new Date(startMs).toISOString(),
    timeMax: new Date(endMs).toISOString(),
  };
};

const readBusyTimes = async (
  accounts: readonly CalendarAccount[],
  range: TimeRange,
  { calendarFor }: CalendarWriterDeps,
): Promise<BusyInterval[]> => {
  const calendars = await Promise.all(
    accounts.map(({ accountId, canReadFreeBusy }) =>
      // Google does not accept the calendar.events scope for freeBusy.
      canReadFreeBusy
        ? calendarFor("read_calendar").readFreeBusy(accountId, range)
        : calendarFor("write_calendar").listBusyIntervals(accountId, range),
    ),
  );
  return calendars
    .flat()
    .map(({ start, end }) => ({ start, end }))
    .sort((left, right) => Date.parse(left.start) - Date.parse(right.start));
};

/**
 * Busy times of the caller and of the connected teammates in the caller's fixture
 * run, over at most 14 days. Never tells what an event is about or who is in it.
 */
export const checkAvailability = async (
  actor: unknown,
  range: TimeRange,
  deps: CalendarWriterDeps,
): Promise<Availability> => {
  const { saleId, userId } = requireHumanActor(actor);
  const window = parseAvailabilityRange(range);
  const { rows } = await deps.query(CALENDAR_ACCOUNTS_SQL, [
    saleId,
    userId,
    GOOGLE_CAPABILITIES.read_calendar,
    GOOGLE_CAPABILITIES.write_calendar,
  ]);
  const accounts = rows as CalendarAccount[];
  const accountsOf = (salesId: number) =>
    accounts.filter((account) => account.salesId === salesId);
  const callerAccounts = accountsOf(saleId);
  if (callerAccounts.length === 0) {
    throw new CalendarWriteError("calendar_account_missing");
  }
  const teammateIds = [
    ...new Set(accounts.map(({ salesId }) => salesId)),
  ].filter((salesId) => salesId !== saleId);

  const [caller, teammates] = await Promise.all([
    readBusyTimes(callerAccounts, window, deps),
    Promise.all(
      teammateIds.map(async (salesId) => ({
        salesId,
        busy: await readBusyTimes(accountsOf(salesId), window, deps).catch(
          () => null,
        ),
      })),
    ),
  ]);
  return { caller, teammates };
};

const cancelMeetingSchema = z.object({
  requestId: requestIdSchema,
  meetingId: z.int().positive(),
  expectedVersion: z.int().nonnegative(),
  expectedEtag: z.string().min(1).max(256).optional(),
});
const moveMeetingSchema = cancelMeetingSchema.extend({
  start: z.string(),
  end: z.string(),
  timeZone: z.string(),
});

export type CancelMeetingInput = z.infer<typeof cancelMeetingSchema>;
export type MoveMeetingInput = z.infer<typeof moveMeetingSchema>;

export type ChangeMeetingResult =
  /** The meeting is null when its record was deleted after it was changed. */
  | { outcome: "succeeded"; meeting: StoredMeetingView | null }
  /** The meeting is no longer the one that the person saw, so Google was not changed. */
  | { outcome: "conflict"; current: StoredMeetingView | null }
  /** Google's answer was lost. The same request checks the event before it tries again. */
  | { outcome: "unknown" };

export type ChangeRequest = CancelMeetingInput &
  ({ action: "move"; window: MeetingWindow } | { action: "cancel" });

const parseChangeInput = <T>(schema: z.ZodType<T>, input: unknown): T => {
  const { data } = schema.safeParse(input);
  if (!data) throw new CalendarWriteError("invalid_request");
  return data;
};

const eventDetailsSchema = z.object({
  organizer: z.object({ email: z.string(), self: z.boolean().optional() }),
  attendees: z
    .array(
      z.object({
        email: z.string(),
        self: z.boolean().optional(),
        resource: z.boolean().optional(),
      }),
    )
    .default([]),
  attendeesOmitted: z.literal(false).optional(),
});
const eventWindowSchema = z.object({
  start: eventTimeSchema,
  end: eventTimeSchema,
});

const hasOnlyAllowedGuests = (
  event: GoogleCalendarEvent,
  { accountEmail }: WriteAccount,
  { allowlist }: CalendarWriteMode,
): boolean => {
  if (!allowlist) return true;
  const { data } = eventDetailsSchema.safeParse(event);
  return (
    data !== undefined &&
    data.attendees.every(({ resource }) => !resource) &&
    [data.organizer, ...data.attendees]
      .filter(({ self }) => !self)
      .map(({ email }) => email.trim().toLowerCase())
      .every((email) => email === accountEmail || allowlist.includes(email))
  );
};

/**
 * A teammate's copy of the event can give the stored meeting a later version than the
 * caller's own copy has, so only a later copy is a change that the person did not see.
 */
const hasDrifted = (
  event: GoogleCalendarEvent,
  { expectedVersion, expectedEtag }: ChangeRequest,
): boolean =>
  event.status === "cancelled" ||
  !(Date.parse(event.updated ?? "") <= expectedVersion) ||
  (expectedEtag !== undefined && event.etag !== expectedEtag);

const hasWindow = (
  event: GoogleCalendarEvent,
  window: MeetingWindow,
): boolean => {
  const { data } = eventWindowSchema.safeParse(event);
  return (["start", "end"] as const).every((edge) => {
    const time = data?.[edge];
    return (
      time !== undefined &&
      "dateTime" in time &&
      time.timeZone === window[edge].timeZone &&
      Date.parse(time.dateTime) === window[edge].utcMs
    );
  });
};

const isAlreadyDone = (
  event: GoogleCalendarEvent | null,
  request: ChangeRequest,
): boolean => {
  const isGone = event === null || event.status === "cancelled";
  return request.action === "cancel"
    ? isGone
    : !isGone && hasWindow(event, request.window);
};

type EventRead = { event: GoogleCalendarEvent | null } | Failure;

const readCurrentEvent = async (
  calendar: GoogleCalendarClient,
  { account: { accountId }, googleEventId }: LinkedMeeting,
  stateOnFailure: Failure["state"],
): Promise<EventRead> => {
  const result = await calendar
    .getEvent(accountId, googleEventId)
    .catch(toNoAccess);
  switch (result.outcome) {
    case "found":
      return { event: result.event };
    case "not_found":
      return { event: null };
    case "unknown":
      return stateOnFailure === "unknown"
        ? LOST_ANSWER
        : {
            state: stateOnFailure,
            failureCode: "google_unknown",
            error: new CalendarWriteError("calendar_unavailable"),
          };
    case "rejected":
      return {
        state: stateOnFailure,
        failureCode: result.failureCode,
        error: new CalendarWriteError(WRITE_ERRORS[result.failureCode]),
      };
    case "no_access":
      return {
        state: stateOnFailure,
        failureCode: result.outcome,
        error: result.error,
      };
  }
};

type ChangeAttempt =
  | {
      outcome: "succeeded" | "conflict";
      event: GoogleCalendarEvent | null;
    }
  | Failure;

const sendChange = (
  calendar: GoogleCalendarClient,
  { account: { accountId }, googleEventId }: LinkedMeeting,
  etag: string,
  request: ChangeRequest,
) =>
  request.action === "move"
    ? calendar.patchEvent(accountId, googleEventId, etag, request.window)
    : calendar.deleteEvent(accountId, googleEventId, etag);

const attemptChange = async (
  { mayHaveLanded, target }: ClaimedChange,
  request: ChangeRequest,
  mode: CalendarWriteMode,
  calendar: GoogleCalendarClient,
): Promise<ChangeAttempt> => {
  const hasLanded = (event: GoogleCalendarEvent | null): boolean =>
    mayHaveLanded && isAlreadyDone(event, request);
  const settleChanged = (event: GoogleCalendarEvent | null): ChangeAttempt => ({
    outcome: hasLanded(event) ? "succeeded" : "conflict",
    event,
  });

  const before = await readCurrentEvent(
    calendar,
    target,
    mayHaveLanded ? "unknown" : "failed",
  );
  if ("state" in before) return before;
  const { event } = before;
  if (event === null || hasLanded(event) || hasDrifted(event, request)) {
    return settleChanged(event);
  }
  if (!hasOnlyAllowedGuests(event, target.account, mode)) {
    return {
      state: "failed",
      failureCode: "guest_not_allowlisted",
      error: new CalendarWriteError("guest_not_allowlisted"),
    };
  }

  const result = await sendChange(calendar, target, event.etag, request).catch(
    toNoAccess,
  );
  switch (result.outcome) {
    case "updated":
      return { outcome: "succeeded", event: result.event };
    case "deleted": {
      const after = await readCurrentEvent(calendar, target, "unknown");
      if ("state" in after) return after;
      return isAlreadyDone(after.event, request)
        ? { outcome: "succeeded", event: after.event }
        : LOST_ANSWER;
    }
    case "precondition_failed":
    case "not_found": {
      const current = await readCurrentEvent(
        calendar,
        target,
        mayHaveLanded ? "unknown" : "failed",
      );
      return "state" in current ? current : settleChanged(current.event);
    }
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

const VERSION_CONFLICT: Failure = {
  state: "failed",
  failureCode: "version_conflict",
  error: null,
};

// If this fails, the claim stays pending, so that a later call reads the event from Google again.
const storeChangedMeeting = (
  { outcome, event }: Extract<ChangeAttempt, { outcome: string }>,
  { claim, target: { account, googleEventId } }: ClaimedChange,
  actor: CalendarActor,
  deps: CalendarWriterDeps,
): Promise<ChangeMeetingResult> =>
  deps.transaction(async (query) => {
    const inTransaction = { ...deps, query };
    const meeting = await storeGoogleEvent(
      event ?? { id: googleEventId, status: "cancelled" },
      actor,
      account,
      inTransaction,
    );
    if (outcome === "conflict") {
      await settleFailureOfLatestClaim(claim, VERSION_CONFLICT, inTransaction);
      return { outcome, current: meeting };
    }
    await settleSuccess(claim, googleEventId, meeting, inTransaction);
    return { outcome, meeting };
  });

const changeMeeting = async (
  actor: CalendarActor,
  mode: CalendarWriteMode,
  request: ChangeRequest,
  deps: CalendarWriterDeps,
): Promise<ChangeMeetingResult> => {
  const claimed = await claimChange(
    actor,
    request,
    await hashCalendarRequest(request),
    deps,
  );
  if ("outcome" in claimed) return claimed;
  const attempt = await attemptChange(
    claimed,
    request,
    mode,
    deps.calendarFor("write_calendar"),
  );
  if ("outcome" in attempt) {
    return storeChangedMeeting(attempt, claimed, actor, deps);
  }
  await settleFailureOfLatestClaim(claimed.claim, attempt, deps);
  if (attempt.error !== null) throw attempt.error;
  return { outcome: "unknown" };
};

/**
 * Moves the caller's own meeting and tells its guests. Changes nothing in Google when
 * the event is no longer the version that the person saw, and returns the current one.
 */
export const moveMeeting = async (
  actor: unknown,
  input: unknown,
  deps: CalendarWriterDeps,
): Promise<ChangeMeetingResult> => {
  const caller = requireHumanActor(actor);
  const mode = parseCalendarWriteMode(deps.getEnv);
  const { start, end, timeZone, ...fields } = parseChangeInput(
    moveMeetingSchema,
    input,
  );
  const window = resolveMeetingWindow({ start, end, timeZone });
  return changeMeeting(
    caller,
    mode,
    { ...fields, action: "move", window },
    deps,
  );
};

/** Cancels the caller's own meeting under the same rules as `moveMeeting`. */
export const cancelMeeting = async (
  actor: unknown,
  input: unknown,
  deps: CalendarWriterDeps,
): Promise<ChangeMeetingResult> => {
  const caller = requireHumanActor(actor);
  const mode = parseCalendarWriteMode(deps.getEnv);
  const fields = parseChangeInput(cancelMeetingSchema, input);
  return changeMeeting(caller, mode, { ...fields, action: "cancel" }, deps);
};

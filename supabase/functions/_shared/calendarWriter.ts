import { z } from "../_vendor/esm/zod.js";
import type { MeetingWindow } from "./calendarTime.ts";
import { CalendarWriteError } from "./calendarWriteError.ts";
import type {
  BusyInterval,
  GoogleCalendarClient,
  TimeRange,
} from "./googleCalendarClient.ts";
import { GOOGLE_CAPABILITIES } from "./googleCapabilities.ts";
import { parseAccountEmail } from "./googleConsent.ts";
import { sha256Hex, type GoogleSyncSink } from "./googleSync.ts";
import type { HumanPrincipal } from "./principal.ts";

export * from "./calendarTime.ts";
export * from "./calendarWriteError.ts";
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

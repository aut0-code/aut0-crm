import type { MeetingWindow } from "./calendarTime.ts";
import { CalendarWriteError } from "./calendarWriteError.ts";
import { parseAccountEmail } from "./googleConsent.ts";
import { sha256Hex, type GoogleSyncSink } from "./googleSync.ts";

export * from "./calendarTime.ts";
export * from "./calendarWriteError.ts";
export * from "./googleCalendarClient.ts";

type Query = Parameters<GoogleSyncSink["processPage"]>[2];

const MAX_GUESTS = 10;
const TEST_ALLOWLIST_SIZE = 2;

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
  has_office_email: boolean;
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
  office as materialized (
    select lower(btrim(entry.value)) as address
    from public.contact_channel_entries as entry
    join public.companies as company on company.id = entry.company_id
    where entry.kind = 'email'
      and entry.retired_at is null
      and company.fixture_run_id is not distinct from $2::text
  ),
  candidate as (
    select
      listed_email.*,
      listed_email.scope = 'shared'
        or listed_email.address in (select office.address from office) as is_office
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
        and not candidate.is_office
        and length(candidate.address) <= 254
        and candidate.address ~ '^[^[:space:]@,;<>]+@[^[:space:]@,;<>]+\\.[^[:space:]@,;<>]+$'
    ) as email,
    coalesce(bool_or(candidate.denial = 'channel_restricted'), false) as has_restricted_email,
    coalesce(bool_or(candidate.is_office), false) as has_office_email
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
      row.has_office_email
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

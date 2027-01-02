import {
  loadOwnKeys,
  toGuestKey,
  updateListedGuests,
} from "./calendarGuestList.ts";
import {
  pickResponse,
  type GuestResponse,
  type HasLeft,
  type ResponseStatus,
} from "./calendarReview.ts";
import type { GoogleSyncSink } from "./googleSync.ts";

type Query = Parameters<GoogleSyncSink["processPage"]>[2];

const MAX_EMAIL_LENGTH = 254;
const STORED_EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;
const CALENDAR_ADDRESS = /@(?:[a-z]+\.)?calendar\.google\.com$/;

export type GuestRow = {
  contact_id: number | null;
  sales_id: number | null;
  email: string | null;
  response: ResponseStatus;
};

export type OutsideGuest = {
  key: string;
  email: string;
  /** Null when the address does not identify one contact. */
  contactId: number | null;
  response: ResponseStatus;
};

export type Teammate = { salesId: number; response: ResponseStatus };

export type GuestChange = {
  meetingKey: string;
  accountKey: string;
  version: number;
  isPartialList: boolean;
  hasLeft: HasLeft;
  guests: readonly OutsideGuest[];
  teammates: readonly Teammate[];
  /** The contact whom a reviewer chose for the guests with these keys. */
  decision: { contactId: number | null; keys: readonly string[] } | null;
};

/** The contact is the last one that the address identified. */
type KnownGuest = GuestResponse & { contactId: number | null };

/** The meeting version at which a guest's address was deleted after its 30 days. */
type ExpiredGuest = { key: string; version: number };

type KnownGuests = {
  known: readonly KnownGuest[];
  expired: readonly ExpiredGuest[];
};

type MeetingGuests = {
  /** Expired when a replay shows only guests whose address was deleted. */
  kind: "prospect" | "unknown_guest" | "busy" | "expired";
  rows: readonly GuestRow[];
};

const loadKnownGuests = async (
  meetingKey: string,
  query: Query,
): Promise<KnownGuests> => {
  const { rows } = await query(
    `select meeting_guests as known, expired_guests as expired
     from crm_private.calendar_guest_lists
     where meeting_key = $1
       and fixture_run_id is not distinct from crm_private.current_fixture_run_id()`,
    [meetingKey],
  );
  return (rows as KnownGuests[])[0] ?? { known: [], expired: [] };
};

const saveKnownGuests = (
  meetingKey: string,
  guests: readonly KnownGuest[],
  query: Query,
) =>
  query(
    `insert into crm_private.calendar_guest_lists
       (fixture_run_id, meeting_key, teammate_ids, guest_responses, meeting_guests)
     values (crm_private.current_fixture_run_id(), $1, '{}', '[]', $2::text::jsonb)
     on conflict on constraint calendar_guest_lists_meeting_key do update
     set meeting_guests = excluded.meeting_guests`,
    [meetingKey, JSON.stringify(guests)],
  );

const toPersonRows = (
  kind: "contact_id" | "sales_id",
  people: readonly { id: number; response: ResponseStatus }[],
): GuestRow[] =>
  [...new Set(people.map(({ id }) => id))].map((id) => ({
    contact_id: null,
    sales_id: null,
    email: null,
    response:
      pickResponse(
        people
          .filter((person) => person.id === id)
          .map(({ response }) => response),
      ) ?? "needsAction",
    [kind]: id,
  }));

const isStorableEmail = (email: string): boolean =>
  email.length <= MAX_EMAIL_LENGTH && STORED_EMAIL.test(email);

/** Finds the contact of each guest, also of those whom only another account's list shows. */
const identifyGuests = async (
  guests: readonly GuestResponse[],
  known: readonly KnownGuest[],
  listed: readonly OutsideGuest[],
  storedContactIds: readonly number[],
  { meetingKey, decision }: GuestChange,
  query: Query,
): Promise<KnownGuest[]> => {
  const listedContactIds = listed.flatMap(({ contactId }) => contactId ?? []);
  const ownKeys = await loadOwnKeys(
    meetingKey,
    [...new Set([...storedContactIds, ...listedContactIds])],
    query,
  );
  const findContact = (key: string): number | null => {
    const guest = listed.find((entry) => entry.key === key);
    if (guest) return guest.contactId;
    if (decision?.keys.includes(key)) return decision.contactId;
    const owner = [...ownKeys].find(([, keys]) => keys.includes(key));
    if (owner) return owner[0];
    const last = known.find((entry) => entry.key === key)?.contactId ?? null;
    return last !== null && storedContactIds.includes(last) ? last : null;
  };
  return guests.map((guest) => ({
    ...guest,
    contactId: findContact(guest.key),
  }));
};

const mapEmails = async (
  meetingKey: string,
  stored: readonly GuestRow[],
  listed: readonly OutsideGuest[],
): Promise<ReadonlyMap<string, string>> =>
  new Map([
    ...(await Promise.all(
      stored
        .flatMap(({ email }) => email ?? [])
        .map(
          async (email) =>
            [await toGuestKey(meetingKey, email), email] as const,
        ),
    )),
    ...listed
      .filter(({ email }) => isStorableEmail(email))
      .map(({ key, email }) => [key, email] as const),
  ]);

/**
 * Remembers which accounts show each outside guest, so that another account's list
 * cannot remove them, and returns the rows that the meeting's record needs.
 */
export const updateMeetingGuests = async (
  change: GuestChange,
  stored: readonly GuestRow[],
  query: Query,
): Promise<MeetingGuests> => {
  const { meetingKey, accountKey, version, isPartialList, hasLeft } = change;
  const listed = change.guests.filter(
    ({ email }) => !CALENDAR_ADDRESS.test(email),
  );
  const { known, expired } = await loadKnownGuests(meetingKey, query);
  const guests = await identifyGuests(
    updateListedGuests(known, listed, listed, accountKey, hasLeft),
    known,
    listed,
    stored.flatMap(({ contact_id }) => contact_id ?? []),
    change,
    query,
  );
  await saveKnownGuests(meetingKey, guests, query);

  const contacts = guests.flatMap(({ contactId, response }) =>
    contactId === null || !response ? [] : [{ id: contactId, response }],
  );
  const emails = await mapEmails(meetingKey, stored, listed);
  const isReplayed = ({ key }: KnownGuest) =>
    expired.some((entry) => entry.key === key && entry.version >= version);
  // A deleted address is not missing, and only a newer version that lists it brings it back.
  const isDeleted = ({ key }: KnownGuest) =>
    !emails.has(key) && expired.some((entry) => entry.key === key);
  const unknown = guests.filter(
    (guest) =>
      guest.contactId === null && !isReplayed(guest) && !isDeleted(guest),
  );
  const addresses = unknown.flatMap(({ key, response }): GuestRow[] => {
    const email = emails.get(key);
    return email && response
      ? [{ contact_id: null, sales_id: null, email, response }]
      : [];
  });
  // Without the address of an unknown guest, only a busy block stays hidden from the team.
  if (guests.length === 0 || addresses.length < unknown.length) {
    return { kind: "busy", rows: [] };
  }
  if (contacts.length + addresses.length === 0) {
    return { kind: guests.every(isReplayed) ? "expired" : "busy", rows: [] };
  }
  const teammates = toPersonRows(
    "sales_id",
    change.teammates.map(({ salesId, response }) => ({
      id: salesId,
      response,
    })),
  );
  const unlistedTeammates = stored.filter(
    ({ sales_id }) =>
      isPartialList &&
      sales_id !== null &&
      !teammates.some((teammate) => teammate.sales_id === sales_id),
  );
  return {
    kind: addresses.length > 0 ? "unknown_guest" : "prospect",
    rows: [
      ...toPersonRows("contact_id", contacts),
      ...teammates,
      ...unlistedTeammates,
      ...addresses,
    ],
  };
};

/** Keeps the rows of guests who stay, because the age of an address row decides when it is deleted. */
export const saveGuestRows = async (
  meetingId: number,
  rows: readonly GuestRow[],
  query: Query,
): Promise<void> => {
  const listed = `jsonb_to_recordset($2::text::jsonb)
    as listed(contact_id bigint, sales_id bigint, email text, response text)`;
  const isSameGuest = `(listed.contact_id, listed.sales_id, listed.email)
    is not distinct from (guest.contact_id, guest.sales_id, guest.email)`;
  const params = [meetingId, JSON.stringify(rows)];
  await query(
    `delete from public.crm_meeting_guests as guest
     where meeting_id = $1::bigint and not exists (select 1 from ${listed} where ${isSameGuest})`,
    params,
  );
  await query(
    `update public.crm_meeting_guests as guest set response = listed.response
     from ${listed} where guest.meeting_id = $1::bigint and ${isSameGuest}`,
    params,
  );
  await query(
    `insert into public.crm_meeting_guests (meeting_id, contact_id, sales_id, email, response, fixture_run_id)
     select $1::bigint, contact_id, sales_id, email, response, crm_private.current_fixture_run_id()
     from ${listed}
     on conflict do nothing`,
    params,
  );
};

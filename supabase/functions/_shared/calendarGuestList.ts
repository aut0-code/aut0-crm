import {
  listResponses,
  listKnownTeammates,
  readResponse,
  type ContactState,
  type GuestResponse,
  type HasLeft,
  type ListedGuest,
  type ResponseStatus,
} from "./calendarReview.ts";
import { sha256Hex, type GoogleSyncSink } from "./googleSync.ts";

type Query = Parameters<GoogleSyncSink["processPage"]>[2];

/** What the lists of a meeting last showed, so that a partial list or another account's list changes only what it can. */
type GuestList = {
  teammates: readonly number[];
  /** The guests whose own address identifies one contact. */
  guests: readonly GuestResponse[];
};

/** The guest keys of each contact's own addresses. */
type OwnKeys = ReadonlyMap<number, readonly string[]>;

type ListChange = {
  meetingKey: string;
  account: string;
  listed: readonly ListedGuest[];
  /** The listed guests whose own address identifies one contact. */
  own: readonly ListedGuest[];
  ownContactIds: ReadonlySet<number>;
  decidedId: number | null;
  /** The contacts that the meeting was logged for and not withdrawn from. */
  tracked: readonly ContactState[];
  hasLeft: HasLeft;
  toTeammates: (known: readonly number[]) => number[];
};

type UpdatedList = {
  teammates: readonly number[];
  /** The last known responses of a contact's own addresses. */
  listResponsesOf: (contactId: number) => ResponseStatus[];
};

const KEY_LENGTH = 32;

export const toKey = async (value: string): Promise<string> =>
  (await sha256Hex(value)).slice(0, KEY_LENGTH);

export const toGuestKey = (meetingKey: string, email: string) =>
  toKey(JSON.stringify([meetingKey, email]));

const loadGuestList = async (
  meetingKey: string,
  query: Query,
): Promise<GuestList | null> => {
  const { rows } = await query(
    `select teammate_ids::int[] as teammates, guest_responses as guests
     from crm_private.calendar_guest_lists
     where meeting_key = $1
       and fixture_run_id is not distinct from crm_private.current_fixture_run_id()`,
    [meetingKey],
  );
  return (rows as GuestList[])[0] ?? null;
};

const saveGuestList = (
  meetingKey: string,
  { teammates, guests }: GuestList,
  query: Query,
) =>
  query(
    `insert into crm_private.calendar_guest_lists
       (fixture_run_id, meeting_key, teammate_ids, guest_responses)
     values (crm_private.current_fixture_run_id(), $1, $2::bigint[], $3::text::jsonb)
     on conflict on constraint calendar_guest_lists_meeting_key do update
     set teammate_ids = excluded.teammate_ids, guest_responses = excluded.guest_responses`,
    [meetingKey, teammates, JSON.stringify(guests)],
  );

export const loadOwnKeys = async (
  meetingKey: string,
  contactIds: readonly number[],
  query: Query,
): Promise<OwnKeys> => {
  if (contactIds.length === 0) return new Map();
  const { rows } = await query(
    `select contact_id, array_agg(email::text order by email) as emails
     from public.email_reply_matches
     where contact_id = any($1::bigint[])
       and fixture_run_id is not distinct from crm_private.current_fixture_run_id()
     group by contact_id`,
    [contactIds],
  );
  return new Map(
    await Promise.all(
      (rows as { contact_id: number | bigint; emails: string[] }[]).map(
        async ({ contact_id, emails }) =>
          [
            Number(contact_id),
            await Promise.all(
              emails.map((email) => toGuestKey(meetingKey, email)),
            ),
          ] as const,
      ),
    ),
  );
};

/** Rebuilds the list of a meeting that was logged before lists were stored, from its contacts' timelines. */
const recoverGuestList = (
  tracked: readonly ContactState[],
  listedContactIds: ReadonlySet<number>,
  ownKeys: OwnKeys,
): GuestList => ({
  teammates: listKnownTeammates(tracked),
  guests: tracked.flatMap(({ contactId, account, summary }) => {
    const key = ownKeys.get(contactId)?.[0];
    const response = readResponse(summary);
    return key && response && !listedContactIds.has(contactId)
      ? [{ key, response, accounts: [account] }]
      : [];
  }),
});

/** Puts the listed guests first, because the first response counts when nobody accepted. */
export const updateListedGuests = (
  known: readonly GuestResponse[],
  listed: readonly ListedGuest[],
  own: readonly ListedGuest[],
  account: string,
  hasLeft: HasLeft,
): GuestResponse[] => [
  ...own.map(({ key, response }) => ({
    key,
    response,
    accounts: [
      ...new Set([
        ...(known.find((guest) => guest.key === key)?.accounts ?? []),
        account,
      ]),
    ],
  })),
  ...known.filter(
    (guest) => !listed.some(({ key }) => key === guest.key) && !hasLeft(guest),
  ),
];

/** Stores what the list shows now. Reads the contacts that it names, and the decided one. */
export const updateGuestList = async (
  {
    meetingKey,
    account,
    listed,
    own,
    ownContactIds,
    decidedId,
    tracked,
    hasLeft,
    toTeammates,
  }: ListChange,
  query: Query,
): Promise<UpdatedList> => {
  const saved = await loadGuestList(meetingKey, query);
  const ownKeys = await loadOwnKeys(
    meetingKey,
    [
      ...ownContactIds,
      ...(decidedId === null ? [] : [decidedId]),
      ...(saved ? [] : tracked.map(({ contactId }) => contactId)),
    ],
    query,
  );
  const known = saved ?? recoverGuestList(tracked, ownContactIds, ownKeys);
  const teammates = toTeammates(known.teammates);
  const guests = updateListedGuests(
    known.guests,
    listed,
    own,
    account,
    hasLeft,
  );
  if (saved || teammates.length + guests.length > 0) {
    await saveGuestList(meetingKey, { teammates, guests }, query);
  }
  return {
    teammates,
    listResponsesOf: (contactId) =>
      listResponses(
        guests.filter(({ key }) => ownKeys.get(contactId)?.includes(key)),
      ),
  };
};

import type { GoogleSyncSink } from "./googleSync.ts";
import type { ParticipantRef, SalesSummaryRecord } from "./salesPrivacy.ts";

export const RESPONSE_STATUSES = [
  "needsAction",
  "tentative",
  "accepted",
  "declined",
] as const;

export type ResponseStatus = (typeof RESPONSE_STATUSES)[number];

export const STATUS_LABELS: Record<ResponseStatus, string> = {
  needsAction: "Meeting invitation pending",
  tentative: "Meeting tentatively accepted",
  accepted: "Meeting accepted",
  declined: "Meeting declined",
};
/** A guest's last known response, or null once the guest left. The key is a hash of the address. */
export type GuestResponse = {
  key: string;
  response: ResponseStatus | null;
  /** The accounts whose lists showed the guest. Only they can later show that the guest is gone. */
  accounts: readonly string[];
};

export type ListedGuest = { key: string; response: ResponseStatus };

export type HasLeft = (guest: GuestResponse) => boolean;

/** A contact has the response of their own addresses, which a held guest's response does not replace. */
type HeldParticipant = ParticipantRef & { response?: ResponseStatus };

/** A meeting with a guest address that does not identify one person. */
export type HeldMeeting = Omit<SalesSummaryRecord, "participant_ids"> & {
  participant_ids: readonly HeldParticipant[];
  meeting_key: string;
  account_key: string;
  source_event_id: string;
  /** Set when that guest accepted our invitation. */
  interest: "meeting_accepted" | null;
  /** The guests at shared addresses, so a later update can tell whose response it changes. */
  guest_responses: readonly GuestResponse[];
};

export type StoredMeeting = HeldMeeting & {
  /** Set once a reviewer chose the contact of those guests. Its ID is null when the logged activity is gone. */
  decision?: { contact_id: number | null } | null;
};

/**
 * Must read and write through `query` and keep one item per meeting key. Calls
 * `update` with the stored item, or null, and stores the item it returns. A null
 * result drops the item. A decided item stays as it was resolved, except for its
 * `guest_responses` and `account_key`.
 */
export type UpdateReview = (
  meetingKey: string,
  update: (current: StoredMeeting | null) => Promise<HeldMeeting | null>,
  query: Parameters<GoogleSyncSink["processPage"]>[2],
) => Promise<void>;

export type ContactResponse = {
  contactId: number;
  response: ResponseStatus;
  account: string;
};

type FollowedDecision = {
  item: HeldMeeting;
  response: ResponseStatus | undefined;
  /** Whether neither a resolved guest nor an own address of the contact is still a guest. */
  hasLeft: boolean;
};

type GuestListChange = {
  listed: readonly ListedGuest[];
  /** The last known responses of the decided contact's own addresses. */
  own: readonly ResponseStatus[];
  isOwnListed: boolean;
  account: string;
  isNewer: boolean;
  isNewVersion: boolean;
  hasLeft: HasLeft;
};

export const pickResponse = (
  responses: readonly ResponseStatus[],
): ResponseStatus | undefined =>
  responses.find((response) => response === "accepted") ?? responses[0];

export const listResponses = (
  guests: readonly GuestResponse[],
): ResponseStatus[] => guests.flatMap(({ response }) => response ?? []);

export const readResponse = (summary: string): ResponseStatus | undefined =>
  RESPONSE_STATUSES.find((status) =>
    summary.startsWith(`${STATUS_LABELS[status]}: `),
  );

const isIn = (guests: readonly { key: string }[], key: string): boolean =>
  guests.some((guest) => guest.key === key);

const updateGuests = (
  known: readonly GuestResponse[],
  listed: readonly ListedGuest[],
  account: string,
  hasLeft: HasLeft,
): GuestResponse[] =>
  known.map((guest) => {
    const update = listed.find(({ key }) => key === guest.key);
    if (update) {
      return {
        key: guest.key,
        response: update.response,
        accounts: [...new Set([...guest.accounts, account])],
      };
    }
    return hasLeft(guest) ? { ...guest, response: null, accounts: [] } : guest;
  });

/** Keeps the order of the known guests, because the first response counts when nobody accepted. */
export const mergeGuests = (
  known: readonly GuestResponse[],
  listed: readonly ListedGuest[],
  account: string,
  hasLeft: HasLeft,
): GuestResponse[] => [
  ...updateGuests(known, listed, account, hasLeft).filter(
    ({ response }) => response !== null,
  ),
  ...listed
    .filter(({ key }) => !isIn(known, key))
    .map(({ key, response }) => ({ key, response, accounts: [account] })),
];

const TEAMMATES = /; team member IDs (\d+(?:, \d+)*)$/;

export const readTeammates = (summary: string): number[] =>
  TEAMMATES.exec(summary)?.[1].split(", ").map(Number) ?? [];

export const formatTeammates = (ids: readonly number[]): string =>
  ids.length > 0 ? `; team member IDs ${ids.join(", ")}` : "";

export const sortUnique = (ids: readonly number[]): number[] =>
  [...new Set(ids)].sort((a, b) => a - b);

/**
 * Resolving a held meeting can add teammates to an older activity as participants only, and
 * activities from before participants were stored name theirs in the summary only.
 */
export const nameRecordedTeammates = (
  summary: string,
  participants: readonly number[],
): string =>
  summary.replace(TEAMMATES, "") +
  formatTeammates(sortUnique([...readTeammates(summary), ...participants]));

export type ContactState = {
  contactId: number;
  account: string;
  changedAt: number;
  summary: string;
};

/** The teammates of the newest state, because a full list can have removed one from it. */
export const listKnownTeammates = (
  logged: readonly ContactState[],
): number[] => {
  const newest = Math.max(...logged.map(({ changedAt }) => changedAt));
  return sortUnique(
    logged
      .filter(({ changedAt }) => changedAt === newest)
      .flatMap(({ summary }) => readTeammates(summary)),
  );
};

/** A partial list can name a new teammate and leave out a contact whose timeline shows the meeting. */
export const listContactsMissingTeammates = (
  open: readonly ContactState[],
  responses: readonly ContactResponse[],
  teammates: readonly number[],
  version: number,
): ContactResponse[] =>
  open.flatMap(({ contactId, account, summary, changedAt }) => {
    const response = readResponse(summary);
    const logged = readTeammates(summary);
    const isMissing =
      changedAt <= version &&
      !responses.some((entry) => entry.contactId === contactId) &&
      teammates.some((id) => !logged.includes(id));
    return response && isMissing ? [{ contactId, account, response }] : [];
  });

/** The contacts whom a list leaves out although they can still be guests. `open` are those whose timeline shows the meeting. */
export const listCarriedContacts = (
  current: HeldMeeting | null,
  open: readonly ContactState[],
  canShowDeparture: (account: string) => boolean,
): HeldParticipant[] => {
  const known =
    current?.participant_ids.filter(({ kind }) => kind === "contact") ??
    open.map(({ contactId, summary }) => ({
      kind: "contact" as const,
      id: contactId,
      response: readResponse(summary),
    }));
  return known.filter(({ id }) =>
    open.some(
      ({ contactId, account }) =>
        contactId === id && !canShowDeparture(account),
    ),
  );
};

export const toGuestAccount = (
  known: readonly GuestResponse[],
  listed: readonly ListedGuest[],
  account: string,
  current: HeldMeeting | null,
): string => {
  const isCarried = known.some(
    ({ key, response }) => response !== null && !isIn(listed, key),
  );
  return current && isCarried ? current.account_key : account;
};

/** Updates the guests that a reviewer resolved, and finds the response that their contact now has, if any. */
export const followDecision = (
  current: HeldMeeting,
  {
    listed,
    own,
    isOwnListed,
    account,
    isNewer,
    isNewVersion,
    hasLeft,
  }: GuestListChange,
): FollowedDecision => {
  const before = current.guest_responses;
  const isListed = before.some(({ key }) => isIn(listed, key));
  const after = updateGuests(
    before,
    listed,
    account,
    (guest) => (isListed || isNewVersion) && hasLeft(guest),
  );
  const item = {
    ...current,
    guest_responses: after,
    account_key: toGuestAccount(after, listed, account, current),
  };
  const response = pickResponse([...own, ...listResponses(after)]);
  const isConcerned = isListed || isOwnListed || isNewer;
  return {
    item,
    response: isConcerned ? response : undefined,
    hasLeft: !response,
  };
};

/** One response for each contact. The decision replaces what the decided contact's own addresses say. */
export const listContactResponses = (
  contacts: ReadonlyMap<number, readonly ResponseStatus[]>,
  account: string,
  decidedId: number | null,
  followed: FollowedDecision | null,
): ContactResponse[] => {
  const direct = Array.from(contacts, ([contactId, responses]) => ({
    contactId,
    response: pickResponse(responses),
    account,
  })).filter(({ contactId }) => contactId !== decidedId);
  const decided =
    followed && decidedId !== null
      ? [
          {
            contactId: decidedId,
            response: followed.response,
            account: followed.item.account_key,
          },
        ]
      : [];
  return [...direct, ...decided].flatMap(({ response, ...entry }) =>
    response ? [{ ...entry, response }] : [],
  );
};

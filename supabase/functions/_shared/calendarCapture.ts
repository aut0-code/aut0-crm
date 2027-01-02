import { z } from "../_vendor/esm/zod.js";
import {
  cancelOpenCopies,
  recordCopy,
  type CopyStatus,
  type MeetingCopy,
  type RecordedCopies,
} from "./calendarCopies.ts";
import { toGuestKey, toKey, updateGuestList } from "./calendarGuestList.ts";
import {
  followDecision,
  formatTeammates,
  listCarriedContacts,
  listContactResponses,
  listContactsMissingTeammates,
  listResponses,
  mergeGuests,
  nameRecordedTeammates,
  pickResponse,
  readTeammates,
  RESPONSE_STATUSES,
  sortUnique,
  STATUS_LABELS,
  toGuestAccount,
  type ContactResponse,
  type HasLeft,
  type HeldMeeting,
  type ResponseStatus,
  type StoredMeeting,
  type UpdateReview,
} from "./calendarReview.ts";
import {
  type GoogleSyncSink,
  type SyncEvent,
  type SyncStream,
} from "./googleSync.ts";
import {
  closeStoredMeeting,
  eventTimeSchema,
  storeMeeting,
  sweepUnknownGuests,
  type EventTime,
} from "./meetingStore.ts";
import type { Teammate } from "./meetingGuests.ts";
import { MAX_FUTURE_SKEW_MS, type SalesSummaryRecord } from "./salesPrivacy.ts";

export type { HeldMeeting, UpdateReview };

const ACTIVITY_SOURCE = "google_calendar";
const ACTIVITY_CHANNEL = "meeting";
const EVENT_URL_PREFIX = "https://calendar.google.com/calendar/event?eid=";
const EVENT_LINK_ID = /[?&]eid=([\w-]{1,1024}={0,2})(?:[&#]|$)/;
const PRIVATE_VISIBILITIES = ["private", "confidential"];
const ACCOUNT_KEY_LENGTH = 32;
const MAX_LISTED_TEAMMATES = 20;

const CANCELLED_LABEL = "Meeting cancelled";
const WITHDRAWN_SUMMARY =
  "Meeting no longer tracked for this contact, because it became private or they left its guest list";
const OPEN_SUMMARY = new RegExp(
  `^(?:${Object.values(STATUS_LABELS).join("|")}): (.+)$`,
);

const personSchema = z.object({
  email: z
    .string()
    .transform((email) => email.trim().toLowerCase())
    .catch(""),
  self: z.boolean().catch(false),
  resource: z.boolean().catch(false),
  responseStatus: z.enum(RESPONSE_STATUSES).catch("needsAction"),
});

// Google can date a cancelled event in the year 0, which means that it has no date.
const changedAtSchema = z.iso
  .datetime({ offset: true })
  .transform((value) => Date.parse(value))
  .refine((time) => time > 0 && time <= Date.now() + MAX_FUTURE_SKEW_MS);

// Google may send little more than the IDs of a cancelled event.
const eventSchema = z.object({
  id: z.string().min(1).max(1024),
  recurringEventId: z.string().min(1).max(1024).nullish(),
  status: z.string().nullish(),
  visibility: z.string().nullish(),
  updated: changedAtSchema.nullable().catch(null),
  organizer: personSchema.nullable().catch(null),
});

const meetingSchema = z.object({
  updated: changedAtSchema,
  // Google sets a recurrence only on the unexpanded parent of a series.
  recurrence: z.undefined().optional(),
  htmlLink: z
    .string()
    .refine((link) => EVENT_LINK_ID.test(link))
    .transform((link) => `${EVENT_URL_PREFIX}${EVENT_LINK_ID.exec(link)?.[1]}`),
  start: eventTimeSchema,
  end: eventTimeSchema,
  organizer: personSchema,
  attendees: z.array(personSchema).default([]),
  attendeesOmitted: z.boolean().catch(false),
});

type Person = z.infer<typeof personSchema>;
type Meeting = z.infer<typeof meetingSchema>;

type Query = Parameters<GoogleSyncSink["processPage"]>[2];

type MeetingKeys = { meeting: string; series: string; account: string };

type Directory = {
  internal: ReadonlySet<string>;
  saleIds: ReadonlyMap<string, number>;
  contactIds: ReadonlyMap<string, number | null>;
};

type StoredState = {
  contactId: number;
  series: string;
  account: string;
  changedAt: number;
  summary: string;
  source_url: string;
  direction: SalesSummaryRecord["direction"];
};

type MeetingState = Pick<
  SalesSummaryRecord,
  "direction" | "occurred_at" | "source_url" | "summary"
>;

type MeetingView = {
  keys: MeetingKeys;
  isOurs: boolean;
  toState: (
    response: ResponseStatus,
    teammates: readonly number[],
    latest?: StoredState,
  ) => MeetingState;
};

export type CalendarPage = {
  stream: SyncStream;
  events: readonly SyncEvent[];
  /** Internal addresses. */
  designatedAccounts: readonly string[];
  /** The accounts whose own calendars are synced. Defaults to `designatedAccounts`. */
  syncedCalendars?: readonly string[];
  /** The stream's account organizes the events, so cancelling one ends it for every account. */
  isOrganizer?: boolean;
};

type Outcome =
  | "logged"
  | "unchanged"
  | "held"
  | "private"
  | "unrelated"
  | "other_copy"
  | "invalid";

/** Counts events, except `interest`, which counts recorded acceptances. */
export type CalendarCaptureReport = Record<Outcome | "interest", number>;

type EventResult = { outcome: Outcome; interest: number };

type Guest = { key: string; email: string; response: ResponseStatus };

type MeetingChange = {
  meeting: Meeting;
  guests: readonly Guest[];
  view: MeetingView;
  copies: readonly MeetingCopy[];
  closableAccounts: readonly string[];
  isNewVersion: boolean;
};

type Closure = {
  version: number | null;
  toSummary: (details: string) => string;
};

type Capture = {
  page: CalendarPage;
  directory: Directory;
  query: Query;
  updateReview: UpdateReview;
};

const toSourceEventId = async (
  { meeting, series, account }: MeetingKeys,
  contactId: number | null,
  state: MeetingState,
): Promise<string> => {
  const digest = await toKey(
    JSON.stringify([
      contactId,
      state.occurred_at,
      state.direction,
      state.summary,
    ]),
  );
  return [meeting, series, account, digest].join(".");
};

const formatTime = (time: EventTime): string => {
  if ("date" in time) return time.date;
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: time.timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZoneName: "longOffset",
  })
    .format(new Date(time.dateTime))
    .replace(",", "");
};

const formatTimes = ({ start, end }: Meeting): string => {
  const zone = "date" in start ? "all day, last date excluded" : start.timeZone;
  return `${formatTime(start)} to ${formatTime(end)} (${zone})`;
};

const listAddresses = (events: readonly SyncEvent[]): string[] =>
  events.flatMap(({ payload }) =>
    [
      eventSchema.safeParse(payload).data?.organizer,
      ...(meetingSchema.safeParse(payload).data?.attendees ?? []),
    ].flatMap((person) => person?.email ?? []),
  );

const lockCaptureAcrossAccounts = (query: Query) =>
  query("select pg_advisory_xact_lock(hashtext('crm_calendar_capture'))", []);

const loadDirectory = async (
  { events, designatedAccounts }: CalendarPage,
  query: Query,
): Promise<Directory> => {
  const addresses = [...new Set(listAddresses(events))].filter(Boolean);
  const sales = await query(
    `select address.email, sale.id from public.sales as sale
     cross join lateral (
       select lower(btrim(sale.email::text))
       union
       select lower(btrim(secondary.email))
       from jsonb_array_elements_text(sale.secondary_emails) as secondary(email)
     ) as address(email)
     where address.email = any($1::text[])
       and sale.fixture_run_id is not distinct from crm_private.current_fixture_run_id()`,
    [addresses],
  );
  const contacts = await query(
    `select email, contact_id from public.email_reply_matches
     where email = any($1::text[])
       and fixture_run_id is not distinct from crm_private.current_fixture_run_id()`,
    [addresses],
  );
  const saleIds = new Map(
    (sales.rows as { email: string; id: number | bigint }[]).map(
      ({ email, id }) => [email, Number(id)],
    ),
  );
  return {
    internal: new Set([...designatedAccounts, ...saleIds.keys()]),
    saleIds,
    contactIds: new Map(
      (
        contacts.rows as { email: string; contact_id: number | bigint | null }[]
      ).map(({ email, contact_id }) => [
        email,
        contact_id === null ? null : Number(contact_id),
      ]),
    ),
  };
};

const loadStates = async (
  meetingKey: string,
  query: Query,
): Promise<StoredState[]> => {
  const { rows } = await query(
    `select distinct on (contact_id)
       contact_id, source_event_id, summary, source_url, direction,
       array(
         select sales_id::int from public.crm_activity_participants
         where event_id = crm_activity_events.id and sales_id is not null
       ) as teammate_ids,
       (extract(epoch from occurred_at) * 1000)::float8 as changed_at
     from public.crm_activity_events
     where source = $1 and split_part(source_event_id, '.', 1) = $2
       and contact_id is not null
       and fixture_run_id is not distinct from crm_private.current_fixture_run_id()
     order by contact_id, occurred_at desc, id desc`,
    [ACTIVITY_SOURCE, meetingKey],
  );
  return (
    rows as (MeetingState & {
      contact_id: number | bigint;
      source_event_id: string;
      teammate_ids: number[];
      changed_at: number;
    })[]
  ).map(
    ({
      contact_id,
      source_event_id,
      teammate_ids,
      changed_at,
      ...state
    }): StoredState => {
      const [, series, account] = source_event_id.split(".");
      return {
        ...state,
        summary: nameRecordedTeammates(state.summary, teammate_ids),
        contactId: Number(contact_id),
        series,
        account,
        changedAt: Number(changed_at),
      };
    },
  );
};

const hasInterest = async (
  seriesKey: string,
  contactId: number,
  query: Query,
): Promise<boolean> => {
  const { rows } = await query(
    `select 1 from public.crm_activity_events
     where source = $1 and split_part(source_event_id, '.', 2) = $2
       and contact_id = $3 and interest is not null
     limit 1`,
    [ACTIVITY_SOURCE, seriesKey, contactId],
  );
  return rows.length > 0;
};

const toNonRegressingOccurredAt = (
  version: number | null,
  latest: StoredState | undefined,
): string =>
  new Date(Math.max(version ?? 0, latest?.changedAt ?? 0)).toISOString();

// A new deal without an owner would take the one that the request claims name.
const withoutClaims = async <T>(
  query: Query,
  run: () => Promise<T>,
): Promise<T> => {
  const setClaims = (claims: string) =>
    query("select set_config('request.jwt.claims', $1, true)", [claims]);
  const { rows } = await query(
    "select coalesce(current_setting('request.jwt.claims', true), '') as claims",
    [],
  );
  const [{ claims }] = rows as { claims: string }[];
  await setClaims("");
  const result = await run();
  await setClaims(claims);
  return result;
};

const logState = async (
  keys: MeetingKeys,
  contactId: number,
  state: MeetingState,
  isInterest: boolean,
  query: Query,
): Promise<void> => {
  const event = {
    ...state,
    source: ACTIVITY_SOURCE,
    channel: ACTIVITY_CHANNEL,
    source_event_id: await toSourceEventId(keys, contactId, state),
    contact_id: contactId,
  };
  const { rows } = isInterest
    ? await withoutClaims(query, () =>
        query("select event_id from public.log_crm_interest($1::text::jsonb)", [
          JSON.stringify({ ...event, interest: "meeting_accepted" }),
        ]),
      )
    : await query(
        "select event_id from public.log_crm_activity($1::text::jsonb)",
        [JSON.stringify(event)],
      );
  const [{ event_id }] = rows as { event_id: number | bigint }[];
  await query(
    `insert into public.crm_activity_participants (event_id, contact_id, sales_id)
     select $1::bigint, $2::bigint, null
     union all
     select $1::bigint, null, id from public.sales where id = any($3::bigint[])
     on conflict do nothing`,
    [event_id, contactId, readTeammates(state.summary)],
  );
};

const closeStates = async (
  keys: MeetingKeys,
  stored: StoredState[],
  { version, toSummary }: Closure,
  query: Query,
): Promise<number> => {
  let closed = 0;
  for (const state of stored) {
    const details = OPEN_SUMMARY.exec(state.summary)?.[1];
    if (!details) continue;
    await logState(
      { ...keys, series: state.series },
      state.contactId,
      {
        direction: state.direction,
        occurred_at: toNonRegressingOccurredAt(version, state),
        source_url: state.source_url,
        summary: toSummary(details),
      },
      false,
      query,
    );
    closed += 1;
  }
  return closed;
};

const releaseReviewHeldBy = (
  meetingKey: string,
  accounts: readonly string[],
  { query, updateReview }: Capture,
): Promise<void> =>
  updateReview(
    meetingKey,
    async (current) =>
      current && accounts.includes(current.account_key) ? null : current,
    query,
  );

const keyGuests = (
  meetingKey: string,
  people: readonly Person[],
): Promise<Guest[]> =>
  Promise.all(
    people.map(async ({ email, responseStatus }) => ({
      key: await toGuestKey(meetingKey, email),
      email,
      response: responseStatus,
    })),
  );

const listPeople = ({ organizer, attendees }: Meeting): Person[] => {
  const isListed = attendees.some(({ email }) => email === organizer.email);
  const people: Person[] = isListed
    ? attendees
    : [...attendees, { ...organizer, responseStatus: "accepted" }];
  return people.filter(({ email, resource }) => email && !resource);
};

const listGuests = (meeting: Meeting, { internal }: Directory): Person[] =>
  listPeople(meeting).filter(({ email }) => !internal.has(email));

const listTeammates = (
  { organizer, attendees }: Meeting,
  { saleIds }: Directory,
  known: readonly number[],
): number[] =>
  sortUnique([
    ...known,
    ...[organizer, ...attendees].flatMap(
      ({ email }) => saleIds.get(email) ?? [],
    ),
  ]).slice(0, MAX_LISTED_TEAMMATES);

const logContactStates = async (
  contacts: readonly ContactResponse[],
  stored: StoredState[],
  teammates: readonly number[],
  { keys, isOurs, toState }: MeetingView,
  query: Query,
): Promise<{ logged: number; interest: number }> => {
  let logged = 0;
  let interest = 0;
  for (const { contactId, response, account } of contacts) {
    const latest = stored.find((entry) => entry.contactId === contactId);
    const state = toState(response, teammates, latest);
    if (latest?.summary === state.summary) continue;
    const isInterest =
      isOurs &&
      response === "accepted" &&
      !(await hasInterest(keys.series, contactId, query));
    await logState({ ...keys, account }, contactId, state, isInterest, query);
    logged += 1;
    interest += Number(isInterest);
  }
  return { logged, interest };
};

const updateHeld = async (
  { meeting, guests, view }: MeetingChange,
  unclear: readonly Guest[],
  hasLeft: HasLeft,
  contacts: HeldMeeting["participant_ids"],
  teammates: readonly number[],
  current: HeldMeeting | null,
): Promise<HeldMeeting | null> => {
  const { keys, isOurs, toState } = view;
  const known = current?.guest_responses ?? [];
  const isListed = (guest: { key: string }) =>
    guests.some(({ key }) => key === guest.key);
  // A listed guest who is no longer unclear now has their response on a contact's own timeline.
  const held = mergeGuests(
    known,
    unclear,
    keys.account,
    (guest) => isListed(guest) || hasLeft(guest),
  );
  const response = pickResponse(listResponses(held));
  if (!response) return null;
  const isOlder =
    current !== null && meeting.updated < Date.parse(current.occurred_at);
  if (isOlder && unclear.length === 0 && !known.some(isListed)) return current;
  const account = toGuestAccount(held, guests, keys.account, current);
  const state = toState(response, teammates);
  return {
    ...state,
    meeting_key: keys.meeting,
    account_key: account,
    source_event_id: await toSourceEventId({ ...keys, account }, null, state),
    interest: isOurs && response === "accepted" ? "meeting_accepted" : null,
    guest_responses: held,
    participant_ids: [
      ...contacts,
      ...teammates.map((id) => ({ kind: "sale" as const, id })),
    ],
  };
};

const isDecided = (current: StoredMeeting | null, { key }: Guest): boolean =>
  Boolean(current?.decision) &&
  (current?.guest_responses.some((guest) => guest.key === key) ?? false);

const toHasLeft =
  ({ meeting, view, closableAccounts }: MeetingChange): HasLeft =>
  ({ accounts }) =>
    !meeting.attendeesOmitted &&
    (accounts.includes(view.keys.account) ||
      accounts.every((account) => closableAccounts.includes(account)));

const captureGuests = async (
  change: MeetingChange,
  current: StoredMeeting | null,
  { directory, query }: Capture,
): Promise<{ item: HeldMeeting | null; result: EventResult }> => {
  const { meeting, guests, view, closableAccounts, isNewVersion } = change;
  const { keys } = view;
  const isPartialList = meeting.attendeesOmitted;
  const hasLeft = toHasLeft(change);
  const decidedId = current?.decision?.contact_id ?? null;
  const undecided = guests.filter((guest) => !isDecided(current, guest));
  const own = undecided.filter(
    ({ email }) => directory.contactIds.get(email) != null,
  );
  const unclear = undecided.filter(
    ({ email }) => directory.contactIds.get(email) === null,
  );
  const ownContactIds = new Set(
    own.flatMap(({ email }) => directory.contactIds.get(email) ?? []),
  );

  const stored = await loadStates(keys.meeting, query);
  const open = stored.filter(({ summary }) => OPEN_SUMMARY.test(summary));
  const { teammates, listResponsesOf } = await updateGuestList(
    {
      meetingKey: keys.meeting,
      account: keys.account,
      listed: guests,
      own,
      ownContactIds,
      decidedId,
      tracked: stored.filter(({ summary }) => summary !== WITHDRAWN_SUMMARY),
      hasLeft,
      toTeammates: (known) =>
        listTeammates(meeting, directory, isPartialList ? known : []),
    },
    query,
  );
  const contacts = new Map(
    Array.from(ownContactIds, (id) => [id, listResponsesOf(id)]),
  );

  const latest = stored.find(({ contactId }) => contactId === decidedId);
  const followed =
    current && decidedId !== null
      ? followDecision(current, {
          listed: guests,
          own: listResponsesOf(decidedId),
          isOwnListed: ownContactIds.has(decidedId),
          account: keys.account,
          isNewer: !latest || meeting.updated > latest.changedAt,
          isNewVersion,
          hasLeft,
        })
      : null;
  const listed = listContactResponses(
    contacts,
    keys.account,
    decidedId,
    followed,
  );
  const responses = isPartialList
    ? [
        ...listed,
        ...listContactsMissingTeammates(
          open,
          listed,
          teammates,
          meeting.updated,
        ),
      ]
    : listed;
  const { logged, interest } = await logContactStates(
    responses,
    stored,
    teammates,
    view,
    query,
  );
  const departed = stored.filter(({ contactId, account }) => {
    if (!isNewVersion || isPartialList) return false;
    if (contactId === decidedId) return followed?.hasLeft;
    return (
      unclear.length === 0 &&
      !ownContactIds.has(contactId) &&
      closableAccounts.includes(account)
    );
  });
  const closed = await closeStates(
    keys,
    departed,
    { version: meeting.updated, toSummary: () => WITHDRAWN_SUMMARY },
    query,
  );

  const heldContacts = [
    ...Array.from(contacts, ([id, responses]) => ({
      kind: "contact" as const,
      id,
      response: pickResponse(responses),
    })),
    ...listCarriedContacts(
      current,
      open,
      (account) => !isPartialList && closableAccounts.includes(account),
    ).filter(({ id }) => !ownContactIds.has(id)),
  ];
  const item = current?.decision
    ? (followed?.item ?? current)
    : await updateHeld(
        change,
        unclear,
        hasLeft,
        heldContacts,
        teammates,
        current,
      );
  const isHeld = !current?.decision && item !== null && item !== current;
  const unchanged = responses.length > 0 ? "unchanged" : "unrelated";
  const outcome = logged + closed > 0 ? "logged" : unchanged;
  return { item, result: { outcome: isHeld ? "held" : outcome, interest } };
};

const listTeammateResponses = (
  meeting: Meeting,
  { saleIds }: Directory,
): Teammate[] =>
  listPeople(meeting).flatMap(({ email, responseStatus }) => {
    const salesId = saleIds.get(email);
    return salesId === undefined ? [] : [{ salesId, response: responseStatus }];
  });

const storeRecord = (
  change: MeetingChange,
  current: StoredMeeting | null,
  payload: unknown,
  { directory, query }: Capture,
): Promise<void> => {
  const { meeting, guests, view, copies } = change;
  return storeMeeting(
    {
      meetingKey: view.keys.meeting,
      accountKey: view.keys.account,
      copies,
      version: meeting.updated,
      isPartialList: meeting.attendeesOmitted,
      hasLeft: toHasLeft(change),
      isOurs: view.isOurs,
      organizerSalesId: directory.saleIds.get(meeting.organizer.email) ?? null,
      calendarUrl: meeting.htmlLink,
      guests: guests.map((guest) => ({
        ...guest,
        contactId:
          (isDecided(current, guest)
            ? current?.decision?.contact_id
            : directory.contactIds.get(guest.email)) ?? null,
      })),
      decision: current?.decision
        ? {
            contactId: current.decision.contact_id,
            keys: current.guest_responses.map(({ key }) => key),
          }
        : null,
      teammates: listTeammateResponses(meeting, directory),
      payload,
    },
    query,
  );
};

const captureMeeting = async (
  meeting: Meeting,
  payload: unknown,
  keys: MeetingKeys,
  { copies, isNewVersion }: RecordedCopies,
  capture: Capture,
): Promise<EventResult> => {
  const { directory, query, updateReview } = capture;
  const { organizer, updated } = meeting;
  const isOurs = organizer.self || directory.internal.has(organizer.email);
  const change: MeetingChange = {
    meeting,
    guests: await keyGuests(keys.meeting, listGuests(meeting, directory)),
    view: {
      keys,
      isOurs,
      toState: (response, teammates, latest) => ({
        direction: isOurs ? "outbound" : "inbound",
        occurred_at: toNonRegressingOccurredAt(updated, latest),
        source_url: meeting.htmlLink,
        summary: `${STATUS_LABELS[response]}: ${formatTimes(meeting)}${formatTeammates(teammates)}`,
      }),
    },
    copies,
    closableAccounts: copies
      .filter((copy) => copy.account === keys.account || copy.status !== "open")
      .map(({ account }) => account),
    isNewVersion,
  };

  let result: EventResult = { outcome: "unrelated", interest: 0 };
  await updateReview(
    keys.meeting,
    async (current) => {
      const captured = await captureGuests(change, current, capture);
      result = captured.result;
      await storeRecord(change, current, payload, capture);
      return captured.item;
    },
    query,
  );
  return result;
};

const toCopyStatus = (
  { status, visibility, organizer }: z.infer<typeof eventSchema>,
  {
    stream,
    designatedAccounts,
    syncedCalendars = designatedAccounts,
  }: CalendarPage,
): CopyStatus => {
  if (PRIVATE_VISIBILITIES.includes(visibility ?? "")) return "private";
  if (status === "cancelled") return "cancelled";
  const isOrganizerSyncedElsewhere =
    organizer !== null &&
    !organizer.self &&
    organizer.email !== stream.accountEmail &&
    syncedCalendars.includes(organizer.email);
  return isOrganizerSyncedElsewhere ? "deferred" : "open";
};

const closeMeeting = async (
  keys: MeetingKeys,
  copies: readonly MeetingCopy[],
  isPrivate: boolean,
  { status, updated: version, organizer }: z.infer<typeof eventSchema>,
  payload: unknown,
  capture: Capture,
): Promise<Outcome> => {
  const { directory, query } = capture;
  const stored = await loadStates(keys.meeting, query);
  const toSummary = (details: string) =>
    isPrivate ? WITHDRAWN_SUMMARY : `${CANCELLED_LABEL}: ${details}`;
  const closed = await closeStates(keys, stored, { version, toSummary }, query);
  await releaseReviewHeldBy(
    keys.meeting,
    copies.map(({ account }) => account),
    capture,
  );
  const meeting = meetingSchema.safeParse(payload).data;
  await closeStoredMeeting(
    {
      meetingKey: keys.meeting,
      accountKey: keys.account,
      copies,
      version,
      isPrivate,
      isCancelled: status === "cancelled",
      organizerSalesId: directory.saleIds.get(organizer?.email ?? "") ?? null,
      teammateIds: meeting
        ? listTeammateResponses(meeting, directory).map(
            ({ salesId }) => salesId,
          )
        : [],
      isPartialList: meeting?.attendeesOmitted ?? true,
      payload,
    },
    query,
  );
  if (closed > 0) return "logged";
  if (isPrivate) return "private";
  return stored.length > 0 ? "unchanged" : "unrelated";
};

const captureEvent = async (
  payload: unknown,
  capture: Capture,
): Promise<EventResult> => {
  const { page, query } = capture;
  const event = eventSchema.safeParse(payload);
  if (!event.success) return { outcome: "invalid", interest: 0 };
  const { id, recurringEventId, organizer, updated: version } = event.data;
  const keys: MeetingKeys = {
    meeting: await toKey(id),
    series: await toKey(recurringEventId ?? id),
    account: page.stream.accountId.slice(0, ACCOUNT_KEY_LENGTH),
  };

  const status = toCopyStatus(event.data, page);
  const isActive = status === "open" || status === "deferred";
  if (isActive && (version === null || organizer === null)) {
    return { outcome: "invalid", interest: 0 };
  }
  const meeting =
    status === "open" ? meetingSchema.safeParse(payload).data : undefined;
  if (status === "open" && !meeting) return { outcome: "invalid", interest: 0 };
  const recorded = await recordCopy(
    keys,
    { status, version, isCancelled: event.data.status === "cancelled" },
    query,
  );
  if (!recorded) return { outcome: "unchanged", interest: 0 };
  const isCancelledForAll =
    page.isOrganizer && event.data.status === "cancelled";
  const copies = isCancelledForAll
    ? await cancelOpenCopies(keys.meeting, recorded.copies, version, query)
    : recorded.copies;
  const openCopies = copies.filter((copy) => copy.status === "open");
  const newestOpenVersion = Math.max(
    0,
    ...openCopies.map((copy) => copy.version),
  );
  const isPrivate = copies.some(
    ({ privateVersion }) =>
      privateVersion !== null &&
      (openCopies.length === 0 ||
        privateVersion === 0 ||
        privateVersion >= newestOpenVersion),
  );
  if (status === "deferred" && !isPrivate) {
    return { outcome: "other_copy", interest: 0 };
  }
  if (isPrivate || openCopies.length === 0) {
    return {
      outcome: await closeMeeting(
        keys,
        copies,
        isPrivate,
        event.data,
        payload,
        capture,
      ),
      interest: 0,
    };
  }
  const isSupersededByOpenCopy =
    !meeting || newestOpenVersion > meeting.updated;
  if (isSupersededByOpenCopy) {
    return { outcome: "unchanged", interest: 0 };
  }
  return captureMeeting(meeting, payload, keys, recorded, capture);
};

const capturePage = async (
  page: CalendarPage,
  query: Query,
  updateReview: UpdateReview,
): Promise<CalendarCaptureReport> => {
  if (page.stream.source !== "calendar") throw new Error("Not a calendar page");
  await lockCaptureAcrossAccounts(query);
  await sweepUnknownGuests(query);
  const directory = await loadDirectory(page, query);
  const results: EventResult[] = [];
  for (const { payload } of page.events) {
    results.push(
      await captureEvent(payload, { page, directory, query, updateReview }),
    );
  }
  const countOf = (outcome: Outcome) =>
    results.filter((result) => result.outcome === outcome).length;
  return {
    logged: countOf("logged"),
    unchanged: countOf("unchanged"),
    held: countOf("held"),
    private: countOf("private"),
    unrelated: countOf("unrelated"),
    other_copy: countOf("other_copy"),
    invalid: countOf("invalid"),
    interest: results.reduce((total, { interest }) => total + interest, 0),
  };
};

/**
 * Adds one timeline activity for each change of a meeting with a known contact, so
 * the latest one holds its current state, and keeps one record of each meeting. The
 * reader must expand recurring events into instances. Run it in the sync sink's
 * transaction, so a failure leaves no part of the page.
 */
export const captureCalendarPage = async (
  page: CalendarPage,
  query: Query,
  updateReview: UpdateReview,
): Promise<CalendarCaptureReport> => {
  try {
    return await capturePage(page, query, updateReview);
  } catch {
    throw new Error("Calendar capture failed");
  }
};

import { z } from "../_vendor/esm/zod.js";
import { pickResponse, type ResponseStatus } from "./calendarReview.ts";
import type { GoogleSyncSink } from "./googleSync.ts";
import { findTextReasons, hasVisibleText } from "./salesPrivacy.ts";

type Query = Parameters<GoogleSyncSink["processPage"]>[2];

const UNTITLED = "Meeting";
const MAX_TITLE_LENGTH = 200;
const MAX_EMAIL_LENGTH = 254;
const MAX_MEET_URL_LENGTH = 256;
const MAX_TIME_ZONE_LENGTH = 64;
const UNKNOWN_GUEST_DAYS = 30;
const MEET_URL =
  /^(https:\/\/meet\.google\.com(?:\/[A-Za-z0-9_-]+)+)\/?(?:[?#]|$)/;
const STORED_TIME_ZONE = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/;
const STORED_EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;
const CALENDAR_ADDRESS = /@(?:[a-z]+\.)?calendar\.google\.com$/;

const isTimeZone = (value: string): boolean => {
  try {
    return Boolean(new Intl.DateTimeFormat("en-CA", { timeZone: value }));
  } catch {
    return false;
  }
};

export const eventTimeSchema = z.union([
  z.object({
    dateTime: z.iso.datetime({ offset: true }),
    timeZone: z.string().refine(isTimeZone).catch("UTC"),
  }),
  z.object({ date: z.iso.date() }),
]);

export type EventTime = z.infer<typeof eventTimeSchema>;

const scheduleSchema = z.object({
  status: z.string().nullish().catch(null),
  start: eventTimeSchema,
  end: eventTimeSchema,
});

const contentSchema = z.object({
  summary: z.string().catch(""),
  hangoutLink: z.string().catch(""),
  conferenceData: z
    .object({
      entryPoints: z.array(
        z.object({
          entryPointType: z.string().catch(""),
          uri: z.string().catch(""),
        }),
      ),
    })
    .catch({ entryPoints: [] }),
});

/** Epoch milliseconds. An all-day meeting has no time zone. */
type Schedule = {
  startsAt: number;
  endsAt: number;
  timeZone: string | null;
  status: "confirmed" | "tentative" | "cancelled";
};

type Content = {
  kind: "prospect" | "unknown_guest";
  title: string;
  meetUrl: string | null;
  calendarUrl: string;
  organizerSide: "ours" | "theirs";
};

type MeetingRecord = {
  meetingKey: string;
  ownerId: number;
  version: number;
  schedule: Schedule;
  content: Content | null;
};

type StoredRecord = Omit<MeetingRecord, "content"> & {
  hasContact: boolean;
  emails: readonly string[];
};

type GuestRow = {
  contact_id: number | null;
  sales_id: number | null;
  email: string | null;
  response: ResponseStatus;
};

export type OutsideGuest = {
  email: string;
  /** Null when the address does not identify one contact. */
  contactId: number | null;
  response: ResponseStatus;
};

export type Teammate = { salesId: number; response: ResponseStatus };

export type CapturedMeeting = {
  meetingKey: string;
  accountId: string;
  version: number;
  isNewVersion: boolean;
  isPartialList: boolean;
  isOurs: boolean;
  organizerSalesId: number | null;
  calendarUrl: string;
  guests: readonly OutsideGuest[];
  teammates: readonly Teammate[];
  payload: unknown;
};

export type ClosedMeeting = {
  meetingKey: string;
  accountId: string;
  /** Null when the change has no date. */
  version: number | null;
  isPrivate: boolean;
  isCancelled: boolean;
  isOnlyCopy: boolean;
  payload: unknown;
};

const toEpoch = (time: EventTime): number =>
  Date.parse("date" in time ? time.date : time.dateTime);

const toStoredTimeZone = (timeZone: string): string =>
  timeZone.length <= MAX_TIME_ZONE_LENGTH && STORED_TIME_ZONE.test(timeZone)
    ? timeZone
    : "UTC";

const readSchedule = (payload: unknown): Schedule | null => {
  const event = scheduleSchema.safeParse(payload).data;
  if (!event) return null;
  const startsAt = toEpoch(event.start);
  return {
    startsAt,
    endsAt: Math.max(startsAt, toEpoch(event.end)),
    timeZone:
      "date" in event.start ? null : toStoredTimeZone(event.start.timeZone),
    status: event.status === "tentative" ? "tentative" : "confirmed",
  };
};

// The header rules look at the start of each line, so the text is checked before its lines are joined.
const toTitle = (summary: string): string => {
  const title = summary.replace(/[\p{Cc}\s]+/gu, " ").trim();
  const isStorable =
    title.length <= MAX_TITLE_LENGTH &&
    hasVisibleText(title) &&
    findTextReasons(summary).length === 0;
  return isStorable ? title : UNTITLED;
};

const readContent = (payload: unknown) => {
  const { summary, hangoutLink, conferenceData } = contentSchema.parse(payload);
  const meetUrl = [
    hangoutLink,
    ...conferenceData.entryPoints
      .filter(({ entryPointType }) => entryPointType === "video")
      .map(({ uri }) => uri),
  ]
    .map((link) => MEET_URL.exec(link)?.[1])
    .find((link) => link && link.length <= MAX_MEET_URL_LENGTH);
  return { title: toTitle(summary), meetUrl: meetUrl ?? null };
};

const isStorableGuest = ({ email }: OutsideGuest): boolean =>
  email.length <= MAX_EMAIL_LENGTH &&
  STORED_EMAIL.test(email) &&
  !CALENDAR_ADDRESS.test(email);

const loadRecord = async (
  meetingKey: string,
  query: Query,
): Promise<StoredRecord | null> => {
  const { rows } = await query(
    `select owner_sales_id::float8 as "ownerId", source_version::float8 as version, status,
       time_zone as "timeZone",
       (extract(epoch from starts_at) * 1000)::float8 as "startsAt",
       (extract(epoch from ends_at) * 1000)::float8 as "endsAt",
       exists (
         select 1 from public.crm_meeting_guests where meeting_id = meeting.id and contact_id is not null
       ) as "hasContact",
       array(
         select email from public.crm_meeting_guests where meeting_id = meeting.id and email is not null
       ) as emails
     from public.crm_meetings as meeting
     where meeting_key = $1
       and fixture_run_id is not distinct from crm_private.current_fixture_run_id()`,
    [meetingKey],
  );
  const [row] = rows as (Schedule &
    Pick<StoredRecord, "ownerId" | "version" | "hasContact" | "emails">)[];
  if (!row) return null;
  const { ownerId, version, hasContact, emails, ...schedule } = row;
  return { meetingKey, ownerId, version, hasContact, emails, schedule };
};

const loadAccountOwner = async (
  accountId: string,
  query: Query,
): Promise<number | null> => {
  const { rows } = await query(
    `select owner_sales_id::float8 as id from public.crm_google_accounts
     where account_id = $1
       and fixture_run_id is not distinct from crm_private.current_fixture_run_id()`,
    [accountId],
  );
  return (rows as { id: number }[])[0]?.id ?? null;
};

/** Keeps the first owner. A busy block loses the outcome, because it can have none. */
const saveRecord = async (
  { meetingKey, ownerId, version, schedule, content }: MeetingRecord,
  query: Query,
): Promise<number> => {
  const { rows } = await query(
    `insert into public.crm_meetings as stored (
       fixture_run_id, meeting_key, owner_sales_id, source_version, starts_at, ends_at, time_zone, is_all_day,
       status, kind, title, meet_url, calendar_url, organizer_side
     ) values (
       crm_private.current_fixture_run_id(), $1, $2::bigint, $3::bigint,
       to_timestamp($4::float8 / 1000), to_timestamp($5::float8 / 1000), $6::text, $6::text is null, $7, $8,
       case when $9::text is null or crm_private.is_sales_summary($9::text) then $9::text else $10 end,
       $11, $12, $13
     )
     on conflict on constraint crm_meetings_meeting_key_key do update
     set source_version = excluded.source_version, starts_at = excluded.starts_at, ends_at = excluded.ends_at,
       time_zone = excluded.time_zone, is_all_day = excluded.is_all_day, status = excluded.status,
       kind = excluded.kind, title = excluded.title, meet_url = excluded.meet_url,
       calendar_url = excluded.calendar_url, organizer_side = excluded.organizer_side,
       outcome = case when excluded.kind <> 'busy' then stored.outcome end,
       outcome_note = case when excluded.kind <> 'busy' then stored.outcome_note end,
       outcome_sales_id = case when excluded.kind <> 'busy' then stored.outcome_sales_id end,
       outcome_at = case when excluded.kind <> 'busy' then stored.outcome_at end,
       updated_at = now()
     returning id::float8 as id`,
    [
      meetingKey,
      ownerId,
      version,
      schedule.startsAt,
      schedule.endsAt,
      schedule.timeZone,
      schedule.status,
      content?.kind ?? "busy",
      content?.title ?? null,
      UNTITLED,
      content?.meetUrl ?? null,
      content?.calendarUrl ?? null,
      content?.organizerSide ?? null,
    ],
  );
  return (rows as { id: number }[])[0].id;
};

/** Keeps the rows of guests who stay, because the age of an address row decides when it is deleted. */
const saveGuests = async (
  meetingId: number,
  guests: readonly GuestRow[],
  isPartialList: boolean,
  query: Query,
): Promise<void> => {
  const listed = `jsonb_to_recordset($2::text::jsonb)
    as listed(contact_id bigint, sales_id bigint, email text, response text)`;
  const isSameGuest = `(listed.contact_id, listed.sales_id, listed.email)
    is not distinct from (guest.contact_id, guest.sales_id, guest.email)`;
  const params = [meetingId, JSON.stringify(guests)];
  if (!isPartialList) {
    await query(
      `delete from public.crm_meeting_guests as guest
       where meeting_id = $1::bigint and not exists (select 1 from ${listed} where ${isSameGuest})`,
      params,
    );
  }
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

/** Stores the copy that capture chose as the meeting's current one. */
export const storeMeeting = async (
  {
    meetingKey,
    accountId,
    version,
    isNewVersion,
    isPartialList,
    isOurs,
    organizerSalesId,
    calendarUrl,
    guests,
    teammates,
    payload,
  }: CapturedMeeting,
  query: Query,
): Promise<void> => {
  const schedule = readSchedule(payload);
  const stored = await loadRecord(meetingKey, query);
  const ownerId =
    stored?.ownerId ??
    organizerSalesId ??
    (await loadAccountOwner(accountId, query));
  if (!schedule || ownerId === null) return;

  const outside = guests.filter(isStorableGuest);
  const contacts = outside.flatMap(({ contactId, response }) =>
    contactId === null ? [] : [{ id: contactId, response }],
  );
  // A replay must not bring back an address that was deleted after its 30 days.
  const unknown = outside.filter(
    ({ email, contactId }) =>
      contactId === null && (isNewVersion || stored?.emails.includes(email)),
  );
  const hasContact =
    contacts.length > 0 || (isPartialList && Boolean(stored?.hasContact));
  const hasUnknown =
    unknown.length > 0 || (isPartialList && Boolean(stored?.emails.length));
  const isBusy = !hasContact && !hasUnknown;
  if (isBusy && outside.length > 0) return;

  const content: Content | null = isBusy
    ? null
    : {
        ...readContent(payload),
        kind: hasUnknown ? "unknown_guest" : "prospect",
        calendarUrl,
        organizerSide: isOurs ? "ours" : "theirs",
      };
  const meetingId = await saveRecord(
    { meetingKey, ownerId, version, schedule, content },
    query,
  );
  const rows: GuestRow[] = [
    ...toPersonRows("contact_id", contacts),
    ...toPersonRows(
      "sales_id",
      teammates.map(({ salesId, response }) => ({ id: salesId, response })),
    ),
    ...unknown.map(({ email, response }) => ({
      contact_id: null,
      sales_id: null,
      email,
      response,
    })),
  ];
  await saveGuests(
    meetingId,
    isBusy ? [] : rows,
    isPartialList && !isBusy,
    query,
  );
};

const closePrivateMeeting = async (
  { meetingKey, accountId, isCancelled, isOnlyCopy, ...closed }: ClosedMeeting,
  query: Query,
): Promise<void> => {
  const stored = await loadRecord(meetingKey, query);
  const accountOwnerId = await loadAccountOwner(accountId, query);
  const ownerId = stored?.ownerId ?? accountOwnerId;
  // Any account's change can report a private meeting, so here an older copy may not move it.
  const isCurrent =
    !stored || closed.version === null || closed.version >= stored.version;
  const schedule =
    (isCurrent && !isCancelled ? readSchedule(closed.payload) : null) ??
    stored?.schedule;
  if (!schedule || ownerId === null) return;

  const endsForOwner =
    isCancelled && (isOnlyCopy || ownerId === accountOwnerId);
  const meetingId = await saveRecord(
    {
      meetingKey,
      ownerId,
      version: Math.max(closed.version ?? 0, stored?.version ?? 0),
      schedule: endsForOwner ? { ...schedule, status: "cancelled" } : schedule,
      content: null,
    },
    query,
  );
  await saveGuests(meetingId, [], false, query);
};

/** Cancels the record, or leaves only a busy block when the meeting is private. */
export const closeStoredMeeting = async (
  closed: ClosedMeeting,
  query: Query,
): Promise<void> => {
  if (closed.isPrivate) return closePrivateMeeting(closed, query);
  await query(
    `update public.crm_meetings
     set status = 'cancelled', source_version = greatest(source_version, $2::bigint), updated_at = now()
     where meeting_key = $1 and status <> 'cancelled'
       and fixture_run_id is not distinct from crm_private.current_fixture_run_id()`,
    [closed.meetingKey, closed.version],
  );
};

/**
 * Turns an address into a guest contact once it belongs to one, or once a reviewer chose
 * their contact. Deletes the other addresses, and the meetings with no one else, after 30 days.
 */
export const sweepUnknownGuests = async (query: Query): Promise<void> => {
  // The guest key must stay the one that toGuestKey makes.
  await query(
    `with linked as materialized (
       select guest.id, guest.meeting_id, guest.response, guest.fixture_run_id, coalesce(
         (
           select resolving.contact_id
           from crm_private.calendar_held_meetings as held
           join public.crm_match_queue as item on item.id = held.item_id and item.resolved_at is not null
           join public.crm_activity_events as resolving on resolving.id = item.event_id
           where held.meeting_key = meeting.meeting_key
             and held.fixture_run_id is not distinct from guest.fixture_run_id
             and held.guest_responses @> jsonb_build_array(jsonb_build_object('key', left(encode(sha256(
               convert_to(format('["%s",%s]', meeting.meeting_key, to_json(guest.email)), 'UTF8')
             ), 'hex'), 32)))
         ),
         (
           select contact_id from public.email_reply_matches
           where email = guest.email and fixture_run_id is not distinct from guest.fixture_run_id
         )
       ) as contact_id
       from public.crm_meeting_guests as guest
       join public.crm_meetings as meeting on meeting.id = guest.meeting_id
       where guest.email is not null
         and guest.fixture_run_id is not distinct from crm_private.current_fixture_run_id()
     ), added as (
       insert into public.crm_meeting_guests (meeting_id, contact_id, response, fixture_run_id)
       select distinct on (meeting_id, contact_id) meeting_id, contact_id, response, fixture_run_id
       from linked where contact_id is not null
       order by meeting_id, contact_id, response = 'accepted' desc, id
       on conflict do nothing
     )
     delete from public.crm_meeting_guests as guest using linked
     where guest.id = linked.id and linked.contact_id is not null`,
    [],
  );
  await query(
    `delete from public.crm_meeting_guests
     where email is not null and created_at < now() - make_interval(days => $1::int)
       and fixture_run_id is not distinct from crm_private.current_fixture_run_id()`,
    [UNKNOWN_GUEST_DAYS],
  );
  const hasNoAddress = `meeting.kind = 'unknown_guest'
    and meeting.fixture_run_id is not distinct from crm_private.current_fixture_run_id()
    and not exists (select 1 from public.crm_meeting_guests where meeting_id = meeting.id and email is not null)`;
  await query(
    `update public.crm_meetings as meeting set kind = 'prospect', updated_at = now()
     where ${hasNoAddress}
       and exists (select 1 from public.crm_meeting_guests where meeting_id = meeting.id and contact_id is not null)`,
    [],
  );
  await query(
    `delete from public.crm_meetings as meeting where ${hasNoAddress}`,
    [],
  );
};

import { z } from "../_vendor/esm/zod.js";
import type { MeetingCopy } from "./calendarCopies.ts";
import type { GoogleSyncSink } from "./googleSync.ts";
import {
  saveGuestRows,
  updateMeetingGuests,
  type GuestChange,
  type GuestRow,
} from "./meetingGuests.ts";
import { findTextReasons, hasVisibleText } from "./salesPrivacy.ts";

type Query = Parameters<GoogleSyncSink["processPage"]>[2];

const UNTITLED = "Meeting";
const MAX_TITLE_LENGTH = 200;
const MAX_MEET_URL_LENGTH = 256;
const MAX_TIME_ZONE_LENGTH = 64;
const UNKNOWN_GUEST_DAYS = 30;
const MEET_URL =
  /^(https:\/\/meet\.google\.com(?:\/[A-Za-z0-9_-]+)+)\/?(?:[?#]|$)/;
const STORED_TIME_ZONE = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/;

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
  guests: readonly GuestRow[];
};

type GuestTeam = {
  /** Null when the organizer is not a member. */
  organizerSalesId: number | null;
  teammateIds: readonly number[];
  isPartialList: boolean;
};

export type CapturedMeeting = GuestChange & {
  copies: readonly MeetingCopy[];
  isOurs: boolean;
  organizerSalesId: number | null;
  calendarUrl: string;
  payload: unknown;
};

export type ClosedMeeting = GuestTeam & {
  meetingKey: string;
  accountKey: string;
  copies: readonly MeetingCopy[];
  /** Null when the change has no date. */
  version: number | null;
  isPrivate: boolean;
  isCancelled: boolean;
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

const loadRecord = async (
  meetingKey: string,
  query: Query,
): Promise<StoredRecord | null> => {
  const { rows } = await query(
    `select owner_sales_id::float8 as "ownerId", source_version::float8 as version, status,
       time_zone as "timeZone",
       (extract(epoch from starts_at) * 1000)::float8 as "startsAt",
       (extract(epoch from ends_at) * 1000)::float8 as "endsAt",
       (
         select coalesce(jsonb_agg(jsonb_build_object(
           'contact_id', contact_id, 'sales_id', sales_id, 'email', email, 'response', response
         ) order by id), '[]')
         from public.crm_meeting_guests where meeting_id = meeting.id
       ) as guests
     from public.crm_meetings as meeting
     where meeting_key = $1
       and fixture_run_id is not distinct from crm_private.current_fixture_run_id()`,
    [meetingKey],
  );
  const [row] = rows as (Schedule &
    Pick<StoredRecord, "ownerId" | "version" | "guests">)[];
  if (!row) return null;
  const { ownerId, version, guests, ...schedule } = row;
  return { meetingKey, ownerId, version, guests, schedule };
};

/** The owner of each connected account, by the key that its copies have. */
const loadAccountOwners = async (
  copies: readonly MeetingCopy[],
  query: Query,
): Promise<ReadonlyMap<string, number>> => {
  const { rows } = await query(
    `select left(account_id, 32) as key, owner_sales_id::float8 as id from public.crm_google_accounts
     where left(account_id, 32) = any($1::text[])
       and fixture_run_id is not distinct from crm_private.current_fixture_run_id()`,
    [copies.map(({ account }) => account)],
  );
  return new Map(
    (rows as { key: string; id: number }[]).map(({ key, id }) => [key, id]),
  );
};

const hasCancelledCopies = (
  ownerId: number,
  copies: readonly MeetingCopy[],
  accountOwners: ReadonlyMap<string, number>,
): boolean => {
  const own = copies.filter(
    ({ account }) => accountOwners.get(account) === ownerId,
  );
  return own.length > 0 && own.every(({ isCancelled }) => isCancelled);
};

/**
 * A member who organizes the meeting owns it. Another meeting keeps its first owner until a newer
 * version comes without them, so that they cannot read what the meeting becomes.
 */
const pickOwner = (
  stored: StoredRecord | null,
  version: number | null,
  { organizerSalesId, teammateIds, isPartialList }: GuestTeam,
  accountOwnerId: number | null,
  hasCancelled: (ownerId: number) => boolean,
): number | null => {
  if (organizerSalesId !== null) return organizerSalesId;
  if (!stored) return accountOwnerId;
  const isNewer = version !== null && version > stored.version;
  const isLeftOut = !isPartialList && !teammateIds.includes(stored.ownerId);
  return isNewer && (isLeftOut || hasCancelled(stored.ownerId))
    ? accountOwnerId
    : stored.ownerId;
};

/** A busy block loses the outcome, because it can have none. */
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
     set owner_sales_id = excluded.owner_sales_id, source_version = excluded.source_version,
       starts_at = excluded.starts_at, ends_at = excluded.ends_at, time_zone = excluded.time_zone,
       is_all_day = excluded.is_all_day, status = excluded.status,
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

/** Another account's older copy can show that a cancelled meeting still takes place. */
const reopenRecord = (
  meetingKey: string,
  status: Schedule["status"],
  query: Query,
) =>
  query(
    `update public.crm_meetings set status = $2, updated_at = now()
     where meeting_key = $1 and status = 'cancelled'
       and fixture_run_id is not distinct from crm_private.current_fixture_run_id()`,
    [meetingKey, status],
  );

/** Stores the copy that capture chose as the meeting's current one. */
export const storeMeeting = async (
  meeting: CapturedMeeting,
  query: Query,
): Promise<void> => {
  const { meetingKey, accountKey, version, copies, payload } = meeting;
  const schedule = readSchedule(payload);
  if (!schedule) return;
  const stored = await loadRecord(meetingKey, query);
  if (stored && version < stored.version) {
    await reopenRecord(meetingKey, schedule.status, query);
    return;
  }
  const accountOwners = await loadAccountOwners(copies, query);
  const ownerId = pickOwner(
    stored,
    version,
    {
      organizerSalesId: meeting.organizerSalesId,
      teammateIds: meeting.teammates.map(({ salesId }) => salesId),
      isPartialList: meeting.isPartialList,
    },
    accountOwners.get(accountKey) ?? null,
    (id) => hasCancelledCopies(id, copies, accountOwners),
  );
  if (ownerId === null) return;

  const { kind, rows } = await updateMeetingGuests(
    meeting,
    stored?.guests ?? [],
    query,
  );
  if (kind === "expired") return;
  const content: Content | null =
    kind === "busy"
      ? null
      : {
          ...readContent(payload),
          kind,
          calendarUrl: meeting.calendarUrl,
          organizerSide: meeting.isOurs ? "ours" : "theirs",
        };
  const meetingId = await saveRecord(
    { meetingKey, ownerId, version, schedule, content },
    query,
  );
  await saveGuestRows(meetingId, rows, query);
};

const hasEnded = (
  ownerId: number,
  copies: readonly MeetingCopy[],
  accountOwners: ReadonlyMap<string, number>,
): boolean =>
  hasCancelledCopies(ownerId, copies, accountOwners) ||
  (copies.some(({ isCancelled }) => isCancelled) &&
    copies.every(
      ({ isCancelled, status }) => isCancelled || status === "deferred",
    ));

const closePrivateMeeting = async (
  closed: ClosedMeeting,
  query: Query,
): Promise<void> => {
  const { meetingKey, accountKey, copies, version } = closed;
  const stored = await loadRecord(meetingKey, query);
  const accountOwners = await loadAccountOwners(copies, query);
  // Any account's change can report a private meeting, so here an older copy may not move it.
  const isCurrent =
    !closed.isCancelled &&
    (!stored || version === null || version >= stored.version);
  const schedule =
    (isCurrent ? readSchedule(closed.payload) : null) ?? stored?.schedule;
  const ownerId = isCurrent
    ? pickOwner(
        stored,
        version,
        closed,
        accountOwners.get(accountKey) ?? null,
        (id) => hasCancelledCopies(id, copies, accountOwners),
      )
    : (stored?.ownerId ?? null);
  if (!schedule || ownerId === null) return;

  const openStatus =
    schedule.status === "cancelled" ? "confirmed" : schedule.status;
  const meetingId = await saveRecord(
    {
      meetingKey,
      ownerId,
      version: Math.max(isCurrent ? (version ?? 0) : 0, stored?.version ?? 0),
      schedule: {
        ...schedule,
        status: hasEnded(ownerId, copies, accountOwners)
          ? "cancelled"
          : openStatus,
      },
      content: null,
    },
    query,
  );
  await saveGuestRows(meetingId, [], query);
};

/**
 * Cancels the record, or leaves only a busy block when the meeting is private. The record keeps
 * the version of its content, which a cancellation does not change.
 */
export const closeStoredMeeting = async (
  closed: ClosedMeeting,
  query: Query,
): Promise<void> => {
  if (closed.isPrivate) return closePrivateMeeting(closed, query);
  await query(
    `update public.crm_meetings set status = 'cancelled', updated_at = now()
     where meeting_key = $1 and status <> 'cancelled'
       and fixture_run_id is not distinct from crm_private.current_fixture_run_id()`,
    [closed.meetingKey],
  );
};

// The key must stay the one that toGuestKey makes.
const GUEST_KEY = `left(encode(sha256(
  convert_to(format('["%s",%s]', meeting.meeting_key, to_json(guest.email)), 'UTF8')
), 'hex'), 32)`;

/**
 * Turns an address into a guest contact once it belongs to one, or once a reviewer chose
 * their contact. Deletes the other addresses, and the meetings with no one else, after 30 days.
 */
export const sweepUnknownGuests = async (query: Query): Promise<void> => {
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
             and held.guest_responses @> jsonb_build_array(jsonb_build_object('key', ${GUEST_KEY}))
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
       on conflict (meeting_id, contact_id) do update
       set response = excluded.response where excluded.response = 'accepted'
     )
     delete from public.crm_meeting_guests as guest using linked
     where guest.id = linked.id and linked.contact_id is not null`,
    [],
  );
  await query(
    `with expired as (
       delete from public.crm_meeting_guests as guest using public.crm_meetings as meeting
       where meeting.id = guest.meeting_id and guest.email is not null
         and guest.created_at < now() - make_interval(days => $1::int)
         and guest.fixture_run_id is not distinct from crm_private.current_fixture_run_id()
       returning meeting.meeting_key, meeting.source_version, ${GUEST_KEY} as guest_key
     ), grouped as (
       select meeting_key, jsonb_agg(jsonb_build_object('key', guest_key, 'version', source_version)) as guests
       from expired group by meeting_key
     )
     update crm_private.calendar_guest_lists as list
     set expired_guests = list.expired_guests || grouped.guests
     from grouped
     where list.meeting_key = grouped.meeting_key
       and list.fixture_run_id is not distinct from crm_private.current_fixture_run_id()`,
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

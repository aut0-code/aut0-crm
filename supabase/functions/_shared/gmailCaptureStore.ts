import type { EmailActivity } from "./gmailCapture.ts";
import type { GoogleSyncSink } from "./googleSync.ts";
import type { ParticipantRef } from "./salesPrivacy.ts";

export type Query = Parameters<GoogleSyncSink["processPage"]>[2];

type Id = number | bigint;

export type MessageState = {
  eventId: Id | null;
  contactId: number | null;
  hasAmbiguousCopy: boolean;
  copyKeys: ReadonlySet<string>;
};

const ACTIVITY_SOURCE = "gmail";
const ACTIVITY_CHANNEL = "email";
const PARTICIPANT_COLUMNS = `case when contact_id is null then 'sale' else 'contact' end as kind,
  coalesce(contact_id, sales_id) as id`;

const toParticipants = (rows: unknown[]): ParticipantRef[] =>
  (rows as { kind: ParticipantRef["kind"]; id: Id }[]).map(({ kind, id }) => ({
    kind,
    id: Number(id),
  }));

/** Copies of one message reach several mailbox streams, so captures run one at a time until each commits. */
export const lockCapture = (query: Query) =>
  query("select pg_advisory_xact_lock(hashtext('crm_gmail_capture'))", []);

export const loadMessageStates = async (
  messageIds: string[],
  query: Query,
): Promise<ReadonlyMap<string, MessageState>> => {
  const { rows } = await query(
    `select message.id, event.id as event_id, event.contact_id,
       coalesce(bool_or(copy.is_ambiguous), false) as has_ambiguous_copy,
       coalesce(array_agg(copy.copy_key) filter (where copy.copy_key is not null), '{}') as copy_keys
     from unnest($2::text[]) as message(id)
     cross join (select crm_private.current_fixture_run_id() as id) as run
     left join public.crm_activity_events event
       on event.source = $1 and event.source_event_id = message.id
       and event.fixture_run_id is not distinct from run.id
     left join crm_private.gmail_message_copies copy
       on copy.source_event_id = message.id
       and copy.fixture_run_id is not distinct from run.id
     group by message.id, event.id, event.contact_id`,
    [ACTIVITY_SOURCE, messageIds],
  );
  return new Map(
    (
      rows as {
        id: string;
        event_id: Id | null;
        contact_id: Id | null;
        has_ambiguous_copy: boolean;
        copy_keys: string[];
      }[]
    ).map(({ id, event_id, contact_id, has_ambiguous_copy, copy_keys }) => [
      id,
      {
        eventId: event_id,
        contactId: contact_id === null ? null : Number(contact_id),
        hasAmbiguousCopy: has_ambiguous_copy,
        copyKeys: new Set(copy_keys),
      },
    ]),
  );
};

export const recordCopies = (
  sourceEventId: string,
  copyKeys: string[],
  isAmbiguous: boolean,
  query: Query,
) =>
  query(
    `insert into crm_private.gmail_message_copies as stored
       (fixture_run_id, source_event_id, copy_key, is_ambiguous)
     select crm_private.current_fixture_run_id(), $1, copy_key, $3
     from unnest($2::text[]) as copy_key
     on conflict on constraint gmail_message_copies_copy_key
     do update set is_ambiguous = excluded.is_ambiguous`,
    [sourceEventId, [...new Set(copyKeys)], isAmbiguous],
  );

export const addParticipants = (
  eventId: Id,
  participants: ParticipantRef[],
  query: Query,
) =>
  query(
    `insert into public.crm_activity_participants (event_id, contact_id, sales_id)
     select $1, case kind when 'contact' then id end, case kind when 'sale' then id end
     from jsonb_to_recordset($2::text::jsonb) as participant(kind text, id bigint)
     on conflict do nothing`,
    [eventId, JSON.stringify(participants)],
  );

/** Returns every participant known for the held message, the given ones included. */
export const holdParticipants = async (
  sourceEventId: string,
  participants: ParticipantRef[],
  query: Query,
): Promise<ParticipantRef[]> => {
  await query(
    `insert into crm_private.gmail_held_participants
       (fixture_run_id, source_event_id, contact_id, sales_id)
     select crm_private.current_fixture_run_id(), $1,
       case kind when 'contact' then id end, case kind when 'sale' then id end
     from jsonb_to_recordset($2::text::jsonb) as participant(kind text, id bigint)
     on conflict do nothing`,
    [sourceEventId, JSON.stringify(participants)],
  );
  const { rows } = await query(
    `select ${PARTICIPANT_COLUMNS}
     from crm_private.gmail_held_participants
     where source_event_id = $1
       and fixture_run_id is not distinct from crm_private.current_fixture_run_id()
     order by contact_id, sales_id`,
    [sourceEventId],
  );
  return toParticipants(rows);
};

export const logActivity = async (
  { participant_ids, ...event }: EmailActivity,
  query: Query,
) => {
  const { rows } = await query(
    "select event_id from public.log_crm_activity($1::text::jsonb)",
    [
      JSON.stringify({
        ...event,
        source: ACTIVITY_SOURCE,
        channel: ACTIVITY_CHANNEL,
      }),
    ],
  );
  const [{ event_id }] = rows as { event_id: Id }[];
  await addParticipants(event_id, participant_ids, query);
};

/** Returns the participants that the removed activity had. */
export const removeActivity = async (
  eventId: Id,
  query: Query,
): Promise<ParticipantRef[]> => {
  const { rows } = await query(
    `select ${PARTICIPANT_COLUMNS}
     from public.crm_activity_participants where event_id = $1
     order by contact_id, sales_id`,
    [eventId],
  );
  await query("delete from public.crm_activity_events where id = $1", [
    eventId,
  ]);
  return toParticipants(rows);
};

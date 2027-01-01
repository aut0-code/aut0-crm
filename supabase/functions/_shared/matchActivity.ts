import type {
  HeldMeeting,
  StoredMeeting,
  UpdateReview,
} from "./calendarReview.ts";
import type { HoldForReview } from "./gmailCapture.ts";

/**
 * Stores no participants: capture keeps the full set in `crm_private.gmail_held_participants`,
 * and the database adds it to the activity that resolves the item.
 */
export const holdForReview: HoldForReview = async (activities, query) => {
  const items = activities.map(
    ({ source_event_id, direction, occurred_at, summary, source_url }) => ({
      source_event_id,
      direction,
      occurred_at,
      summary,
      source_url,
    }),
  );
  await query(
    `insert into public.crm_match_queue
       (source, source_event_id, channel, direction, occurred_at, summary, source_url, fixture_run_id)
     select 'gmail', source_event_id, 'email', direction, occurred_at, summary, source_url,
       crm_private.current_fixture_run_id()
     from jsonb_to_recordset($1::text::jsonb) as item(
       source_event_id text, direction text, occurred_at timestamptz, summary text, source_url text
     )
     on conflict on constraint crm_match_queue_source_event_key do nothing`,
    [JSON.stringify(items)],
  );
};

type Query = Parameters<UpdateReview>[2];

type StoredItem = { item_id: string; meeting: StoredMeeting };

const HELD_MEETING_FIELDS = `jsonb_to_record($1::text::jsonb) as held(
  source_event_id text, direction text, occurred_at timestamptz, summary text, source_url text,
  meeting_key text, account_key text, interest text, guest_responses jsonb, participant_ids jsonb
)`;

// A merge moves the resolving activity to the kept contact, but not the item's resolved_contact_id.
const loadMeeting = async (
  meetingKey: string,
  query: Query,
): Promise<StoredItem | undefined> => {
  const { rows } = await query(
    `select item.id::text as item_id,
       jsonb_build_object(
         'source_event_id', item.source_event_id, 'direction', item.direction,
         'occurred_at', item.occurred_at, 'summary', item.summary, 'source_url', item.source_url,
         'meeting_key', held.meeting_key, 'account_key', held.account_key, 'interest', held.interest,
         'guest_responses', held.guest_responses, 'participant_ids', held.participant_ids,
         'decision', case when item.resolved_at is not null
           then jsonb_build_object('contact_id', resolving.contact_id) end
       ) as meeting
     from crm_private.calendar_held_meetings as held
     join public.crm_match_queue as item on item.id = held.item_id
     left join public.crm_activity_events as resolving on resolving.id = item.event_id
     where held.meeting_key = $1
       and held.fixture_run_id is not distinct from crm_private.current_fixture_run_id()
     for update of item`,
    [meetingKey],
  );
  return (rows as StoredItem[])[0];
};

const insertMeeting = (meeting: HeldMeeting, query: Query) =>
  query(
    `with held as (select * from ${HELD_MEETING_FIELDS}),
     item as (
       insert into public.crm_match_queue
         (source, source_event_id, channel, direction, occurred_at, summary, source_url, fixture_run_id)
       select 'google_calendar', source_event_id, 'meeting', direction, occurred_at, summary, source_url,
         crm_private.current_fixture_run_id()
       from held
       returning id, fixture_run_id
     )
     insert into crm_private.calendar_held_meetings
       (item_id, fixture_run_id, meeting_key, account_key, interest, guest_responses, participant_ids)
     select item.id, item.fixture_run_id, held.meeting_key, held.account_key, held.interest,
       held.guest_responses, held.participant_ids
     from item cross join held`,
    [JSON.stringify(meeting)],
  );

const updateMeeting = (itemId: string, meeting: HeldMeeting, query: Query) =>
  query(
    `with held as (select * from ${HELD_MEETING_FIELDS}),
     item as (
       update public.crm_match_queue as item
       set source_event_id = held.source_event_id, direction = held.direction,
         occurred_at = held.occurred_at, summary = held.summary, source_url = held.source_url
       from held
       where item.id = $2::bigint
     )
     update crm_private.calendar_held_meetings as stored
     set account_key = held.account_key, interest = held.interest,
       guest_responses = held.guest_responses, participant_ids = held.participant_ids
     from held
     where stored.item_id = $2::bigint`,
    [JSON.stringify(meeting), itemId],
  );

const updateDecidedGuests = (
  itemId: string,
  { account_key, guest_responses }: HeldMeeting,
  query: Query,
) =>
  query(
    `update crm_private.calendar_held_meetings
     set account_key = $2, guest_responses = $3::text::jsonb
     where item_id = $1::bigint`,
    [itemId, account_key, JSON.stringify(guest_responses)],
  );

export const holdMeetingForReview: UpdateReview = async (
  meetingKey,
  update,
  query,
) => {
  const stored = await loadMeeting(meetingKey, query);
  const meeting = await update(stored?.meeting ?? null);
  if (stored?.meeting.decision) {
    if (meeting) await updateDecidedGuests(stored.item_id, meeting, query);
  } else if (stored && meeting) {
    await updateMeeting(stored.item_id, meeting, query);
  } else if (meeting) {
    await insertMeeting(meeting, query);
  } else if (stored) {
    await query("delete from public.crm_match_queue where id = $1::bigint", [
      stored.item_id,
    ]);
  }
};

import type { HeldMeeting, UpdateReview } from "./calendarCapture.ts";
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

type StoredMeeting = {
  item_id: string;
  is_resolved: boolean;
  meeting: HeldMeeting;
};

const HELD_MEETING_FIELDS = `jsonb_to_record($1::text::jsonb) as held(
  source_event_id text, direction text, occurred_at timestamptz, summary text, source_url text,
  meeting_key text, account_key text, interest text, accepted_guest_keys text[], participant_ids jsonb
)`;

const loadMeeting = async (
  meetingKey: string,
  query: Query,
): Promise<StoredMeeting | undefined> => {
  const { rows } = await query(
    `select item.id::text as item_id, item.resolved_at is not null as is_resolved,
       jsonb_build_object(
         'source_event_id', item.source_event_id, 'direction', item.direction,
         'occurred_at', item.occurred_at, 'summary', item.summary, 'source_url', item.source_url,
         'meeting_key', held.meeting_key, 'account_key', held.account_key, 'interest', held.interest,
         'accepted_guest_keys', held.accepted_guest_keys, 'participant_ids', held.participant_ids
       ) as meeting
     from crm_private.calendar_held_meetings as held
     join public.crm_match_queue as item on item.id = held.item_id
     where held.meeting_key = $1
       and held.fixture_run_id is not distinct from crm_private.current_fixture_run_id()
     for update of item`,
    [meetingKey],
  );
  return (rows as StoredMeeting[])[0];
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
       (item_id, fixture_run_id, meeting_key, account_key, interest, accepted_guest_keys, participant_ids)
     select item.id, item.fixture_run_id, held.meeting_key, held.account_key, held.interest,
       held.accepted_guest_keys, held.participant_ids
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
       accepted_guest_keys = held.accepted_guest_keys, participant_ids = held.participant_ids
     from held
     where stored.item_id = $2::bigint`,
    [JSON.stringify(meeting), itemId],
  );

// A merge moves the resolving activity to the kept contact, but not the item's resolved_contact_id.
const followDecision = (
  itemId: string,
  {
    source_event_id,
    direction,
    occurred_at,
    summary,
    source_url,
    meeting_key,
    interest,
    participant_ids,
  }: HeldMeeting,
  query: Query,
) =>
  query(
    `select crm_private.log_held_meeting($2::text::jsonb, resolving.contact_id, $3::text, $4::text::jsonb)
     from public.crm_match_queue as item
     join public.crm_activity_events as resolving on resolving.id = item.event_id
     where item.id = $1::bigint
       and $5::text is distinct from (
         select latest.summary
         from public.crm_activity_events as latest
         where latest.source = 'google_calendar'
           and split_part(latest.source_event_id, '.', 1) = $6::text
           and latest.contact_id = resolving.contact_id
           and latest.fixture_run_id is not distinct from item.fixture_run_id
         order by latest.occurred_at desc, latest.id desc
         limit 1
       )`,
    [
      itemId,
      JSON.stringify({
        source_event_id,
        direction,
        occurred_at,
        summary,
        source_url,
      }),
      interest,
      JSON.stringify(participant_ids),
      summary,
      meeting_key,
    ],
  );

export const holdMeetingForReview: UpdateReview = async (
  meetingKey,
  update,
  query,
) => {
  const stored = await loadMeeting(meetingKey, query);
  if (stored?.is_resolved) {
    const changed = await update(null);
    if (changed) await followDecision(stored.item_id, changed, query);
    return;
  }

  const meeting = await update(stored?.meeting ?? null);
  if (stored && meeting) {
    await updateMeeting(stored.item_id, meeting, query);
  } else if (meeting) {
    await insertMeeting(meeting, query);
  } else if (stored) {
    await query("delete from public.crm_match_queue where id = $1::bigint", [
      stored.item_id,
    ]);
  }
};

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

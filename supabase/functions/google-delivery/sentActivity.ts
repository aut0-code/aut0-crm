import {
  addParticipants,
  loadMessageStates,
  lockCapture,
  logActivity,
  recordCopies,
  type Query,
} from "../_shared/gmailCaptureStore.ts";
import { sha256Hex } from "../_shared/googleSync.ts";
import type { ParticipantRef } from "../_shared/salesPrivacy.ts";
import type { SentMessageMetadata } from "./gmailSender.ts";

export type SentRecord = {
  accountId: string;
  messageId: string;
  metadata: SentMessageMetadata;
  contactId: number;
  saleId: number;
};

const findLiveContactId = async (
  contactId: number,
  query: Query,
): Promise<number | null> => {
  const { rows } = await query(
    `select contact.id
     from crm_private.contact_merge_chain($1) as chain(contact_id)
     join public.contacts as contact on contact.id = chain.contact_id
     where contact.fixture_run_id is not distinct from crm_private.current_fixture_run_id()
       and not exists (
         select 1 from crm_private.contact_merges as merge where merge.loser_id = contact.id
       )`,
    [contactId],
  );
  const [contact] = rows as { id: number | bigint }[];
  return contact ? Number(contact.id) : null;
};

/** The copy and its activity belong to the fixture run of the member that the claims name. */
const actAsSale = (saleId: number, query: Query) =>
  query(
    `select set_config('request.jwt.claims', jsonb_build_object('sub', user_id)::text, true)
     from public.sales where id = $1`,
    [saleId],
  );

/**
 * Logs a sent message under the event ID, copy key and time that Gmail capture
 * computes for it, so that whichever runs second adds nothing. A message that
 * capture holds for review, or logged for another contact, is left to capture.
 * Run it in a transaction: the capture lock and the sender's claims last until that ends.
 */
export const logSentActivity = async (
  { accountId, messageId, metadata, ...person }: SentRecord,
  query: Query,
): Promise<void> => {
  const { sourceEventId, occurredAt, sourceUrl } = metadata;
  await actAsSale(person.saleId, query);
  await lockCapture(query);
  const states = await loadMessageStates([sourceEventId], query);
  const state = states.get(sourceEventId);
  const copyKey = await sha256Hex(`${accountId}:${messageId}`);
  if (state?.copyKeys.has(copyKey) || state?.hasAmbiguousCopy) return;

  const contactId = await findLiveContactId(person.contactId, query);
  const loggedContactId = state?.contactId ?? contactId;
  if (contactId === null || loggedContactId !== contactId) return;

  const participants: ParticipantRef[] = [
    { kind: "contact", id: contactId },
    { kind: "sale", id: person.saleId },
  ];
  await recordCopies(sourceEventId, [copyKey], false, query);
  if (state && state.eventId !== null) {
    await addParticipants(state.eventId, participants, query);
    return;
  }
  await logActivity(
    {
      source_event_id: sourceEventId,
      direction: "outbound",
      occurred_at: occurredAt,
      summary: "Sent a sales email",
      source_url: sourceUrl,
      // Capture fills it in later, if it passes the screen for subjects.
      subject: null,
      contact_id: contactId,
      participant_ids: participants,
    },
    query,
  );
};

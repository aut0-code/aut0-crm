import { toKey } from "./calendarGuestList.ts";
import { CalendarWriteError } from "./calendarWriteError.ts";
import type {
  CalendarActor,
  CalendarWriterDeps,
  ChangeMeetingResult,
  ChangeRequest,
} from "./calendarWriter.ts";
import {
  loadMeetingView,
  loadWriteAccount,
  STALE_PENDING_MS,
  type Claim,
  type StoredMeetingView,
  type WriteAccount,
} from "./calendarWriteStore.ts";
import { GOOGLE_CAPABILITIES } from "./googleCapabilities.ts";

type Query = CalendarWriterDeps["query"];

export type LinkedMeeting = {
  meeting: StoredMeetingView;
  account: WriteAccount;
  googleEventId: string;
  googleEtag: string | null;
};

const loadLinkedMeeting = async (
  meetingId: number,
  { saleId }: CalendarActor,
  fixtureRunId: string | null,
  query: Query,
): Promise<LinkedMeeting> => {
  const { rows } = await query(
    `select account.account_id as "accountId", account.account_email as "accountEmail",
       link.google_event_id as "googleEventId", link.google_etag as "googleEtag"
     from public.crm_meetings as meeting
     join crm_private.calendar_meeting_links as link
       on link.meeting_key = meeting.meeting_key
       and link.fixture_run_id is not distinct from meeting.fixture_run_id
     join public.crm_google_accounts as account
       on account.account_id = link.account_id
       and account.owner_sales_id = meeting.owner_sales_id
       and account.fixture_run_id is not distinct from meeting.fixture_run_id
     where meeting.id = $1::bigint
       and meeting.owner_sales_id = $2::bigint
       and meeting.fixture_run_id is not distinct from $3::text
       and account.status = 'connected'
       and $4::text = any (account.capabilities)
     order by account.account_id
     limit 1`,
    [meetingId, saleId, fixtureRunId, GOOGLE_CAPABILITIES.write_calendar],
  );
  const [link] = rows as (Pick<LinkedMeeting, "googleEventId" | "googleEtag"> &
    Omit<WriteAccount, "fixtureRunId">)[];
  const meeting =
    link && (await loadMeetingView("id", meetingId, fixtureRunId, query));
  if (!meeting) throw new CalendarWriteError("meeting_not_found");
  const { accountId, accountEmail, googleEventId, googleEtag } = link;
  return {
    meeting,
    account: { accountId, accountEmail, fixtureRunId },
    googleEventId,
    googleEtag,
  };
};

export type ClaimedChange = {
  mayHaveLanded: boolean;
  claim: Claim;
  target: LinkedMeeting;
};

const isStaleRequest = (
  { expectedVersion, expectedEtag }: ChangeRequest,
  { meeting, googleEtag }: LinkedMeeting,
): boolean =>
  meeting.status === "cancelled" ||
  meeting.version !== expectedVersion ||
  (expectedEtag !== undefined && expectedEtag !== googleEtag);

type StoredRequest = {
  id: number;
  accountId: string;
  requestHash: string;
  /** Null once the record was deleted. Not the requested ID when the change stored it again. */
  meetingId: number | null;
  state: "pending" | "succeeded" | "failed" | "unknown";
  createdAtMs: number;
};

const lockStoredRequest = async (
  { saleId }: CalendarActor,
  { action, requestId }: ChangeRequest,
  fixtureRunId: string | null,
  query: Query,
): Promise<StoredRequest | undefined> => {
  const { rows } = await query(
    `select id::float8 as id, account_id as "accountId", request_hash as "requestHash", state,
       meeting_id::float8 as "meetingId",
       (extract(epoch from created_at) * 1000)::float8 as "createdAtMs"
     from crm_private.calendar_write_requests
     where fixture_run_id is not distinct from $1::text and owner_sales_id = $2::bigint
       and action = $3 and request_id = $4
     for update`,
    [fixtureRunId, saleId, action, requestId],
  );
  return (rows as StoredRequest[])[0];
};

const insertClaim = async (
  { saleId }: CalendarActor,
  { action, requestId, meetingId, expectedVersion }: ChangeRequest,
  requestHash: string,
  { account, googleEventId }: LinkedMeeting,
  claimedAtMs: number,
  query: Query,
): Promise<Claim> => {
  const { rows } = await query(
    `insert into crm_private.calendar_write_requests
       (fixture_run_id, owner_sales_id, action, request_id, account_id, request_hash,
        google_event_id, meeting_key, meeting_id, expected_version, state, created_at)
     values ($1, $2::bigint, $3, $4, $5, $6, $7, $8, $9::bigint, $10::bigint, 'pending',
       to_timestamp($11::float8 / 1000))
     on conflict on constraint calendar_write_requests_request_key do nothing
     returning id::float8 as id`,
    [
      account.fixtureRunId,
      saleId,
      action,
      requestId,
      account.accountId,
      requestHash,
      googleEventId,
      await toKey(googleEventId),
      meetingId,
      expectedVersion,
      claimedAtMs,
    ],
  );
  const [created] = rows as { id: number }[];
  if (!created) throw new CalendarWriteError("calendar_write_in_progress");
  return { id: created.id, claimedAtMs };
};

const reopenClaim = async (
  { id }: StoredRequest,
  claimedAtMs: number,
  query: Query,
): Promise<Claim> => {
  await query(
    `update crm_private.calendar_write_requests
     set state = 'pending', failure_code = null, settled_at = null,
       created_at = to_timestamp($2::float8 / 1000)
     where id = $1::bigint`,
    [id, claimedAtMs],
  );
  return { id, claimedAtMs };
};

export const claimChange = async (
  actor: CalendarActor,
  request: ChangeRequest,
  requestHash: string,
  deps: CalendarWriterDeps,
): Promise<ClaimedChange | ChangeMeetingResult> => {
  const { fixtureRunId } = await loadWriteAccount(actor, deps.query);
  return deps.transaction(async (query) => {
    const claimedAtMs = deps.now().getTime();
    const stored = await lockStoredRequest(actor, request, fixtureRunId, query);
    if (stored && stored.requestHash !== requestHash) {
      throw new CalendarWriteError("request_id_conflict");
    }
    if (stored?.state === "succeeded") {
      const { meetingId } = stored;
      const linked =
        meetingId !== null &&
        (await loadLinkedMeeting(meetingId, actor, fixtureRunId, query));
      return { outcome: "succeeded", meeting: linked ? linked.meeting : null };
    }
    const target = await loadLinkedMeeting(
      request.meetingId,
      actor,
      fixtureRunId,
      query,
    );
    if (stored && stored.accountId !== target.account.accountId) {
      throw new CalendarWriteError("request_id_conflict");
    }
    if (
      stored?.state === "pending" &&
      claimedAtMs - stored.createdAtMs < STALE_PENDING_MS
    ) {
      throw new CalendarWriteError("calendar_write_in_progress");
    }
    const mayHaveLanded = stored !== undefined && stored.state !== "failed";
    if (!mayHaveLanded && isStaleRequest(request, target)) {
      return { outcome: "conflict", current: target.meeting };
    }
    const claim = stored
      ? await reopenClaim(stored, claimedAtMs, query)
      : await insertClaim(
          actor,
          request,
          requestHash,
          target,
          claimedAtMs,
          query,
        );
    return { mayHaveLanded, claim, target };
  });
};

import type { GoogleSyncSink } from "./googleSync.ts";

type Query = Parameters<GoogleSyncSink["processPage"]>[2];

/** A deferred copy belongs to a guest whose organizer's own copy is synced. */
export type CopyStatus = "open" | "cancelled" | "private" | "deferred";

type CopyKeys = { meeting: string; account: string };

export type MeetingCopy = {
  account: string;
  status: CopyStatus;
  /** Epoch milliseconds, or 0 when unknown. */
  version: number;
  /**
   * The version that made a private copy private, or 0 when unknown. A later
   * cancellation moves only an unknown one. Null for any other status.
   */
  privateVersion: number | null;
  undatedClosures: readonly CopyStatus[];
  /** A private copy keeps its status when it is cancelled. */
  isCancelled: boolean;
};

/** Google can omit the change time of a cancelled event, so `version` can be null. */
type CopyChange = {
  status: CopyStatus;
  version: number | null;
  isCancelled: boolean;
};

export type RecordedCopies = {
  copies: readonly MeetingCopy[];
  isNewVersion: boolean;
};

/** Leaves out the copies of accounts in another fixture run. */
const loadCopies = async (
  { meeting, account }: CopyKeys,
  query: Query,
): Promise<MeetingCopy[]> => {
  const { rows } = await query(
    `select account_key, status, version, private_version, undated_closures, is_cancelled
     from public.crm_calendar_copies as copy
     where meeting_key = $1 and (account_key = $2 or (
       select fixture_run_id from public.crm_google_accounts
       where left(account_id, 32) = copy.account_key
     ) is not distinct from crm_private.current_fixture_run_id())
     order by account_key`,
    [meeting, account],
  );
  return (
    rows as {
      account_key: string;
      status: CopyStatus;
      version: number | bigint;
      private_version: number | bigint | null;
      undated_closures: CopyStatus[];
      is_cancelled: boolean;
    }[]
  ).map(
    ({
      account_key,
      status,
      version,
      private_version,
      undated_closures,
      is_cancelled,
    }) => ({
      account: account_key,
      status,
      version: Number(version),
      privateVersion: private_version === null ? null : Number(private_version),
      undatedClosures: undated_closures,
      isCancelled: is_cancelled,
    }),
  );
};

const isStale = (
  known: MeetingCopy,
  { status, version }: CopyChange,
): boolean => {
  // A repeated closure without a date cannot be told from a replay, so it never undoes a restore.
  if (version === null) return known.undatedClosures.includes(status);
  if (version !== known.version) return version < known.version;
  const isKnownClosed =
    known.status === "cancelled" || known.status === "private";
  return isKnownClosed && (status === "open" || status === "deferred");
};

const applyChange = (
  known: MeetingCopy | undefined,
  account: string,
  { status, version, isCancelled }: CopyChange,
): MeetingCopy => {
  const undatedClosures = known?.undatedClosures ?? [];
  const newVersion = version ?? known?.version ?? 0;
  const staysPrivate = known?.status === "private" && status === "cancelled";
  const isPrivate = staysPrivate || status === "private";
  // The cancellation is the latest time at which an undated copy became private.
  const privateSince = (staysPrivate && known.privateVersion) || newVersion;
  return {
    account,
    status: isPrivate ? "private" : status,
    version: newVersion,
    privateVersion: isPrivate ? privateSince : null,
    undatedClosures:
      version === null ? [...undatedClosures, status] : undatedClosures,
    // A change of the same version cannot undo a cancellation.
    isCancelled:
      isCancelled || (known?.version === newVersion && known.isCancelled),
  };
};

/**
 * Marks every open copy as cancelled, because the organizer cancelled the meeting for
 * everyone. Only a copy that is newer than the cancellation can open it again.
 */
export const cancelOpenCopies = async (
  meeting: string,
  copies: readonly MeetingCopy[],
  version: number | null,
  query: Query,
): Promise<MeetingCopy[]> => {
  const closed = copies.map((copy): MeetingCopy =>
    copy.status === "open"
      ? {
          ...copy,
          status: "cancelled",
          version: Math.max(copy.version, version ?? 0),
          isCancelled: true,
        }
      : copy,
  );
  await query(
    `update public.crm_calendar_copies
     set status = 'cancelled', version = greatest(version, $3::bigint), is_cancelled = true
     where meeting_key = $1 and account_key = any($2::text[]) and status = 'open'`,
    [meeting, copies.map(({ account }) => account), version ?? 0],
  );
  return closed;
};

/**
 * Remembers the newest version of an account's copy and returns every copy of the
 * meeting. Returns null and stores nothing when the change is older than the
 * account's known copy, would reopen a closed copy of the same version, or repeats
 * an undated closure.
 */
export const recordCopy = async (
  keys: CopyKeys,
  change: CopyChange,
  query: Query,
): Promise<RecordedCopies | null> => {
  const { meeting, account } = keys;
  const stored = await loadCopies(keys, query);
  const known = stored.find((copy) => copy.account === account);
  if (known && isStale(known, change)) return null;

  const copy = applyChange(known, account, change);
  await query(
    `insert into public.crm_calendar_copies
       (meeting_key, account_key, status, version, private_version, undated_closures, is_cancelled)
     values ($1, $2, $3, $4, $5, $6::text[], $7)
     on conflict (meeting_key, account_key) do update
     set status = excluded.status, version = excluded.version,
       private_version = excluded.private_version,
       undated_closures = excluded.undated_closures, is_cancelled = excluded.is_cancelled`,
    [
      meeting,
      account,
      copy.status,
      copy.version,
      copy.privateVersion,
      copy.undatedClosures,
      copy.isCancelled,
    ],
  );
  return {
    copies: [...stored.filter((other) => other !== known), copy],
    isNewVersion: !known || copy.version > known.version,
  };
};

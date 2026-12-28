import type { GoogleSyncSink } from "./googleSync.ts";

type Query = Parameters<GoogleSyncSink["processPage"]>[2];

/** A deferred copy belongs to a guest whose organizer's own copy is synced. */
export type CopyStatus = "open" | "cancelled" | "private" | "deferred";

type CopyKeys = { meeting: string; account: string };

type MeetingCopy = {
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
};

/** Google can omit the change time of a cancelled event, so `version` can be null. */
type CopyChange = { status: CopyStatus; version: number | null };

type RecordedCopies = {
  copies: readonly MeetingCopy[];
  isNewVersion: boolean;
};

const loadCopies = async (
  meetingKey: string,
  query: Query,
): Promise<MeetingCopy[]> => {
  const { rows } = await query(
    `select account_key, status, version, private_version, undated_closures
     from public.crm_calendar_copies where meeting_key = $1
     order by account_key`,
    [meetingKey],
  );
  return (
    rows as {
      account_key: string;
      status: CopyStatus;
      version: number | bigint;
      private_version: number | bigint | null;
      undated_closures: CopyStatus[];
    }[]
  ).map(
    ({ account_key, status, version, private_version, undated_closures }) => ({
      account: account_key,
      status,
      version: Number(version),
      privateVersion: private_version === null ? null : Number(private_version),
      undatedClosures: undated_closures,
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
  { status, version }: CopyChange,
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
  };
};

/**
 * Remembers the newest version of an account's copy and returns every copy of the
 * meeting. Returns null and stores nothing when the change is older than the
 * account's known copy, would reopen a closed copy of the same version, or repeats
 * an undated closure.
 */
export const recordCopy = async (
  { meeting, account }: CopyKeys,
  change: CopyChange,
  query: Query,
): Promise<RecordedCopies | null> => {
  const stored = await loadCopies(meeting, query);
  const known = stored.find((copy) => copy.account === account);
  if (known && isStale(known, change)) return null;

  const copy = applyChange(known, account, change);
  await query(
    `insert into public.crm_calendar_copies
       (meeting_key, account_key, status, version, private_version, undated_closures)
     values ($1, $2, $3, $4, $5, $6::text[])
     on conflict (meeting_key, account_key) do update
     set status = excluded.status, version = excluded.version,
       private_version = excluded.private_version,
       undated_closures = excluded.undated_closures`,
    [
      meeting,
      account,
      copy.status,
      copy.version,
      copy.privateVersion,
      copy.undatedClosures,
    ],
  );
  return {
    copies: [...stored.filter((other) => other !== known), copy],
    isNewVersion: !known || copy.version > known.version,
  };
};

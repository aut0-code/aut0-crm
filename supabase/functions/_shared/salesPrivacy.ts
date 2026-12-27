export type Direction = "inbound" | "outbound";

export type ParticipantRef = { kind: "contact" | "sale"; id: number };

export type SalesSummaryRecord = {
  direction: Direction;
  occurred_at: string;
  participant_ids: ParticipantRef[];
  source_url: string;
  summary: string;
};

export type FieldErrorCode =
  "missing" | "invalid" | "too_long" | "not_access_controlled";

export type FieldError = {
  field: keyof SalesSummaryRecord | "input";
  code: FieldErrorCode;
};

export type SalesSummaryResult =
  | { status: "accepted"; record: SalesSummaryRecord }
  | { status: "rejected"; errors: FieldError[] };

export type SalesSummaryLogEvent =
  | {
      status: "accepted";
      direction: Direction;
      occurred_at: string;
      participant_count: number;
    }
  | { status: "rejected"; errors: FieldError[] };

export type SalesSummaryOptions = {
  sourceHosts?: readonly string[];
  now?: Date;
};

type Checked<T> = { value: T } | { code: FieldErrorCode };

export const MAX_SUMMARY_LENGTH = 500;
export const MAX_PARTICIPANTS = 50;
export const MAX_FUTURE_SKEW_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_SOURCE_HOSTS: readonly string[] = [
  "mail.google.com",
  "calendar.google.com",
];

const ISO_WITH_OFFSET =
  /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

const BEARER_QUERY_KEYS = new Set([
  "token",
  "sig",
  "signature",
  "key",
  "access_token",
]);
const SIGNED_QUERY_PREFIX = "x-amz-";
const SESSIONLESS_PATH_SEGMENTS = new Set(["ical", "embed"]);

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isCalendarDate = (date: string): boolean => {
  const midnight = new Date(`${date}T00:00:00Z`);
  return (
    !Number.isNaN(midnight.getTime()) && midnight.toISOString().startsWith(date)
  );
};

const checkDirection = (value: unknown): Checked<Direction> => {
  if (value == null) return { code: "missing" };
  return value === "inbound" || value === "outbound"
    ? { value }
    : { code: "invalid" };
};

const checkOccurredAt = (value: unknown, now: Date): Checked<string> => {
  if (value == null) return { code: "missing" };
  if (typeof value !== "string") return { code: "invalid" };
  const date = ISO_WITH_OFFSET.exec(value)?.[1];
  if (!date || !isCalendarDate(date)) return { code: "invalid" };
  const occurredAt = new Date(value);
  if (occurredAt.getTime() > now.getTime() + MAX_FUTURE_SKEW_MS) {
    return { code: "invalid" };
  }
  return { value: occurredAt.toISOString() };
};

const toParticipantRef = (entry: unknown): ParticipantRef | undefined => {
  if (!isObject(entry)) return undefined;
  const { kind, id } = entry;
  if (kind !== "contact" && kind !== "sale") return undefined;
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) {
    return undefined;
  }
  return { kind, id };
};

const checkParticipants = (value: unknown): Checked<ParticipantRef[]> => {
  if (value == null) return { code: "missing" };
  if (!Array.isArray(value)) return { code: "invalid" };
  if (value.length === 0) return { code: "missing" };
  if (value.length > MAX_PARTICIPANTS) return { code: "too_long" };
  const refs = Array.from(value, toParticipantRef);
  if (!refs.every((ref) => ref !== undefined)) return { code: "invalid" };
  const refsByKey = new Map(refs.map((ref) => [`${ref.kind}:${ref.id}`, ref]));
  return { value: [...refsByKey.values()] };
};

const isPublicOrSignedLink = (url: URL): boolean =>
  url.pathname
    .split("/")
    .some((segment) => SESSIONLESS_PATH_SEGMENTS.has(segment.toLowerCase())) ||
  [...url.searchParams].some(([rawKey, value]) => {
    const key = rawKey.toLowerCase();
    return (
      BEARER_QUERY_KEYS.has(key) ||
      key.startsWith(SIGNED_QUERY_PREFIX) ||
      (key === "usp" && value.toLowerCase() === "sharing")
    );
  });

const checkSourceUrl = (
  value: unknown,
  sourceHosts: readonly string[],
): Checked<string> => {
  if (value == null) return { code: "missing" };
  if (typeof value !== "string" || !URL.canParse(value)) {
    return { code: "invalid" };
  }
  const url = new URL(value);
  const isAccessControlled =
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    sourceHosts.includes(url.host) &&
    !isPublicOrSignedLink(url);
  return isAccessControlled
    ? { value: url.href }
    : { code: "not_access_controlled" };
};

const checkSummary = (value: unknown): Checked<string> => {
  if (value == null) return { code: "missing" };
  if (typeof value !== "string") return { code: "invalid" };
  const summary = value.trim();
  if (!summary) return { code: "missing" };
  if (summary.length > MAX_SUMMARY_LENGTH) return { code: "too_long" };
  return { value: summary };
};

type CheckedFields = {
  [Field in keyof SalesSummaryRecord]: Checked<SalesSummaryRecord[Field]>;
};

const collectErrors = (checked: CheckedFields): FieldError[] =>
  (Object.keys(checked) as (keyof SalesSummaryRecord)[]).flatMap((field) => {
    const result = checked[field];
    return "code" in result ? [{ field, code: result.code }] : [];
  });

const projectRecord = ({
  direction,
  occurred_at,
  participant_ids,
  source_url,
  summary,
}: CheckedFields): SalesSummaryRecord | undefined => {
  if (
    "code" in direction ||
    "code" in occurred_at ||
    "code" in participant_ids ||
    "code" in source_url ||
    "code" in summary
  ) {
    return undefined;
  }
  return {
    direction: direction.value,
    occurred_at: occurred_at.value,
    participant_ids: participant_ids.value,
    source_url: source_url.value,
    summary: summary.value,
  };
};

export const validateSalesSummary = (
  input: unknown,
  {
    sourceHosts = DEFAULT_SOURCE_HOSTS,
    now = new Date(),
  }: SalesSummaryOptions = {},
): SalesSummaryResult => {
  if (!isObject(input)) {
    return {
      status: "rejected",
      errors: [{ field: "input", code: "invalid" }],
    };
  }
  const checked: CheckedFields = {
    direction: checkDirection(input.direction),
    occurred_at: checkOccurredAt(input.occurred_at, now),
    participant_ids: checkParticipants(input.participant_ids),
    source_url: checkSourceUrl(input.source_url, sourceHosts),
    summary: checkSummary(input.summary),
  };
  const record = projectRecord(checked);
  return record
    ? { status: "accepted", record }
    : { status: "rejected", errors: collectErrors(checked) };
};

export const toLogEvent = (
  result: SalesSummaryResult,
): SalesSummaryLogEvent => {
  if (result.status === "rejected") {
    return {
      status: "rejected",
      errors: result.errors.map(({ field, code }) => ({ field, code })),
    };
  }
  const { direction, occurred_at, participant_ids } = result.record;
  return {
    status: "accepted",
    direction,
    occurred_at,
    participant_count: participant_ids.length,
  };
};

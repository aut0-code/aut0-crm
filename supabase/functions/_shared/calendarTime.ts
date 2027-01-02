import { CalendarWriteError } from "./calendarWriteError.ts";

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const MAX_TIME_ZONE_LENGTH = 64;
const TIME_ZONE = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/;
const DATE_TIME =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(:\d{2})?(Z|[+-]\d{2}:\d{2})?$/;

export type ZonedDateTime = {
  /** RFC 3339 with the offset that the time zone has at that instant. */
  dateTime: string;
  timeZone: string;
  utcMs: number;
};

export type MeetingWindow = { start: ZonedDateTime; end: ZonedDateTime };

const buildOffsetFormat = (timeZone: string): Intl.DateTimeFormat => {
  if (timeZone.length > MAX_TIME_ZONE_LENGTH || !TIME_ZONE.test(timeZone)) {
    throw new CalendarWriteError("invalid_time_zone");
  }
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone,
      timeZoneName: "longOffset",
    });
  } catch {
    throw new CalendarWriteError("invalid_time_zone");
  }
};

const toOffsetMinutes = (offset: string): number => {
  const [hours, minutes] = offset.slice(1).split(":").map(Number);
  return (offset.startsWith("-") ? -1 : 1) * (hours * 60 + minutes);
};

const toOffsetSuffix = (offsetMinutes: number): string => {
  const pad = (value: number) => String(value).padStart(2, "0");
  const size = Math.abs(offsetMinutes);
  return `${offsetMinutes < 0 ? "-" : "+"}${pad(Math.floor(size / 60))}:${pad(size % 60)}`;
};

const offsetAt = (format: Intl.DateTimeFormat, utcMs: number): number => {
  const name = format
    .formatToParts(utcMs)
    .find(({ type }) => type === "timeZoneName")?.value;
  // "GMT-08:00", or "GMT" at UTC.
  return toOffsetMinutes(name?.slice(3) || "+00:00");
};

const findOffsets = (localAsUtcMs: number, timeZone: string) => {
  const format = buildOffsetFormat(timeZone);
  const nearby = [-DAY_MS, 0, DAY_MS].map((distance) =>
    offsetAt(format, localAsUtcMs + distance),
  );
  return {
    nearby,
    matches: nearby.filter(
      (offset) =>
        offsetAt(format, localAsUtcMs - offset * MINUTE_MS) === offset,
    ),
  };
};

const toLocalAsUtcMs = (local: string): number => {
  const localAsUtcMs = Date.parse(`${local}Z`);
  // Date.parse can roll an impossible date or hour over to the next day.
  if (
    Number.isNaN(localAsUtcMs) ||
    new Date(localAsUtcMs).toISOString().slice(0, local.length) !== local
  ) {
    throw new CalendarWriteError("invalid_date_time");
  }
  return localAsUtcMs;
};

/**
 * Keeps the chosen local time and adds the offset of that day. A local time that
 * the clocks repeat is its first instant, unless the value names the other offset.
 */
export const resolveZonedDateTime = (
  value: string,
  timeZone: string,
): ZonedDateTime => {
  const match = DATE_TIME.exec(value);
  if (!match) throw new CalendarWriteError("invalid_date_time");
  const [, minutes, seconds = ":00", chosenOffset] = match;
  const local = `${minutes}${seconds}`;
  const localAsUtcMs = toLocalAsUtcMs(local);
  const { matches } = findOffsets(localAsUtcMs, timeZone);
  if (matches.length === 0) throw new CalendarWriteError("invalid_local_time");

  const offset = chosenOffset
    ? toOffsetMinutes(chosenOffset === "Z" ? "+00:00" : chosenOffset)
    : Math.max(...matches);
  if (!matches.includes(offset)) {
    throw new CalendarWriteError("offset_mismatch");
  }
  return {
    dateTime: `${local}${toOffsetSuffix(offset)}`,
    timeZone,
    utcMs: localAsUtcMs - offset * MINUTE_MS,
  };
};

export const resolveMeetingWindow = (input: {
  start: string;
  end: string;
  timeZone: string;
}): MeetingWindow => {
  const start = resolveZonedDateTime(input.start, input.timeZone);
  const end = resolveZonedDateTime(input.end, input.timeZone);
  if (end.utcMs <= start.utcMs) {
    throw new CalendarWriteError("invalid_meeting_window");
  }
  return { start, end };
};

/**
 * The instant of a local time that Google sent. One that the clocks skip moves
 * forward by the skipped time, and one that they repeat is the chosen occurrence.
 */
export const toInstant = (
  local: string,
  timeZone: string,
  occurrence: "first" | "last" = "first",
): string => {
  const localAsUtcMs = toLocalAsUtcMs(local);
  const { matches, nearby } = findOffsets(localAsUtcMs, timeZone);
  const offsets = matches.length ? matches : [Math.min(...nearby)];
  const offset =
    occurrence === "first" ? Math.max(...offsets) : Math.min(...offsets);
  return new Date(localAsUtcMs - offset * MINUTE_MS).toISOString();
};

import {
  addMonths,
  differenceInCalendarDays,
  format,
  isBefore,
  isSameWeek,
  isSameYear,
  isValid,
  parse,
  parseISO,
  startOfDay,
} from "date-fns";
import { enUS, fr } from "date-fns/locale";

const ENGLISH = {
  locale: enUS,
  time: "h:mm a",
  day: "MMM d",
  weekday: "EEE, MMM d",
  year: "MMM d, yyyy",
  weekdayYear: "EEE, MMM d, yyyy",
};

const FRENCH: typeof ENGLISH = {
  locale: fr,
  time: "HH:mm",
  day: "d MMM",
  weekday: "EEE d MMM",
  year: "d MMM yyyy",
  weekdayYear: "EEE d MMM yyyy",
};

const ISO_DAY = "yyyy-MM-dd";

const patternsOf = (locale: string) =>
  locale.startsWith("fr") ? FRENCH : ENGLISH;

/** Writes a local day with its year, as a text field shows it. */
export const formatDayText = (day: Date, locale: string): string => {
  const patterns = patternsOf(locale);
  return format(day, patterns.year, { locale: patterns.locale });
};

// date-fns also reads a month initial, and takes the first month that has it.
const MONTH_INITIAL = /(?<!\p{L})\p{L}(?!\p{L})/u;

/** Reads the text of `formatDayText`, or a YYYY-MM-DD day, as YYYY-MM-DD. */
export const parseDayText = (text: string, locale: string): string | null => {
  if (!/\b\d{4}\b/.test(text) || MONTH_INITIAL.test(text)) return null;
  const patterns = patternsOf(locale);
  const day = [patterns.year, ISO_DAY]
    .map((pattern) =>
      parse(text.trim(), pattern, new Date(), { locale: patterns.locale }),
    )
    .find(isValid);
  return day ? format(day, ISO_DAY) : null;
};

/**
 * - `event`: something that happened, such as a call or a last contact.
 * - `due`: a follow-up. An overdue one keeps its date instead of `Yesterday`.
 * - `day`: a calendar day without a time, such as a signature date.
 * - `relative-day`: the day something happened, as `Today` or `Yesterday` when recent.
 * - `weekday`: a `day` that also names its weekday.
 */
export type DateLabelKind =
  "event" | "due" | "day" | "relative-day" | "weekday";

export type DateLabelOptions = {
  now: Date;
  kind: DateLabelKind;
  locale: string;
  today: string;
  yesterday: string;
};

/** Labels a date in the viewer's time zone. A YYYY-MM-DD value is a local day. */
export const formatDateLabel = (
  value: string | Date,
  { now, kind, locale, today, yesterday }: DateLabelOptions,
): string => {
  const date = typeof value === "string" ? parseISO(value) : value;
  const patterns = patternsOf(locale);
  const formatAs = (pattern: string) =>
    format(date, pattern, { locale: patterns.locale });
  const daysAgo = differenceInCalendarDays(now, date);

  const isCalendarDay = kind === "day" || kind === "weekday";
  if (kind === "relative-day" && daysAgo === 0) return today;
  if (!isCalendarDay && daysAgo === 0) return formatAs(patterns.time);
  if ((kind === "event" || kind === "relative-day") && daysAgo === 1) {
    return yesterday;
  }
  if (
    kind === "due" &&
    daysAgo < 0 &&
    isSameWeek(date, now, { locale: patterns.locale })
  ) {
    return formatAs(patterns.weekday);
  }

  // Both startOfDay calls matter: a clock change can skip midnight today or `now`'s hour next year.
  const isWithinNextYear =
    daysAgo <= 0 && isBefore(date, startOfDay(addMonths(startOfDay(now), 12)));
  const [shortPattern, longPattern] =
    kind === "weekday"
      ? [patterns.weekday, patterns.weekdayYear]
      : [patterns.day, patterns.year];
  return formatAs(
    isSameYear(date, now) || isWithinNextYear ? shortPattern : longPattern,
  );
};

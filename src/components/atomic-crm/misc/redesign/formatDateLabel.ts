import {
  addMonths,
  differenceInCalendarDays,
  format,
  isBefore,
  isSameWeek,
  isSameYear,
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

/**
 * - `event`: something that happened, such as a call or a last contact.
 * - `due`: a follow-up. An overdue one keeps its date instead of `Yesterday`.
 * - `day`: a calendar day without a time, such as a signature date.
 * - `weekday`: a `day` that also names its weekday.
 * - `relative-day`: the day something happened, as `Today` or `Yesterday` when recent.
 */
export type DateLabelKind =
  | "event"
  | "due"
  | "day"
  | "weekday"
  | "relative-day";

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
  const patterns = locale.startsWith("fr") ? FRENCH : ENGLISH;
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

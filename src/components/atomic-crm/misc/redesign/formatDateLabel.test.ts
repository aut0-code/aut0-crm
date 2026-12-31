import { parseISO } from "date-fns";
import { commands } from "vitest/browser";

import {
  formatDateLabel,
  formatDayText,
  parseDayText,
  type DateLabelOptions,
} from "./formatDateLabel";

const NOW = "2026-12-30T10:05:00-05:00";

const label = (
  value: string,
  {
    now = NOW,
    ...options
  }: Partial<Omit<DateLabelOptions, "now">> & {
    now?: string;
  } = {},
) =>
  formatDateLabel(value, {
    kind: "event",
    locale: "en",
    today: "Today",
    yesterday: "Yesterday",
    now: new Date(now),
    ...options,
  });

describe("formatDateLabel", () => {
  let originalTimezone: string;

  beforeAll(() => {
    originalTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  });

  beforeEach(async () => {
    await commands.setTimezone("America/New_York");
  });

  afterAll(async () => {
    await commands.setTimezone(originalTimezone);
  });

  it.each([
    ["2026-12-30T09:40:00-05:00", "9:40 AM"],
    ["2026-12-30T00:00:00-05:00", "12:00 AM"],
    ["2026-12-29T23:59:00-05:00", "Yesterday"],
    ["2026-12-29T00:00:00-05:00", "Yesterday"],
    ["2026-12-28T23:59:00-05:00", "Dec 28"],
  ])("labels the event %s on its side of midnight as %s", (value, expected) => {
    expect(label(value)).toBe(expected);
  });

  it("moves the midnight boundary with the viewer's time zone", async () => {
    const value = "2026-12-30T04:30:00Z";
    const now = "2026-12-30T14:00:00Z";

    const inNewYork = label(value, { now });
    await commands.setTimezone("Asia/Tokyo");
    const inTokyo = label(value, { now });

    expect(inNewYork).toBe("Yesterday");
    expect(inTokyo).toBe("1:30 PM");
  });

  it.each([
    ["2027-01-01T00:30:00-05:00", "2026-12-31T23:30:00-05:00", "Yesterday"],
    ["2027-01-01T00:30:00-05:00", "2026-12-30T12:00:00-05:00", "Dec 30, 2026"],
    ["2026-12-31T23:30:00-05:00", "2026-12-30T12:00:00-05:00", "Yesterday"],
    ["2026-12-31T23:30:00-05:00", "2026-12-29T12:00:00-05:00", "Dec 29"],
    ["2026-12-31T23:30:00-05:00", "2026-01-01T00:00:00-05:00", "Jan 1"],
    ["2026-12-31T23:30:00-05:00", "2025-12-31T23:59:00-05:00", "Dec 31, 2025"],
  ])("at %s labels the event %s as %s", (now, value, expected) => {
    expect(label(value, { now })).toBe(expected);
  });

  it.each([
    ["2026-12-22", "Dec 22"],
    ["2026-12-29", "Dec 29"],
    ["2026-12-30", "Dec 30"],
    ["2027-01-14", "Jan 14"],
    ["2027-12-29", "Dec 29"],
    ["2027-12-30", "Dec 30, 2027"],
    ["2028-01-14", "Jan 14, 2028"],
  ])("labels the calendar day %s as %s", (value, expected) => {
    expect(label(value, { kind: "day" })).toBe(expected);
  });

  it.each([
    ["2026-12-30T00:00:00-05:00", "Today"],
    ["2026-12-30T09:40:00-05:00", "Today"],
    ["2026-12-29T23:59:00-05:00", "Yesterday"],
    ["2026-12-28T23:59:00-05:00", "Dec 28"],
    ["2025-12-31T10:00:00-05:00", "Dec 31, 2025"],
  ])("labels the day of the activity %s as %s", (value, expected) => {
    expect(label(value, { kind: "relative-day" })).toBe(expected);
  });

  it.each([
    ["America/Havana", "2026-03-08T12:00:00Z", "2027-03-07", "Mar 7"],
    ["America/Havana", "2026-03-08T12:00:00Z", "2027-03-08", "Mar 8, 2027"],
    ["America/Santiago", "2026-09-06T15:00:00Z", "2027-09-06", "Sep 6, 2027"],
    ["America/Nuuk", "2027-03-25T23:30:00-02:00", "2028-03-24", "Mar 24"],
    ["America/Nuuk", "2027-03-25T23:30:00-02:00", "2028-03-25", "Mar 25, 2028"],
  ])(
    "in %s at %s, labels the day %s as %s across a clock change",
    async (timezone, now, value, expected) => {
      await commands.setTimezone(timezone);

      expect(label(value, { now, kind: "day" })).toBe(expected);
    },
  );

  it.each([
    ["2026-12-28T10:00:00-05:00", "Dec 28"],
    ["2026-12-29T10:00:00-05:00", "Dec 29"],
    ["2026-12-30T14:00:00-05:00", "2:00 PM"],
    ["2026-12-31T00:00:00-05:00", "Thu, Dec 31"],
    ["2027-01-01T10:00:00-05:00", "Fri, Jan 1"],
    ["2027-01-02T23:59:00-05:00", "Sat, Jan 2"],
    ["2027-01-03T00:00:00-05:00", "Jan 3"],
    ["2027-01-04T10:00:00-05:00", "Jan 4"],
  ])("labels the follow-up due %s as %s", (value, expected) => {
    expect(label(value, { kind: "due" })).toBe(expected);
  });

  it.each([
    ["2026-12-30", "Wed, Dec 30"],
    ["2027-01-29", "Fri, Jan 29"],
    ["2027-12-29", "Wed, Dec 29"],
    ["2027-12-30", "Thu, Dec 30, 2027"],
    ["2020-01-15", "Wed, Jan 15, 2020"],
  ])("labels the calendar day %s with its weekday as %s", (value, expected) => {
    expect(label(value, { kind: "weekday" })).toBe(expected);
  });

  it("uses French order, 24-hour times and a week that ends on Sunday", () => {
    const french = { locale: "fr", yesterday: "Hier" };

    expect(label("2026-12-30T09:40:00-05:00", french)).toBe("09:40");
    expect(label("2026-12-29T09:40:00-05:00", french)).toBe("Hier");
    expect(label("2026-12-28T09:40:00-05:00", french)).toBe("28 déc.");
    expect(label("2028-01-14", { ...french, kind: "day" })).toBe(
      "14 janv. 2028",
    );
    expect(label("2027-01-29", { ...french, kind: "weekday" })).toBe(
      "ven. 29 janv.",
    );
    expect(label("2028-01-14", { ...french, kind: "weekday" })).toBe(
      "ven. 14 janv. 2028",
    );
    expect(label("2027-01-03T10:00:00-05:00", { ...french, kind: "due" })).toBe(
      "dim. 3 janv.",
    );
  });
});

describe("day text", () => {
  it.each([
    ["en", "2026-12-30", "Dec 30, 2026"],
    ["en", "2026-01-05", "Jan 5, 2026"],
    ["fr", "2026-12-30", "30 déc. 2026"],
    ["fr", "2026-07-14", "14 juil. 2026"],
  ])("writes and reads back in %s the day %s", (locale, day, text) => {
    expect(formatDayText(parseISO(day), locale)).toBe(text);
    expect(parseDayText(text, locale)).toBe(day);
  });

  it.each([
    ["en", " jan 15, 2026 "],
    ["en", "2026-01-15"],
    ["fr", "2026-01-15"],
    ["fr", "15 janv 2026"],
  ])("reads in %s the text %j", (locale, text) => {
    expect(parseDayText(text, locale)).toBe("2026-01-15");
  });

  it.each(["", "soon", "Feb 30, 2026", "Jan 15", "Jan 15, 26", "2026-13-01"])(
    "reads no day from %j",
    (text) => {
      expect(parseDayText(text, "en")).toBeNull();
    },
  );

  it.each([
    ["en", "J 15, 2026"],
    ["en", "m 5, 2026"],
    ["en", "A 5, 2026"],
    ["en", "D 30, 2026"],
    ["fr", "15 j 2026"],
    ["fr", "5 M 2026"],
    ["fr", "5 a 2026"],
  ])("reads in %s no day from the month initial in %j", (locale, text) => {
    expect(parseDayText(text, locale)).toBeNull();
  });
});

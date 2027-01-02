import { format } from "date-fns";

import { isSalesSummary } from "../companies/vendorTextRule";
import {
  ContactActivityError,
  MAX_ACTIVITY_MS_AHEAD,
} from "../providers/commons/contactActivity";
import type { ActivityOutcome, LogContactActivityInput } from "../types";

export type LogActivityDraft = {
  direction: LogContactActivityInput["direction"];
  outcome: ActivityOutcome | null;
  /** Local, or null until the person changes the default of now. */
  chosenTime: string | null;
  summary: string;
};

/** A retry must repeat the key and the time, or the server refuses it as another request. */
export type LogActivityRequest = { key: string; sentAt: string | null };

export type LogActivityProblem =
  "blank" | "sensitive" | "no_time" | "future" | "conflict" | "failed";

export const EMPTY_DRAFT: LogActivityDraft = {
  direction: "outbound",
  outcome: "spoke",
  chosenTime: null,
  summary: "",
};

export const FIELD_OF_PROBLEM: Partial<
  Record<LogActivityProblem, "time" | "summary">
> = {
  blank: "summary",
  sensitive: "summary",
  no_time: "time",
  future: "time",
};

export const createRequest = (): LogActivityRequest => ({
  key: crypto.randomUUID(),
  sentAt: null,
});

export const toDateTimeLocal = (date: Date | string) =>
  format(date, "yyyy-MM-dd'T'HH:mm");

export const findProblem = (
  { chosenTime, summary }: LogActivityDraft,
  now: number,
): LogActivityProblem | null => {
  if (!/\S/.test(summary)) return "blank";
  if (!isSalesSummary(summary)) return "sensitive";
  if (chosenTime === null) return null;
  const time = Date.parse(chosenTime);
  if (Number.isNaN(time)) return "no_time";
  return time > now + MAX_ACTIVITY_MS_AHEAD ? "future" : null;
};

export const toProblem = (error: Error): LogActivityProblem => {
  if (!(error instanceof ContactActivityError)) return "failed";
  switch (error.code) {
    case "sensitive":
    case "future":
    case "conflict":
      return error.code;
    default:
      return "failed";
  }
};

import { addDays, format } from "date-fns";

import { isSalesSummary } from "../companies/vendorTextRule";
import {
  ContactActivityError,
  MAX_ACTIVITY_MS_AHEAD,
} from "../providers/commons/contactActivity";
import type {
  ActivityOutcome,
  LogContactActivityInput,
  LogContactActivityParams,
  ManualActivityChannel,
} from "../types";

export type LogActivityDraft = {
  direction: LogContactActivityInput["direction"];
  outcome: ActivityOutcome | null;
  /** Local, or null until the person changes the default of now. */
  chosenTime: string | null;
  summary: string;
  hasFollowUp: boolean;
  editedFollowUpText: string | null;
  followUpDueDay: string;
};

/** A retry must repeat the key and the time, or the server refuses it as another request. */
export type LogActivityRequest = { key: string; sentAt: string | null };

export type LogActivityProblem =
  | "no_contact"
  | "blank"
  | "sensitive"
  | "no_time"
  | "future"
  | "follow_up_blank"
  | "follow_up_sensitive"
  | "follow_up_due_date"
  | "conflict"
  | "failed";

export const createDraft = (
  channel: ManualActivityChannel,
): LogActivityDraft => ({
  direction: "outbound",
  outcome: channel === "call" ? "spoke" : null,
  chosenTime: null,
  summary: "",
  hasFollowUp: false,
  editedFollowUpText: null,
  followUpDueDay: "",
});

export const FIELD_OF_PROBLEM: Partial<
  Record<
    LogActivityProblem,
    "contact" | "time" | "summary" | "followUpText" | "followUpDueDay"
  >
> = {
  no_contact: "contact",
  blank: "summary",
  sensitive: "summary",
  no_time: "time",
  future: "time",
  follow_up_blank: "followUpText",
  follow_up_sensitive: "followUpText",
  follow_up_due_date: "followUpDueDay",
};

export const getProblemKey = (
  problem: LogActivityProblem,
  channel: ManualActivityChannel,
) => {
  switch (problem) {
    case "no_time":
    case "conflict":
    case "failed":
      return `${problem}.${channel}`;
    case "follow_up_sensitive":
      return "sensitive";
    default:
      return problem;
  }
};

export const createRequest = (): LogActivityRequest => ({
  key: crypto.randomUUID(),
  sentAt: null,
});

export const toDateTimeLocal = (date: Date | string) =>
  format(date, "yyyy-MM-dd'T'HH:mm");

export const getDaysAhead = (days: number) =>
  format(addDays(new Date(), days), "yyyy-MM-dd");

const toLocalNoon = (day: string) => new Date(`${day}T12:00`);

const findTimeProblem = (
  { chosenTime }: LogActivityDraft,
  now: number,
): LogActivityProblem | null => {
  if (chosenTime === null) return null;
  const time = Date.parse(chosenTime);
  if (Number.isNaN(time)) return "no_time";
  return time > now + MAX_ACTIVITY_MS_AHEAD ? "future" : null;
};

const findFollowUpProblem = (
  { hasFollowUp, followUpDueDay }: LogActivityDraft,
  followUpText: string,
): LogActivityProblem | null => {
  if (!hasFollowUp) return null;
  if (!/\S/.test(followUpText)) return "follow_up_blank";
  if (!isSalesSummary(followUpText)) return "follow_up_sensitive";
  return Number.isNaN(toLocalNoon(followUpDueDay).getTime())
    ? "follow_up_due_date"
    : null;
};

export const findProblem = (
  draft: LogActivityDraft,
  followUpText: string,
  now: number,
): LogActivityProblem | null => {
  if (!/\S/.test(draft.summary)) return "blank";
  if (!isSalesSummary(draft.summary)) return "sensitive";
  return (
    findTimeProblem(draft, now) ?? findFollowUpProblem(draft, followUpText)
  );
};

export const toLogParams = ({
  draft,
  followUpText,
  requestKey,
  sentAt,
  ...target
}: Pick<LogContactActivityInput, "contact_id" | "channel"> & {
  draft: LogActivityDraft;
  followUpText: string;
  requestKey: string;
  sentAt: string;
}): LogContactActivityParams => ({
  requestKey,
  activity: {
    ...target,
    direction: draft.direction,
    outcome: draft.outcome,
    summary: draft.summary,
    occurred_at:
      draft.chosenTime === null
        ? sentAt
        : new Date(draft.chosenTime).toISOString(),
  },
  ...(draft.hasFollowUp && {
    followUp: {
      text: followUpText.trim(),
      due_date: toLocalNoon(draft.followUpDueDay).toISOString(),
      type: "none",
    },
  }),
});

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

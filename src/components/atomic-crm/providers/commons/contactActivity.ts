import { HttpError } from "ra-core";

import type { ActivityOutcome, ManualActivityChannel } from "../../types";

export type ContactActivityErrorCode =
  | "sensitive"
  | "future"
  | "outcome"
  | "conflict"
  | "followup_owner"
  | "invalid";

export class ContactActivityError extends HttpError {
  readonly code: ContactActivityErrorCode;

  constructor(
    code: ContactActivityErrorCode,
    message: string,
    status = 400,
    body?: unknown,
  ) {
    super(message, status, body);
    // HttpError resets the prototype to its own, which breaks instanceof.
    Object.setPrototypeOf(this, ContactActivityError.prototype);
    this.code = code;
  }
}

const CODES_BY_HINT: Record<string, ContactActivityErrorCode> = {
  crm_activity_sensitive: "sensitive",
  crm_activity_future: "future",
  crm_activity_outcome_invalid: "outcome",
  crm_activity_conflict: "conflict",
  crm_request_key_conflict: "conflict",
  crm_followup_owner_invalid: "followup_owner",
  crm_activity_invalid: "invalid",
};

export const mapContactActivityError = (
  error: { message: string; hint?: string | null },
  status: number,
): HttpError => {
  const code = CODES_BY_HINT[error.hint ?? ""];
  return code
    ? new ContactActivityError(code, error.message, status, error)
    : new HttpError(error.message, status, error);
};

// Keep in sync with public.log_contact_activity in supabase/schemas/02_functions.sql
export const MAX_ACTIVITY_MS_AHEAD = 5 * 60 * 1000;

// Keep in sync with crm_activity_events_outcome_check in supabase/schemas/01_tables.sql
export const ACTIVITY_OUTCOMES: Record<
  ManualActivityChannel,
  readonly ActivityOutcome[]
> = {
  call: ["spoke", "left_message", "no_answer", "wrong_number"],
  text: [],
  meeting: ["went_well", "no_decision", "did_not_show"],
};

export const isValidActivityOutcome = (
  channel: ManualActivityChannel,
  outcome: ActivityOutcome | null | undefined,
): boolean => outcome == null || ACTIVITY_OUTCOMES[channel].includes(outcome);

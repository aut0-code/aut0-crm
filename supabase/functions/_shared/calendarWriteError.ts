const CALENDAR_WRITE_ERRORS = {
  invalid_request: [400, "Invalid calendar request"],
  invalid_title: [400, "Enter a title of one line, up to 200 characters"],
  invalid_time_zone: [400, "Choose a valid time zone"],
  invalid_date_time: [400, "Enter a valid date and time"],
  invalid_local_time: [
    400,
    "The clocks skip this time on that day. Choose another time",
  ],
  offset_mismatch: [400, "The time does not match the chosen time zone"],
  invalid_meeting_window: [400, "The meeting must end after it starts"],
  availability_window_too_long: [400, "Choose at most 14 days"],
  human_required: [403, "Only a signed-in person can use the calendar"],
  calendar_account_missing: [403, "Connect your Google calendar first"],
  calendar_write_disabled: [403, "Calendar changes are turned off"],
  config_invalid: [503, "Calendar changes are not set up correctly"],
  too_many_guests: [400, "A meeting can have at most 10 guests"],
  guest_not_found: [404, "A guest was not found"],
  guest_do_not_contact: [403, "A guest must not be contacted"],
  guest_channel_restricted: [403, "A guest's email address is restricted"],
  guest_shared_address_not_allowed: [
    403,
    "A guest only has a shared office address",
  ],
  guest_no_direct_email: [403, "A guest has no email address of their own"],
  guest_not_allowlisted: [403, "A guest is not on the test list"],
  guest_address_changed: [
    409,
    "A guest's email address changed. Check the guests and confirm the meeting again",
  ],
  meeting_not_found: [404, "Meeting was not found"],
  request_id_conflict: [409, "This request ID was used for another meeting"],
  calendar_write_in_progress: [
    409,
    "This meeting is still being saved. Try again in a minute",
  ],
  calendar_write_rejected: [502, "Google Calendar refused the change"],
  calendar_access_revoked: [403, "Reconnect the Google account"],
  calendar_rate_limited: [429, "Google Calendar is busy. Try again later"],
  calendar_unavailable: [503, "Google Calendar could not be reached"],
} as const satisfies Record<string, readonly [number, string]>;

export type CalendarWriteErrorCode = keyof typeof CALENDAR_WRITE_ERRORS;

export class CalendarWriteError extends Error {
  readonly code: CalendarWriteErrorCode;
  readonly status: number;

  constructor(code: CalendarWriteErrorCode) {
    const [status, message] = CALENDAR_WRITE_ERRORS[code];
    super(message);
    this.code = code;
    this.status = status;
  }
}

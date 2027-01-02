import type {
  ReadPageRequest,
  ReadPageResult,
  SyncItem,
} from "../_shared/googleSync.ts";

export const SALES = "sales@example.test";
export const JANE = "jane@clinic.example.test";
export const OFFICE = "office@clinic.example.test";
export const OTHER_OFFICE = "office@other.example.test";
export const MARKER = "SYNTHETIC-PAYLOAD-MARKER";

const DIRECT_EMAIL_ID = "<direct@mail.example.test>";
const GMAIL_LAST_PAGE = 11;

const email = (id: string, from: string, messageId: string, at: string) => ({
  providerItemId: id,
  payload: {
    id,
    labelIds: ["INBOX", "Label_sales"],
    internalDate: String(Date.parse(at)),
    snippet: MARKER,
    payload: {
      headers: [
        { name: "From", value: from },
        { name: "To", value: SALES },
        { name: "Message-ID", value: messageId },
        { name: "Subject", value: `Patient name: ${MARKER}` },
      ],
    },
  },
});

const directEmail = (id: string) =>
  email(id, JANE, DIRECT_EMAIL_ID, "2026-01-05T10:00:00Z");

const sharedReply = email(
  "18c0000000000002",
  OFFICE,
  "<shared@mail.example.test>",
  "2026-01-05T11:00:00Z",
);

export const meeting = ({
  id = "syntheticmeeting",
  guest = JANE,
  day = "2026-03-05",
  updated = "2026-01-05T10:00:00Z",
  status = "confirmed",
  attendees = [{ email: guest, responseStatus: "accepted" }],
  attendeesOmitted = false,
  title = MARKER,
} = {}) => ({
  providerItemId: id,
  payload: {
    id,
    status,
    updated,
    summary: title,
    htmlLink: "https://www.google.com/calendar/event?eid=c3ludGhldGlj",
    organizer: { email: SALES, self: true },
    start: { dateTime: `${day}T14:00:00Z`, timeZone: "UTC" },
    end: { dateTime: `${day}T14:30:00Z`, timeZone: "UTC" },
    attendees,
    attendeesOmitted,
  },
});

export const lastPage = (
  checkpoint: string,
  items: SyncItem[],
): ReadPageResult => ({
  ok: true,
  items,
  nextPageToken: null,
  checkpoint,
});

export const readGmail = ({ pageToken }: ReadPageRequest): ReadPageResult => {
  const page = Number(pageToken?.replace("gmail-p", "") ?? 1);
  if (page === GMAIL_LAST_PAGE) {
    return lastPage("gmail-cp-1", [
      directEmail("18c0000000000003"),
      sharedReply,
    ]);
  }
  return {
    ok: true,
    items: page === 1 ? [directEmail("18c0000000000001")] : [],
    nextPageToken: `gmail-p${page + 1}`,
    checkpoint: null,
  };
};

export const readCalendar = ({
  checkpoint,
}: ReadPageRequest): ReadPageResult => {
  if (!checkpoint) return lastPage("cal-cp-1", [meeting()]);
  const moved = { day: "2026-03-10", updated: "2026-01-06T10:00:00Z" };
  return lastPage("cal-cp-2", [
    meeting(),
    meeting(moved),
    meeting({
      ...moved,
      updated: "2026-01-07T10:00:00Z",
      status: "cancelled",
    }),
  ]);
};

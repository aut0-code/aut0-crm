import type { CompanyTimelineEntry, TimelineEntryRecord } from "../types";

export const isCompanyEntry = (
  entry: TimelineEntryRecord,
): entry is CompanyTimelineEntry => "company_id" in entry;

export const isFromContact = ({
  direction,
  entry_kind,
  actor_kind,
}: CompanyTimelineEntry): boolean => {
  const isNote = entry_kind === "note";
  const isMeetingOfTeammate = entry_kind === "meeting" && actor_kind !== null;
  return direction === "inbound" && !isNote && !isMeetingOfTeammate;
};

export const isFromSharedInbox = (entry: CompanyTimelineEntry): boolean => {
  const isReply = entry.entry_kind === "email" || entry.entry_kind === "text";
  return isReply && entry.contact_id === null && isFromContact(entry);
};

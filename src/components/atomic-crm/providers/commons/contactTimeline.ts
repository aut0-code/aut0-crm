import type { ContactTimelineFilter } from "../../types";

export const getContactTimelineFilter = ({
  contact_id,
  entry_group,
}: Partial<ContactTimelineFilter> = {}): ContactTimelineFilter => {
  if (!contact_id && contact_id !== 0) {
    throw new Error("contact_timeline requires a contact_id filter");
  }
  return entry_group ? { contact_id, entry_group } : { contact_id };
};

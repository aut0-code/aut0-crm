import type { ContactTimelineFilter } from "../../types";

export const getContactTimelineFilter = ({
  contact_id,
  entry_group,
  "entry_kind@neq": excludedKind,
}: Partial<ContactTimelineFilter> = {}): ContactTimelineFilter => {
  if (!contact_id && contact_id !== 0) {
    throw new Error("contact_timeline requires a contact_id filter");
  }
  return {
    contact_id,
    ...(entry_group && { entry_group }),
    ...(excludedKind && { "entry_kind@neq": excludedKind }),
  };
};

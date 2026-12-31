import { useTranslate } from "ra-core";

import type { Contact } from "../types";

/** Names a contact by its record number when it has no name, as an email-only import does. */
export const useContactLabel = () => {
  const translate = useTranslate();
  return ({ id, first_name, last_name }: Contact) =>
    [first_name, last_name].filter(Boolean).join(" ").trim() ||
    translate("crm.contacts.unnamed", { id });
};

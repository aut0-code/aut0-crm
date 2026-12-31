import { useGetManyAggregate, useTranslate, type Identifier } from "ra-core";
import { Link } from "react-router";

import { useContactLabel } from "../contacts/useContactLabel";
import type { CompanyTimelineEntry, Contact, Deal } from "../types";
import { isFromContact } from "./companyEntry";

const CONTACT_SLOT = "{contact}";
const CONTACT_NAME = { columns: ["id", "first_name", "last_name"] };
const DEAL_NAME = { columns: ["id", "name"] };

export const ContactLink = ({ id, name }: { id: Identifier; name: string }) => (
  <Link to={`/contacts/${id}/show`} className="hover:underline">
    {name}
  </Link>
);

export const CompanyEntryAction = ({
  entry,
  action,
}: {
  entry: CompanyTimelineEntry;
  action: string;
}) => {
  const translate = useTranslate();
  const getContactLabel = useContactLabel();
  const contactId = isFromContact(entry) ? null : entry.contact_id;
  const { data: contacts } = useGetManyAggregate<Contact>(
    "contacts",
    { ids: [contactId!], meta: CONTACT_NAME },
    { enabled: contactId !== null },
  );
  const isDealNote = entry.entry_kind === "deal_note";
  const { data: deals } = useGetManyAggregate<Deal>(
    "deals",
    { ids: [entry.deal_id!], meta: DEAL_NAME },
    { enabled: isDealNote && entry.deal_id !== null },
  );
  const contact = contactId === null ? undefined : contacts?.[0];
  const deal = isDealNote ? deals?.[0] : undefined;

  if (contact) {
    const [before, after] = translate(
      `crm.companies.timeline.actions.${action}_about`,
      { contact: CONTACT_SLOT },
    ).split(CONTACT_SLOT);
    return (
      <>
        {` ${before}`}
        <ContactLink id={contact.id} name={getContactLabel(contact)} />
        {after}
      </>
    );
  }
  if (deal) {
    return ` ${translate("crm.companies.timeline.actions.added_deal_note", {
      deal: deal.name,
    })}`;
  }
  if (entry.entry_kind === "company_added") {
    return ` ${translate("crm.companies.timeline.actions.added_company")}`;
  }
  return ` ${translate(`crm.contacts.timeline.actions.${action}`, {
    deal: entry.summary,
  })}`;
};

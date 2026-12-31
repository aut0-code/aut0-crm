import { RefreshCw } from "lucide-react";
import { useGetIdentity, useGetList, useTranslate } from "ra-core";
import { useRef } from "react";
import { Link } from "react-router";

import { Button } from "@/components/ui/button";

import { Avatar } from "../contacts/Avatar";
import { useContactLabel } from "../contacts/useContactLabel";
import { AlertBanner, ListSkeleton } from "../misc/redesign";
import { SectionCard } from "../misc/redesign/SectionCard";
import type { Contact } from "../types";

const SHOWN_HOT_CONTACTS = 3;
const AVATAR_SIZE = 34;
const LINK_CLASS = "font-medium text-link no-underline hover:text-brand";
const HOT_CONTACTS_PATH = `/contacts?filter=${encodeURIComponent(
  JSON.stringify({ status: "hot" }),
)}`;

export const HotContacts = () => {
  const translate = useTranslate();
  const { identity } = useGetIdentity();
  const cardRef = useRef<HTMLDivElement>(null);
  const {
    data: contacts,
    isPending,
    error,
    refetch,
  } = useGetList<Contact>(
    "contacts",
    {
      pagination: { page: 1, perPage: SHOWN_HOT_CONTACTS },
      sort: { field: "last_seen", order: "DESC" },
      filter: { status: "hot", sales_id: identity?.id },
    },
    { enabled: Number.isInteger(identity?.id) },
  );

  const retryKeepingFocus = () => {
    cardRef.current?.focus();
    void refetch();
  };

  return (
    <SectionCard
      ref={cardRef}
      tabIndex={-1}
      data-region="hot-contacts"
      title={translate("crm.today.hot_contacts.title")}
      action={
        <Link to={HOT_CONTACTS_PATH} className={LINK_CLASS}>
          {translate("crm.today.hot_contacts.see_all")}
        </Link>
      }
      className="outline-none"
    >
      {isPending && (
        <ListSkeleton
          rows={SHOWN_HOT_CONTACTS}
          aria-label={translate("crm.today.hot_contacts.loading")}
          className="border-0 p-0"
        />
      )}
      {error && (
        <AlertBanner
          tone="error"
          className="mt-3"
          action={
            <Button
              type="button"
              variant="secondary"
              onClick={retryKeepingFocus}
            >
              <RefreshCw aria-hidden />
              {translate("crm.common.retry")}
            </Button>
          }
        >
          {translate("crm.today.hot_contacts.load_error")}
        </AlertBanner>
      )}
      {contacts?.length === 0 && (
        <p className="pt-2.5 text-[15px] text-muted-foreground">
          {translate("crm.today.hot_contacts.empty")}{" "}
          <Link to="/contacts" className={LINK_CLASS}>
            {translate("crm.today.hot_contacts.open_contacts")}
          </Link>
        </p>
      )}
      {contacts?.map((contact) => (
        <HotContactRow key={contact.id} contact={contact} />
      ))}
    </SectionCard>
  );
};

const HotContactRow = ({ contact }: { contact: Contact }) => {
  const translate = useTranslate();
  const getContactLabel = useContactLabel();
  const { id, title, company_name } = contact;
  return (
    <Link
      to={`/contacts/${id}/show`}
      className="flex items-center gap-3 border-b py-2.5 no-underline last:border-b-0 hover:bg-panel"
    >
      <span aria-hidden className="inline-flex size-[34px] shrink-0">
        <Avatar record={contact} width={AVATAR_SIZE} height={AVATAR_SIZE} />
      </span>
      <span className="flex min-w-0 flex-col wrap-anywhere">
        <span className="text-[15px] font-medium">
          {getContactLabel(contact)}
        </span>
        <span className="text-[13.5px] text-muted-foreground">
          {title && company_name
            ? translate("resources.contacts.position_at_company", {
                title,
                company: company_name,
              })
            : title || company_name}
        </span>
      </span>
    </Link>
  );
};

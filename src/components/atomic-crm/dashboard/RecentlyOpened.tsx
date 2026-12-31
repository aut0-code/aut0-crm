import { type Identifier, useTranslate } from "ra-core";
import { Link } from "react-router";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

import { Avatar } from "../contacts/Avatar";
import { useContactLabel } from "../contacts/useContactLabel";
import { useRecentContactRecords } from "../contacts/useRecentContacts";
import { SideSection } from "../layout/side-section";
import type { Contact } from "../types";

const AVATAR_SIZE = 28;
const ROW =
  "flex min-h-11 items-center gap-[10px] rounded-lg py-1 pr-[10px] pl-3";
const LINES = "flex min-w-0 flex-1 flex-col leading-[1.45]";
const NAME_LINE = "text-[14px]";
const PRACTICE_LINE = "text-[12.5px]";
const PLACEHOLDER = "bg-(--side-control)";

export const RecentlyOpened = () => {
  const translate = useTranslate();
  const getLabel = useContactLabel();
  const { ids, contacts, isPending, isError } = useRecentContactRecords();

  if (isError || (!isPending && !contacts.length)) return null;

  return (
    <SideSection
      title={translate("crm.today.recently_opened")}
      label={translate("crm.today.tools_label")}
    >
      {isPending ? (
        <RecentContactPlaceholders ids={ids} />
      ) : (
        <div className="flex flex-col gap-[2px]">
          {contacts.map((contact) => (
            <RecentContactLink
              key={contact.id}
              contact={contact}
              label={getLabel(contact)}
            />
          ))}
        </div>
      )}
    </SideSection>
  );
};

const RecentContactLink = ({
  contact,
  label,
}: {
  contact: Contact;
  label: string;
}) => (
  <Link
    to={`/contacts/${contact.id}/show`}
    className={cn(ROW, "no-underline hover:bg-(--side-hover)")}
  >
    <span aria-hidden className="inline-flex shrink-0">
      <Avatar record={contact} width={AVATAR_SIZE} height={AVATAR_SIZE} />
    </span>
    <span className={LINES}>
      <span className={cn(NAME_LINE, "wrap-anywhere text-(--side-text)")}>
        {label}
      </span>
      {contact.company_name && (
        <span className={cn(PRACTICE_LINE, "truncate text-(--side-label)")}>
          {contact.company_name}
        </span>
      )}
    </span>
  </Link>
);

const RecentContactPlaceholders = ({ ids }: { ids: Identifier[] }) => {
  const translate = useTranslate();
  return (
    <div
      role="status"
      aria-busy
      aria-label={translate("crm.today.recently_opened_loading")}
      className="flex flex-col gap-[2px]"
    >
      {ids.map((id) => (
        <div key={id} className={ROW}>
          <Skeleton className={cn(PLACEHOLDER, "size-7 rounded-full")} />
          <div className={LINES}>
            <div className={NAME_LINE}>
              <Skeleton
                className={cn(PLACEHOLDER, "inline-block h-2.5 w-24")}
              />
            </div>
            <div className={PRACTICE_LINE}>
              <Skeleton className={cn(PLACEHOLDER, "inline-block h-2 w-32")} />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
};

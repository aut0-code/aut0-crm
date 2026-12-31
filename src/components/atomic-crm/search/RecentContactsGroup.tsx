import { useTranslate } from "ra-core";
import type { ReactNode } from "react";

import { CommandGroup, CommandItem } from "@/components/ui/command";

import { Avatar } from "../contacts/Avatar";
import { useContactLabel } from "../contacts/useContactLabel";
import { useRecentContactRecords } from "../contacts/useRecentContacts";

/**
 * The contacts viewed on this device lately, offered before the user types a
 * query, so the one looked up before a meeting is one tap away afterwards.
 * Renders `fallback` when there is none.
 */
export const RecentContactsGroup = ({
  onSelect,
  fallback,
}: {
  onSelect: (url: string) => void;
  fallback: ReactNode;
}) => {
  const translate = useTranslate();
  const getLabel = useContactLabel();
  const { contacts, isPending } = useRecentContactRecords();

  if (!isPending && !contacts.length) return fallback;

  return (
    <CommandGroup
      heading={translate("crm.search.recent_contacts")}
      className="[&_[cmdk-group-heading]]:text-sm"
    >
      {contacts.map((contact) => (
        <CommandItem
          key={contact.id}
          value={`recent_contacts.${contact.id}`}
          onSelect={() => onSelect(`/contacts/${contact.id}/show`)}
          className="text-base"
        >
          <Avatar record={contact} width={25} height={25} />
          <span className="truncate">{getLabel(contact)}</span>
          {contact.company_name ? (
            <span className="min-w-0 flex-1 truncate text-right text-sm text-muted-foreground">
              {contact.company_name}
            </span>
          ) : null}
        </CommandItem>
      ))}
    </CommandGroup>
  );
};

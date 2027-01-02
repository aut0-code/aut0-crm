import { ChevronDown, User } from "lucide-react";
import { useDebouncedEvent, useGetList, useTranslate } from "ra-core";
import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";

import { Avatar } from "../contacts/Avatar";
import { useContactLabel } from "../contacts/useContactLabel";
import { CardLoadFailure } from "../misc/redesign/CardLoadStates";
import type { Contact } from "../types";

const COPY = "crm.activity.sheet";
const AVATAR_SIZE = 42;
const SEARCH_DEBOUNCE_MS = 300;
const MAX_CHOICES = 25;

export const ActivityContact = ({ contact }: { contact: Contact }) => {
  const getContactLabel = useContactLabel();
  const position = [contact.title, contact.company_name]
    .filter(Boolean)
    .join(", ");
  return (
    <div className="flex min-w-0 items-center gap-[11px] text-[15px] leading-[1.45]">
      <Avatar
        record={contact}
        width={AVATAR_SIZE}
        fallback={<User aria-hidden size={20} />}
      />
      <div className="flex min-w-0 flex-col gap-px">
        <span className="truncate font-medium">{getContactLabel(contact)}</span>
        {position && (
          <span className="truncate text-[13.5px] text-muted-foreground">
            {position}
          </span>
        )}
      </div>
    </div>
  );
};

export const ActivityContactPicker = ({
  contact,
  error,
  isReadOnly,
  onChange,
}: {
  contact: Contact | undefined;
  error?: string | false | null;
  isReadOnly: boolean;
  onChange: (contact: Contact) => void;
}) => {
  const translate = useTranslate();
  const errorId = useId();
  const [isOpen, setIsOpen] = useState(false);

  return (
    <div className="flex flex-col gap-1.5">
      <Popover modal open={isOpen} onOpenChange={setIsOpen}>
        <div className="flex items-center gap-2">
          {contact && (
            <div className="min-w-0 flex-1">
              <ActivityContact contact={contact} />
            </div>
          )}
          <PopoverTrigger
            disabled={isReadOnly}
            render={
              <Button
                variant="outline"
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? errorId : undefined}
                className={cn(
                  "h-11",
                  !contact && "flex-1 justify-between font-normal",
                )}
              />
            }
          >
            {translate(
              `${COPY}.${contact ? "change_contact" : "choose_contact"}`,
            )}
            {!contact && <ChevronDown aria-hidden />}
          </PopoverTrigger>
        </div>
        <PopoverContent align="end" className="w-[calc(100vw-2rem)] p-0">
          <ContactChoices
            onSelect={(chosen) => {
              onChange(chosen);
              setIsOpen(false);
            }}
          />
        </PopoverContent>
      </Popover>
      {error && (
        <p id={errorId} role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
};

const ContactChoices = ({
  onSelect,
}: {
  onSelect: (contact: Contact) => void;
}) => {
  const translate = useTranslate();
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const updateSearch = useDebouncedEvent(setSearch, SEARCH_DEBOUNCE_MS);
  const {
    data: contacts,
    error,
    refetch,
  } = useGetList<Contact>("contacts", {
    pagination: { page: 1, perPage: MAX_CHOICES },
    sort: { field: "last_seen", order: "DESC" },
    filter: search ? { q: search } : {},
  });
  const isSearching = query.trim() !== search;

  return (
    <Command shouldFilter={false} className="**:data-[slot=input-group]:h-11!">
      <CommandInput
        aria-label={translate(`${COPY}.search_contacts`)}
        placeholder={translate(`${COPY}.search_contacts`)}
        value={query}
        onValueChange={(value) => {
          setQuery(value);
          updateSearch(value.trim());
        }}
      />
      <CommandList>
        {error ? (
          <CardLoadFailure
            message={translate(`${COPY}.contacts_load_error`)}
            onRetry={refetch}
          />
        ) : isSearching || !contacts ? (
          <p role="status" className="py-6 text-center text-sm">
            {translate("crm.common.loading")}
          </p>
        ) : contacts.length === 0 ? (
          <p role="status" className="py-6 text-center text-sm">
            {translate(`${COPY}.no_contacts`)}
          </p>
        ) : (
          <CommandGroup>
            {contacts.map((contact) => (
              <CommandItem
                key={contact.id}
                value={String(contact.id)}
                onSelect={() => onSelect(contact)}
              >
                <ActivityContact contact={contact} />
              </CommandItem>
            ))}
          </CommandGroup>
        )}
      </CommandList>
    </Command>
  );
};

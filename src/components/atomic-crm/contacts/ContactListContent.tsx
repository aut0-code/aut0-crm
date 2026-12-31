import {
  ListFilter,
  Plus,
  RefreshCw,
  RotateCcw,
  Stethoscope,
  User,
} from "lucide-react";
import { RecordContextProvider, useListContext, useTranslate } from "ra-core";
import { type ReactNode, useState } from "react";
import { Link } from "react-router";
import { ReferenceField } from "@/components/admin/reference-field";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";

import { InfinitePagination } from "../misc/InfinitePagination";
import {
  AlertBanner,
  EmptyState,
  ListSkeleton,
  useDateLabel,
} from "../misc/redesign";
import type { Contact } from "../types";
import { Avatar } from "./Avatar";
import { ContactCreateSheet } from "./ContactCreateSheet";
import {
  ContactReachChip,
  ContactStatusChip,
  ContactTable,
} from "./ContactTable";
import { useContactLabel } from "./useContactLabel";
import { useSpaceAboveTabBar } from "./useSpaceAboveTabBar";

const AVATAR_SIZE = 42;

/** The rows above the tab bar on the phone board. */
const FIRST_SCREEN_ROWS = 6;

export const ContactListContent = ({
  onClearFilters,
}: {
  onClearFilters: () => void;
}) => {
  const { data: contacts, error, isPending } = useListContext<Contact>();

  if (isPending) {
    return <Skeleton className="w-full h-9" />;
  }

  if (error) {
    return (
      <ListStateCard>
        <ContactListError />
      </ListStateCard>
    );
  }

  if (contacts.length === 0) {
    return (
      <ListStateCard>
        <ContactListNoResults onClearFilters={onClearFilters} />
      </ListStateCard>
    );
  }

  return <ContactTable contacts={contacts} />;
};

const ListStateCard = ({ children }: { children: ReactNode }) => (
  <div className="rounded-xl border bg-card text-card-foreground">
    {children}
  </div>
);

const ContactListNoResults = ({
  onClearFilters,
}: {
  onClearFilters: () => void;
}) => {
  const translate = useTranslate();
  return (
    <div className="flex flex-col items-start gap-3 p-4">
      <div className="text-muted-foreground">
        {translate("resources.contacts.empty.title")}
      </div>
      <Button variant="outline" size="sm" onClick={onClearFilters}>
        {translate("resources.contacts.prospects.clear_filters")}
      </Button>
    </div>
  );
};

const ContactListError = () => {
  const translate = useTranslate();
  const { refetch } = useListContext<Contact>();
  return (
    <div role="alert" className="p-4">
      <div className="text-center text-muted-foreground mb-4">
        {translate("resources.contacts.list.error_loading")}
      </div>
      <div className="text-center mt-2">
        <Button
          onClick={() => {
            refetch();
          }}
        >
          <RotateCcw />
          {translate("crm.common.retry")}
        </Button>
      </div>
    </div>
  );
};

export const ContactListContentMobile = ({
  onClearFilters,
}: {
  onClearFilters: () => void;
}) => {
  const translate = useTranslate();
  const {
    data: contacts,
    error,
    filterValues,
    isPending,
    isPlaceholderData,
    refetch,
  } = useListContext<Contact>();

  if (isPending || (isPlaceholderData && !contacts?.length)) {
    return <ListSkeleton />;
  }

  if (error && !contacts) {
    return (
      <AlertBanner
        tone="error"
        action={
          <Button type="button" variant="secondary" onClick={() => refetch()}>
            <RefreshCw aria-hidden />
            {translate("crm.common.retry")}
          </Button>
        }
      >
        {translate("resources.contacts.list.error_loading")}
      </AlertBanner>
    );
  }

  if (contacts.length === 0) {
    return Object.keys(filterValues).length > 0 ? (
      <EmptyState
        icon={ListFilter}
        title={translate("resources.contacts.empty.title")}
        description={translate("crm.contacts.no_match_description")}
        actions={
          <Button variant="outline" onClick={onClearFilters}>
            {translate("resources.contacts.prospects.clear_filters")}
          </Button>
        }
      />
    ) : (
      <ContactListEmptyMobile />
    );
  }

  return (
    <div>
      <ContactRowsMobile contacts={contacts} />
      {!error && <InfinitePagination />}
    </div>
  );
};

const ContactRowsMobile = ({ contacts }: { contacts: Contact[] }) => {
  const { firstRowsRef, space } = useSpaceAboveTabBar();
  const renderRow = (contact: Contact) => (
    <RecordContextProvider key={contact.id} value={contact}>
      <div role="listitem" className="border-b">
        <ContactItemContentMobile contact={contact} />
      </div>
    </RecordContextProvider>
  );

  return (
    <div role="list" className="-mx-4">
      <div ref={firstRowsRef} data-region="list" className="border-t">
        {contacts.slice(0, FIRST_SCREEN_ROWS).map(renderRow)}
      </div>
      <div style={space ? { transform: `translateY(${space}px)` } : undefined}>
        {contacts.slice(FIRST_SCREEN_ROWS).map(renderRow)}
      </div>
    </div>
  );
};

const ContactListEmptyMobile = () => {
  const translate = useTranslate();
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  return (
    <>
      <ContactCreateSheet open={isCreateOpen} onOpenChange={setIsCreateOpen} />
      <EmptyState
        icon={Stethoscope}
        title={translate("resources.contacts.empty.title")}
        description={translate("resources.contacts.empty.description")}
        actions={
          <Button onClick={() => setIsCreateOpen(true)}>
            <Plus aria-hidden />
            {translate("crm.contacts.new")}
          </Button>
        }
      />
    </>
  );
};

const ContactItemContentMobile = ({ contact }: { contact: Contact }) => {
  const translate = useTranslate();
  const dateLabel = useDateLabel();
  const name = useContactLabel()(contact);
  return (
    <Link
      to={`/contacts/${contact.id}/show`}
      className="flex gap-3 bg-card px-4 py-[13px] text-[15px] leading-[1.45] text-foreground no-underline transition-colors hover:bg-panel"
    >
      <span aria-hidden className="size-[42px] shrink-0">
        <Avatar width={AVATAR_SIZE} fallback={<User size={20} />} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-[7px]">
        <span className="flex justify-between gap-2">
          <span className="flex min-w-0 flex-col gap-px">
            <span className="font-medium">{name}</span>
            {contact.company_id != null && (
              <span className="min-h-[1.45em] text-[13.5px] text-muted-foreground">
                <ReferenceField
                  source="company_id"
                  reference="companies"
                  link={false}
                />
              </span>
            )}
          </span>
          {contact.last_seen && (
            <span className="text-[13px] whitespace-nowrap text-muted-foreground">
              {dateLabel(contact.last_seen, { kind: "relative-day" })}
            </span>
          )}
        </span>
        <span className="flex flex-wrap gap-1.5">
          <ContactReachChip contact={contact} />
          <ContactStatusChip
            status={contact.status}
            fallbackLabel={
              contact.status?.trim() || translate("crm.contacts.no_status")
            }
          />
        </span>
      </span>
    </Link>
  );
};

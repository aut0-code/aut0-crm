import {
  RecordContextProvider,
  RecordRepresentation,
  useListContext,
  useTimeout,
  useTranslate,
} from "ra-core";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { ReferenceField } from "@/components/admin/reference-field";
import { TextField } from "@/components/admin/text-field";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { RotateCcw } from "lucide-react";

import { Status } from "../misc/Status";
import type { Contact } from "../types";
import { Avatar } from "./Avatar";
import { ContactTable } from "./ContactTable";
import { ProspectOutreachLink } from "./ProspectOutreachLink";
import { ProspectStatusBadge } from "./ProspectStatusBadge";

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
  const { data: contacts, error, isPending } = useListContext<Contact>();
  const oneSecondHasPassed = useTimeout(1000);

  if (isPending) {
    if (!oneSecondHasPassed) {
      return null;
    }
    return (
      <>
        {[...Array(5)].map((_, index) => (
          <div
            key={index}
            className="flex flex-row items-center py-2 hover:bg-muted transition-colors first:rounded-t-xl last:rounded-b-xl"
          >
            <div className="flex flex-row gap-4 items-center mr-4">
              <Skeleton className="w-10 h-10 rounded-full" />
            </div>
            <div className="flex-1 min-w-0">
              <Skeleton className="w-32 h-5 mb-2" />
              <Skeleton className="w-48 h-4" />
            </div>
          </div>
        ))}
      </>
    );
  }

  if (error && !contacts) {
    return <ContactListError />;
  }

  return (
    <div className="md:divide-y">
      {contacts.map((contact) => (
        <RecordContextProvider key={contact.id} value={contact}>
          <ContactItemContentMobile
            contact={contact}
            isOutreachChecked={!error}
          />
        </RecordContextProvider>
      ))}
      {contacts.length === 0 && (
        <ContactListNoResults onClearFilters={onClearFilters} />
      )}
    </div>
  );
};

const ContactItemContentMobile = ({
  contact,
  isOutreachChecked,
}: {
  contact: Contact;
  /** False when the last refresh failed: the cached outreach channel may be blocked by now. */
  isOutreachChecked: boolean;
}) => {
  const translate = useTranslate();
  return (
    <div className="flex items-center hover:bg-muted transition-colors">
      <Link
        to={`/contacts/${contact.id}/show`}
        className="flex flex-1 min-w-0 flex-row gap-4 items-center py-2"
      >
        <Avatar />
        <div className="flex flex-col grow min-w-0 justify-between">
          <div className="flex-1 min-w-0">
            <div className="flex justify-between">
              <div className="font-medium">
                <RecordRepresentation />
              </div>
              <Status status={contact.status} />
            </div>
            <div className="text-sm text-muted-foreground">
              <div className="flex flex-col gap-1">
                <span>
                  {contact.title && contact.company_id != null
                    ? `${translate("resources.contacts.position_at", {
                        title: contact.title,
                      })} `
                    : contact.title}
                  {contact.company_id != null && (
                    <ReferenceField
                      source="company_id"
                      reference="companies"
                      link={false}
                    >
                      <TextField source="name" />
                    </ReferenceField>
                  )}
                </span>
                {contact.nb_tasks ? (
                  <span>
                    {translate("crm.common.task_count", {
                      smart_count: contact.nb_tasks,
                    })}
                  </span>
                ) : null}
                <ProspectStatusBadge prospect={contact.prospect} />
              </div>
            </div>
          </div>
        </div>
      </Link>
      {isOutreachChecked && (
        <ProspectOutreachLink prospect={contact.prospect} className="ml-4" />
      )}
    </div>
  );
};

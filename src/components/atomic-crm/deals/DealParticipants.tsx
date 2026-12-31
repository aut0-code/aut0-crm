import { useMutation } from "@tanstack/react-query";
import {
  ListContextProvider,
  useList,
  useNotify,
  useRefresh,
  useTranslate,
  type Identifier,
} from "ra-core";
import { useId, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";

import { LoadError } from "../companies/AccountLinks";
import {
  isSupabaseBackend,
  useRejectExpiredSession,
} from "../companies/useAccountLinks";
import { useCompanyRoster } from "../companies/useCompanyRoster";
import {
  getDealLinkErrorKey,
  linkDealParticipant,
} from "../providers/supabase/deal-pipeline";
import type { Contact, Deal } from "../types";
import { ContactList } from "./ContactList";
import { CLOSED_STAGES } from "./stages";
import { useDealParticipants } from "./useDealParticipants";

const canAddParticipant = (deal: Deal) =>
  isSupabaseBackend() &&
  deal.company_id != null &&
  !deal.archived_at &&
  !CLOSED_STAGES.includes(deal.stage);

const formatContactName = ({ first_name, last_name }: Contact) =>
  [first_name, last_name].filter(Boolean).join(" ");

export const DealParticipants = ({ deal }: { deal: Deal }) => {
  const translate = useTranslate();
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const { data, error, isPending, refetch } = useDealParticipants(deal);
  const list = useList<Contact>({ data, error, isPending });
  const focusHeading = () => headingRef.current?.focus();

  return (
    <section aria-labelledby={headingId} className="min-w-0">
      <h3
        id={headingId}
        ref={headingRef}
        tabIndex={-1}
        className="text-base font-medium"
      >
        {translate("resources.deals.participants.title")}
        {data && ` (${data.length})`}
      </h3>
      {error && (
        <LoadError
          message={translate("resources.deals.participants.load_error")}
          onRetry={() => {
            focusHeading();
            refetch();
          }}
        />
      )}
      {isPending && <LoadingStatus />}
      {data?.length === 0 && (
        <p className="text-muted-foreground">
          {translate("resources.deals.participants.empty")}
        </p>
      )}
      {!!data?.length && (
        <ListContextProvider value={list}>
          <ContactList />
        </ListContextProvider>
      )}
      {canAddParticipant(deal) && (
        <AddParticipant deal={deal} focusHeading={focusHeading} />
      )}
    </section>
  );
};

const LoadingStatus = () => {
  const translate = useTranslate();
  return (
    <div role="status" aria-label={translate("crm.common.loading")}>
      <Skeleton className="h-9" />
    </div>
  );
};

const AddParticipant = ({
  deal,
  focusHeading,
}: {
  deal: Deal;
  focusHeading: () => void;
}) => {
  const translate = useTranslate();
  const { data, error, isPending, refetch } = useCompanyRoster(deal.company_id);
  const participantIds = new Set((deal.contact_ids ?? []).map(String));
  const choices = data?.filter(({ id }) => !participantIds.has(String(id)));

  return (
    <div className="mt-4 max-w-md">
      {error && (
        <LoadError
          message={translate("resources.contacts.list.error_loading")}
          onRetry={() => {
            focusHeading();
            refetch();
          }}
        />
      )}
      {isPending && <LoadingStatus />}
      {choices?.length === 0 && (
        <p className="text-muted-foreground">
          {translate("resources.deals.participants.nobody_left")}
        </p>
      )}
      {!!choices?.length && (
        <AddParticipantForm
          deal={deal}
          choices={choices}
          focusHeading={focusHeading}
        />
      )}
    </div>
  );
};

const AddParticipantForm = ({
  deal,
  choices,
  focusHeading,
}: {
  deal: Deal;
  choices: Contact[];
  focusHeading: () => void;
}) => {
  const translate = useTranslate();
  const notify = useNotify();
  const refresh = useRefresh();
  const rejectExpiredSession = useRejectExpiredSession();
  const labelId = useId();
  const helpId = useId();
  const [contactId, setContactId] = useState<Identifier | null>(null);
  const { error, isPending, mutate, reset } = useMutation({
    mutationFn: (id: Identifier) =>
      linkDealParticipant(deal, id).catch(rejectExpiredSession),
    onSuccess: () => {
      setContactId(null);
      focusHeading();
      notify("resources.deals.participants.added", { type: "info" });
      refresh();
    },
  });

  return (
    <>
      <Label id={labelId} className="leading-5">
        {translate("resources.deals.participants.select_label")}
      </Label>
      <div className="mt-2 flex flex-wrap gap-2">
        <Select<Identifier>
          value={contactId}
          onValueChange={(id) => {
            setContactId(id);
            reset();
          }}
          items={choices.map((contact) => ({
            value: contact.id,
            label: formatContactName(contact),
          }))}
          disabled={isPending}
        >
          <SelectTrigger
            aria-labelledby={labelId}
            aria-describedby={helpId}
            className="min-w-48 flex-1"
          >
            <SelectValue
              placeholder={translate(
                "resources.deals.participants.select_placeholder",
              )}
            />
          </SelectTrigger>
          <SelectContent>
            {choices.map((contact) => (
              <SelectItem key={contact.id} value={contact.id}>
                {formatContactName(contact)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button
          type="button"
          disabled={contactId == null || isPending}
          focusableWhenDisabled
          onClick={() => contactId != null && mutate(contactId)}
        >
          {translate("resources.deals.participants.add")}
        </Button>
      </div>
      <p id={helpId} className="mt-2 text-xs text-muted-foreground">
        {translate("resources.deals.participants.help")}
      </p>
      {error && (
        <p role="alert" className="mt-2 text-destructive">
          {translate(getDealLinkErrorKey(error))}
        </p>
      )}
    </>
  );
};

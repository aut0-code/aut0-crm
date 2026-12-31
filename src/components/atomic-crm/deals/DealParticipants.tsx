import { useIsMutating, useMutation } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useNotify, useRefresh, useTranslate, type Identifier } from "ra-core";
import { useId, useRef, useState, type RefObject } from "react";
import { Link } from "react-router";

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
import { Avatar } from "../contacts/Avatar";
import { type ChipMeaning, StatusChip } from "../misc/redesign/StatusChip";
import {
  getDealLinkErrorKey,
  linkDealParticipant,
} from "../providers/supabase/deal-pipeline";
import { useConfigurationContext } from "../root/ConfigurationContext";
import type { Contact, Deal } from "../types";
import { CLOSED_STAGES } from "./stages";
import { useDealParticipants } from "./useDealParticipants";

const canAddParticipant = (deal: Deal) =>
  isSupabaseBackend() &&
  deal.company_id != null &&
  !deal.archived_at &&
  !CLOSED_STAGES.includes(deal.stage);

const formatContactName = ({ first_name, last_name }: Contact) =>
  [first_name, last_name].filter(Boolean).join(" ");

const AVATAR_SIZE = 34;

const STATUS_MEANINGS: Record<string, ChipMeaning> = {
  hot: "hot",
  warm: "warm",
  cold: "cold",
  "in-contract": "in-contract",
};

/**
 * An add outlives this section when the sheet closes, so the lock follows the
 * deal, and a refusal that has no section left to show it is a notification.
 */
const useAddParticipant = (
  deal: Deal,
  headingRef: RefObject<HTMLHeadingElement | null>,
  onAdded: () => void,
) => {
  const notify = useNotify();
  const refresh = useRefresh();
  const rejectExpiredSession = useRejectExpiredSession();
  const mutationKey = ["deals", "add-participant", deal.id];
  const isSaving = useIsMutating({ mutationKey }) > 0;
  const { error, mutate, reset } = useMutation({
    mutationKey,
    mutationFn: (id: Identifier) =>
      linkDealParticipant(deal, id).catch(rejectExpiredSession),
    onSuccess: () => {
      onAdded();
      notify("resources.deals.participants.added", { type: "info" });
      refresh();
    },
    onError: (error) => {
      if (!headingRef.current) {
        notify(getDealLinkErrorKey(error), { type: "error" });
      }
    },
  });
  return { error, isSaving, mutate, reset };
};

export const DealParticipants = ({ deal }: { deal: Deal }) => {
  const translate = useTranslate();
  const headingId = useId();
  const addPanelId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [isAdding, setIsAdding] = useState(false);
  const { data, error, isPending, refetch } = useDealParticipants(deal);
  const focusHeading = () => headingRef.current?.focus();
  const add = useAddParticipant(deal, headingRef, () => {
    focusHeading();
    setIsAdding(false);
  });

  return (
    <section
      data-region="participants"
      aria-labelledby={headingId}
      className="min-w-0"
    >
      <div className="flex min-h-8 items-center justify-between gap-3">
        <h2
          id={headingId}
          ref={headingRef}
          tabIndex={-1}
          className="text-[18px] leading-[1.45] font-semibold tracking-[-0.01em]"
        >
          {translate("resources.deals.participants.title")}
        </h2>
        {canAddParticipant(deal) && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="gap-[7px] px-3.5 leading-none"
            aria-expanded={isAdding}
            aria-controls={isAdding ? addPanelId : undefined}
            disabled={add.isSaving}
            focusableWhenDisabled
            onClick={() => {
              setIsAdding(!isAdding);
              add.reset();
            }}
          >
            <Plus />
            {translate("crm.deals.sheet.add_participant")}
          </Button>
        )}
      </div>
      <div className="flex flex-col gap-3 pt-3">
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
        {data?.map((contact) => (
          <ParticipantRow key={contact.id} contact={contact} />
        ))}
      </div>
      {canAddParticipant(deal) && isAdding && (
        <AddParticipant
          id={addPanelId}
          deal={deal}
          focusHeading={focusHeading}
          isSaving={add.isSaving}
          onSelect={add.reset}
          onSubmit={add.mutate}
        />
      )}
      {add.error && (
        <p role="alert" className="mt-2 max-w-md text-destructive">
          {translate(getDealLinkErrorKey(add.error))}
        </p>
      )}
    </section>
  );
};

const ParticipantRow = ({ contact }: { contact: Contact }) => {
  const { noteStatuses } = useConfigurationContext();
  const status = noteStatuses.find(({ value }) => value === contact.status);

  return (
    <div className="flex items-center justify-between gap-3">
      <Link
        to={`/contacts/${contact.id}/show`}
        className="group flex min-w-0 items-center gap-[11px]"
      >
        <span aria-hidden className="flex shrink-0">
          <Avatar record={contact} width={AVATAR_SIZE} />
        </span>
        <span className="flex min-w-0 flex-col gap-px wrap-anywhere">
          <span className="font-medium group-hover:underline">
            {formatContactName(contact)}
          </span>
          {contact.title && (
            <span className="text-[13.5px] text-muted-foreground">
              {contact.title}
            </span>
          )}
        </span>
      </Link>
      {status && (
        <StatusChip
          meaning={STATUS_MEANINGS[status.value] ?? "tag"}
          label={status.label}
          className="shrink-0"
        />
      )}
    </div>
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
  id,
  deal,
  focusHeading,
  ...formProps
}: {
  id: string;
  deal: Deal;
  focusHeading: () => void;
} & Omit<AddParticipantFormProps, "choices">) => {
  const translate = useTranslate();
  const { data, error, isPending, refetch } = useCompanyRoster(deal.company_id);
  const participantIds = new Set((deal.contact_ids ?? []).map(String));
  const choices = data?.filter(({ id }) => !participantIds.has(String(id)));

  return (
    <div id={id} className="mt-4 max-w-md">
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
        <AddParticipantForm choices={choices} {...formProps} />
      )}
    </div>
  );
};

type AddParticipantFormProps = {
  choices: Contact[];
  isSaving: boolean;
  onSelect: () => void;
  onSubmit: (contactId: Identifier) => void;
};

const AddParticipantForm = ({
  choices,
  isSaving,
  onSelect,
  onSubmit,
}: AddParticipantFormProps) => {
  const translate = useTranslate();
  const labelId = useId();
  const helpId = useId();
  const [contactId, setContactId] = useState<Identifier | null>(null);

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
            onSelect();
          }}
          items={choices.map((contact) => ({
            value: contact.id,
            label: formatContactName(contact),
          }))}
          disabled={isSaving}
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
          disabled={contactId == null || isSaving}
          focusableWhenDisabled
          onClick={() => contactId != null && onSubmit(contactId)}
        >
          {translate("resources.deals.participants.add")}
        </Button>
      </div>
      <p id={helpId} className="mt-2 text-xs text-muted-foreground">
        {translate("resources.deals.participants.help")}
      </p>
    </>
  );
};

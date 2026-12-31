import {
  Download,
  Mail,
  Merge,
  MoreHorizontal,
  Pencil,
  Phone,
  Trash,
} from "lucide-react";
import {
  RecordRepresentation,
  useCreatePath,
  useDeleteWithUndoController,
  useTranslate,
} from "ra-core";
import { useState } from "react";
import { Link } from "react-router";

import { ReferenceField } from "@/components/admin/reference-field";
import { TextField } from "@/components/admin/text-field";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

import { isSupabaseBackend } from "../companies/useAccountLinks";
import { StatusChip } from "../misc/redesign/StatusChip";
import {
  isSameChannel,
  type ContactOutreach,
} from "../providers/supabase/compose-draft";
import { useConfigurationContext } from "../root/ConfigurationContext";
import { AddTask } from "../tasks/AddTask";
import type { Contact } from "../types";
import { Avatar } from "./Avatar";
import { ContactMergeDialog } from "./ContactMergeButton";
import { CONTACT_STATUS_MEANINGS, toTelHref } from "./contactModel";
import { useOutreachDraftContext } from "./outreachDraftContext";
import type { OutreachStatus } from "./OutreachDraftPreview";
import { useContactStatusUpdate } from "./useContactStatusUpdate";
import { useExportVCard } from "./useExportVCard";

export const ContactHeader = ({ record }: { record: Contact }) => (
  <div
    data-region="header"
    className="flex flex-wrap items-center justify-between gap-5"
  >
    <div className="flex min-w-0 items-center gap-[18px]">
      <Avatar width={68} />
      <div className="flex min-w-0 flex-col gap-[5px]">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="min-w-0 text-[30px] leading-[1.15] font-semibold tracking-[-0.02em] wrap-anywhere">
            <RecordRepresentation />
          </h1>
          <ContactStatusChip record={record} />
        </div>
        <ContactPosition record={record} />
      </div>
    </div>
    <div className="flex flex-wrap gap-2">
      <ComposeDraftButton />
      <CallButton record={record} />
      <AddTask display="button" />
      <ContactActionsMenu record={record} />
    </div>
  </div>
);

const ContactPosition = ({ record }: { record: Contact }) => {
  const translate = useTranslate();
  const { title, company_id } = record;
  if (!title && company_id == null) return null;
  return (
    <span className="text-[15px] leading-[1.45] text-foreground-soft wrap-anywhere">
      {title && company_id != null
        ? `${translate("resources.contacts.position_at", { title })} `
        : title}
      {company_id != null && (
        <ReferenceField source="company_id" reference="companies" link="show">
          <TextField source="name" className="font-medium text-link" />
        </ReferenceField>
      )}
    </span>
  );
};

const ContactStatusChip = ({ record }: { record: Contact }) => {
  const translate = useTranslate();
  const { noteStatuses } = useConfigurationContext();
  const updateStatus = useContactStatusUpdate(record);
  const status = record.status ?? "";
  const options = [
    {
      value: "",
      label: translate("resources.contacts.background.status_none"),
    },
    ...noteStatuses,
  ];
  const label =
    options.find(({ value }) => value === status)?.label ?? record.status;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`${translate("resources.notes.fields.status")}: ${label}`}
        className="inline-flex cursor-pointer rounded-full"
      >
        <StatusChip
          meaning={CONTACT_STATUS_MEANINGS[status] ?? "tag"}
          label={label}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuRadioGroup value={status} onValueChange={updateStatus}>
          {options.map(({ value, label }) => (
            <DropdownMenuRadioItem key={value} value={value} closeOnClick>
              {label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

/** The page reads these separately, so they can disagree: any one is enough. */
const isContactRestricted = ({ prospect, outreach }: OutreachStatus) =>
  prospect?.channel_status === "blocked" ||
  (outreach != null &&
    (outreach.restrictionCodes.length > 0 ||
      outreach.channels.some(({ restrictions }) =>
        restrictions.includes("contact_restricted"),
      )));

const canCompose = (status: OutreachStatus) =>
  !status.isChecking &&
  !status.isError &&
  status.outreach != null &&
  status.outreach.channels.length > 0 &&
  !isContactRestricted(status);

export const ComposeDraftButton = ({ className }: { className?: string }) => {
  const translate = useTranslate();
  const { status, openEditor } = useOutreachDraftContext();
  if (!isSupabaseBackend()) return null;
  return (
    <Button
      type="button"
      className={className}
      disabled={!canCompose(status)}
      onClick={() => openEditor(null)}
    >
      <Mail />
      {translate("resources.contacts.outreach.drafts.compose")}
    </Button>
  );
};

/** A shared number is left to the channel list, which labels who it reaches. */
const getDirectNumber = (
  { phone_jsonb }: Contact,
  outreach: ContactOutreach | undefined,
): string | undefined => {
  const listed = (phone_jsonb ?? []).flatMap(({ number }) => number || []);
  if (!outreach) return listed[0];
  const callable = outreach.channels.filter(
    ({ kind, scope, restrictions }) =>
      kind === "phone" && scope === "direct" && restrictions.length === 0,
  );
  return (
    listed.find((value) =>
      callable.some((channel) =>
        isSameChannel(channel, { kind: "phone", value }),
      ),
    ) ?? callable[0]?.value
  );
};

export const CallButton = ({
  record,
  className,
}: {
  record: Contact;
  className?: string;
}) => {
  const translate = useTranslate();
  const { status } = useOutreachDraftContext();
  const number =
    status.isAllowed && !isContactRestricted(status)
      ? getDirectNumber(record, status.outreach)
      : undefined;
  const content = (
    <>
      <Phone />
      {translate("crm.contacts.header.call")}
    </>
  );
  return number ? (
    <a
      href={toTelHref(number)}
      className={cn(buttonVariants({ variant: "outline" }), className)}
    >
      {content}
    </a>
  ) : (
    <Button type="button" variant="outline" className={className} disabled>
      {content}
    </Button>
  );
};

export const ContactActionsMenu = ({
  record,
  onEdit,
  triggerClassName,
}: {
  record: Contact;
  /** Without it, Edit contact opens the edit page. */
  onEdit?: () => void;
  triggerClassName?: string;
}) => {
  const translate = useTranslate();
  const createPath = useCreatePath();
  const exportVCard = useExportVCard(record);
  const [isMergeOpen, setIsMergeOpen] = useState(false);
  const { isPending, handleDelete } = useDeleteWithUndoController({
    record,
    resource: "contacts",
    redirect: "list",
  });

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              type="button"
              variant="outline"
              size="icon"
              className={triggerClassName}
              aria-label={translate("crm.contacts.header.more_actions")}
            />
          }
        >
          <MoreHorizontal />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            onClick={onEdit}
            render={
              onEdit ? undefined : (
                <Link
                  to={createPath({
                    resource: "contacts",
                    type: "edit",
                    id: record.id,
                  })}
                />
              )
            }
          >
            <Pencil />
            {translate("resources.contacts.action.edit")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => setIsMergeOpen(true)}>
            <Merge />
            {translate("resources.contacts.merge.action")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={exportVCard}>
            <Download />
            {translate("resources.contacts.action.export_vcard")}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            disabled={isPending}
            onClick={handleDelete}
          >
            <Trash />
            {translate("ra.action.delete")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ContactMergeDialog
        open={isMergeOpen}
        onClose={() => setIsMergeOpen(false)}
      />
    </>
  );
};

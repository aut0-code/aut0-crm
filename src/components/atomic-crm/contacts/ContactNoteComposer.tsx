import { Paperclip } from "lucide-react";
import {
  CreateBase,
  Form,
  useGetIdentity,
  useInput,
  useTranslate,
} from "ra-core";
import { useEffect, useState } from "react";
import { useFormContext, useWatch } from "react-hook-form";

import { FileInput } from "@/components/admin/file-input";
import { FormControl, FormError, FormField } from "@/components/admin/form";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

import { FilterPill } from "../misc/redesign/FilterPill";
import { NoteCreateButton } from "../notes";
import { AttachmentField } from "../notes/AttachmentField";
import { validateNoteOrAttachmentRequired } from "../notes/noteModel";
import { useConfigurationContext } from "../root/ConfigurationContext";
import type { Contact, ContactNote } from "../types";
import { PersonAvatar } from "./Avatar";

const AVATAR_SIZE = 34;

export const ContactNoteComposer = ({ record }: { record: Contact }) => {
  const { identity } = useGetIdentity();
  if (!identity) return null;

  return (
    <div
      data-region="note-composer"
      className="rounded-xl border bg-card p-4 text-card-foreground"
    >
      <CreateBase resource="contact_notes" redirect={false}>
        <Form className="flex items-start gap-3">
          <PersonAvatar
            name={identity.fullName ?? ""}
            src={identity.avatar}
            size={AVATAR_SIZE}
            aria-hidden
          />
          <div className="flex min-w-0 flex-1 flex-col gap-2.5">
            <NoteText />
            <NoteToolbar record={record} />
          </div>
        </Form>
      </CreateBase>
    </div>
  );
};

const NoteText = () => {
  const translate = useTranslate();
  const { id, field } = useInput({
    source: "text",
    validate: validateNoteOrAttachmentRequired,
  });
  const label = translate("resources.notes.inputs.add_note");
  return (
    <FormField id={id} name={field.name}>
      <FormControl>
        <textarea
          {...field}
          aria-label={label}
          placeholder={label}
          className="h-16 w-full resize-none border-0 bg-transparent px-0 py-2 text-[15px] leading-[normal] placeholder:text-muted-foreground placeholder:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        />
      </FormControl>
      <FormError />
    </FormField>
  );
};

const NoteToolbar = ({ record }: { record: Contact }) => {
  const translate = useTranslate();
  const [isAttaching, setIsAttaching] = useState(false);
  const attachments: ContactNote["attachments"] = useWatch({
    name: "attachments",
  });
  const showAttachments = isAttaching || !!attachments?.length;

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <NoteStatusPill contactStatus={record.status} />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={translate("crm.contacts.note_composer.attach_file")}
            aria-expanded={showAttachments}
            onClick={() => setIsAttaching(!showAttachments)}
          >
            <Paperclip />
          </Button>
        </div>
        <NoteCreateButton
          reference="contacts"
          record={record}
          defaultStatus={record.status}
          label="crm.contacts.note_composer.save"
          icon={null}
          className="leading-none"
          onSuccess={() => setIsAttaching(false)}
        />
      </div>
      {showAttachments && (
        <FileInput
          source="attachments"
          label="resources.notes.fields.attachments"
          multiple
        >
          <AttachmentField source="src" title="title" target="_blank" />
        </FileInput>
      )}
    </>
  );
};

const NoteStatusPill = ({
  contactStatus,
}: {
  contactStatus: Contact["status"];
}) => {
  const translate = useTranslate();
  const { noteStatuses } = useConfigurationContext();
  const { field } = useInput({
    source: "status",
    defaultValue: contactStatus,
  });
  const { setValue } = useFormContext();

  // A default value on the form would clear the typed text when the contact's status changes.
  useEffect(() => {
    setValue("status", contactStatus);
  }, [contactStatus, setValue]);

  const options = [
    {
      value: "",
      label: translate("resources.contacts.background.status_none"),
    },
    ...noteStatuses,
  ];
  const label =
    options.find(({ value }) => value === field.value)?.label ?? field.value;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<FilterPill />}>
        {translate("crm.contacts.note_composer.status", { status: label })}
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuRadioGroup
          value={field.value}
          onValueChange={field.onChange}
        >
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

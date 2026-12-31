import {
  CreateBase,
  Form,
  useGetIdentity,
  useListContext,
  useNotify,
  useRecordContext,
  useResourceContext,
  useUpdate,
  type Identifier,
  type RaRecord,
} from "ra-core";
import { useFormContext } from "react-hook-form";
import { useState, type ReactNode } from "react";
import { SaveButton } from "@/components/admin/form";
import { cn } from "@/lib/utils";

import { NoteInputs } from "./NoteInputs";
import { getCurrentDate } from "./utils";
import { foreignKeyMapping } from "./foreignKeyMapping";

export const NoteCreate = ({
  reference,
  showStatus,
  className,
  autoFocus,
  onCreated,
}: {
  reference: "contacts" | "deals";
  showStatus?: boolean;
  className?: string;
  autoFocus?: boolean;
  onCreated?: () => void;
}) => {
  const resource = useResourceContext();
  const record = useRecordContext();
  const { identity } = useGetIdentity();
  const [defaultValues] = useState(() => ({ date: getCurrentDate() }));

  if (!record || !identity) return null;

  const defaultStatus = reference === "contacts" ? record.status : undefined;

  return (
    <CreateBase resource={resource} redirect={false}>
      <Form defaultValues={defaultValues}>
        <div className={cn("space-y-3", className)}>
          <NoteInputs
            defaultStatus={defaultStatus}
            showStatus={showStatus}
            autoFocus={autoFocus}
          />
          <div className="flex justify-end">
            <NoteCreateButton
              defaultStatus={defaultStatus}
              record={record}
              reference={reference}
              onSuccess={onCreated}
            />
          </div>
        </div>
      </Form>
    </CreateBase>
  );
};

export const NoteCreateButton = ({
  defaultStatus,
  reference,
  record,
  label = "resources.notes.action.add_this",
  icon,
  className,
  onSuccess,
}: {
  defaultStatus?: string;
  reference: "contacts" | "deals";
  record: RaRecord<Identifier>;
  label?: string;
  icon?: ReactNode;
  className?: string;
  onSuccess?: () => void;
}) => {
  const [update] = useUpdate();
  const notify = useNotify();
  const { identity } = useGetIdentity();
  const {
    reset,
    formState: { dirtyFields },
  } = useFormContext();
  const { refetch } = useListContext();

  if (!record || !identity) return null;

  const resetValues: {
    date: string;
    text: null;
    attachments: null;
    status?: string;
  } = {
    date: getCurrentDate(),
    text: null,
    attachments: null,
  };

  const handleSuccess = (data: any) => {
    if (reference === "contacts") {
      resetValues.status = data.status ?? defaultStatus;
    }

    reset(resetValues, { keepValues: false });
    refetch();
    update(reference, {
      id: (record && record.id) as unknown as Identifier,
      data: {
        last_seen:
          reference === "contacts" ? new Date().toISOString() : undefined,
        status: data.status,
      },
      previousData: record,
    });
    notify("resources.notes.added", {
      messageArgs: {
        _: "Note added",
      },
    });
    onSuccess?.();
  };

  return (
    <SaveButton
      type="button"
      label={label}
      icon={icon}
      className={className}
      transform={(data) => ({
        ...data,
        [foreignKeyMapping[reference]]: record.id,
        sales_id: identity.id,
        // The default date is when the form opened, cut to the minute, so the note
        // would sort below records created before it.
        date: (dirtyFields.date && data.date
          ? new Date(data.date)
          : new Date()
        ).toISOString(),
      })}
      mutationOptions={{
        onSuccess: handleSuccess,
      }}
    />
  );
};

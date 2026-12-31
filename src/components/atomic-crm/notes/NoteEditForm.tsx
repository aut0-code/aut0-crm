import { CircleX, Save } from "lucide-react";
import { Form, useResourceContext, useTranslate, useUpdate } from "ra-core";
import type { FieldValues, SubmitHandler } from "react-hook-form";
import { Button } from "@/components/ui/button";

import type { ContactNote, DealNote } from "../types";
import { NoteInputs } from "./NoteInputs";

export const NoteEditForm = ({
  note,
  showStatus,
  onSaved,
  onClose,
}: {
  note: ContactNote | DealNote;
  showStatus?: boolean;
  onSaved?: () => void;
  onClose: () => void;
}) => {
  const resource = useResourceContext();
  const translate = useTranslate();
  const [update, { isPending }] = useUpdate();

  const handleNoteUpdate: SubmitHandler<FieldValues> = (values) => {
    update(
      resource,
      { id: note.id, data: values, previousData: note },
      {
        onSuccess: () => {
          onSaved?.();
          onClose();
        },
      },
    );
  };

  return (
    <Form onSubmit={handleNoteUpdate} record={note} className="mt-1">
      <NoteInputs showStatus={showStatus} />
      <div className="flex justify-end mt-2 space-x-4">
        <Button
          variant="ghost"
          onClick={onClose}
          type="button"
          className="cursor-pointer"
        >
          <CircleX className="w-4 h-4" />
          {translate("ra.action.cancel")}
        </Button>
        <Button
          type="submit"
          disabled={isPending}
          className="flex items-center gap-2 cursor-pointer"
        >
          <Save className="w-4 h-4" />
          {translate("resources.notes.action.update")}
        </Button>
      </div>
    </Form>
  );
};

import { useDelete, useNotify, useResourceContext } from "ra-core";

import type { ContactNote, DealNote } from "../types";

export const useDeleteNote = (
  note: ContactNote | DealNote,
  { onSettled }: { onSettled?: () => void } = {},
) => {
  const resource = useResourceContext();
  const notify = useNotify();
  const [deleteNote] = useDelete(resource, undefined, {
    mutationMode: "undoable",
    onSettled,
    onSuccess: () => {
      notify("resources.notes.deleted", {
        type: "info",
        undoable: true,
        messageArgs: {
          _: "Note deleted",
        },
      });
    },
  });

  return () => deleteNote(resource, { id: note.id, previousData: note });
};

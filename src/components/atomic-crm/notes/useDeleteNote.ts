import { useDelete, useNotify, useResourceContext } from "ra-core";

import type { ContactNote, DealNote } from "../types";

export const useDeleteNote = (note: ContactNote | DealNote) => {
  const resource = useResourceContext();
  const notify = useNotify();
  const [deleteNote] = useDelete(resource, undefined, {
    mutationMode: "undoable",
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

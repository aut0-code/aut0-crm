import {
  type Identifier,
  useAddUndoableMutation,
  useGetIdentity,
  useGetList,
  useNotify,
  useUpdate,
} from "ra-core";
import { useState } from "react";

import type { Task } from "../types";

export const useTasksByDueDate = ({
  filterByContact,
}: { filterByContact?: Identifier } = {}) => {
  const { identity } = useGetIdentity();
  return useGetList<Task>(
    "tasks",
    {
      pagination: { page: 1, perPage: 1000 },
      sort: { field: "due_date", order: "ASC" },
      filter: {
        ...(filterByContact != null
          ? { contact_id: filterByContact }
          : { sales_id: identity?.id }),
      },
    },
    { enabled: filterByContact != null ? true : !!identity },
  );
};

// Not ra-core's undoable `useUpdate`: it rolls back a snapshot of the whole tasks
// cache, so saving or undoing one task overwrites the pending state of the others.
export const useMarkTaskDone = () => {
  const [markedDoneIds, setMarkedDoneIds] = useState<Identifier[]>([]);
  const notify = useNotify();
  const addUndoableMutation = useAddUndoableMutation();

  const putBack = (taskId?: Identifier) =>
    setMarkedDoneIds((ids) => ids.filter((id) => id !== taskId));

  const [update] = useUpdate<Task>(
    "tasks",
    {},
    {
      onError: (_error, { id }) => {
        putBack(id);
        notify("crm.today.follow_ups.save_error", { type: "error" });
      },
    },
  );

  const markDone = (task: Task) => {
    const doneDate = new Date().toISOString();
    setMarkedDoneIds((ids) => [...ids, task.id]);
    addUndoableMutation(({ isUndo }) => {
      if (isUndo) {
        putBack(task.id);
        return;
      }
      update("tasks", {
        id: task.id,
        data: { done_date: doneDate },
        previousData: task,
      });
    });
    notify("crm.today.follow_ups.marked_done", {
      type: "success",
      undoable: true,
    });
  };

  return {
    markDone,
    isMarkedDone: (task: Task) => markedDoneIds.includes(task.id),
  };
};

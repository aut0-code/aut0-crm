import { useQueryClient } from "@tanstack/react-query";
import {
  type Identifier,
  useAddUndoableMutation,
  useGetIdentity,
  useGetList,
  useNotify,
  useUpdate,
} from "ra-core";
import { useSyncExternalStore } from "react";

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

// Outside React: the undo toast, and the save it holds back, outlive the page
// that marked the task done.
let pendingDoneIds: readonly Identifier[] = [];
const listeners = new Set<() => void>();

const setPendingDoneIds = (ids: readonly Identifier[]) => {
  pendingDoneIds = ids;
  listeners.forEach((listener) => listener());
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const settle = (taskId?: Identifier) =>
  setPendingDoneIds(pendingDoneIds.filter((id) => id !== taskId));

export const usePendingDoneIds = () =>
  useSyncExternalStore(subscribe, () => pendingDoneIds);

// Not ra-core's undoable `useUpdate`: it rolls back a snapshot of the whole tasks
// cache, so saving or undoing one task overwrites the pending state of the others.
export const useMarkTaskDone = () => {
  const notify = useNotify();
  const queryClient = useQueryClient();
  const addUndoableMutation = useAddUndoableMutation();

  const [update] = useUpdate<Task>(
    "tasks",
    {},
    {
      onSuccess: (_task, { id }) => {
        settle(id);
        // A read that started before the save would bring the row back.
        queryClient.invalidateQueries({
          queryKey: ["tasks", "getList"],
          fetchStatus: "fetching",
        });
      },
      onError: (_error, { id }) => {
        settle(id);
        notify("crm.today.follow_ups.save_error", { type: "error" });
      },
    },
  );

  return (task: Task) => {
    const doneDate = new Date().toISOString();
    setPendingDoneIds([...pendingDoneIds, task.id]);
    addUndoableMutation(({ isUndo }) => {
      if (isUndo) {
        settle(task.id);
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
};

export const useReopenTask = () => {
  const notify = useNotify();
  const queryClient = useQueryClient();
  const [update, { isPending: isReopening }] = useUpdate<Task>(
    "tasks",
    {},
    {
      onSuccess: () =>
        queryClient.invalidateQueries({ queryKey: ["tasks", "getList"] }),
      onError: () =>
        notify("crm.today.follow_ups.reopen_error", { type: "error" }),
    },
  );
  const reopen = (task: Task) =>
    update("tasks", {
      id: task.id,
      data: { done_date: null },
      previousData: task,
    });

  return { reopen, isReopening };
};

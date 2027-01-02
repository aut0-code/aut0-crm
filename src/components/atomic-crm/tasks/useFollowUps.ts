import { useQueryClient } from "@tanstack/react-query";
import {
  type Identifier,
  useAddUndoableMutation,
  useGetIdentity,
  useGetList,
  useNotify,
  useUpdate,
} from "ra-core";
import { startOfMinute } from "date-fns";
import uniqBy from "lodash/uniqBy";
import { useMemo, useState, useSyncExternalStore } from "react";

import { isClosedTaskError } from "../providers/supabase/provider-profile";
import type { Task } from "../types";
import { getRecentlyDoneStart, isDone } from "./tasksPredicate";

type FollowUpScope = { filterByContact?: Identifier };

const useFollowUpList = (
  { filterByContact }: FollowUpScope,
  doneFilter: Record<string, unknown>,
) => {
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
        ...doneFilter,
      },
    },
    { enabled: filterByContact != null ? true : !!identity },
  );
};

export const useOpenTasks = (scope: FollowUpScope = {}) =>
  useFollowUpList(scope, { "done_date@is": null });

export const useTasksByDueDate = (scope: FollowUpScope = {}) => {
  // Whole minutes, so that the lists opened together share one request.
  const [doneSince] = useState(() =>
    startOfMinute(getRecentlyDoneStart()).toISOString(),
  );
  const open = useOpenTasks(scope);
  const recentlyDone = useFollowUpList(scope, { "done_date@gte": doneSince });
  const data = useMemo(
    () =>
      open.data && uniqBy([...(recentlyDone.data ?? []), ...open.data], "id"),
    [open.data, recentlyDone.data],
  );
  return {
    data,
    isPending: open.isPending,
    error: open.error ?? recentlyDone.error,
    refetch: () => Promise.all([open.refetch(), recentlyDone.refetch()]),
  };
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

export const useIsTaskDone = (task: Task) => {
  const isPendingDone = usePendingDoneIds().includes(task.id);
  return isDone(task) || isPendingDone;
};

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
      onError: (error, { id }) => {
        settle(id);
        notify(
          isClosedTaskError(error)
            ? error.message
            : "crm.today.follow_ups.save_error",
          { type: "error" },
        );
        queryClient.invalidateQueries({ queryKey: ["tasks", "getList"] });
      },
    },
  );

  return (task: Task) => {
    // On phones, a tap on the checkbox also reaches the row around it.
    if (isDone(task) || pendingDoneIds.includes(task.id)) return;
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

export const useRescheduleTask = () => {
  const notify = useNotify();
  const queryClient = useQueryClient();
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: ["tasks", "getList"] });
  const [update] = useUpdate<Task>(
    "tasks",
    {},
    {
      onSuccess: refresh,
      onError: (error) => {
        notify(
          isClosedTaskError(error)
            ? error.message
            : "crm.today.follow_ups.reschedule_error",
          { type: "error" },
        );
        refresh();
      },
    },
  );
  return (task: Task, dueDate: string) =>
    update("tasks", {
      id: task.id,
      data: { due_date: dueDate },
      previousData: task,
    });
};

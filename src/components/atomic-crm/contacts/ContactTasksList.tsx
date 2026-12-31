import { useState } from "react";
import { useRecordContext, useTranslate } from "ra-core";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { useDateLabel } from "../misc/redesign";
import { CardLoadFailure, CardSkeleton } from "../misc/redesign/CardLoadStates";
import { SectionCard } from "../misc/redesign/SectionCard";
import { AddTask } from "../tasks/AddTask";
import { TaskActionsMenu } from "../tasks/Task";
import { TaskCreateSheet } from "../tasks/TaskCreateSheet";
import { TasksListByDueDate } from "../tasks/TasksListByDueDate";
import { isDone, isOverdue, isRecentlyDone } from "../tasks/tasksPredicate";
import {
  useMarkTaskDone,
  usePendingDoneIds,
  useReopenTask,
  useTasksByDueDate,
} from "../tasks/useFollowUps";
import type { Contact, Task } from "../types";

export const ContactTasksList = () => {
  const record = useRecordContext<Contact>();
  const translate = useTranslate();
  const [taskCreateOpen, setTaskCreateOpen] = useState(false);

  if (!record) return null;

  return (
    <TasksListByDueDate
      filterByContact={record.id}
      emptyPlaceholder={
        <>
          <TaskCreateSheet
            open={taskCreateOpen}
            onOpenChange={setTaskCreateOpen}
            contact_id={record.id}
          />
          <div className="flex flex-col items-center justify-center py-8 text-center">
            <p className="text-muted-foreground mb-4">
              {translate("resources.tasks.empty")}
            </p>
            <Button variant="outline" onClick={() => setTaskCreateOpen(true)}>
              {translate("resources.tasks.action.add")}
            </Button>
          </div>
        </>
      }
      pendingPlaceholder={
        <div className="flex flex-col gap-4">
          {Array.from({ length: 3 }).map((_, index) => (
            <Skeleton className="w-full h-10" key={index} />
          ))}
        </div>
      }
    />
  );
};

export const ContactFollowUpsCard = ({ contact }: { contact: Contact }) => {
  const translate = useTranslate();
  const {
    data: tasks,
    isPending,
    error,
    refetch,
  } = useTasksByDueDate({ filterByContact: contact.id });
  const markDone = useMarkTaskDone();
  const listedTasks = tasks?.filter(
    (task) => !isDone(task) || isRecentlyDone(task),
  );

  return (
    <SectionCard
      data-region="follow-ups"
      title={translate("crm.today.follow_ups.title")}
      action={<AddTask display="icon" />}
    >
      {isPending && (
        <CardSkeleton label={translate("crm.today.follow_ups.loading")} />
      )}
      {error && (
        <CardLoadFailure
          message={translate("crm.today.follow_ups.load_error")}
          onRetry={() => refetch()}
        />
      )}
      {listedTasks?.length === 0 && (
        <p className="pt-3 text-muted-foreground">
          {translate("crm.today.follow_ups.empty")}
        </p>
      )}
      <ul>
        {listedTasks?.map((task) => (
          <ContactFollowUpRow key={task.id} task={task} onMarkDone={markDone} />
        ))}
      </ul>
    </SectionCard>
  );
};

const ContactFollowUpRow = ({
  task,
  onMarkDone,
}: {
  task: Task;
  onMarkDone: (task: Task) => void;
}) => {
  const translate = useTranslate();
  const dateLabel = useDateLabel();
  const { reopen, isReopening } = useReopenTask();
  const isPendingDone = usePendingDoneIds().includes(task.id);
  const isChecked = isDone(task) || isPendingDone;
  return (
    <li className="flex gap-[11px] border-b py-[11px] last:border-b-0">
      <input
        type="checkbox"
        checked={isChecked}
        disabled={isPendingDone || isReopening}
        onChange={() => (isChecked ? reopen(task) : onMarkDone(task))}
        aria-label={translate("crm.today.follow_ups.mark_done", {
          text: task.text,
        })}
        className="size-[17px] shrink-0 cursor-pointer accent-brand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring dark:scheme-dark"
      />
      <TaskActionsMenu
        task={task}
        trigger={
          <button
            type="button"
            className={cn(
              "-mt-0.5 min-w-0 flex-1 cursor-pointer self-start text-left wrap-anywhere hover:underline",
              isChecked && "line-through",
            )}
          >
            {task.text}
          </button>
        }
      />
      {task.due_date && (
        <span
          className={cn(
            "text-[13.5px] whitespace-nowrap",
            isOverdue(task.due_date)
              ? "text-chip-orange-fg"
              : "text-foreground-soft",
          )}
        >
          {dateLabel(task.due_date, { kind: "due" })}
        </span>
      )}
    </li>
  );
};

import { useTranslate } from "ra-core";
import { useState } from "react";

import { cn } from "@/lib/utils";

import { useDateLabel } from "../misc/redesign";
import type { Task } from "../types";
import { FollowUpContact } from "./Task";
import { TaskEditSheet } from "./TaskEditSheet";

export const PhoneFollowUpRow = ({
  task,
  isOverdue,
  onMarkDone,
}: {
  task: Task;
  isOverdue: boolean;
  onMarkDone: (task: Task) => void;
}) => {
  const translate = useTranslate();
  const dateLabel = useDateLabel();
  const [isEditOpen, setIsEditOpen] = useState(false);
  return (
    <li className="flex items-start gap-1 border-b py-1.5 last:border-b-0">
      <label className="-ml-3 flex size-11 shrink-0 cursor-pointer items-center justify-center">
        <input
          type="checkbox"
          checked={false}
          onChange={() => onMarkDone(task)}
          aria-label={translate("crm.today.follow_ups.mark_done", {
            text: task.text,
          })}
          className="size-5 cursor-pointer accent-brand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring dark:scheme-dark"
        />
      </label>
      <button
        type="button"
        onClick={() => setIsEditOpen(true)}
        className="min-w-0 flex-1 cursor-pointer rounded-sm py-2 text-left wrap-anywhere focus-visible:outline-2 focus-visible:outline-ring"
      >
        <span className="flex flex-col gap-px">
          <span className="font-medium">{task.text}</span>
          <FollowUpContact task={task} isLinked={false} />
        </span>
      </button>
      {task.due_date && (
        <span
          className={cn(
            "shrink-0 pt-[9px] text-[13.5px] font-medium whitespace-nowrap",
            isOverdue ? "text-chip-orange-fg" : "text-foreground-soft",
          )}
        >
          {dateLabel(task.due_date, { kind: "due" })}
        </span>
      )}
      <TaskEditSheet
        taskId={task.id}
        open={isEditOpen}
        onOpenChange={setIsEditOpen}
      />
    </li>
  );
};

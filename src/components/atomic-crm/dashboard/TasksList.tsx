import { RefreshCw } from "lucide-react";
import { useTimeout, useTranslate } from "ra-core";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { AlertBanner, ListSkeleton } from "../misc/redesign";
import { SectionCard } from "../misc/redesign/SectionCard";
import { AddTask } from "../tasks/AddTask";
import { FollowUpRow } from "../tasks/Task";
import { groupFollowUps, isDone } from "../tasks/tasksPredicate";
import {
  useMarkTaskDone,
  usePendingDoneIds,
  useTasksByDueDate,
} from "../tasks/useFollowUps";
import type { Task } from "../types";

const FIRST_ROWS = 5;
const MORE_ROWS = 10;

type FollowUpGroupKey = ReturnType<typeof groupFollowUps>[number]["key"];

export const TasksList = () => {
  const translate = useTranslate();
  const { data: tasks, isPending, error, refetch } = useTasksByDueDate();
  const markDone = useMarkTaskDone();
  const pendingDoneIds = usePendingDoneIds();
  const openTasks = tasks?.filter(
    (task) => !isDone(task) && !pendingDoneIds.includes(task.id),
  );

  return (
    <SectionCard
      data-region="follow-ups"
      title={translate("crm.today.follow_ups.title")}
      action={<AddTask display="button" selectContact />}
    >
      {isPending && <LoadingFollowUps />}
      {error && <LoadFailure onRetry={() => refetch()} />}
      {openTasks?.length === 0 && (
        <p className="pt-2.5 text-[15px] text-muted-foreground">
          {translate("crm.today.follow_ups.empty")}
        </p>
      )}
      {openTasks &&
        groupFollowUps(openTasks).map((group) => (
          <FollowUpGroup
            key={group.key}
            groupKey={group.key}
            tasks={group.tasks}
            onMarkDone={markDone}
          />
        ))}
    </SectionCard>
  );
};

const FollowUpGroup = ({
  groupKey,
  tasks,
  onMarkDone,
}: {
  groupKey: FollowUpGroupKey;
  tasks: Task[];
  onMarkDone: (task: Task) => void;
}) => {
  const translate = useTranslate();
  const [shownRows, setShownRows] = useState(FIRST_ROWS);
  const isOverdue = groupKey === "overdue";
  return (
    <div className="flex flex-col">
      <h3
        className={cn(
          "pt-2.5 pb-0.5 text-[13.5px] font-semibold",
          isOverdue ? "text-chip-orange-fg" : "text-muted-foreground",
        )}
      >
        {translate(`crm.today.follow_ups.${groupKey}`)}{" "}
        <span className="font-normal">{tasks.length}</span>
      </h3>
      <ul>
        {tasks.slice(0, shownRows).map((task) => (
          <FollowUpRow
            key={task.id}
            task={task}
            isOverdue={isOverdue}
            onMarkDone={onMarkDone}
          />
        ))}
      </ul>
      {tasks.length > shownRows && (
        <Button
          type="button"
          variant="link"
          className="self-center"
          onClick={() => setShownRows((rows) => rows + MORE_ROWS)}
        >
          {translate("crm.common.load_more")}
        </Button>
      )}
    </div>
  );
};

const LoadingFollowUps = () => {
  const translate = useTranslate();
  const oneSecondHasPassed = useTimeout(1000);
  if (!oneSecondHasPassed) return null;
  return (
    <ListSkeleton
      aria-label={translate("crm.today.follow_ups.loading")}
      className="border-0 p-0"
    />
  );
};

const LoadFailure = ({ onRetry }: { onRetry: () => void }) => {
  const translate = useTranslate();
  return (
    <AlertBanner
      tone="error"
      className="mt-2.5"
      action={
        <Button type="button" variant="secondary" onClick={onRetry}>
          <RefreshCw aria-hidden />
          {translate("crm.common.retry")}
        </Button>
      }
    >
      {translate("crm.today.follow_ups.load_error")}
    </AlertBanner>
  );
};

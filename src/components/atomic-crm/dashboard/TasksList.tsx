import { Plus, RefreshCw } from "lucide-react";
import { useTimeout, useTranslate } from "ra-core";
import { useState } from "react";
import { Link } from "react-router";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { AlertBanner, ListSkeleton } from "../misc/redesign";
import { SectionCard } from "../misc/redesign/SectionCard";
import { AddTask } from "../tasks/AddTask";
import { PhoneFollowUpRow } from "../tasks/PhoneFollowUpRow";
import { FollowUpRow } from "../tasks/Task";
import { TaskCreateSheet } from "../tasks/TaskCreateSheet";
import { groupFollowUps, isDone } from "../tasks/tasksPredicate";
import {
  useMarkTaskDone,
  usePendingDoneIds,
  useTasksByDueDate,
} from "../tasks/useFollowUps";
import type { Task } from "../types";

const FIRST_ROWS = 5;
const MORE_ROWS = 10;

type FollowUpGroups = ReturnType<typeof groupFollowUps<Task>>;
type FollowUpGroupKey = FollowUpGroups[number]["key"];
type Variant = "desktop" | "phone-today" | "phone-page";

const DUE_GROUPS: FollowUpGroupKey[] = ["overdue", "today"];

const pickGroupsForPhoneToday = (groups: FollowUpGroups) => {
  const dueGroups = groups.filter(({ key }) => DUE_GROUPS.includes(key));
  return dueGroups.length > 0 ? dueGroups : groups.slice(0, 1);
};

export const TasksList = ({ variant = "desktop" }: { variant?: Variant }) => {
  const translate = useTranslate();
  const { data: tasks, isPending, error, refetch } = useTasksByDueDate();
  const markDone = useMarkTaskDone();
  const pendingDoneIds = usePendingDoneIds();
  const openTasks = tasks?.filter(
    (task) => !isDone(task) && !pendingDoneIds.includes(task.id),
  );
  const groups = groupFollowUps(openTasks ?? []);
  const isPhone = variant !== "desktop";
  const isPhoneToday = variant === "phone-today";

  return (
    <SectionCard
      data-region="follow-ups"
      title={translate("crm.today.follow_ups.title")}
      action={<CardAction variant={variant} />}
      className={cn(isPhone && "scroll-mb-24 p-4 text-[15px] leading-[1.45]")}
    >
      {isPending && <LoadingFollowUps />}
      {error && <LoadFailure onRetry={() => refetch()} />}
      {openTasks?.length === 0 && (
        <>
          <p className="pt-2.5 text-[15px] text-muted-foreground">
            {translate("crm.today.follow_ups.empty")}
          </p>
          {isPhoneToday && (
            <div className="pt-3">
              <AddFollowUpOnPhone />
            </div>
          )}
        </>
      )}
      {(isPhoneToday ? pickGroupsForPhoneToday(groups) : groups).map(
        (group) => (
          <FollowUpGroup
            key={group.key}
            groupKey={group.key}
            tasks={group.tasks}
            isPhone={isPhone}
            onMarkDone={markDone}
          />
        ),
      )}
    </SectionCard>
  );
};

const CardAction = ({ variant }: { variant: Variant }) => {
  const translate = useTranslate();
  if (variant === "desktop") return <AddTask display="button" selectContact />;
  if (variant === "phone-page") return <AddFollowUpOnPhone />;
  return (
    <Link to="/tasks" className="text-[15px]">
      {translate("crm.today.follow_ups.see_all")}
    </Link>
  );
};

const AddFollowUpOnPhone = () => {
  const translate = useTranslate();
  const [isOpen, setIsOpen] = useState(false);
  return (
    <>
      <Button type="button" variant="secondary" onClick={() => setIsOpen(true)}>
        <Plus aria-hidden />
        {translate("crm.today.follow_ups.add")}
      </Button>
      <TaskCreateSheet open={isOpen} onOpenChange={setIsOpen} />
    </>
  );
};

const FollowUpGroup = ({
  groupKey,
  tasks,
  isPhone,
  onMarkDone,
}: {
  groupKey: FollowUpGroupKey;
  tasks: Task[];
  isPhone: boolean;
  onMarkDone: (task: Task) => void;
}) => {
  const translate = useTranslate();
  const [shownRows, setShownRows] = useState(FIRST_ROWS);
  const isOverdue = groupKey === "overdue";
  const Row = isPhone ? PhoneFollowUpRow : FollowUpRow;
  return (
    <div className="flex flex-col">
      <h3
        className={cn(
          "text-[13.5px] font-semibold",
          isPhone ? "pt-2" : "pt-2.5 pb-0.5",
          isOverdue ? "text-chip-orange-fg" : "text-muted-foreground",
        )}
      >
        {translate(`crm.today.follow_ups.${groupKey}`)}{" "}
        <span className={cn(!isPhone && "font-normal")}>{tasks.length}</span>
      </h3>
      <ul>
        {tasks.slice(0, shownRows).map((task) => (
          <Row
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

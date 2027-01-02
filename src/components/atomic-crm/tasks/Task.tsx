import { MoreHorizontal, MoreVertical } from "lucide-react";
import {
  useDeleteWithUndoController,
  useGetRecordRepresentation,
  useNotify,
  useReference,
  useTranslate,
} from "ra-core";
import { type ReactElement, useState } from "react";
import { Link } from "react-router";
import { ReferenceField } from "@/components/admin/reference-field";
import { DateField } from "@/components/admin/date-field";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

import { useDateLabel } from "../misc/redesign";
import { useConfigurationContext } from "../root/ConfigurationContext";
import { useGetSalesName } from "../sales/useGetSalesName";
import type { Contact, Task as TData } from "../types";
import { TaskEdit } from "./TaskEdit";
import { TaskEditSheet } from "./TaskEditSheet";
import { getPostponedDueDate } from "./tasksPredicate";
import {
  useIsTaskDone,
  useMarkTaskDone,
  useRescheduleTask,
} from "./useFollowUps";
import { useIsMobile } from "@/hooks/use-mobile";

export const Task = ({
  task,
  showContact,
}: {
  task: TData;
  showContact?: boolean;
}) => {
  const isMobile = useIsMobile();
  const { taskTypes } = useConfigurationContext();
  const translate = useTranslate();
  const getContactRepresentation = useGetRecordRepresentation("contacts");

  const markDone = useMarkTaskDone();
  const isChecked = useIsTaskDone(task);
  const handleCheck = () => markDone(task);

  const labelId = `checkbox-list-label-${task.id}`;

  return (
    <div className="flex items-start justify-between">
      <div
        className="flex items-start gap-2 flex-1"
        onClick={isMobile ? handleCheck : undefined}
      >
        <Checkbox
          id={labelId}
          checked={isChecked}
          onCheckedChange={handleCheck}
          disabled={isChecked}
          className="mt-1"
        />
        <div className={`flex-grow ${isChecked ? "line-through" : ""}`}>
          <div className="text-sm">
            {task.type && task.type !== "none" && (
              <>
                <span className="font-semibold text-sm">
                  {(() => {
                    const matchedTaskType = taskTypes.find(
                      (taskType) => taskType.value === task.type,
                    );
                    return matchedTaskType ? matchedTaskType.label : task.type;
                  })()}
                </span>
                &nbsp;
              </>
            )}
            {task.text}
          </div>
          <div className="text-sm text-muted-foreground">
            {translate("resources.tasks.fields.due_short")}
            &nbsp;
            <DateField source="due_date" record={task} showDate showTime />
            {showContact && (
              <ReferenceField<TData, Contact>
                source="contact_id"
                reference="contacts"
                record={task}
                link="show"
                className="inline text-sm text-muted-foreground"
                render={({ referenceRecord }) => {
                  if (!referenceRecord) return null;
                  return (
                    <>
                      {" "}
                      {translate("resources.tasks.regarding_contact", {
                        name: getContactRepresentation(referenceRecord),
                      })}
                    </>
                  );
                }}
              />
            )}
          </div>
          <div className="text-sm text-muted-foreground">
            <TaskAssignee task={task} />
          </div>
        </div>
      </div>

      <TaskActionsMenu
        task={task}
        trigger={
          <Button
            variant="ghost"
            size="icon"
            className="h-5 pr-0! size-8 cursor-pointer"
            aria-label={translate("resources.tasks.actions.title")}
          >
            <MoreVertical className="size-5 md:size-4" />
          </Button>
        }
      />
    </div>
  );
};

const TaskAssignee = ({ task }: { task: TData }) => {
  const translate = useTranslate();
  const name = useGetSalesName(task.sales_id);
  return name ? translate("crm.today.follow_ups.assigned_to", { name }) : null;
};

export const TaskActionsMenu = ({
  task,
  trigger,
}: {
  task: TData;
  trigger: ReactElement;
}) => {
  const isMobile = useIsMobile();
  const notify = useNotify();
  const translate = useTranslate();
  const [openEdit, setOpenEdit] = useState(false);

  const handleCloseEdit = () => {
    setOpenEdit(false);
  };

  const reschedule = useRescheduleTask();
  const isClosed = useIsTaskDone(task);
  const { handleDelete } = useDeleteWithUndoController({
    resource: "tasks",
    record: task,
    redirect: false,
    mutationOptions: {
      onSuccess() {
        notify("resources.tasks.deleted", {
          undoable: true,
        });
      },
    },
  });

  const handleEdit = () => {
    setOpenEdit(true);
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={trigger} />
        <DropdownMenuContent align="end">
          <DropdownMenuGroup>
            {!isMobile && (
              <DropdownMenuLabel className="px-2 whitespace-nowrap empty:hidden">
                <TaskAssignee task={task} />
              </DropdownMenuLabel>
            )}
            {!isClosed && (
              <>
                <DropdownMenuItem
                  className="cursor-pointer h-12 md:h-8 px-4 md:px-2 text-base md:text-sm"
                  onClick={() => reschedule(task, getPostponedDueDate(1))}
                >
                  {translate("resources.tasks.actions.postpone_tomorrow")}
                </DropdownMenuItem>
                <DropdownMenuItem
                  className="cursor-pointer h-12 md:h-8 px-4 md:px-2 text-base md:text-sm"
                  onClick={() => reschedule(task, getPostponedDueDate(7))}
                >
                  {translate("resources.tasks.actions.postpone_next_week")}
                </DropdownMenuItem>
                <DropdownMenuItem
                  className="cursor-pointer h-12 md:h-8 px-4 md:px-2 text-base md:text-sm"
                  onClick={handleEdit}
                >
                  {translate("ra.action.edit")}
                </DropdownMenuItem>
              </>
            )}
            <DropdownMenuItem
              className="cursor-pointer h-12 md:h-8 px-4 md:px-2 text-base md:text-sm"
              onClick={handleDelete}
            >
              {translate("ra.action.delete")}
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>

      {isMobile ? (
        <TaskEditSheet
          taskId={task.id}
          open={openEdit}
          onOpenChange={setOpenEdit}
        />
      ) : (
        <TaskEdit taskId={task.id} open={openEdit} close={handleCloseEdit} />
      )}
    </>
  );
};

export const FollowUpRow = ({
  task,
  isOverdue,
  onMarkDone,
}: {
  task: TData;
  isOverdue: boolean;
  onMarkDone: (task: TData) => void;
}) => {
  const translate = useTranslate();
  const dateLabel = useDateLabel();
  return (
    <li className="flex items-start gap-3 border-b py-[13px] last:border-b-0">
      <input
        type="checkbox"
        checked={false}
        onChange={() => onMarkDone(task)}
        aria-label={translate("crm.today.follow_ups.mark_done", {
          text: task.text,
        })}
        className="mt-0.5 size-[18px] shrink-0 cursor-pointer accent-brand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring dark:scheme-dark"
      />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5 wrap-anywhere">
        <span className="text-[15px] font-medium">{task.text}</span>
        <FollowUpContact task={task} />
      </div>
      {task.due_date && (
        <span
          className={cn(
            "pt-px text-[13.5px] font-medium whitespace-nowrap",
            isOverdue ? "text-chip-orange-fg" : "text-foreground-soft",
          )}
        >
          {dateLabel(task.due_date, { kind: "due" })}
        </span>
      )}
      <TaskActionsMenu
        task={task}
        trigger={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={translate("crm.today.follow_ups.actions")}
          >
            <MoreHorizontal aria-hidden />
          </Button>
        }
      />
    </li>
  );
};

export const FollowUpContact = ({
  task,
  isLinked = true,
}: {
  task: TData;
  isLinked?: boolean;
}) => {
  const translate = useTranslate();
  const { taskTypes } = useConfigurationContext();
  const getContactRepresentation = useGetRecordRepresentation("contacts");
  const { referenceRecord: contact } = useReference<Contact>({
    reference: "contacts",
    id: task.contact_id,
  });
  const type =
    task.type && task.type !== "none"
      ? (taskTypes.find(({ value }) => value === task.type)?.label ?? task.type)
      : undefined;
  return (
    <span className="min-h-[1.45em] text-[13.5px] text-muted-foreground">
      {contact ? (
        <>
          {type
            ? translate("crm.today.follow_ups.type_with", { type })
            : translate("crm.today.follow_ups.with")}{" "}
          {isLinked ? (
            <Link
              to={`/contacts/${contact.id}/show`}
              className="text-link hover:underline"
            >
              {getContactRepresentation(contact)}
            </Link>
          ) : (
            getContactRepresentation(contact)
          )}
        </>
      ) : (
        type
      )}
    </span>
  );
};

import { UserPlus } from "lucide-react";
import { useTranslate } from "ra-core";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

import { AssignMenuItems } from "./AssignMenuItems";
import type { BulkAssign } from "./useBulkAssign";

export const BulkAssignButton = ({
  className,
  assignSelection,
  isAssigning,
}: { className?: string } & Pick<
  BulkAssign,
  "assignSelection" | "isAssigning"
>) => {
  const translate = useTranslate();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-disabled={isAssigning}
        render={<Button variant="outline" className={className} />}
      >
        <UserPlus />
        {translate("crm.contacts.assign.action")}
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <AssignMenuItems onAssign={assignSelection} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

export const BulkAssignFailure = ({
  className,
  retryFailed,
  failure,
  isAssigning,
}: { className?: string } & Pick<
  BulkAssign,
  "retryFailed" | "failure" | "isAssigning"
>) => {
  const translate = useTranslate();
  if (!failure) return null;
  return (
    <div className="flex basis-full flex-wrap items-center gap-x-3 gap-y-2">
      <span role="alert">
        {translate("crm.contacts.assign.partial", {
          assigned: failure.assignedCount,
          smart_count: failure.failed.length,
        })}
      </span>
      <Button
        variant="outline"
        className={className}
        aria-disabled={isAssigning}
        onClick={retryFailed}
      >
        {translate("crm.contacts.assign.retry")}
      </Button>
    </div>
  );
};

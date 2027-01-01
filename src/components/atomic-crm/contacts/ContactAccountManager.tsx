import { useGetIdentity, useNotify, useTranslate } from "ra-core";
import { useRef } from "react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

import { useGetSalesName } from "../sales/useGetSalesName";
import type { Contact } from "../types";
import { AssignMenuItems } from "./AssignMenuItems";
import { type SalesId, useAssignContacts } from "./useAssignContacts";

export const ContactAccountManager = ({
  contact,
  className,
}: {
  contact: Contact;
  className?: string;
}) => {
  const translate = useTranslate();
  const notify = useNotify();
  const { identity } = useGetIdentity();
  const { assign, isAssigning } = useAssignContacts();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const salesName = useGetSalesName(contact.sales_id);
  const isUnassigned = contact.sales_id == null;
  const name = isUnassigned
    ? translate("crm.contacts.assign.nobody")
    : salesName;

  const keepFocusOnRow = () => triggerRef.current?.focus();

  const assignContact = async (salesId: SalesId) => {
    if (isAssigning) return;
    const { failed } = await assign([contact.id], salesId);
    if (failed.length) {
      notify("crm.contacts.assign.error", { type: "error" });
      return;
    }
    keepFocusOnRow();
  };

  return (
    <div className={cn("flex flex-wrap items-baseline gap-x-3", className)}>
      <DropdownMenu>
        <DropdownMenuTrigger
          ref={triggerRef}
          aria-disabled={isAssigning}
          aria-label={translate("crm.contacts.assign.change", { name })}
          className={cn(
            "cursor-pointer rounded-sm text-inherit hover:underline max-md:min-h-11",
            isUnassigned && "text-muted-foreground",
          )}
        >
          {name}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <AssignMenuItems onAssign={assignContact} />
        </DropdownMenuContent>
      </DropdownMenu>
      {identity && contact.sales_id !== identity.id && (
        <Button
          variant="link"
          className="h-auto p-0 text-[14px] leading-[inherit] max-md:min-h-11"
          aria-disabled={isAssigning}
          onClick={() => assignContact(identity.id)}
        >
          {translate("crm.contacts.assign.assign_to_me")}
        </Button>
      )}
    </div>
  );
};

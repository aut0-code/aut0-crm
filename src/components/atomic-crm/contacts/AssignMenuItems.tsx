import { useGetIdentity, useTranslate } from "ra-core";

import { DropdownMenuItem } from "@/components/ui/dropdown-menu";

import {
  getSaleName,
  useOtherAccountManagers,
} from "../sales/useOtherAccountManagers";
import type { SalesId } from "./useAssignContacts";

export const AssignMenuItems = ({
  onAssign,
}: {
  onAssign: (salesId: SalesId) => void;
}) => {
  const translate = useTranslate();
  const { identity } = useGetIdentity();
  const teammates = useOtherAccountManagers();

  return (
    <>
      {identity && (
        <DropdownMenuItem onClick={() => onAssign(identity.id)}>
          {translate("crm.common.me")}
        </DropdownMenuItem>
      )}
      {teammates.map((sale) => (
        <DropdownMenuItem key={sale.id} onClick={() => onAssign(sale.id)}>
          {getSaleName(sale)}
        </DropdownMenuItem>
      ))}
      <DropdownMenuItem onClick={() => onAssign(null)}>
        {translate("crm.contacts.assign.nobody")}
      </DropdownMenuItem>
    </>
  );
};

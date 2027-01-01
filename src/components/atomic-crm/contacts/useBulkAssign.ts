import isEqual from "lodash/isEqual";
import { type Identifier, useListContext, useNotify } from "ra-core";
import { useState } from "react";

import type { Contact } from "../types";
import { type SalesId, useAssignContacts } from "./useAssignContacts";

interface PartialFailure {
  salesId: SalesId;
  assignedCount: number;
  failed: Identifier[];
}

export interface BulkAssign {
  assignSelection: (salesId: SalesId) => Promise<void>;
  failure: PartialFailure | undefined;
  isAssigning: boolean;
}

export const useBulkAssign = (): BulkAssign => {
  const notify = useNotify();
  const { onSelect, onUnselectItems, selectedIds } = useListContext<Contact>();
  const { assign, isAssigning } = useAssignContacts();
  const [lastFailure, setLastFailure] = useState<PartialFailure>();
  const failureOfSelection = isEqual(lastFailure?.failed, selectedIds)
    ? lastFailure
    : undefined;

  const assignSelection = async (salesId: SalesId) => {
    if (isAssigning) return;
    const { assigned, failed } = await assign(selectedIds, salesId);
    if (failed.length) {
      setLastFailure({ salesId, assignedCount: assigned.length, failed });
      onSelect(failed);
      return;
    }
    notify("crm.contacts.assign.success", {
      type: "success",
      messageArgs: { smart_count: assigned.length },
    });
    onUnselectItems();
  };

  return { assignSelection, failure: failureOfSelection, isAssigning };
};

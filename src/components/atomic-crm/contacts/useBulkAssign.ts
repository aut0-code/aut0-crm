import difference from "lodash/difference";
import isEqual from "lodash/isEqual";
import union from "lodash/union";
import {
  type Identifier,
  useListContext,
  useNotify,
  useStoreContext,
} from "ra-core";
import { useState } from "react";

import type { Contact } from "../types";
import { type SalesId, useAssignContacts } from "./useAssignContacts";

interface PartialFailure {
  salesId: SalesId;
  assignedCount: number;
  failed: Identifier[];
  selection: Identifier[];
}

export interface BulkAssign {
  assignSelection: (salesId: SalesId) => Promise<void>;
  retryFailed: () => Promise<void>;
  failure: PartialFailure | undefined;
  isAssigning: boolean;
}

export const useBulkAssign = (): BulkAssign => {
  const notify = useNotify();
  const { getItem } = useStoreContext();
  const { onSelect, resource, selectedIds } = useListContext<Contact>();
  const { assign, isAssigning } = useAssignContacts();
  const [lastFailure, setLastFailure] = useState<PartialFailure>();
  const failureOfSelection = isEqual(lastFailure?.selection, selectedIds)
    ? lastFailure
    : undefined;

  const assignContacts = async (ids: Identifier[], salesId: SalesId) => {
    if (isAssigning) return;
    const { assigned, failed } = await assign(ids, salesId);
    // The selection can change during the requests, and the list can unmount, so selectedIds may be outdated here.
    const latestSelection = getItem<Identifier[]>(
      `${resource}.selectedIds`,
      [],
    );
    const selection = union(difference(latestSelection, assigned), failed);
    onSelect(selection);
    setLastFailure(
      failed.length
        ? { salesId, assignedCount: assigned.length, failed, selection }
        : undefined,
    );
    if (failed.length) return;
    notify("crm.contacts.assign.success", {
      type: "success",
      messageArgs: { smart_count: assigned.length },
    });
  };

  return {
    assignSelection: (salesId) => assignContacts(selectedIds, salesId),
    retryFailed: async () => {
      if (!lastFailure) return;
      await assignContacts(lastFailure.failed, lastFailure.salesId);
    },
    failure: failureOfSelection,
    isAssigning,
  };
};

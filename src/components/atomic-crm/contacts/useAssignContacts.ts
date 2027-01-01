import { useQueryClient } from "@tanstack/react-query";
import chunk from "lodash/chunk";
import { type Identifier, useDataProvider } from "ra-core";
import { useState } from "react";

import type { Contact } from "../types";

const MAX_PARALLEL_UPDATES = 10;

export type SalesId = Identifier | null;

export interface AssignmentResult {
  assigned: Identifier[];
  failed: Identifier[];
}

interface ContactAssignment {
  assign: (ids: Identifier[], salesId: SalesId) => Promise<AssignmentResult>;
  isAssigning: boolean;
}

export const useAssignContacts = (): ContactAssignment => {
  const dataProvider = useDataProvider();
  const queryClient = useQueryClient();
  const [isAssigning, setIsAssigning] = useState(false);

  const updateOwner = async (id: Identifier, salesId: SalesId) => {
    try {
      await dataProvider.update<Contact>("contacts", {
        id,
        data: { sales_id: salesId },
        // ra-data-postgrest sends the fields that differ from previousData, so a cached
        // record would skip the request when its outdated owner matches the new one.
        previousData: { id } as Contact,
      });
      return true;
    } catch (error: unknown) {
      console.error(`Assigning contact ${id} failed:`, error);
      return false;
    }
  };

  const assign = async (
    ids: Identifier[],
    salesId: SalesId,
  ): Promise<AssignmentResult> => {
    setIsAssigning(true);
    let result: AssignmentResult = { assigned: [], failed: [] };
    for (const batch of chunk(ids, MAX_PARALLEL_UPDATES)) {
      const outcomes = await Promise.all(
        batch.map((id) => updateOwner(id, salesId)),
      );
      result = {
        assigned: [...result.assigned, ...batch.filter((_, i) => outcomes[i])],
        failed: [...result.failed, ...batch.filter((_, i) => !outcomes[i])],
      };
    }
    await queryClient.invalidateQueries({ queryKey: ["contacts"] });
    setIsAssigning(false);
    return result;
  };

  return { assign, isAssigning };
};

import type { Identifier } from "ra-core";

import type { Sale } from "../../types";
import { readRows } from "./approval-queue";
import { getSupabaseClient } from "./supabase";

const DECISION_FILTERS = ["pending", "approved", "rejected"] as const;

export type ApprovalFilters = {
  decision?: (typeof DECISION_FILTERS)[number];
  prepared_by?: number;
  shared?: true;
  multiple?: true;
};

export type ApprovalPreparer = { id: Identifier; name: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** Keeps only known filters with valid values, because anyone can edit the address. */
export const parseApprovalFilters = (raw: unknown): ApprovalFilters => {
  if (!isRecord(raw)) return {};
  const decision = DECISION_FILTERS.find((value) => value === raw.decision);
  const preparedBy = Number.isSafeInteger(raw.prepared_by)
    ? Number(raw.prepared_by)
    : 0;
  return {
    ...(decision && { decision }),
    ...(preparedBy > 0 && { prepared_by: preparedBy }),
    ...(raw.shared === true && { shared: true }),
    ...(raw.multiple === true && { multiple: true }),
  };
};

const readLatestActorType = async (salesId: Identifier) => {
  const [latest] = await readRows<{ actor_type: string }>(
    getSupabaseClient()
      .from("crm_outreach_draft_revisions")
      .select("actor_type")
      .eq("actor_sales_id", salesId)
      .order("id", { ascending: false })
      .limit(1),
  );
  return latest?.actor_type;
};

/** Active members who have prepared a draft, by name, people before agents. */
export const fetchApprovalPreparers = async (): Promise<ApprovalPreparer[]> => {
  const sales = await readRows<Pick<Sale, "id" | "first_name" | "last_name">>(
    getSupabaseClient()
      .from("sales")
      .select("id, first_name, last_name")
      .eq("disabled", false),
  );
  const members = await Promise.all(
    sales.map(async ({ id, first_name, last_name }) => ({
      id,
      name: [first_name, last_name].filter(Boolean).join(" "),
      actorType: await readLatestActorType(id),
    })),
  );
  const listByName = (isListed: (actorType?: string) => boolean) =>
    members
      .filter(({ actorType }) => isListed(actorType))
      .map(({ id, name }) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  return [
    ...listByName((actorType) => !!actorType && actorType !== "agent"),
    ...listByName((actorType) => actorType === "agent"),
  ];
};

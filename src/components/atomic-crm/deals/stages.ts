import type { ConfigurationContextValue } from "../root/ConfigurationContext";
import type { Deal } from "../types";

export type DealsByStage = Record<Deal["stage"], Deal[]>;

export const getDealsByStage = (
  unorderedDeals: Deal[],
  dealStages: ConfigurationContextValue["dealStages"],
) => {
  if (!dealStages) return {};
  const dealsByStage: Record<Deal["stage"], Deal[]> = unorderedDeals.reduce(
    (acc, deal) => {
      // if deal has a stage that does not exist in configuration, assign it to the first stage
      const stage = dealStages.find((s) => s.value === deal.stage)
        ? deal.stage
        : dealStages[0].value;
      acc[stage].push(deal);
      return acc;
    },
    dealStages.reduce(
      (obj, stage) => ({ ...obj, [stage.value]: [] }),
      {} as Record<Deal["stage"], Deal[]>,
    ),
  );
  // order each column by index
  dealStages.forEach((stage) => {
    dealsByStage[stage.value] = dealsByStage[stage.value].sort(
      (recordA: Deal, recordB: Deal) => recordA.index - recordB.index,
    );
  });
  return dealsByStage;
};

export const CLOSED_STAGES = ["won", "lost"];

/** Mirrors crm_private.enforce_deal_stage, which has the final say. */
export const getNextStages = (stage: string): string[] => {
  if (CLOSED_STAGES.includes(stage)) return [];
  return stage === "in-discussion"
    ? ["won", "lost"]
    : ["in-discussion", "lost"];
};

/**
 * Why the board cannot save a move, as a translation key. The board cannot
 * collect the evidence a close needs, and the database refuses to reopen a deal
 * or return it to Initial.
 */
export const getMoveRefusal = (from: string, to: string): string | null => {
  if (from === to) return null;
  if (CLOSED_STAGES.includes(from)) return "resources.deals.moved.not_allowed";
  if (CLOSED_STAGES.includes(to)) return "resources.deals.moved.needs_evidence";
  // Only a deal in an older custom stage can still enter Initial
  const isAllowed =
    to === "in-discussion" || (to === "initial" && from !== "in-discussion");
  return isAllowed ? null : "resources.deals.moved.not_allowed";
};

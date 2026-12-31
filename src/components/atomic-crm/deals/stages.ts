import type { ConfigurationContextValue } from "../root/ConfigurationContext";
import { defaultDealStages } from "../root/defaultConfiguration";
import type { Deal, DealStage } from "../types";

export type DealsByStage = Record<Deal["stage"], Deal[]>;

/** Deals can share an index, or have none, so the id settles their order. */
const compareBoardOrder = (dealA: Deal, dealB: Deal) =>
  (dealA.index ?? 0) - (dealB.index ?? 0) ||
  Number(dealA.id) - Number(dealB.id);

export type PositionedDeal = { deal: Deal; position: number };

/** The deals of a column in board order, each at a position of its own. */
export const getColumnPositions = (deals: Deal[]): PositionedDeal[] =>
  [...deals]
    .sort(compareBoardOrder)
    .reduce<PositionedDeal[]>((column, deal) => {
      const previous = column.at(-1)?.position ?? -Infinity;
      const position = Math.max(deal.index ?? 0, previous + 1);
      return [...column, { deal, position }];
    }, []);

/**
 * The configured stages, then those that only the deals have: the settings can
 * drop a stage that deals still enter later.
 */
export const getShownStages = (
  deals: Deal[],
  dealStages: DealStage[],
): DealStage[] => {
  const configured = new Set(dealStages.map(({ value }) => value));
  const missing = new Set(
    deals.map(({ stage }) => stage).filter((stage) => !configured.has(stage)),
  );
  const defaults = defaultDealStages.filter(({ value }) => missing.has(value));
  const others = [...missing]
    .filter((stage) => !defaults.some(({ value }) => value === stage))
    .map((stage) => ({ value: stage, label: stage }));
  return [...dealStages, ...defaults, ...others];
};

export const getDealsByStage = (
  unorderedDeals: Deal[],
  dealStages: ConfigurationContextValue["dealStages"],
) => {
  if (!dealStages) return {};
  const shownStages = getShownStages(unorderedDeals, dealStages);
  const dealsByStage: Record<Deal["stage"], Deal[]> = unorderedDeals.reduce(
    (acc, deal) => {
      acc[deal.stage].push(deal);
      return acc;
    },
    shownStages.reduce(
      (obj, stage) => ({ ...obj, [stage.value]: [] }),
      {} as Record<Deal["stage"], Deal[]>,
    ),
  );
  // order each column by index
  shownStages.forEach((stage) => {
    dealsByStage[stage.value] =
      dealsByStage[stage.value].sort(compareBoardOrder);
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

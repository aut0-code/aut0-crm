import { describe, expect, it } from "vitest";
import { buildDeal } from "@/test/StoryWrapper";

import { getDealsByStage } from "../deals/stages";
import {
  defaultConfiguration,
  defaultDealStages,
} from "./defaultConfiguration";
import { resolveConfiguration } from "./useConfigurationLoader";

const LEGACY_DEFAULT_DEAL_STAGES = [
  { value: "opportunity", label: "Opportunity" },
  { value: "proposal-sent", label: "Proposal Sent" },
  { value: "in-negociation", label: "In Negotiation" },
  { value: "won", label: "Won" },
  { value: "lost", label: "Lost" },
  { value: "delayed", label: "Delayed" },
];

const savedConfiguration = {
  ...defaultConfiguration,
  currency: "EUR",
  dealStages: LEGACY_DEFAULT_DEAL_STAGES,
};

const migratedDeals = [
  buildDeal({ id: 1, stage: "initial" }),
  buildDeal({ id: 2, stage: "in-discussion" }),
];

describe("deal stages saved before the approved ones", () => {
  it.each([
    { source: "workspace", cached: undefined, server: savedConfiguration },
    { source: "browser", cached: savedConfiguration, server: {} },
  ])(
    "shows migrated deals under their own stage when the $source saved the old defaults",
    ({ cached, server }) => {
      const resolved = resolveConfiguration(cached, server);

      expect(resolved).toEqual({
        ...savedConfiguration,
        dealStages: defaultDealStages,
      });
      const board = getDealsByStage(migratedDeals, resolved!.dealStages!);
      expect(board.initial.map(({ id }) => id)).toEqual([1]);
      expect(board["in-discussion"].map(({ id }) => id)).toEqual([2]);
    },
  );

  it("keeps custom stages and labels when it replaces the old ones", () => {
    const resolved = resolveConfiguration(undefined, {
      ...savedConfiguration,
      dealStages: [
        { value: "opportunity", label: "Lead" },
        { value: "qualified", label: "Qualified" },
        { value: "won", label: "Signed" },
      ],
    });

    expect(resolved?.dealStages).toEqual([
      { value: "initial", label: "Initial" },
      { value: "in-discussion", label: "In discussion" },
      { value: "won", label: "Signed" },
      { value: "lost", label: "Lost" },
      { value: "qualified", label: "Qualified" },
    ]);
  });

  it("keeps stages that hold no old value", () => {
    const customStages = [
      { value: "initial", label: "New" },
      { value: "won", label: "Won" },
    ];

    const resolved = resolveConfiguration(undefined, {
      ...savedConfiguration,
      dealStages: customStages,
    });

    expect(resolved?.dealStages).toEqual(customStages);
  });
});

import type { ConfigurationContextValue } from "./ConfigurationContext";
import { defaultDealStages } from "./defaultConfiguration";

// Stages the crm_deal_stage migration replaced, so no deal has them and the
// database refuses them.
const LEGACY_DEAL_STAGES = [
  "opportunity",
  "proposal-sent",
  "in-negociation",
  "delayed",
];

/**
 * Browsers and saved workspace settings hold the stages they were created with.
 * Replace the migrated ones, and keep custom stages and labels.
 */
export const upgradeLegacyDealStages = <
  T extends Partial<ConfigurationContextValue>,
>(
  config: T,
): T => {
  const { dealStages } = config;
  if (!dealStages?.some(({ value }) => LEGACY_DEAL_STAGES.includes(value))) {
    return config;
  }
  const approvedStages = defaultDealStages.map(
    (stage) => dealStages.find(({ value }) => value === stage.value) ?? stage,
  );
  const customStages = dealStages.filter(
    ({ value }) =>
      !LEGACY_DEAL_STAGES.includes(value) &&
      !defaultDealStages.some((stage) => stage.value === value),
  );
  return { ...config, dealStages: [...approvedStages, ...customStages] };
};

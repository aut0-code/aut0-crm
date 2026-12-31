import { computeYearlyEstimate } from "../../deals/dealUtils";
import type { Deal } from "../../types";

/** Works the amount out, or clears it, as crm_private.set_deal_estimate does. */
export const withYearlyEstimate = <Data extends Partial<Deal>>(
  data: Data,
  previousData: Partial<Deal> = {},
): Data => {
  const amount = computeYearlyEstimate({ ...previousData, ...data });
  if (amount != null) return { ...data, amount };

  const wasWorkedOut = computeYearlyEstimate(previousData) != null;
  const isAmountUntouched =
    data.amount === undefined || data.amount === previousData.amount;
  return wasWorkedOut && isAmountUntouched ? { ...data, amount: null } : data;
};

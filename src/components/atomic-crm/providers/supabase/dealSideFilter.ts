import omit from "lodash/omit";
import type { GetListParams } from "ra-core";

import {
  getExpectedCloseRange,
  isAfterSigning,
  isExpectedClose,
  type AfterSigning,
} from "../../deals/dealBoard";
import { CLOSED_STAGES } from "../../deals/stages";

const NO_DEAL = ["id.eq.-1"];

const AFTER_SIGNING_CONDITIONS: Record<AfterSigning, string[]> = {
  "needs-onboarding": [
    "stage.eq.won",
    "onboarded_on.is.null",
    "first_used_on.is.null",
  ],
  "waiting-first-use": [
    "stage.eq.won",
    "onboarded_on.not.is.null",
    "first_used_on.is.null",
  ],
  "in-use": ["stage.eq.won", "first_used_on.not.is.null"],
};

const getExpectedCloseConditions = (option: unknown) => {
  if (!option) return [];
  if (!isExpectedClose(option)) return NO_DEAL;
  return [
    `stage.not.in.(${CLOSED_STAGES.join(",")})`,
    ...Object.entries(getExpectedCloseRange(option)).map(
      ([operator, day]) => `expected_closing_date.${operator}.${day}`,
    ),
  ];
};

const getAfterSigningConditions = (option: unknown) => {
  if (!option) return [];
  return isAfterSigning(option) ? AFTER_SIGNING_CONDITIONS[option] : NO_DEAL;
};

/** Matches the same deals as the filter of the FakeRest provider. */
export const applyDealSideFilter = (params: GetListParams): GetListParams => {
  const { expected_close, after_signing } = params.filter ?? {};
  const conditions = [
    ...getExpectedCloseConditions(expected_close),
    ...getAfterSigningConditions(after_signing),
  ];
  return {
    ...params,
    filter: {
      ...omit(params.filter, ["expected_close", "after_signing"]),
      // ra-data-postgrest sends a value whose key has a blank operator as it is.
      ...(conditions.length > 0 && { "and@": `(${conditions.join(",")})` }),
    },
  };
};

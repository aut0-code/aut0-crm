import type { Deal } from "../types";

export const PROGRESS_STEPS = [
  "initial",
  "in_discussion",
  "won",
  "onboarded",
  "first_use",
] as const;

export type ProgressStep = (typeof PROGRESS_STEPS)[number];

type SigningDates = Pick<Deal, "stage" | "onboarded_on" | "first_used_on">;

export type AfterSigning = "needs-onboarding" | "waiting-first-use" | "in-use";

export const getAfterSigning = ({
  stage,
  onboarded_on,
  first_used_on,
}: SigningDates): AfterSigning | null => {
  if (stage !== "won") return null;
  if (!onboarded_on) return "needs-onboarding";
  return first_used_on ? "in-use" : "waiting-first-use";
};

const AFTER_SIGNING_STEP = {
  "needs-onboarding": "won",
  "waiting-first-use": "onboarded",
  "in-use": "first_use",
} as const satisfies Record<AfterSigning, ProgressStep>;

export const getProgressStep = (deal: SigningDates): ProgressStep | null => {
  if (deal.stage === "lost") return null;
  const afterSigning = getAfterSigning(deal);
  if (afterSigning) return AFTER_SIGNING_STEP[afterSigning];
  return deal.stage === "in-discussion" ? "in_discussion" : "initial";
};

const ONE_MILLION = 1_000_000;

export const formatEstimate = (
  amount: number,
  currency: string,
  locale: string,
): string =>
  new Intl.NumberFormat(locale, {
    notation: "compact",
    style: "currency",
    currency,
    currencyDisplay: "narrowSymbol",
    minimumFractionDigits: 0,
    maximumFractionDigits: amount >= ONE_MILLION ? 1 : 0,
  }).format(amount);

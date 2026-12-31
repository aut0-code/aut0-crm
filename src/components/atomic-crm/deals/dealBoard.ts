import type { Deal } from "../types";
import { getDealEstimate, type DealEstimate } from "./dealUtils";
import { CLOSED_STAGES, getMoveRefusal, getNextStages } from "./stages";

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
  if (first_used_on) return "in-use";
  return onboarded_on ? "waiting-first-use" : "needs-onboarding";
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

type ProgressDates = SigningDates & Pick<Deal, "created_at" | "signed_on">;

export type AgreementSteps = {
  steps: { key: ProgressStep; date?: string | null }[];
  current: number;
};

export const getAgreementSteps = (deal: ProgressDates): AgreementSteps => {
  const dates: Partial<Record<ProgressStep, string | null>> = {
    initial: deal.created_at,
    won: deal.signed_on,
    onboarded: deal.onboarded_on,
    first_use: deal.first_used_on,
  };
  return {
    steps: PROGRESS_STEPS.map((key) => ({ key, date: dates[key] })),
    current: PROGRESS_STEPS.indexOf(getProgressStep(deal) ?? "initial"),
  };
};

const ONE_THOUSAND = 1_000;
// Enough to keep the thousands of an amount shown in trillions
const MAX_COMPACT_DIGITS = 9;

export const formatEstimate = (
  amount: number,
  currency: string,
  locale: string,
): string => {
  const unit = Math.abs(amount) < ONE_THOUSAND ? 1 : ONE_THOUSAND;
  return new Intl.NumberFormat(locale, {
    notation: "compact",
    style: "currency",
    currency,
    currencyDisplay: "narrowSymbol",
    minimumFractionDigits: 0,
    maximumFractionDigits: MAX_COMPACT_DIGITS,
  }).format(Math.round(amount / unit) * unit);
};

export type EstimateSummary = {
  total: number;
  counted: number;
  size: number;
};

export const summarizeEstimates = (deals: DealEstimate[]): EstimateSummary => {
  const estimates = deals
    .map(getDealEstimate)
    .filter((estimate) => estimate != null);
  return {
    total: estimates.reduce((sum, estimate) => sum + estimate, 0),
    counted: estimates.length,
    size: deals.length,
  };
};

export const countOpenDeals = (deals: Pick<Deal, "stage">[]): number =>
  deals.filter(({ stage }) => !CLOSED_STAGES.includes(stage)).length;

export type DropRule = "accepts" | "asks" | "refuses";

export const getDropRule = (from: string, to: string): DropRule => {
  if (getMoveRefusal(from, to) === null) return "accepts";
  return getNextStages(from).includes(to) ? "asks" : "refuses";
};

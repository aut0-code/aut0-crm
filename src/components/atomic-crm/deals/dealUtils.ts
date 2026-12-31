import { format, isBefore, parseISO, startOfToday } from "date-fns";

import type { Deal, DealStage, LabeledValue } from "../types";

export const findDealLabel = (dealStages: DealStage[], dealValue: string) => {
  const dealStage = dealStages.find((stage) => stage.value === dealValue);
  return dealStage?.label;
};

export const getToday = (): string => format(new Date(), "yyyy-MM-dd");

export const MONTHS_PER_YEAR = 12;

export const NEW_DEAL_TERMS = {
  fee_percent: 15,
  term_months: MONTHS_PER_YEAR,
};

const FORMER_DEFAULT_AMOUNT = 0;

export type DealEstimate = Pick<
  Deal,
  | "amount"
  | "cases_per_month"
  | "win_rate_percent"
  | "average_award"
  | "fee_percent"
>;

/** An amount of 0 is an estimate only when the database worked it out from all four numbers. */
export const getDealEstimate = (deal: DealEstimate): number | null => {
  const isWorkedOut = [
    deal.cases_per_month,
    deal.win_rate_percent,
    deal.average_award,
    deal.fee_percent,
  ].every((input) => input != null);
  return deal.amount === FORMER_DEFAULT_AMOUNT && !isWorkedOut
    ? null
    : (deal.amount ?? null);
};

export const ESTIMATE_INPUTS = [
  "cases_per_month",
  "win_rate_percent",
  "average_award",
  "fee_percent",
] as const;

export type EstimateInputs = Pick<Deal, (typeof ESTIMATE_INPUTS)[number]>;

const HUNDREDTHS_PER_PERCENT = 100;
const HUNDREDTHS_PER_WHOLE = 10_000n;
const AMOUNT_SCALE = HUNDREDTHS_PER_WHOLE * HUNDREDTHS_PER_WHOLE;
// From this amount up, Postgres keeps only 4 decimals of the division by 10000 (select_div_scale in numeric.c).
const FOUR_DECIMALS_FROM = 2_000_000_000_000n * AMOUNT_SCALE;
const FOUR_DECIMALS_SCALE = 10_000n;

const divideHalfUp = (dividend: bigint, divisor: bigint) =>
  (dividend + divisor / 2n) / divisor;

const toHundredths = (percent: number) =>
  BigInt(Math.round(percent * HUNDREDTHS_PER_PERCENT));

/**
 * The amount that crm_private.set_deal_estimate saves for the same numbers.
 * Whole-number arithmetic, because floats round some halves down and Postgres rounds them up.
 */
export const computeYearlyEstimate = ({
  cases_per_month,
  win_rate_percent,
  average_award,
  fee_percent,
}: EstimateInputs): number | null => {
  if (
    cases_per_month == null ||
    win_rate_percent == null ||
    average_award == null ||
    fee_percent == null
  )
    return null;

  const scaledAmount =
    toHundredths(fee_percent) *
    toHundredths(win_rate_percent) *
    BigInt(Math.round(average_award)) *
    BigInt(Math.round(cases_per_month)) *
    BigInt(MONTHS_PER_YEAR);
  if (scaledAmount < FOUR_DECIMALS_FROM)
    return Number(divideHalfUp(scaledAmount, AMOUNT_SCALE));

  const fourDecimals = divideHalfUp(
    scaledAmount,
    AMOUNT_SCALE / FOUR_DECIMALS_SCALE,
  );
  return Number(divideHalfUp(fourDecimals, FOUR_DECIMALS_SCALE));
};

export const findCategoryLabel = (
  dealCategories: LabeledValue[],
  value: string,
): string => dealCategories.find((c) => c.value === value)?.label ?? value;

export const formatDealCategories = (
  dealCategories: LabeledValue[],
  categories: string[] | null | undefined,
): string =>
  (categories ?? [])
    .map((value) => findCategoryLabel(dealCategories, value))
    .join(", ");

export function getRelativeTimeString(
  dateString: string,
  locale = "en",
): string {
  const date = new Date(dateString);
  date.setHours(0, 0, 0, 0);

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const diff = date.getTime() - today.getTime();
  const unitDiff = Math.round(diff / (1000 * 60 * 60 * 24));

  // Check if the date is more than one week old
  if (Math.abs(unitDiff) > 7) {
    return new Intl.DateTimeFormat(locale, {
      day: "numeric",
      month: "long",
    }).format(date);
  }

  // Intl.RelativeTimeFormat for dates within the last week
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  return ucFirst(rtf.format(unitDiff, "day"));
}

function ucFirst(str: string): string {
  return str.charAt(0).toUpperCase() + str.slice(1);
}

const isoDateStringRegex = /^\d{4}-\d{2}-\d{2}$/;

export const isISODateString = (value: unknown): value is string =>
  typeof value === "string" && isoDateStringRegex.test(value);

// Keep in sync with the deals_expected_closing_date_range check in supabase/schemas/01_tables.sql
const MIN_CLOSING_DATE = "1900-01-01";
const MAX_CLOSING_DATE = "2900-12-31";

/**
 * Form validator for the expected closing date, which is optional: an empty value is valid.
 * YYYY-MM-DD strings with a 4-digit year sort like dates, so string comparison is enough.
 */
export const validateClosingDate = (value: unknown): string | undefined =>
  !value ||
  (isISODateString(value) &&
    value >= MIN_CLOSING_DATE &&
    value <= MAX_CLOSING_DATE)
    ? undefined
    : "resources.deals.invalid_date";

export const validateWholeNumber = (value: unknown): string | undefined =>
  value == null || Number.isInteger(value)
    ? undefined
    : "resources.deals.validation.whole_number";

export const validateTwoDecimals = (value: unknown): string | undefined =>
  value == null || /^-?\d+(\.\d{1,2})?$/.test(String(value))
    ? undefined
    : "resources.deals.validation.two_decimals";

/** Returns null for anything but a YYYY-MM-DD date, which the caller shows as invalid. */
export function formatISODateString(dateString: string): string | null {
  if (!isISODateString(dateString)) {
    return null;
  }
  return format(parseISO(dateString), "PP");
}

export function isPastISODateString(value: unknown): boolean {
  return isISODateString(value) && isBefore(parseISO(value), startOfToday());
}

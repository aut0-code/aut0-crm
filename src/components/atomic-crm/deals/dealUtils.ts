import { format, isBefore, parseISO, startOfToday } from "date-fns";

import type { Deal, DealStage, LabeledValue } from "../types";

export const findDealLabel = (dealStages: DealStage[], dealValue: string) => {
  const dealStage = dealStages.find((stage) => stage.value === dealValue);
  return dealStage?.label;
};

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

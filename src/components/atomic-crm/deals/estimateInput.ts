import type { EstimateInputs } from "./dealUtils";
import { validateTwoDecimals, validateWholeNumber } from "./dealUtils";

type Rule = {
  max: number;
  unit?: RegExp;
  validate: (value: number) => string | undefined;
};

const PERCENT: Rule = { max: 100, unit: /%$/, validate: validateTwoDecimals };

// Keep in sync with crm_private.set_deal_estimate in supabase/schemas/02_functions.sql
const RULES: Record<keyof EstimateInputs, Rule> = {
  cases_per_month: { max: 2_147_483_647, validate: validateWholeNumber },
  win_rate_percent: PERCENT,
  average_award: {
    max: Number.MAX_SAFE_INTEGER,
    unit: /^\p{Sc}|\p{Sc}$/u,
    validate: validateWholeNumber,
  },
  fee_percent: PERCENT,
};

export type EstimateInputError = {
  key: string;
  options?: Record<string, unknown>;
};

export type ParsedEstimateInput = {
  value: number | null;
  error?: EstimateInputError;
};

const LONG_NUMBER = 1_234_567.8;

const getSeparators = (locale: string) => {
  const parts = new Intl.NumberFormat(locale).formatToParts(LONG_NUMBER);
  const find = (type: "group" | "decimal") =>
    parts.find((part) => part.type === type)?.value ?? "";
  const group = find("group");
  const decimal = find("decimal");
  return {
    group: group.trim() ? `\\${group}` : "\\s",
    decimal: group === "." ? `\\${decimal}` : `[.${decimal}]`,
  };
};

const parseNumber = (text: string, locale: string): number | null => {
  const { group, decimal } = getSeparators(locale);
  const pattern = new RegExp(
    `^-?(\\d+|\\d{1,3}(${group}\\d{3})+)(${decimal}\\d*)?$`,
  );
  if (!pattern.test(text)) return null;
  return Number(
    text.replace(new RegExp(group, "g"), "").replace(new RegExp(decimal), "."),
  );
};

export const parseEstimateInput = (
  raw: string,
  locale: string,
  source: keyof EstimateInputs,
): ParsedEstimateInput => {
  const { max, unit, validate } = RULES[source];
  const trimmed = raw.trim();
  if (!trimmed) return { value: null };
  const text = unit ? trimmed.replace(unit, "").trim() : trimmed;

  const refuse = (key: string, options?: Record<string, unknown>) => ({
    value: null,
    error: { key, options },
  });
  const value = parseNumber(text, locale);
  if (value === null) return refuse("ra.validation.number");
  if (value < 0) return refuse("ra.validation.minValue", { min: 0 });
  if (value > max)
    return refuse("ra.validation.maxValue", {
      max: max.toLocaleString(locale),
    });
  const invalid = validate(value);
  return invalid ? refuse(invalid) : { value };
};

export const formatEstimateInput = (
  value: number | null | undefined,
  locale: string,
): string => value?.toLocaleString(locale, { maximumFractionDigits: 2 }) ?? "";

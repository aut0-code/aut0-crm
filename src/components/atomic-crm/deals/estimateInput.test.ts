import type { EstimateInputs } from "./dealUtils";
import { formatEstimateInput, parseEstimateInput } from "./estimateInput";

type Source = keyof EstimateInputs;

describe("parseEstimateInput", () => {
  it.each<[string, string, Source, number | null]>([
    ["1200", "en", "average_award", 1200],
    [" 1,200 ", "en", "average_award", 1200],
    ["$1,234,567", "en", "average_award", 1234567],
    ["1 200 €", "fr", "average_award", 1200],
    ["1\u202f200", "fr", "average_award", 1200],
    ["1.200", "de", "average_award", 1200],
    ["70%", "en", "win_rate_percent", 70],
    ["12.25", "en", "fee_percent", 12.25],
    ["12,25 %", "fr", "fee_percent", 12.25],
    ["12.25", "fr", "fee_percent", 12.25],
    ["12.", "en", "fee_percent", 12],
    ["0", "en", "cases_per_month", 0],
    ["  ", "en", "cases_per_month", null],
  ])("reads %j in %s as %s: %s", (raw, locale, source, value) => {
    expect(parseEstimateInput(raw, locale, source)).toEqual({ value });
  });

  it.each<[string, Source, string]>([
    ["sixty", "cases_per_month", "ra.validation.number"],
    ["1,20", "average_award", "ra.validation.number"],
    ["1e3", "average_award", "ra.validation.number"],
    ["70%", "cases_per_month", "ra.validation.number"],
    ["%", "fee_percent", "ra.validation.number"],
    [" % ", "win_rate_percent", "ra.validation.number"],
    ["$", "average_award", "ra.validation.number"],
    ["-1", "cases_per_month", "ra.validation.minValue"],
    ["2147483648", "cases_per_month", "ra.validation.maxValue"],
    ["100.01", "win_rate_percent", "ra.validation.maxValue"],
    ["1200.5", "average_award", "resources.deals.validation.whole_number"],
    ["12.345", "fee_percent", "resources.deals.validation.two_decimals"],
  ])("refuses %j as %s", (raw, source, key) => {
    expect(parseEstimateInput(raw, "en", source)).toMatchObject({
      value: null,
      error: { key },
    });
  });

  it.each(["en", "fr", "de"])("reads back what it shows in %s", (locale) => {
    const award = formatEstimateInput(1234567, locale);
    const fee = formatEstimateInput(12.25, locale);

    expect(parseEstimateInput(award, locale, "average_award").value).toBe(
      1234567,
    );
    expect(parseEstimateInput(fee, locale, "fee_percent").value).toBe(12.25);
  });
});

import { commands } from "vitest/browser";
import {
  AFTER_SIGNING_OPTIONS,
  EXPECTED_CLOSE_OPTIONS,
  countOpenDeals,
  formatEstimate,
  getAfterSigning,
  getAgreementSteps,
  getDropRule,
  getExpectedCloseRange,
  getProgressStep,
  isAfterSigning,
  isExpectedClose,
  matchesAfterSigning,
  matchesExpectedClose,
  summarizeEstimates,
} from "./dealBoard";
import type { Deal } from "../types";

describe("formatEstimate", () => {
  it.each([
    [90_720, "$91K"],
    [999_499, "$999K"],
    [999_500, "$1M"],
    [1_049_000, "$1.049M"],
    [1_049_499, "$1.049M"],
    [1_049_500, "$1.05M"],
    [1_500_000, "$1.5M"],
    [1_234_567_890, "$1.234568B"],
  ])("rounds %d to the nearest thousand", (amount, label) => {
    expect(formatEstimate(amount, "USD", "en")).toBe(label);
  });

  it.each([
    [0, "$0"],
    [400, "$400"],
  ])("shows %d in whole units below a thousand", (amount, label) => {
    expect(formatEstimate(amount, "USD", "en")).toBe(label);
  });
});

describe("progress after signing", () => {
  const onboarded_on = "2026-12-15";
  const first_used_on = "2026-12-20";

  it.each([
    [null, null, "needs-onboarding", "won"],
    [onboarded_on, null, "waiting-first-use", "onboarded"],
    [onboarded_on, first_used_on, "in-use", "first_use"],
    [null, first_used_on, "in-use", "first_use"],
  ])(
    "reads onboarding %s and first use %s as %s",
    (onboarded_on, first_used_on, afterSigning, step) => {
      const deal = { stage: "won", onboarded_on, first_used_on };

      expect(getAfterSigning(deal)).toBe(afterSigning);
      expect(getProgressStep(deal)).toBe(step);
    },
  );
});

describe("getAgreementSteps", () => {
  const created_at = "2026-12-19T14:00:00Z";
  const signed_on = "2026-12-22";
  const onboarded_on = "2026-12-28";
  const first_used_on = "2026-12-30";
  const none = undefined;

  it.each([
    [{ stage: "initial" }, 0, [created_at, none, none, none, none]],
    [{ stage: "in-discussion" }, 1, [created_at, none, none, none, none]],
    [{ stage: "won", signed_on }, 2, [created_at, none, signed_on, none, none]],
    [
      { stage: "won", signed_on, onboarded_on },
      3,
      [created_at, none, signed_on, onboarded_on, none],
    ],
    [
      { stage: "won", signed_on, onboarded_on, first_used_on },
      4,
      [created_at, none, signed_on, onboarded_on, first_used_on],
    ],
    [{ stage: "lost" }, -1, [created_at, none, none, none, none]],
  ])("dates each reached step of %j", (deal, current, dates) => {
    const progress = getAgreementSteps({ created_at, ...deal });

    expect(progress.current).toBe(current);
    expect(progress.steps).toEqual(
      ["initial", "in_discussion", "won", "onboarded", "first_use"].map(
        (key, index) => ({ key, date: dates[index] }),
      ),
    );
  });
});

describe("summarizeEstimates", () => {
  const workedOut = {
    amount: 0,
    cases_per_month: 60,
    win_rate_percent: 0,
    average_award: 1200,
    fee_percent: 15,
  };

  it.each([
    {
      name: "leaves out the deals without an estimate",
      deals: [{ amount: 64_000 }, { amount: 18_000 }, { amount: null }],
      summary: { total: 82_000, counted: 2, size: 3 },
    },
    {
      name: "counts every deal when all have an estimate",
      deals: [{ amount: 64_000 }, { amount: 18_000 }],
      summary: { total: 82_000, counted: 2, size: 2 },
    },
    {
      name: "counts an estimate of 0 only when it was worked out",
      deals: [{ amount: 0 }, workedOut],
      summary: { total: 0, counted: 1, size: 2 },
    },
    {
      name: "counts nothing when no deal has an estimate",
      deals: [{ amount: 0 }, { amount: null }],
      summary: { total: 0, counted: 0, size: 2 },
    },
    {
      name: "counts nothing in an empty column",
      deals: [],
      summary: { total: 0, counted: 0, size: 0 },
    },
  ])("$name", ({ deals, summary }) => {
    expect(summarizeEstimates(deals)).toEqual(summary);
  });
});

describe("countOpenDeals", () => {
  it("counts deals that are neither won nor lost", () => {
    const deals = ["initial", "in-discussion", "won", "lost", "older-stage"];

    expect(countOpenDeals(deals.map((stage) => ({ stage })))).toBe(3);
  });

  it("returns 0 for no deals", () => {
    expect(countOpenDeals([])).toBe(0);
  });
});

describe("getDropRule", () => {
  const STAGES = ["initial", "in-discussion", "won", "lost"];

  it.each([
    ["initial", ["accepts", "accepts", "refuses", "asks"]],
    ["in-discussion", ["refuses", "accepts", "asks", "asks"]],
    ["won", ["refuses", "refuses", "accepts", "refuses"]],
    ["lost", ["refuses", "refuses", "refuses", "accepts"]],
    ["older-custom-stage", ["accepts", "accepts", "refuses", "asks"]],
  ])("from %s to each stage: %j", (from, rules) => {
    expect(STAGES.map((to) => getDropRule(from, to))).toEqual(rules);
  });
});

describe("expected close", () => {
  const findBuckets = (
    expected_closing_date: string | null,
    now: Date,
    stage = "initial",
  ) =>
    EXPECTED_CLOSE_OPTIONS.filter((bucket) =>
      matchesExpectedClose(
        { stage, expected_closing_date } as Deal,
        bucket,
        now,
      ),
    );

  it.each([
    ["2026-12-30", "2026-12-29", "past-due"],
    ["2026-12-30", "2026-12-30", "this-month"],
    ["2026-12-30", "2026-12-31", "this-month"],
    ["2026-12-30", "2027-01-01", "next-month"],
    ["2026-12-30", "2027-01-31", "next-month"],
    ["2026-12-30", "2027-02-01", "later"],
    ["2026-11-30", "2026-12-31", "next-month"],
    ["2026-11-30", "2027-01-01", "later"],
    ["2026-12-31", "2026-12-31", "this-month"],
    ["2027-01-01", "2026-12-31", "past-due"],
    ["2027-01-31", "2027-02-01", "next-month"],
    ["2027-01-31", "2027-02-28", "next-month"],
    ["2027-01-31", "2027-03-01", "later"],
    ["2028-01-31", "2028-02-29", "next-month"],
    ["2028-02-01", "2028-02-29", "this-month"],
    ["2028-02-29", "2028-03-01", "next-month"],
  ])("on %s, puts a deal closing on %s in %s only", (today, date, bucket) => {
    expect(findBuckets(date, new Date(`${today}T12:00:00`))).toEqual([bucket]);
  });

  it.each([
    ["won", "2026-12-31"],
    ["lost", "2026-12-31"],
    ["initial", null],
  ])("leaves out a deal in %s expected on %s", (stage, date) => {
    expect(findBuckets(date, new Date("2026-12-30T12:00:00"), stage)).toEqual(
      [],
    );
  });

  it.each([
    ["America/New_York", "2026-12-31"],
    ["UTC", "2027-01-01"],
  ])("starts the day at midnight in %s", async (timezone, today) => {
    await commands.setTimezone(timezone);
    onTestFinished(() => commands.setTimezone(""));

    const now = new Date("2027-01-01T02:00:00Z");

    expect(getExpectedCloseRange("past-due", now)).toEqual({ lt: today });
  });

  it("accepts only its own options", () => {
    expect(EXPECTED_CLOSE_OPTIONS.every(isExpectedClose)).toBe(true);
    expect(["needs-onboarding", "", null].some(isExpectedClose)).toBe(false);
  });
});

describe("after signing", () => {
  it.each([
    ["won", null, null, ["needs-onboarding"]],
    ["won", "2026-12-15", null, ["waiting-first-use"]],
    ["won", "2026-12-15", "2026-12-20", ["in-use"]],
    ["won", null, "2026-12-20", ["in-use"]],
    ["in-discussion", null, null, []],
    ["lost", "2026-12-15", "2026-12-20", []],
  ])(
    "matches a %s deal onboarded %s and first used %s with %j",
    (stage, onboarded_on, first_used_on, options) => {
      const deal = { stage, onboarded_on, first_used_on };

      expect(
        AFTER_SIGNING_OPTIONS.filter((option) =>
          matchesAfterSigning(deal, option),
        ),
      ).toEqual(options);
    },
  );

  it("accepts only its own options", () => {
    expect(AFTER_SIGNING_OPTIONS.every(isAfterSigning)).toBe(true);
    expect(["past-due", "", null].some(isAfterSigning)).toBe(false);
  });
});

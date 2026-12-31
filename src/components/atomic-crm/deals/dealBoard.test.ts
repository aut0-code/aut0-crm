import { formatEstimate, getAfterSigning, getProgressStep } from "./dealBoard";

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

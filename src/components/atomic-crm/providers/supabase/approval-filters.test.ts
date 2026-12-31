import { describe, expect, it } from "vitest";

import { parseApprovalFilters } from "./approval-filters";

describe("parseApprovalFilters", () => {
  it("keeps every known filter", () => {
    const filters = {
      decision: "rejected",
      prepared_by: 12,
      shared: true,
      multiple: true,
    };

    expect(parseApprovalFilters(filters)).toEqual(filters);
  });

  it.each([
    ["an unknown filter", { q: "intro" }],
    ["an unknown decision", { decision: "sent" }],
    ["text as a member", { prepared_by: "12" }],
    ["a member that is not a whole number", { prepared_by: 1.5 }],
    ["a member below 1", { prepared_by: 0 }],
    ["a switch that is not on", { shared: false, multiple: "true" }],
    ["a list", ["pending"]],
    ["nothing", null],
  ])("drops %s", (_, raw) => {
    expect(parseApprovalFilters(raw)).toEqual({});
  });
});

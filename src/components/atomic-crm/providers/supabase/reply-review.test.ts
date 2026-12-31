import { HttpError } from "ra-core";

import { getReplyReviewErrorKey } from "./reply-review";

describe("getReplyReviewErrorKey", () => {
  it.each([
    ["crm_match_forbidden", "forbidden"],
    ["crm_match_invalid", "invalid"],
    ["crm_activity_invalid", "invalid"],
    ["crm_match_not_found", "not_found"],
    ["crm_match_conflict", "conflict"],
    ["crm_activity_conflict", "conflict"],
    ["another_hint", "unknown"],
  ])("names the refusal %s as %s", (hint, key) => {
    expect(
      getReplyReviewErrorKey(new HttpError("refused", 400, { hint })),
    ).toBe(key);
  });

  it("names a dropped connection as unknown", () => {
    expect(getReplyReviewErrorKey(new TypeError("Failed to fetch"))).toBe(
      "unknown",
    );
  });
});

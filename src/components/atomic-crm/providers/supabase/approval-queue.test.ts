import { HttpError } from "ra-core";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  fetchPendingApprovalCount,
  formatApprovalCount,
} from "./approval-queue";

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));

vi.mock("./supabase", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  const client = createClient("http://crm.invalid", "test-key", {
    auth: { persistSession: false },
    global: { fetch: fetchMock },
  });
  return { getSupabaseClient: () => client };
});

beforeEach(() => {
  fetchMock.mockReset();
});

describe("fetchPendingApprovalCount", () => {
  it("reads the full count, beyond the number of drafts a page lists", async () => {
    fetchMock.mockResolvedValue(
      new Response(null, { headers: { "Content-Range": "*/120" } }),
    );

    expect(await fetchPendingApprovalCount()).toBe(120);
  });

  it("reports a refused request with its status", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 401 }));

    const failure = await fetchPendingApprovalCount().catch((error) => error);

    expect(failure).toBeInstanceOf(HttpError);
    expect(failure.status).toBe(401);
  });
});

describe("formatApprovalCount", () => {
  it.each([
    [undefined, null],
    [0, null],
    [1, "1"],
    [99, "99"],
    [100, "99+"],
  ])("shows %s waiting drafts as %s", (count, label) => {
    expect(formatApprovalCount(count)).toBe(label);
  });
});

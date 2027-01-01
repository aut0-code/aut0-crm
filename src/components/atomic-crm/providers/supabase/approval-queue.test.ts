import { HttpError } from "ra-core";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  fetchApprovalDraft,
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

describe("fetchApprovalDraft", () => {
  it("returns the winner's restrictionCodes for a merged recipient", async () => {
    const answers: Record<string, unknown[]> = {
      crm_outreach_drafts: [{ channel: "email", current_revision_id: 20 }],
      crm_outreach_draft_revisions: [
        {
          id: 20,
          draft_id: 10,
          revision_number: 1,
          content_hash: "hash",
          recipient_count: 2,
          prepared_at: "2027-01-01T00:00:00Z",
          actor_id: "00000000-0000-4000-8000-000000000001",
          actor_sales_id: null,
          decisions: [],
        },
      ],
      crm_outreach_draft_recipients: [
        { id: 30, contact_id: 1, recipient_address: "merged@example.invalid" },
        { id: 31, contact_id: 3, recipient_address: "other@example.invalid" },
      ],
      contacts: [{ id: 3, first_name: "Other", last_name: "Prospect" }],
      crm_outreach_recipient_restrictions: [
        { recipient_id: 30, reason_code: "requested" },
      ],
    };
    fetchMock.mockImplementation(async (input) => {
      const table = new URL(String(input)).pathname.split("/").at(-1)!;
      return Response.json(answers[table] ?? []);
    });

    const draft = await fetchApprovalDraft(10);

    expect(
      draft?.recipients.map(({ id, restrictionCodes }) => ({
        id,
        restrictionCodes,
      })),
    ).toEqual([
      { id: 30, restrictionCodes: ["requested"] },
      { id: 31, restrictionCodes: [] },
    ]);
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

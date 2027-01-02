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
  const AVERY = "00000000-0000-4000-8000-000000000001";
  const ALLOWED = {
    can_decide: true,
    is_preparer: false,
    is_self_approval: false,
    denial_reason: null,
    revision_id: 20,
  };
  const writeRevision = (id: number, decisions: object[] = []) => ({
    id,
    draft_id: 10,
    revision_number: id - 19,
    content_hash: `hash-${id}`,
    recipient_count: 1,
    prepared_at: "2027-01-01T00:00:00Z",
    actor_id: AVERY,
    actor_sales_id: null,
    decisions,
  });
  const answerWith = (answers: Record<string, unknown[]>) => {
    const requests: string[] = [];
    const allAnswers: Record<string, unknown[]> = {
      crm_outreach_drafts: [{ channel: "email", current_revision_id: 20 }],
      crm_outreach_draft_revisions: [writeRevision(20)],
      get_outreach_decision_access: [ALLOWED],
      ...answers,
    };
    fetchMock.mockImplementation(async (input) => {
      const table = new URL(String(input)).pathname.split("/").at(-1)!;
      requests.push(table);
      return Response.json(allAnswers[table] ?? []);
    });
    return requests;
  };

  it("returns the winner's restrictionCodes for a merged recipient", async () => {
    answerWith({
      crm_outreach_draft_recipients: [
        { id: 30, contact_id: 1, recipient_address: "merged@example.invalid" },
        { id: 31, contact_id: 3, recipient_address: "other@example.invalid" },
      ],
      contacts: [{ id: 3, first_name: "Other", last_name: "Prospect" }],
      crm_outreach_recipient_restrictions: [
        { recipient_id: 30, reason_code: "requested" },
      ],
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

  it.each([
    {
      answer: "a self-approval",
      access: { is_preparer: true, is_self_approval: true },
      expected: { canDecide: true, isSelfApproval: true, denialReason: null },
    },
    ...[
      "not_approver",
      "other_approver_inbox",
      "other_approver_collaborator",
    ].map((denial_reason) => ({
      answer: denial_reason,
      access: { can_decide: false, denial_reason },
      expected: {
        canDecide: false,
        isSelfApproval: false,
        denialReason: denial_reason,
      },
    })),
  ])("follows the server when it answers $answer", async (testCase) => {
    answerWith({
      get_outreach_decision_access: [{ ...ALLOWED, ...testCase.access }],
    });

    expect(await fetchApprovalDraft(10)).toMatchObject(testCase.expected);
  });

  it("offers no second decision on a decided version", async () => {
    answerWith({
      crm_outreach_draft_revisions: [
        writeRevision(20, [
          { id: 40, decision: "approved", is_self_approval: true },
        ]),
      ],
    });

    expect(await fetchApprovalDraft(10)).toMatchObject({
      canDecide: false,
      decision: { isSelfApproval: true },
    });
  });

  it("loads the new version when the draft is revised while it loads", async () => {
    const drafts = [{ channel: "email", current_revision_id: 20 }];
    answerWith({
      crm_outreach_drafts: drafts,
      crm_outreach_draft_revisions: [writeRevision(21), writeRevision(20)],
      get_outreach_decision_access: [{ ...ALLOWED, revision_id: 21 }],
    });
    const answer = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input) => {
      const response = await answer(input);
      if (String(input).includes("/crm_outreach_drafts")) {
        drafts[0] = { channel: "email", current_revision_id: 21 };
      }
      return response;
    });

    expect(await fetchApprovalDraft(10)).toMatchObject({
      revisionId: 21,
      canDecide: true,
    });
  });

  it("offers no decision when the server keeps answering for another version", async () => {
    const requests = answerWith({
      get_outreach_decision_access: [
        { ...ALLOWED, is_self_approval: true, revision_id: 21 },
      ],
    });

    expect(await fetchApprovalDraft(10)).toMatchObject({
      revisionId: 20,
      canDecide: false,
      isSelfApproval: false,
    });
    expect(
      requests.filter((name) => name === "get_outreach_decision_access"),
    ).toHaveLength(2);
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

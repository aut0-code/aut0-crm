import { HttpError } from "ra-core";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { testI18nProvider } from "../commons/i18nProvider";
import {
  createOutreachDraft,
  fetchContactDrafts,
  fetchContactOutreach,
  fetchOutreachDraft,
  getChannelRestrictions,
  getDraftErrorKey,
  getRecipientRestrictions,
  getSessionActor,
  reviseOutreachDraft,
  type DraftRecipient,
  type OutreachChannel,
} from "./compose-draft";

type Row = Record<string, unknown>;

const { fetchMock, getSession } = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  getSession: vi.fn(),
}));

vi.mock("./supabase", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  const client = createClient("http://crm.invalid", "test-key", {
    auth: { persistSession: false },
    global: { fetch: fetchMock },
  });
  client.auth.getSession = getSession;
  return { getSupabaseClient: () => client };
});

const AVERY = 1;
const BLAKE = 2;
const HARBOR = 10;
const INBOX = "a".repeat(64);
const EARLIER_INBOX = "b".repeat(64);

let tables: Record<string, Row[]> = {};
let rpcCalls: { name: string; body: unknown }[] = [];
let failure: { path: string; status: number; body: Row } | null = null;

const isMatch = (row: Row, params: URLSearchParams) =>
  Object.entries(row).every(([column, value]) => {
    const [, operator, operand] =
      params.get(column)?.match(/^(eq|in)\.(.*)$/) ?? [];
    if (operator === "eq") return String(value) === operand;
    if (operator === "in") {
      return operand.slice(1, -1).split(",").includes(String(value));
    }
    return true;
  });

const servePostgrest = async (input: RequestInfo | URL, init?: RequestInit) => {
  const { pathname, searchParams } = new URL(String(input));
  const path = pathname.replace("/rest/v1/", "");
  if (failure?.path === path) {
    return Response.json(failure.body, { status: failure.status });
  }
  if (path.startsWith("rpc/")) {
    rpcCalls = [
      ...rpcCalls,
      { name: path.slice(4), body: JSON.parse(String(init?.body)) },
    ];
    return Response.json([{ draft_id: 5, revision_id: 52 }]);
  }
  return Response.json(
    (tables[path] ?? []).filter((row) => isMatch(row, searchParams)),
  );
};

const signIn = (app_metadata: Row) =>
  getSession.mockResolvedValue({
    data: { session: { user: { app_metadata } } },
    error: null,
  });

const buildChannel = (overrides: Row = {}): Row => ({
  contact_id: AVERY,
  scope: "direct",
  company_id: null,
  kind: "email",
  value: "avery@example.invalid",
  is_eligible: true,
  denial: null,
  ...overrides,
});

const buildRecipient = (
  overrides: Partial<DraftRecipient> = {},
): DraftRecipient => ({
  contact_id: AVERY,
  channel_scope: "direct",
  company_id: null,
  recipient_address: "avery@example.invalid",
  subject: "Synthetic subject",
  body: "Synthetic body",
  deal_id: null,
  ...overrides,
});

beforeEach(() => {
  tables = {};
  rpcCalls = [];
  failure = null;
  fetchMock.mockImplementation(servePostgrest);
  signIn({});
});

describe("fetchContactOutreach", () => {
  it("leaves an eligible address that identifies the contact unrestricted", async () => {
    tables = {
      contact_outreach_eligibility: [buildChannel()],
      email_reply_matches: [
        { email: "avery@example.invalid", contact_id: AVERY },
      ],
    };

    const outreach = await fetchContactOutreach(String(AVERY));

    expect(outreach.restrictionCodes).toEqual([]);
    expect(outreach.channels).toEqual([
      expect.objectContaining({
        value: "avery@example.invalid",
        restrictions: [],
      }),
    ]);
  });

  it("reports each suppression reason once, whatever its source", async () => {
    tables = {
      contact_restrictions: [
        { contact_id: AVERY, source: "manual", reason_code: "requested" },
        { contact_id: AVERY, source: "import", reason_code: "requested" },
        { contact_id: AVERY, source: "import", reason_code: "source_flag" },
        { contact_id: BLAKE, source: "manual", reason_code: "legal" },
      ],
    };

    const { restrictionCodes } = await fetchContactOutreach(AVERY);

    expect(restrictionCodes).toEqual(["requested", "source_flag"]);
  });

  it.each(["contact_restricted", "channel_restricted"])(
    "keeps the server's %s denial",
    async (denial) => {
      tables = {
        contact_outreach_eligibility: [
          buildChannel({
            kind: "phone",
            value: "+1 555 010 0100",
            is_eligible: false,
            denial,
          }),
        ],
      };

      const { channels } = await fetchContactOutreach(AVERY);

      expect(channels[0].restrictions).toEqual([denial]);
    },
  );

  it("marks a practice email that matches no single contact as unresolved, however it is written", async () => {
    tables = {
      contact_outreach_eligibility: [
        buildChannel({
          scope: "shared",
          company_id: HARBOR,
          value: " Office@Example.invalid",
        }),
        buildChannel({
          scope: "shared",
          company_id: HARBOR,
          kind: "phone",
          value: "+1 555 010 0100",
        }),
      ],
      email_reply_matches: [
        { email: "office@example.invalid", contact_id: null },
      ],
    };

    const { channels } = await fetchContactOutreach(AVERY);

    expect(channels.map(({ restrictions }) => restrictions)).toEqual([
      ["unresolved_shared_address"],
      [],
    ]);
  });

  it("treats an address without a reply match as unresolved", async () => {
    tables = { contact_outreach_eligibility: [buildChannel()] };

    const { channels } = await fetchContactOutreach(AVERY);

    expect(channels[0].restrictions).toEqual(["unresolved_shared_address"]);
  });

  it("returns no channel or restriction for a contact without any", async () => {
    expect(await fetchContactOutreach(AVERY)).toEqual({
      actor: "human",
      restrictionCodes: [],
      channels: [],
    });
  });

  it.each([
    "contact_restrictions",
    "contact_outreach_eligibility",
    "email_reply_matches",
  ])("fails with the HTTP status when %s cannot be read", async (path) => {
    tables = { contact_outreach_eligibility: [buildChannel()] };
    failure = { path, status: 401, body: { message: "JWT expired" } };

    await expect(fetchContactOutreach(AVERY)).rejects.toMatchObject({
      status: 401,
    });
  });
});

describe("getChannelRestrictions", () => {
  it("finds a number whatever its format, and refuses one that is not on file", async () => {
    tables = {
      contact_outreach_eligibility: [
        buildChannel({ kind: "phone", value: "+1 (555) 010-0100" }),
      ],
    };
    const outreach = await fetchContactOutreach(AVERY);
    const restrictionsOf = (value: string) =>
      getChannelRestrictions(outreach, { kind: "phone", value });

    expect(restrictionsOf("555.010.0100")).toEqual([]);
    expect(restrictionsOf("555 010 0199")).toEqual(["channel_unreachable"]);
    expect(restrictionsOf("n/a")).toEqual(["channel_unreachable"]);
  });
});

describe("getRecipientRestrictions", () => {
  const shared = { scope: "shared", company_id: HARBOR };

  it.each([
    ["the same direct address", {}, {}, []],
    ["the same practice address", shared, shared, []],
    ["a practice address only", shared, {}, ["channel_unreachable"]],
    ["a direct address only", {}, shared, ["channel_unreachable"]],
    [
      "another practice's address",
      { ...shared, company_id: 11 },
      shared,
      ["channel_unreachable"],
    ],
    [
      "a suppressed practice address",
      { ...shared, is_eligible: false, denial: "channel_restricted" },
      {},
      ["channel_restricted", "channel_unreachable"],
    ],
  ])("checks a recipient against %s", async (_, row, recipient, expected) => {
    tables = {
      contact_outreach_eligibility: [
        buildChannel({ kind: "phone", value: "+1 (555) 010-0100", ...row }),
      ],
    };
    const outreach = await fetchContactOutreach(AVERY);

    expect(
      getRecipientRestrictions(outreach, {
        kind: "phone",
        value: "555.010.0100",
        scope: "direct",
        company_id: null,
        ...recipient,
      } as OutreachChannel),
    ).toEqual(expected);
  });
});

describe("getSessionActor", () => {
  it.each([
    [{ actor_type: "agent" }, "agent"],
    [{ crm_role: "agent" }, "agent"],
    [{ actor_type: "agent", crm_role: "agent" }, "agent"],
    [{ crm_role: "approver" }, "human"],
    [{}, "human"],
  ])("reads %o as %s", async (appMetadata, actor) => {
    signIn(appMetadata);

    expect(await getSessionActor()).toBe(actor);
  });

  it("fails when the session cannot be read", async () => {
    const error = new Error("synthetic failure");
    getSession.mockResolvedValue({ data: { session: null }, error });

    await expect(getSessionActor()).rejects.toBe(error);
  });
});

describe("fetchOutreachDraft", () => {
  const serveDraft = (decisions: Row[]) => {
    tables = {
      crm_outreach_drafts: [
        {
          id: 5,
          channel: "email",
          current_revision_id: 51,
          current_revision_number: 2,
        },
      ],
      crm_outreach_draft_recipients: [
        { revision_id: 50, ...buildRecipient({ body: "Earlier body" }) },
        { revision_id: 51, ...buildRecipient() },
      ],
      crm_outreach_draft_revisions: [
        {
          id: 50,
          draft_id: 5,
          revision_number: 1,
          sender_account_id: EARLIER_INBOX,
        },
        {
          id: 51,
          draft_id: 5,
          revision_number: 2,
          sender_account_id: INBOX,
        },
      ],
      crm_outreach_approval_decisions: decisions.map((decision) => ({
        draft_id: 5,
        ...decision,
      })),
    };
  };

  it("reads the recipients of the current revision only", async () => {
    serveDraft([]);

    const { recipients, approval } = await fetchOutreachDraft(5);

    expect(recipients.map(({ body }) => body)).toEqual(["Synthetic body"]);
    expect(approval).toEqual({
      state: "pending",
      invalidatedRevisionNumber: null,
    });
  });

  it("reads the sender inbox of the current revision", async () => {
    serveDraft([]);

    expect((await fetchOutreachDraft(5)).sender_account_id).toBe(INBOX);
  });

  it("reports the approval that a newer revision invalidated", async () => {
    serveDraft([{ revision_id: 50, decision: "approved" }]);

    const { approval } = await fetchOutreachDraft(5);

    expect(approval).toEqual({
      state: "pending",
      invalidatedRevisionNumber: 1,
    });
  });

  it.each([
    {
      title: "the current revision is approved",
      decisions: [
        { revision_id: 50, decision: "approved" },
        { revision_id: 51, decision: "approved" },
      ],
      state: "approved",
    },
    {
      title: "the earlier revision was rejected",
      decisions: [{ revision_id: 50, decision: "rejected" }],
      state: "pending",
    },
  ])("reports no invalidated approval when $title", async (scenario) => {
    serveDraft(scenario.decisions);

    const { approval } = await fetchOutreachDraft(5);

    expect(approval).toEqual({
      state: scenario.state,
      invalidatedRevisionNumber: null,
    });
  });

  it("lists only the drafts whose current revision names the contact", async () => {
    serveDraft([]);
    tables = {
      ...tables,
      crm_outreach_drafts: [
        ...tables.crm_outreach_drafts,
        { id: 6, channel: "email", current_revision_id: 61 },
      ],
      crm_outreach_draft_recipients: [
        ...tables.crm_outreach_draft_recipients,
        { revision_id: 60, ...buildRecipient() },
        { revision_id: 61, ...buildRecipient({ contact_id: BLAKE }) },
      ],
    };

    const drafts = await fetchContactDrafts(String(AVERY));

    expect(drafts.map(({ id }) => id)).toEqual([5]);
    expect(await fetchContactDrafts(404)).toEqual([]);
  });

  it("explains that a draft does not exist", async () => {
    const error = await fetchOutreachDraft(404).catch((reason) => reason);

    expect(getDraftErrorKey(error)).toMatch(/\.not_found$/);
  });
});

describe("saving a draft", () => {
  const blake = buildRecipient({
    contact_id: BLAKE,
    channel_scope: "shared",
    company_id: HARBOR,
    recipient_address: "office@example.invalid",
    deal_id: 7,
  });

  it("creates a draft with every recipient, and ids as numbers", async () => {
    const revision = await createOutreachDraft("email", [
      buildRecipient({ contact_id: String(AVERY) }),
      blake,
    ]);

    expect(revision.revision_id).toBe(52);
    expect(rpcCalls).toEqual([
      {
        name: "create_outreach_draft",
        body: {
          p_draft: { channel: "email", recipients: [buildRecipient(), blake] },
        },
      },
    ]);
  });

  it("revises one recipient without dropping the rest of the batch", async () => {
    const draft = {
      id: 5,
      current_revision_id: 51,
      recipients: [buildRecipient(), blake],
    };

    await reviseOutreachDraft(draft, [
      { contact_id: String(BLAKE), body: "Edited body" },
    ]);

    expect(rpcCalls).toEqual([
      {
        name: "revise_outreach_draft",
        body: {
          p_draft_id: 5,
          p_expected_revision_id: 51,
          p_recipients: [buildRecipient(), { ...blake, body: "Edited body" }],
        },
      },
    ]);
  });

  it("create and revise send the sender inbox", async () => {
    await createOutreachDraft("email", [buildRecipient()], INBOX);
    await reviseOutreachDraft(
      { id: 5, current_revision_id: 51, recipients: [buildRecipient()] },
      [],
      INBOX,
    );

    expect(rpcCalls).toEqual([
      {
        name: "create_outreach_draft",
        body: {
          p_draft: {
            channel: "email",
            recipients: [buildRecipient()],
            sender_account_id: INBOX,
          },
        },
      },
      {
        name: "revise_outreach_draft",
        body: {
          p_draft_id: 5,
          p_expected_revision_id: 51,
          p_recipients: [buildRecipient()],
          p_sender_account_id: INBOX,
        },
      },
    ]);
  });

  it("refuses to drop an edit for a contact who is not on the draft", async () => {
    const draft = {
      id: 5,
      current_revision_id: 51,
      recipients: [buildRecipient()],
    };

    await expect(
      reviseOutreachDraft(draft, [{ contact_id: BLAKE, body: "Lost" }]),
    ).rejects.toThrow("not on this draft");
    expect(rpcCalls).toEqual([]);
  });

  it.each([
    ["crm_draft_invalid", 400, "check each address"],
    ["crm_draft_stale_revision", 500, "newer version"],
    ["crm_draft_unchanged", 400, "exactly this content"],
    ["crm_draft_not_found", 500, "no longer exists"],
    [null, 500, "Try again"],
  ])("explains a refusal with the hint %s", async (hint, status, message) => {
    failure = {
      path: "rpc/revise_outreach_draft",
      status,
      body: { message: "raw error", hint },
    };

    const error = await reviseOutreachDraft(
      { id: 5, current_revision_id: 51, recipients: [buildRecipient()] },
      [],
    ).catch((reason) => reason);

    expect(error).toBeInstanceOf(HttpError);
    expect(testI18nProvider.translate(getDraftErrorKey(error))).toContain(
      message,
    );
  });
});

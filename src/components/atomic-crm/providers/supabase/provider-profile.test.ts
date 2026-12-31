import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Task } from "../../types";
import { getDataProvider } from "./dataProvider";
import { fetchProviderProfile, isClosedTaskError } from "./provider-profile";

vi.hoisted(() => {
  window._atomicCrmConfig = {
    supabaseUrl: "http://localhost:54321",
    supabasePublishableKey: "test-key",
  };
});

type Row = Record<string, unknown>;

const AVERY = 1;
const HARBOR = 10;
const FIRM = 20;
const NORTHSIDE = 30;
const CAPTURED_AT = "2026-12-01T12:00:00+00:00";

const researchRow = {
  source: "provider_export",
  captured_at: CAPTURED_AT,
  scores: {},
  sales_profile: null,
  in_working_cohort: null,
  relationship_flags: {},
  edited_fields: [],
};

const NO_TABLES: Record<string, Row[]> = {
  contact_research: [],
  contact_identifiers: [],
  contact_company_memberships: [],
  rcm_practice_links: [],
  companies: [],
};

const BILLED_MEMBERSHIP: Record<string, Row[]> = {
  ...NO_TABLES,
  contact_company_memberships: [
    { role: "doctor", companies: { id: HARBOR, name: "Harbor" } },
  ],
  rcm_practice_links: [{ rcm_company_id: FIRM, practice_company_id: HARBOR }],
  companies: [{ id: FIRM, name: "Ledger RCM" }],
};

const CONTACT_TABLES = [
  "contact_research",
  "contact_identifiers",
  "contact_company_memberships",
];

let tables: Record<string, Row[]>;

const serve = async (input: RequestInfo | URL) => {
  const { pathname, searchParams } = new URL(String(input));
  const table = pathname.replace("/rest/v1/", "");
  const isScoped =
    !CONTACT_TABLES.includes(table) ||
    searchParams.get("contact_id") === `eq.${AVERY}`;
  if (!isScoped) return Response.json([]);
  if (table !== "rcm_practice_links") return Response.json(tables[table]);
  const practiceIds = searchParams.get("practice_company_id")?.match(/\d+/g);
  return Response.json(
    tables[table].filter(({ practice_company_id }) =>
      practiceIds?.includes(String(practice_company_id)),
    ),
  );
};

describe("fetchProviderProfile", () => {
  beforeEach(() => {
    tables = NO_TABLES;
    vi.stubGlobal("fetch", serve);
    return () => vi.unstubAllGlobals();
  });

  it("keeps true, false and null flags apart", async () => {
    tables = {
      ...NO_TABLES,
      contact_research: [
        {
          ...researchRow,
          relationship_flags: { referred: true, client: false, partner: null },
        },
      ],
    };

    const { research } = await fetchProviderProfile(AVERY, HARBOR);

    expect(research[0].relationshipFlags).toEqual({
      known: null,
      referred: true,
      client: false,
      partner: null,
    });
  });

  it("keeps a zero score and drops an empty one", async () => {
    tables = {
      ...NO_TABLES,
      contact_research: [
        { ...researchRow, scores: { research: 0, working_priority: null } },
      ],
    };

    const { research } = await fetchProviderProfile(AVERY, HARBOR);

    expect(research[0].scores).toEqual({ research: 0 });
  });

  it("returns NPI and firms when there is no research row", async () => {
    tables = {
      ...BILLED_MEMBERSHIP,
      contact_identifiers: [{ value: "1234567893" }],
    };

    const profile = await fetchProviderProfile(AVERY, HARBOR);

    expect(profile).toEqual({
      isPriority: null,
      npis: ["1234567893"],
      accounts: [
        { id: HARBOR, name: "Harbor", role: "doctor" },
        { id: FIRM, name: "Ledger RCM", role: null },
      ],
      research: [
        {
          source: null,
          capturedAt: null,
          scores: {},
          salesProfile: null,
          relationshipFlags: { known: null },
          editedFields: [],
        },
      ],
    });
  });

  it.each([
    { change: "changed", companyId: NORTHSIDE },
    { change: "cleared", companyId: null },
  ])(
    "keeps the firm of a membership when the primary practice is $change",
    async ({ companyId }) => {
      tables = BILLED_MEMBERSHIP;

      const { accounts } = await fetchProviderProfile(AVERY, companyId);

      expect(accounts).toEqual([
        { id: HARBOR, name: "Harbor", role: "doctor" },
        { id: FIRM, name: "Ledger RCM", role: null },
      ]);
    },
  );

  it("returns the firm of a primary practice without a membership", async () => {
    tables = { ...BILLED_MEMBERSHIP, contact_company_memberships: [] };

    const { accounts } = await fetchProviderProfile(AVERY, HARBOR);

    expect(accounts).toEqual([{ id: FIRM, name: "Ledger RCM", role: null }]);
  });

  it("lists a firm once when it bills for two of the practices", async () => {
    tables = {
      ...BILLED_MEMBERSHIP,
      rcm_practice_links: [HARBOR, NORTHSIDE].map((practice_company_id) => ({
        rcm_company_id: FIRM,
        practice_company_id,
      })),
    };

    const { accounts } = await fetchProviderProfile(AVERY, NORTHSIDE);

    expect(accounts.map(({ name }) => name)).toEqual(["Harbor", "Ledger RCM"]);
  });

  it("keeps sources separate", async () => {
    tables = {
      ...NO_TABLES,
      contact_research: [
        { ...researchRow, scores: { research: 4 } },
        { ...researchRow, source: "conference", scores: { research: 9 } },
      ],
    };

    const { research } = await fetchProviderProfile(AVERY, null);

    expect(research.map(({ source, scores }) => [source, scores])).toEqual([
      ["provider_export", { research: 4 }],
      ["conference", { research: 9 }],
    ]);
  });

  it.each([
    { answers: [false, true, null], isPriority: true },
    { answers: [null, false], isPriority: false },
    { answers: [null], isPriority: null },
  ])(
    "reads priority $isPriority from $answers",
    async ({ answers, isPriority }) => {
      tables = {
        ...NO_TABLES,
        contact_research: answers.map((in_working_cohort) => ({
          ...researchRow,
          in_working_cohort,
        })),
      };

      const profile = await fetchProviderProfile(AVERY, null);

      expect(profile.isPriority).toBe(isPriority);
    },
  );

  it.each([...CONTACT_TABLES, "rcm_practice_links", "companies"])(
    "throws the HTTP status when reading %s fails",
    async (failing) => {
      tables = BILLED_MEMBERSHIP;
      vi.stubGlobal("fetch", (input: RequestInfo | URL) =>
        new URL(String(input)).pathname.endsWith(`/${failing}`)
          ? Promise.resolve(
              Response.json({ message: "expired" }, { status: 401 }),
            )
          : serve(input),
      );

      await expect(fetchProviderProfile(AVERY, HARBOR)).rejects.toMatchObject({
        status: 401,
      });
    },
  );
});

describe("updating a follow-up", () => {
  const OPEN_TASK: Task = {
    id: 7,
    contact_id: AVERY,
    sales_id: 3,
    type: "call",
    text: "Call back",
    due_date: "2026-12-01T15:00:00+00:00",
    done_date: null,
  };
  const LATER = "2027-01-08T15:00:00.000Z";
  const DONE_AT = "2026-12-31T10:00:00.000Z";
  const CLOSED = {
    code: "22023",
    message: "open follow-up not found",
    hint: "crm_followup_not_open",
  };

  type SentRequest = { method: string; path: string; body: Row };

  let sent: SentRequest[];
  let refusal: Row | null;

  beforeEach(() => {
    sent = [];
    refusal = null;
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}"));
        const path = new URL(String(input)).pathname.replace("/rest/v1/", "");
        sent = [...sent, { method: String(init?.method), path, body }];
        if (path !== "rpc/execute_crm_command") {
          return Response.json({ ...OPEN_TASK, ...body });
        }
        return refusal
          ? Response.json(refusal, { status: 400 })
          : Response.json([{ result_entity_type: "tasks" }]);
      },
    );
    return () => vi.unstubAllGlobals();
  });

  const updateTask = (data: Partial<Task>, previousData: Task = OPEN_TASK) =>
    getDataProvider().update("tasks", {
      id: previousData.id,
      data,
      previousData,
    });

  const command = (p_operation: string, p_payload: Row) => ({
    method: "POST",
    path: "rpc/execute_crm_command",
    body: { p_request_key: expect.any(String), p_operation, p_payload },
  });

  it("completes through the server command and never writes the row", async () => {
    const { data } = await updateTask({ done_date: DONE_AT });

    expect(sent).toEqual([command("complete_task", { task_id: 7 })]);
    expect(data).toEqual({ ...OPEN_TASK, done_date: DONE_AT });
  });

  it("reschedules through the server command and never writes the row", async () => {
    const { data } = await updateTask({ due_date: LATER });

    expect(sent).toEqual([
      command("reschedule_task", { task_id: 7, due_date: LATER }),
    ]);
    expect(data).toEqual({ ...OPEN_TASK, due_date: LATER });
  });

  it("reschedules before it saves the other edited fields", async () => {
    const { data } = await updateTask({
      ...OPEN_TASK,
      text: "Send the brief",
      due_date: LATER,
    });

    expect(sent).toEqual([
      command("reschedule_task", { task_id: 7, due_date: LATER }),
      { method: "PATCH", path: "tasks", body: { text: "Send the brief" } },
    ]);
    expect(data).toMatchObject({ text: "Send the brief", due_date: LATER });
  });

  it("sends no command when only the text changes", async () => {
    await updateTask({ ...OPEN_TASK, text: "Send the brief" });

    expect(sent).toEqual([
      { method: "PATCH", path: "tasks", body: { text: "Send the brief" } },
    ]);
  });

  it("uses a new request key for each command", async () => {
    await updateTask({ due_date: LATER });
    await updateTask({ due_date: LATER });

    const [first, second] = sent.map(({ body }) => body.p_request_key);
    expect(first).not.toBe(second);
  });

  it.each([
    { change: "reschedule", data: { due_date: LATER, text: "Late edit" } },
    { change: "complete", data: { done_date: DONE_AT, text: "Late edit" } },
  ])(
    "saves nothing when the server refuses to $change a closed follow-up",
    async ({ data }) => {
      refusal = CLOSED;

      const error = await updateTask(data).catch((reason) => reason);

      expect(isClosedTaskError(error)).toBe(true);
      expect(error).toMatchObject({ status: 400 });
      expect(sent.map(({ method }) => method)).toEqual(["POST"]);
    },
  );

  it("refuses to reopen a completed follow-up without a request", async () => {
    const error = await updateTask(
      { done_date: null },
      { ...OPEN_TASK, done_date: DONE_AT },
    ).catch((reason) => reason);

    expect(isClosedTaskError(error)).toBe(true);
    expect(sent).toEqual([]);
  });

  it("keeps the status of another failure, so an expired session signs out", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({ message: "JWT expired" }, { status: 401 }),
    );

    const error = await updateTask({ due_date: LATER }).catch(
      (reason) => reason,
    );

    expect(error).toMatchObject({ status: 401, message: "JWT expired" });
    expect(isClosedTaskError(error)).toBe(false);
  });
});

import type { PGlite } from "@electric-sql/pglite";
import { derivePrincipal } from "../../_shared/principal.ts";
import { claimsForPrincipal, type SqlPool } from "../rlsPostgres.ts";
import { createTestDatabase, openTool, poolOf } from "../testDatabase.ts";
import { logActivity, type LoggedActivity } from "./logActivity.ts";
import { manageOpportunity, type Opportunity } from "./manageOpportunity.ts";
import { readTimeline, type Timeline } from "./readTimeline.ts";

const MEMBER = "00000000-0000-4000-8000-000000000001";
const COLLEAGUE = "00000000-0000-4000-8000-000000000002";
const AGENT = "00000000-0000-4000-8000-000000000003";
const OTHER_RUN_MEMBER = "00000000-0000-4000-8000-000000000004";

const PRACTICE = 901;
const OTHER_PRACTICE = 902;
const ADA = 911;
const BO = 912;
const CY = 913;
const HIDDEN_PROVIDER = 919;
const HIDDEN_DEAL = 929;
const MISSING = 999_999;
const OFFICE_PHONE = "555-010-1000";

const FIXTURES = `
  insert into auth.users (id, email, is_sso_user) values
    ('${MEMBER}', 'member@example.invalid', false),
    ('${COLLEAGUE}', 'colleague@example.invalid', true),
    ('${AGENT}', 'agent@example.invalid', true),
    ('${OTHER_RUN_MEMBER}', 'other@example.invalid', true);
  insert into public.fixture_runs (run_id) values ('other-run');
  update public.sales set fixture_run_id = 'other-run' where user_id = '${OTHER_RUN_MEMBER}';
  insert into public.companies (id, name) values
    (${PRACTICE}, 'Harbor Surgical'), (${OTHER_PRACTICE}, 'Quiet Clinic');
  insert into public.contacts (id, first_name, company_id, fixture_run_id) values
    (${ADA}, 'Ada', ${PRACTICE}, null),
    (${BO}, 'Bo', ${PRACTICE}, null),
    (${CY}, 'Cy', ${PRACTICE}, null),
    (${HIDDEN_PROVIDER}, 'Hidden', null, 'other-run');
  insert into public.contact_channels (company_id, kind, value) values
    (${PRACTICE}, 'phone', '${OFFICE_PHONE}');
`;

const SIGNED = {
  signed_on: "2026-01-05",
  signature_evidence: "Agreement signed by both doctors",
};

let database: PGlite;
let logged: unknown[];
let keyCount = 0;

beforeAll(async () => {
  database = await createTestDatabase();
  await database.exec(FIXTURES);
}, 120_000);

afterAll(() => database?.close());

beforeEach(async () => {
  logged = [];
  const record = (...line: unknown[]) => void logged.push(...line);
  vi.spyOn(console, "log").mockImplementation(record);
  vi.spyOn(console, "error").mockImplementation(record);
  await database.exec(`
    delete from public.crm_activity_events;
    delete from public.deals;
    delete from public.crm_request_keys;
    insert into public.deals (id, name, stage, fixture_run_id)
      values (${HIDDEN_DEAL}, 'Hidden deal', 'initial', 'other-run');
  `);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const request = (operation: object) => ({
  request_key: `synthetic-${(keyCount += 1)}`,
  operation,
});

const interest = (provider_id: number, overrides: object = {}) =>
  request({
    type: "log_interest",
    provider_id,
    interest: "expressed",
    channel: "call",
    direction: "inbound",
    occurred_at: "2026-01-02T09:00:00Z",
    summary: "Asked for an agreement",
    ...overrides,
  });

const link = (deal_id: number, provider_id: number, from_deal_id?: number) =>
  request({ type: "link_participant", deal_id, provider_id, from_deal_id });

const split = (deal_id: number, provider_id: number) =>
  request({ type: "split_participant", deal_id, provider_id });

const move = (
  deal_id: number,
  expected_stage: string,
  stage: string,
  evidence: object = {},
) =>
  request({ type: "move_stage", deal_id, expected_stage, stage, ...evidence });

const call = (
  input: object,
  userId = MEMBER,
  claims?: Record<string, unknown>,
) =>
  openTool<Opportunity>(
    manageOpportunity,
    poolOf(database),
    userId,
    claims,
  )(input);

async function manage(...args: Parameters<typeof call>) {
  const { content, structuredContent, isError } = await call(...args);
  expect(isError, `${content[0].text}\n${logged.join("\n")}`).toBeUndefined();
  expect(JSON.parse(content[0].text)).toEqual(structuredContent);
  return structuredContent!;
}

async function rowsOf<Row>(sql: string, params: unknown[] = []) {
  return (await database.query<Row>(sql, params)).rows;
}

const storedState = async () => ({
  deals: await rowsOf("select * from public.deals order by id"),
  events: await rowsOf("select * from public.crm_activity_events order by id"),
  audit: await rowsOf("select * from public.crm_audit_events order by id"),
  keys: await rowsOf(
    "select * from public.crm_request_keys order by created_at, request_key",
  ),
});

async function refuse(...args: Parameters<typeof call>) {
  const before = await storedState();
  const { content, structuredContent, isError } = await call(...args);
  expect(isError).toBe(true);
  expect(structuredContent).toBeUndefined();
  expect(await storedState()).toEqual(before);
  return content[0].text;
}

const readAs = async (userId: string, sql: string, params: unknown[] = []) => {
  const claims = JSON.stringify({ role: "authenticated", sub: userId });
  return database.transaction(async (transaction) => {
    await transaction.query(
      "select set_config('request.jwt.claims', $1, true)",
      [claims],
    );
    await transaction.exec("set local role authenticated");
    const { rows } = await transaction.query<Record<string, unknown>>(
      sql,
      params,
    );
    return rows;
  });
};

const visibleDeals = (userId = COLLEAGUE) =>
  readAs(
    userId,
    `select id, stage, contact_ids, signed_on::text, signature_evidence, lost_reason
     from public.deals order by id`,
  );

const timelineOf = async (deal_id: number) => {
  const { structuredContent } = await openTool<Timeline>(
    readTimeline,
    poolOf(database),
    COLLEAGUE,
  )({ deal_id });
  return structuredContent!.entries;
};

const auditOf = (dealId: number) =>
  rowsOf(
    `select operation, reason, actor_type, actor_id from public.crm_audit_events
     where entity_type = 'deals' and entity_id = $1 order by id`,
    [dealId],
  );

const openGroupDeal = async () => {
  const ada = await manage(interest(ADA));
  const bo = await manage(interest(BO));
  await manage(link(ada.deal_id, BO, bo.deal_id));
  return ada.deal_id;
};

describe("manage_opportunity", () => {
  it("keeps one group agreement from first interest to signature", async () => {
    const agentPrincipal = derivePrincipal(
      { userId: AGENT, client: "mcp" },
      {
        kind: "agent",
        userId: AGENT,
        agentId: "synthetic-agent",
        status: "active",
        scopes: ["crm:read", "crm:edit"],
      },
    );
    if (!agentPrincipal.ok) throw new Error(agentPrincipal.denial.code);
    const agentClaims = claimsForPrincipal({}, agentPrincipal.principal);
    const adaInterest = interest(ADA);

    const first = await manage(adaInterest);
    const replay = await manage(adaInterest);
    const second = await manage(interest(BO));
    const linking = link(first.deal_id, BO, second.deal_id);
    const linked = await manage(linking);
    const linkReplay = await manage(linking);

    const group = { id: first.deal_id, contact_ids: [ADA, BO] };
    expect(first).toEqual({
      deal_id: expect.any(Number),
      stage: "initial",
      event_id: expect.any(Number),
      replayed: false,
    });
    expect(replay).toEqual({ ...first, replayed: true });
    expect(second.deal_id).not.toBe(first.deal_id);
    expect(linked).toEqual({
      deal_id: first.deal_id,
      stage: "initial",
      event_id: null,
      replayed: false,
    });
    expect(linkReplay).toEqual({ ...linked, replayed: true });
    expect(await visibleDeals()).toMatchObject([
      { ...group, stage: "initial" },
    ]);
    expect(await timelineOf(first.deal_id)).toMatchObject([
      { id: first.event_id, provider_id: ADA, actor_id: MEMBER },
      { id: second.event_id, provider_id: BO, actor_id: MEMBER },
    ]);

    const discussed = await manage(
      move(first.deal_id, "initial", "in-discussion"),
      AGENT,
      agentClaims,
    );

    expect(discussed).toEqual({ ...linked, stage: "in-discussion" });
    expect(await visibleDeals()).toMatchObject([
      { ...group, stage: "in-discussion" },
    ]);

    const won = await manage(
      move(first.deal_id, "in-discussion", "won", SIGNED),
    );

    expect(won).toEqual({ ...linked, stage: "won" });
    expect(await visibleDeals()).toMatchObject([
      { ...group, stage: "won", ...SIGNED },
    ]);
    expect((await auditOf(first.deal_id)).slice(-2)).toEqual([
      {
        operation: "update",
        reason: "deal_stage_change",
        actor_type: "agent",
        actor_id: AGENT,
      },
      {
        operation: "update",
        reason: "deal_stage_change",
        actor_type: "human",
        actor_id: MEMBER,
      },
    ]);
  });

  it("closes an independent agreement as Lost", async () => {
    const group = await openGroupDeal();
    const [groupBefore] = await visibleDeals();

    const { deal_id } = await manage(interest(CY));
    const lost = await manage(
      move(deal_id, "initial", "lost", { lost_reason: "Chose another vendor" }),
    );

    expect(deal_id).not.toBe(group);
    expect(lost.stage).toBe("lost");
    expect(await visibleDeals()).toEqual([
      groupBefore,
      expect.objectContaining({
        id: deal_id,
        stage: "lost",
        contact_ids: [CY],
        lost_reason: "Chose another vendor",
      }),
    ]);
  });

  it("splits a doctor who decides alone into a deal that can be Lost", async () => {
    const group = await openGroupDeal();
    const splitting = split(group, BO);

    const own = await manage(splitting);
    const replay = await manage(splitting);
    await manage(
      move(own.deal_id, "initial", "lost", { lost_reason: "No budget" }),
    );

    expect(own).toMatchObject({ stage: "initial", replayed: false });
    expect(replay).toEqual({ ...own, replayed: true });
    expect(await visibleDeals()).toMatchObject([
      { id: group, stage: "initial", contact_ids: [ADA] },
      { id: own.deal_id, stage: "lost", contact_ids: [BO] },
    ]);
  });

  it.each([
    ["without any evidence", {}],
    ["without a date", { ...SIGNED, signed_on: undefined }],
    ["without evidence text", { ...SIGNED, signature_evidence: undefined }],
    ["with blank evidence", { ...SIGNED, signature_evidence: " \n" }],
    ["with a future date", { ...SIGNED, signed_on: "2099-01-01" }],
  ])("refuses an unsigned win %s", async (_label, evidence) => {
    const deal = await openGroupDeal();
    await manage(move(deal, "initial", "in-discussion"));

    const message = await refuse(move(deal, "in-discussion", "won", evidence));

    expect(message).toContain("nothing was written");
    expect(message).toMatch(/signed_on.*signature_evidence/);
  });

  it.each([
    ["a no-break space", "\u00a0"],
    ["a zero-width space", "\u200b"],
    ["mixed invisible characters", " \u200b\u2800\u3164\ufeff\n"],
  ])("refuses to close a deal on %s alone", async (_label, invisible) => {
    const deal = await openGroupDeal();
    const lost = await refuse(
      move(deal, "initial", "lost", { lost_reason: invisible }),
    );
    await manage(move(deal, "initial", "in-discussion"));
    const won = await refuse(
      move(deal, "in-discussion", "won", {
        ...SIGNED,
        signature_evidence: invisible,
      }),
    );

    expect(lost).toContain("lost_reason");
    expect(won).toContain("signature_evidence");
  });

  it("closes a deal on visible text that holds invisible characters", async () => {
    const deal = await openGroupDeal();
    const signature_evidence = "Signed\u00a0copy on\u200b file";
    await manage(move(deal, "initial", "in-discussion"));

    await manage(
      move(deal, "in-discussion", "won", { ...SIGNED, signature_evidence }),
    );

    expect(await visibleDeals()).toMatchObject([
      { id: deal, stage: "won", signature_evidence },
    ]);
  });

  it("opens no deal from interest with an invisible summary", async () => {
    expect(await refuse(interest(ADA, { summary: "\u200b" }))).toContain(
      "summary",
    );
  });

  it("refuses a loss without a reason", async () => {
    const deal = await openGroupDeal();

    expect(await refuse(move(deal, "initial", "lost"))).toContain(
      "lost_reason",
    );
  });

  it("depends on the stage trigger to refuse an unsigned win", async () => {
    const deal = await openGroupDeal();
    await manage(move(deal, "initial", "in-discussion"));
    const unsigned = move(deal, "in-discussion", "won");
    await refuse(unsigned);

    await database.exec(
      "alter table public.deals disable trigger zza_enforce_deal_stage",
    );
    try {
      expect(await manage(unsigned)).toMatchObject({ stage: "won" });
    } finally {
      await database.exec(
        "alter table public.deals enable trigger zza_enforce_deal_stage",
      );
    }
  });

  it("refuses to skip the discussion or reopen a closed deal", async () => {
    const deal = await openGroupDeal();

    expect(await refuse(move(deal, "initial", "won", SIGNED))).toContain(
      "in-discussion",
    );
    await manage(move(deal, "initial", "lost", { lost_reason: "No budget" }));
    expect(await refuse(move(deal, "lost", "in-discussion"))).toContain(
      "closed",
    );
  });

  it("refuses a stale move and names the current stage", async () => {
    const deal = await openGroupDeal();
    await manage(move(deal, "initial", "in-discussion"), COLLEAGUE);

    const message = await refuse(
      move(deal, "initial", "lost", { lost_reason: "No reply" }),
    );

    expect(message).toContain(`deal ${deal} is now in stage in-discussion`);
  });

  it("replays an identical move that a colleague already made", async () => {
    const deal = await openGroupDeal();
    await manage(move(deal, "initial", "in-discussion"), COLLEAGUE);

    expect(await manage(move(deal, "initial", "in-discussion"))).toMatchObject({
      stage: "in-discussion",
      replayed: true,
    });
  });

  it("replays a move after the deal closed", async () => {
    const deal = await openGroupDeal();
    const discussion = move(deal, "initial", "in-discussion");
    await manage(discussion);
    await manage(move(deal, "in-discussion", "won", SIGNED));
    const before = await storedState();

    const replay = await manage(discussion);

    expect(replay).toEqual({
      deal_id: deal,
      stage: "won",
      event_id: null,
      replayed: true,
    });
    expect(await storedState()).toEqual(before);
  });

  it("move_stage to won opens one customer setup and replays without a duplicate", async () => {
    const deal = await openGroupDeal();
    await manage(move(deal, "initial", "in-discussion"));
    const win = move(deal, "in-discussion", "won", SIGNED);

    const won = await manage(win);
    const replay = await manage(win);

    expect(won).toMatchObject({ stage: "won", replayed: false });
    expect(replay).toEqual({ ...won, replayed: true });
    expect(
      await readAs(
        MEMBER,
        `select setup.status, task.type, task.contact_id, task.done_date, owner.user_id
         from public.crm_customer_setups setup
         left join public.tasks task on task.id = setup.followup_task_id
         left join public.sales owner on owner.id = task.sales_id
         where setup.deal_id = $1`,
        [deal],
      ),
    ).toEqual([
      {
        status: "open",
        type: "follow-up",
        contact_id: ADA,
        done_date: null,
        user_id: MEMBER,
      },
    ]);
    expect(
      await readAs(MEMBER, "select id from public.tasks where deal_id = $1", [
        deal,
      ]),
    ).toHaveLength(1);
  });

  it("replays interest on the deal that its provider was moved to", async () => {
    const ada = await manage(interest(ADA));
    const boInterest = interest(BO);
    const bo = await manage(boInterest);
    await manage(link(ada.deal_id, BO, bo.deal_id));

    expect(await manage(boInterest)).toEqual({
      ...bo,
      deal_id: ada.deal_id,
      replayed: true,
    });
  });

  it.each([
    ["an outbound email", { channel: "email", direction: "outbound" }],
    ["an outbound note", { channel: "note", direction: "outbound" }],
  ])("opens no deal from %s", async (_label, contact) => {
    expect(await refuse(interest(ADA, contact))).toContain("log_activity");
  });

  it.each([
    ["interest that names no kind", interest(ADA, { interest: undefined })],
    ["a create operation", request({ type: "create", provider_id: ADA })],
    ["a forged stage on interest", interest(ADA, { stage: "won", ...SIGNED })],
    ["a forged actor", { ...link(HIDDEN_DEAL, ADA), actor_id: COLLEAGUE }],
  ])("opens no deal for %s", async (_label, input) => {
    const before = await storedState();

    await expect(call(input)).rejects.toThrow();

    expect(await storedState()).toEqual(before);
  });

  it("asks which deal the interest is about when several are open", async () => {
    const first = await manage(interest(ADA, { organization_id: PRACTICE }));
    await manage(interest(ADA, { organization_id: OTHER_PRACTICE }));

    expect(await refuse(interest(ADA))).toContain("deal_id");
    expect(
      await manage(interest(ADA, { deal_id: first.deal_id })),
    ).toMatchObject({ deal_id: first.deal_id, replayed: false });
  });

  it("refuses interest on a deal that the provider is not on", async () => {
    const { deal_id } = await manage(interest(ADA));

    expect(await refuse(interest(BO, { deal_id }))).toContain(
      "link_participant",
    );
  });

  it("refuses fresh interest on a closed deal but replays earlier interest", async () => {
    const earlier = interest(ADA);
    const first = await manage(earlier);
    const named = interest(ADA, { deal_id: first.deal_id });
    const second = await manage(named);
    await manage(
      move(first.deal_id, "initial", "lost", { lost_reason: "No budget" }),
      COLLEAGUE,
    );
    const accepted = {
      interest: "meeting_accepted",
      occurred_at: "2026-01-03T09:00:00Z",
    };

    const message = await refuse(
      interest(ADA, { ...accepted, deal_id: first.deal_id }),
    );

    expect(message).toContain(`Deal ${first.deal_id} is closed or archived`);
    expect(message).toContain("Leave out deal_id");
    for (const [input, answer] of [
      [earlier, first],
      [named, second],
    ] as const) {
      expect(await manage(input)).toEqual({
        ...answer,
        stage: "lost",
        replayed: true,
      });
    }
    const fresh = await manage(interest(ADA, accepted));
    expect(fresh).toMatchObject({ stage: "initial", replayed: false });
    expect(fresh.deal_id).not.toBe(first.deal_id);
  });

  it.each([
    [
      "won",
      "stage = 'won', signed_on = '2026-01-05', signature_evidence = 'Signed copy on file'",
    ],
    ["archived", "archived_at = now()"],
  ])("refuses fresh interest on a deal that is %s", async (_label, change) => {
    const { deal_id } = await manage(interest(ADA));
    await manage(move(deal_id, "initial", "in-discussion"));
    await database.exec(
      `update public.deals set ${change} where id = ${deal_id}`,
    );

    expect(await refuse(interest(ADA, { deal_id }))).toContain(
      "Leave out deal_id",
    );
  });

  it("asks for from_deal_id before it merges two open deals", async () => {
    const ada = await manage(interest(ADA));
    await manage(interest(BO));

    expect(await refuse(link(ada.deal_id, BO))).toContain("from_deal_id");
  });

  it("refuses participants that cannot be moved", async () => {
    const { deal_id } = await manage(interest(ADA));

    expect(await refuse(split(deal_id, ADA))).toContain("only participant");
    expect(await refuse(split(deal_id, BO))).toContain("not on the deal");
    await manage(
      move(deal_id, "initial", "lost", { lost_reason: "No budget" }),
    );
    expect(await refuse(link(deal_id, BO))).toContain("closed or archived");
  });

  it("does not name a provider from a shared practice phone", async () => {
    const message = await refuse(
      interest(ADA, {
        matched_channel: { kind: "phone", value: OFFICE_PHONE },
      }),
    );

    expect(message).toContain(`does not identify provider ${ADA}`);
  });

  it.each([
    ["log_interest", () => interest(ADA), { provider_id: BO }],
    [
      "move_stage",
      (deal: number) => move(deal, "initial", "in-discussion"),
      { stage: "lost", lost_reason: "No budget" },
    ],
  ])(
    "refuses a reused request_key with other %s input",
    async (_type, build, change) => {
      const { deal_id } = await manage(interest(CY));
      const input = build(deal_id);
      await manage(input);

      const message = await refuse({
        ...input,
        operation: { ...input.operation, ...change },
      });

      expect(message).toContain("already used with other input");
    },
  );

  it("does not mark an activity of log_activity as interest", async () => {
    const input = interest(ADA);
    const {
      type: _type,
      interest: _interest,
      ...touch
    } = input.operation as Record<string, unknown>;
    const logTouch = (request_key: string) =>
      openTool<LoggedActivity>(
        logActivity,
        poolOf(database),
        MEMBER,
      )({ ...touch, request_key });
    const same = await logTouch(input.request_key);
    const prefixed = await logTouch(`interest:${input.request_key}`);

    const { event_id } = await manage(input);

    expect([
      same.structuredContent?.event_id,
      prefixed.structuredContent?.event_id,
    ]).not.toContain(event_id);
    expect(
      await rowsOf(
        "select id from public.crm_activity_events where interest is not null",
      ),
    ).toEqual([{ id: event_id }]);
  });

  it("does not replay a deal that was deleted", async () => {
    const interested = interest(ADA);
    const { deal_id } = await manage(interested);
    const moved = move(deal_id, "initial", "in-discussion");
    await manage(moved);
    await database.query("delete from public.deals where id = $1", [deal_id]);

    for (const input of [interested, moved]) {
      expect(await refuse(input)).toContain("already used, but its deal");
    }
  });

  it.each([
    ["interest", (id: number) => interest(ADA, { deal_id: id }), HIDDEN_DEAL],
    [
      "a move",
      (id: number) => move(id, "initial", "in-discussion"),
      HIDDEN_DEAL,
    ],
    ["a link", (id: number) => link(id, ADA), HIDDEN_DEAL],
    ["a split", (id: number) => split(id, ADA), HIDDEN_DEAL],
    ["a provider", (id: number) => interest(id), HIDDEN_PROVIDER],
  ])(
    "answers another run's record like a missing one for %s",
    async (_label, build, hiddenId) => {
      const hidden = await refuse(build(hiddenId));
      const missing = await refuse(build(MISSING));

      expect(hidden).toContain("was not found, or you cannot access it");
      expect(hidden.replace(String(hiddenId), "ID")).toBe(
        missing.replace(String(MISSING), "ID"),
      );
    },
  );

  it.each([
    ["signature_evidence", "won"],
    ["lost_reason", "lost"],
  ])(
    "refuses patient details in %s without repeating them",
    async (field, stage) => {
      const deal = await openGroupDeal();
      await manage(move(deal, "initial", "in-discussion"));

      const message = await refuse(
        move(deal, "in-discussion", stage, {
          ...(stage === "won" && SIGNED),
          [field]: "Patient name: Synthetic Person",
        }),
      );

      expect(message).toContain("Remove the patient detail");
      expect(`${message}\n${logged.join("\n")}`).not.toContain(
        "Synthetic Person",
      );
    },
  );

  it("hides database details and the input when the write fails", async () => {
    const failing: SqlPool = {
      connect: async () => {
        throw new Error("connection to synthetic-host refused");
      },
    };

    const { content, isError } = await openTool(
      manageOpportunity,
      failing,
      MEMBER,
    )(interest(ADA, { summary: "Private summary" }));

    expect(isError).toBe(true);
    expect(content[0].text).toContain("Try again with the same request_key");
    expect(content[0].text).not.toContain("synthetic-host");
    expect(logged.join("\n")).toContain("synthetic-host");
    expect(logged.join("\n")).not.toContain("Private summary");
  });
});

import type { PGlite } from "@electric-sql/pglite";
import { derivePrincipal } from "../../_shared/principal.ts";
import { claimsForPrincipal } from "../rlsPostgres.ts";
import { createTestDatabase, openTool, poolOf } from "../testDatabase.ts";
import {
  prepareOutreach,
  readOutreachDraft,
  type OutreachDraft,
  type PreparedOutreach,
} from "./prepareOutreach.ts";

const AGENT = "00000000-0000-4000-8000-000000000001";
const COLLEAGUE = "00000000-0000-4000-8000-000000000002";
const APPROVER = "00000000-0000-4000-8000-000000000003";
const OTHER_RUN_MEMBER = "00000000-0000-4000-8000-000000000004";

const PRACTICE = 901;
const ADA = 911;
const BO = 912;
const CY = 913;
const HIDDEN_PROVIDER = 919;
const HIDDEN_PRACTICE = 909;
const HIDDEN_DEAL = 929;
const MISSING = 999_999;
const OFFICE_EMAIL = "office@example.invalid";

const FIXTURES = `
  alter table auth.users
    add column raw_app_meta_data jsonb,
    add column banned_until timestamptz,
    add column deleted_at timestamptz;
  insert into auth.users (id, email, is_sso_user, raw_app_meta_data) values
    ('${AGENT}', 'agent@example.invalid', false, '{"crm_role":"agent"}'),
    ('${COLLEAGUE}', 'colleague@example.invalid', true, '{}'),
    ('${APPROVER}', 'approver@example.invalid', true, '{"crm_role":"approver"}'),
    ('${OTHER_RUN_MEMBER}', 'other@example.invalid', true, '{}');
  insert into public.fixture_runs (run_id) values ('other-run');
  update public.sales set fixture_run_id = 'other-run' where user_id = '${OTHER_RUN_MEMBER}';
  insert into public.companies (id, name, fixture_run_id) values
    (${PRACTICE}, 'Harbor Surgical', null), (${HIDDEN_PRACTICE}, 'Hidden', 'other-run');
  insert into public.contacts (id, first_name, company_id, fixture_run_id) values
    (${ADA}, 'Ada', ${PRACTICE}, null),
    (${BO}, 'Bo', ${PRACTICE}, null),
    (${CY}, 'Cy', null, null),
    (${HIDDEN_PROVIDER}, 'Hidden', null, 'other-run');
  insert into public.deals (id, name, stage, fixture_run_id)
    values (${HIDDEN_DEAL}, 'Hidden deal', 'initial', 'other-run');
  insert into public.contact_channels (contact_id, company_id, kind, value) values
    (${ADA}, null, 'email', 'ada@example.invalid'),
    (${ADA}, null, 'phone', '555-010-1000'),
    (${CY}, null, 'email', 'cy@example.invalid'),
    (null, ${PRACTICE}, 'email', '${OFFICE_EMAIL}');
`;

const OUTREACH_TABLES = [
  "crm_outreach_approval_decisions",
  "crm_outreach_draft_recipients",
  "crm_outreach_draft_revisions",
  "crm_outreach_drafts",
];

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
    set session_replication_role = replica;
    update public.crm_outreach_drafts set current_revision_id = null, current_revision_number = 0;
    ${OUTREACH_TABLES.map((table) => `delete from public.${table};`).join("\n")}
    delete from public.contact_restrictions;
    delete from public.crm_request_keys;
    reset session_replication_role;
  `);
});

afterEach(() => {
  vi.restoreAllMocks();
});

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
const AGENT_CLAIMS = claimsForPrincipal({}, agentPrincipal.principal);
const claimsOf = (userId: string) => (userId === AGENT ? AGENT_CLAIMS : {});

const email = (provider_id: number, overrides: object = {}) => ({
  provider_id,
  recipient_address:
    provider_id === CY ? "cy@example.invalid" : "ada@example.invalid",
  subject: "Billing support",
  body: "May we show you how we help practices?",
  ...overrides,
});

const viaOffice = (provider_id: number) =>
  email(provider_id, {
    channel_scope: "shared",
    organization_id: PRACTICE,
    recipient_address: OFFICE_EMAIL,
  });

const request = (operation: object) => ({
  request_key: `synthetic-${(keyCount += 1)}`,
  operation,
});

const create = (recipients: object[], overrides: object = {}) =>
  request({ type: "create_draft", recipients, ...overrides });

const revise = (
  { draft_id, revision_id }: PreparedOutreach,
  recipients: object[],
) =>
  request({
    type: "revise_draft",
    draft_id,
    expected_revision_id: revision_id,
    recipients,
  });

const callPrepare = (input: object, userId = AGENT) =>
  openTool<PreparedOutreach>(
    prepareOutreach,
    poolOf(database),
    userId,
    claimsOf(userId),
  )(input);

const callRead = (input: object, userId = COLLEAGUE) =>
  openTool<OutreachDraft>(
    readOutreachDraft,
    poolOf(database),
    userId,
    claimsOf(userId),
  )(input);

async function answerOf<Output>(
  call: ReturnType<typeof callPrepare | typeof callRead>,
) {
  const { content, structuredContent, isError } = await call;
  expect(isError, `${content[0].text}\n${logged.join("\n")}`).toBeUndefined();
  expect(JSON.parse(content[0].text)).toEqual(structuredContent);
  return structuredContent as Output;
}

const prepare = (...args: Parameters<typeof callPrepare>) =>
  answerOf<PreparedOutreach>(callPrepare(...args));
const read = (...args: Parameters<typeof callRead>) =>
  answerOf<OutreachDraft>(callRead(...args));

const storedState = () =>
  Promise.all(
    [
      ...OUTREACH_TABLES.map((table) => `public.${table}`),
      "public.crm_request_keys",
      "public.sales",
      "auth.users",
      "public.crm_audit_events",
    ].map(
      async (table) =>
        (await database.query(`select * from ${table} order by 1, 2, 3`)).rows,
    ),
  );

async function refuse(...args: Parameters<typeof callPrepare>) {
  const before = await storedState();
  const { content, structuredContent, isError } = await callPrepare(...args);
  expect(isError).toBe(true);
  expect(structuredContent).toBeUndefined();
  expect(await storedState()).toEqual(before);
  expect(content[0].text).toContain("nothing was written");
  return content[0].text;
}

const runAs = (userId: string, sql: string, params: unknown[] = []) =>
  database.transaction(async (transaction) => {
    await transaction.query(
      "select set_config('request.jwt.claims', $1, true)",
      [
        JSON.stringify({
          ...claimsOf(userId),
          role: "authenticated",
          sub: userId,
        }),
      ],
    );
    await transaction.exec("set local role authenticated");
    return transaction.query(sql, params);
  });

const decide = (
  { draft_id, revision_id, content_hash }: PreparedOutreach,
  decision: "approved" | "rejected",
  reason: string | null = null,
  userId = APPROVER,
) =>
  runAs(userId, "select public.decide_outreach_draft($1, $2, $3, $4, $5)", [
    draft_id,
    revision_id,
    content_hash,
    decision,
    reason,
  ]);

const restrict = (provider_id: number, reason_code: string) =>
  runAs(
    COLLEAGUE,
    "insert into public.contact_restrictions (contact_id, source, reason_code) values ($1, 'manual', $2)",
    [provider_id, reason_code],
  );

describe("prepare_outreach and read_outreach_draft", () => {
  it("creates, revises and retrieves an individual draft", async () => {
    const first = await prepare(create([email(ADA)]));
    const second = await prepare(
      revise(first, [email(ADA, { body: "Shorter note." })]),
      COLLEAGUE,
    );
    const current = await read({ draft_id: first.draft_id });
    const earlier = await read({
      draft_id: first.draft_id,
      revision_id: first.revision_id,
    });

    expect(first).toEqual({
      draft_id: expect.any(Number),
      channel: "email",
      revision_id: expect.any(Number),
      revision_number: 1,
      parent_revision_id: null,
      current_revision_id: first.revision_id,
      content_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
      recipient_count: 1,
      approval: {
        state: "pending",
        revision_id: first.revision_id,
        content_hash: first.content_hash,
        is_current: true,
        is_approved_current: false,
        decision_id: null,
        decided_at: null,
        decider_user_id: null,
        reason: null,
      },
      has_restrictions: false,
      recipient_restrictions: [],
      replayed: false,
    });
    expect(second).toMatchObject({
      draft_id: first.draft_id,
      revision_number: 2,
      parent_revision_id: first.revision_id,
    });
    expect(second.content_hash).not.toBe(first.content_hash);
    expect(current).toMatchObject({
      revision_id: second.revision_id,
      content_hash: second.content_hash,
      prepared_by: { actor_type: "human", actor_id: COLLEAGUE },
      recipients: [{ provider_id: ADA, body: "Shorter note." }],
    });
    expect(earlier).toMatchObject({
      revision_id: first.revision_id,
      current_revision_id: second.revision_id,
      prepared_by: {
        actor_type: "agent",
        actor_id: AGENT,
        actor_sales_id: expect.any(Number),
      },
      approval: { state: "pending", is_current: false },
      recipients: [email(ADA)],
    });
  });

  it("keeps the exact recipients and content of a batch", async () => {
    const { draft_id, recipient_count } = await prepare(
      create([email(CY, { body: "Unsubscribe any time." }), viaOffice(BO)]),
    );
    const { recipients } = await read({ draft_id });

    const clear = {
      deal_id: null,
      eligible: true,
      restrictions: [],
      contact_restriction_codes: [],
    };
    expect(recipient_count).toBe(2);
    expect(recipients).toEqual([
      { ...viaOffice(BO), ...clear },
      {
        ...email(CY, { body: "Unsubscribe any time." }),
        ...clear,
        channel_scope: "direct",
        organization_id: null,
      },
    ]);
  });

  it("prepares a text draft", async () => {
    const message = {
      provider_id: ADA,
      recipient_address: "(555) 010-1000",
      body: "May we call you?",
    };

    const { draft_id } = await prepare(create([message], { channel: "text" }));

    expect(await read({ draft_id })).toMatchObject({
      channel: "text",
      recipients: [{ ...message, subject: null, eligible: true }],
    });
  });

  it("replays a retry, even after a newer revision", async () => {
    const creating = create([email(ADA)]);
    const first = await prepare(creating);
    const revising = revise(first, [email(ADA, { body: "Second" })]);
    const second = await prepare(revising);
    const third = await prepare(
      revise(second, [email(ADA, { body: "Third" })]),
    );
    const before = await storedState();

    const createReplay = await prepare(creating);
    const reviseReplay = await prepare(revising);

    const superseded = {
      current_revision_id: third.revision_id,
      replayed: true,
    };
    expect(createReplay).toMatchObject({
      revision_id: first.revision_id,
      approval: { is_current: false },
      ...superseded,
    });
    expect(reviseReplay).toMatchObject({
      revision_id: second.revision_id,
      ...superseded,
    });
    expect(await storedState()).toEqual(before);
    expect(
      await refuse({ ...creating, operation: create([email(CY)]).operation }),
    ).toContain("request_key was already used with other input");
  });

  it("reads the decision on the exact version", async () => {
    const approved = await prepare(create([email(ADA)]));
    const rejected = await prepare(create([email(CY)]));
    await decide(approved, "approved");
    await decide(rejected, "rejected", "Too long for a first note");

    const states = [
      (await read({ draft_id: approved.draft_id }, AGENT)).approval,
      (await read({ draft_id: rejected.draft_id }, AGENT)).approval,
    ];

    const decided = {
      decision_id: expect.any(Number),
      decided_at: expect.stringMatching(/^\d{4}-.*Z$/),
      decider_user_id: APPROVER,
      is_current: true,
    };
    expect(states).toEqual([
      {
        ...decided,
        state: "approved",
        revision_id: approved.revision_id,
        content_hash: approved.content_hash,
        is_approved_current: true,
        reason: null,
      },
      {
        ...decided,
        state: "rejected",
        revision_id: rejected.revision_id,
        content_hash: rejected.content_hash,
        is_approved_current: false,
        reason: "Too long for a first note",
      },
    ]);
  });

  it("shows restrictions added after drafting without naming another provider", async () => {
    const { draft_id } = await prepare(
      create([
        viaOffice(BO),
        email(CY, { recipient_address: "old@example.invalid" }),
      ]),
    );
    await restrict(ADA, "legal");
    const shared = await read({ draft_id });
    await restrict(BO, "requested");
    const own = await read({ draft_id });
    const written = await prepare(create([viaOffice(BO)]));

    const unreachable = {
      provider_id: CY,
      eligible: false,
      restrictions: ["channel_unreachable"],
      contact_restriction_codes: [],
    };
    const restricted = {
      provider_id: BO,
      restrictions: ["contact_restricted", "channel_restricted"],
      contact_restriction_codes: ["requested"],
    };
    expect(shared.recipients).toMatchObject([
      {
        provider_id: BO,
        eligible: false,
        restrictions: ["channel_restricted"],
        contact_restriction_codes: [],
      },
      unreachable,
    ]);
    expect(JSON.stringify(shared.recipients)).not.toMatch(/legal|911/);
    expect(own).toMatchObject({
      has_restrictions: true,
      recipients: [{ ...restricted, eligible: false }, unreachable],
    });
    expect(written.recipient_restrictions).toEqual([restricted]);
  });

  it.each([
    ["patient details", "Patient name: Synthetic Person", "patient detail"],
    ["dispute details", "Claim number 99887766", "dispute detail"],
    ["raw mail", "Subject: Synthetic\nhello", "raw mail"],
    ["an attachment", "See synthetic-file.pdf", "attachment"],
    ["a quoted thread", "> synthetic quote", "quoted mail"],
    [
      "a reply line with a nonbreaking space",
      "Synthetic draft.\n\nOn Tue, Example\u00a0wrote:\nSynthetic prior note.",
      "quoted mail",
    ],
    [
      "a quote after a Unicode line separator",
      "Synthetic draft.\u2028> synthetic quote",
      "quoted mail",
    ],
    [
      "a forwarded message",
      "---------- Forwarded message ----------",
      "quoted mail",
    ],
    ["an expanded patient label", "pt acct: 7788", "patient or dispute"],
    ["invisible text only", "\u200b", "visible text"],
  ])("refuses %s without echoing it", async (_label, body, reason) => {
    const message = await refuse(create([email(ADA, { body })]));

    expect(message).toContain(reason);
    expect(`${message}\n${logged.join("\n")}`).not.toContain(body);
  });

  it("refuses quoted mail in a subject and in a revision", async () => {
    const quote = "On Tue, Example\u00a0wrote:";
    const draft = await prepare(create([email(ADA)]));

    const messages = [
      await refuse(create([email(ADA, { subject: quote })])),
      await refuse(revise(draft, [email(ADA, { body: quote })])),
    ];

    for (const message of messages) expect(message).toContain("quoted mail");
  });

  it("keeps unsubscribe wording in a draft", async () => {
    const body = "On Tuesday I wrote to you. Reply STOP to unsubscribe.";

    const { draft_id } = await prepare(create([email(ADA, { body })]));

    expect((await read({ draft_id })).recipients).toMatchObject([{ body }]);
  });

  it.each([
    ["an email without a subject", {}, { subject: undefined }],
    ["a phone number for an email", {}, { recipient_address: "555-010-1000" }],
    [
      "a text with a subject",
      { channel: "text" },
      { recipient_address: "555-010-1000" },
    ],
    [
      "a text above 1000 characters",
      { channel: "text" },
      {
        recipient_address: "555-010-1000",
        subject: undefined,
        body: "a".repeat(1001),
      },
    ],
  ])("refuses %s", async (_label, draft, overrides) => {
    const message = await refuse(create([email(ADA, overrides)], draft));

    expect(message).toContain(`Recipient with provider_id ${ADA}`);
  });

  it("answers the same for a missing and a hidden record", async () => {
    const hidden = await prepare(
      create([email(HIDDEN_PROVIDER)]),
      OTHER_RUN_MEMBER,
    );
    const mine = await prepare(create([email(ADA)]));
    const missing = { ...hidden, draft_id: MISSING, revision_id: MISSING };
    const textOf = async (input: object) => (await callRead(input)).content;

    const reads = await Promise.all([
      textOf({ draft_id: MISSING }),
      textOf({ draft_id: hidden.draft_id }),
      textOf({ draft_id: mine.draft_id, revision_id: hidden.revision_id }),
    ]);
    const revisions = [
      await refuse(revise(missing, [email(ADA)])),
      await refuse(revise(hidden, [email(ADA)])),
    ];

    expect(new Set(reads.map(([{ text }]) => text))).toEqual(
      new Set([expect.stringContaining("was not found")]),
    );
    expect(new Set(revisions).size).toBe(1);
    for (const [hiddenId, targetOf] of [
      [HIDDEN_PROVIDER, (id: number) => email(id)],
      [
        HIDDEN_PRACTICE,
        (id: number) => ({ ...viaOffice(ADA), organization_id: id }),
      ],
      [HIDDEN_DEAL, (id: number) => email(ADA, { deal_id: id })],
    ] as const) {
      const messages = [
        await refuse(create([targetOf(hiddenId)])),
        await refuse(create([targetOf(MISSING)])),
      ];
      expect(messages[0]).toContain("was not found");
      expect(messages[0].replace(`${hiddenId}`, `${MISSING}`)).toBe(
        messages[1],
      );
    }
  });
});

describe("outreach authority boundary", () => {
  it.each([
    ...["approve_draft", "reject_draft", "send_draft", "set_approver"].map(
      (type) => [`operation ${type}`, { type }],
    ),
    ["operation reuse_revision", { type: "reuse_revision", revision_id: 1 }],
    ["a decision", { decision: "approved" }],
    ["an approved flag", { approved: true }],
    ["a send flag", { send: true }],
    ["an approver", { approver_id: 1 }],
    ["a reused revision", { reuse_revision_id: 1 }],
    ["an approved recipient", { recipients: [email(ADA, { approved: true })] }],
  ])("does not accept %s", async (_label, change) => {
    const before = await storedState();

    await expect(callPrepare(create([email(ADA)], change))).rejects.toThrow(
      /Unrecognized key|Invalid input|discriminator/,
    );

    expect(await storedState()).toEqual(before);
  });

  it("gives an agent no way to decide or to change a draft or approver", async () => {
    const draft = await prepare(create([email(ADA)]), COLLEAGUE);
    const before = await storedState();

    await expect(decide(draft, "approved", null, AGENT)).rejects.toMatchObject({
      code: "42501",
      hint: "crm_approval_forbidden",
    });
    for (const sql of [
      `insert into public.crm_outreach_approval_decisions
         (draft_id, revision_id, content_hash, recipient_count, decision, decided_at, decider_user_id, decider_sales_id)
       values (${draft.draft_id}, ${draft.revision_id}, '${draft.content_hash}', 1, 'approved', now(), '${APPROVER}', 1)`,
      "update public.crm_outreach_drafts set current_revision_number = 9",
      "update public.crm_outreach_draft_recipients set body = 'Changed'",
      `update auth.users set raw_app_meta_data = '{"crm_role":"approver"}'`,
    ]) {
      await expect(runAs(AGENT, sql)).rejects.toMatchObject({ code: "42501" });
    }

    expect(await storedState()).toEqual(before);
  });

  it("never carries an approval over to another revision", async () => {
    const first = await prepare(create([email(ADA)]));
    await decide(first, "approved");

    const second = await prepare(
      revise(first, [email(ADA, { body: "Changed" })]),
    );
    const restored = await prepare(revise(second, [email(ADA)]));
    const stale = await refuse(revise(first, [email(ADA, { body: "Late" })]));
    const old = await read({
      draft_id: first.draft_id,
      revision_id: first.revision_id,
    });

    const pending = {
      state: "pending",
      is_current: true,
      is_approved_current: false,
      decision_id: null,
    };
    expect(second.approval).toMatchObject(pending);
    expect(restored.approval).toMatchObject(pending);
    expect(restored.content_hash).toBe(first.content_hash);
    expect(restored.revision_id).not.toBe(first.revision_id);
    expect(stale).toContain("newer revision");
    expect(old.approval).toMatchObject({
      state: "approved",
      is_current: false,
      is_approved_current: false,
    });
  });

  it("would reuse an approval if the draft head could move back (negative control)", async () => {
    const first = await prepare(create([email(ADA)]));
    await decide(first, "approved");
    await prepare(revise(first, [email(ADA, { body: "Changed" })]));
    const rewind = () =>
      database.query(
        "update public.crm_outreach_drafts set current_revision_id = $1, current_revision_number = 1 where id = $2",
        [first.revision_id, first.draft_id],
      );
    const approvalOf = async () =>
      (await read({ draft_id: first.draft_id })).approval;

    await expect(rewind()).rejects.toMatchObject({ code: "42501" });
    const guarded = await approvalOf();
    await database.exec(
      "alter table public.crm_outreach_drafts disable trigger user",
    );
    try {
      await rewind();
    } finally {
      await database.exec(
        "alter table public.crm_outreach_drafts enable trigger user",
      );
    }

    expect(guarded.is_approved_current).toBe(false);
    expect((await approvalOf()).is_approved_current).toBe(true);
  });
});

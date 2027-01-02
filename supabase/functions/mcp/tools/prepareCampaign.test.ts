import { createHash } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { derivePrincipal } from "../../_shared/principal.ts";
import {
  FORBIDDEN_CAMPAIGN_TOOL_NAMES,
  registerCrmTools,
} from "../registry.ts";
import { claimsForPrincipal, createRlsPostgres } from "../rlsPostgres.ts";
import { createTestDatabase, openTool, poolOf } from "../testDatabase.ts";
import { CRM_TOOLS } from "./index.ts";
import {
  prepareCampaign,
  previewCampaignAudience,
  readCampaign,
  type AudiencePreview,
  type CampaignView,
  type PreparedCampaign,
} from "./prepareCampaign.ts";

const AGENT = "00000000-0000-4000-8000-000000000001";
const OWNER = "00000000-0000-4000-8000-000000000002";
const UNCONNECTED = "00000000-0000-4000-8000-000000000003";
const APPROVER = "00000000-0000-4000-8000-000000000004";

const ADA = 911;
const BO = 912;
const CY = 913;
const HIDDEN_PROVIDER = 919;
const inboxOf = (email: string) =>
  createHash("sha256").update(email).digest("hex");
const OWNER_INBOX = inboxOf("owner@example.invalid");
const SECOND_INBOX = inboxOf("approver@example.invalid");

const addContact = (id: number, name: string, run: string | null = null) => `
  insert into public.contacts (id, first_name, fixture_run_id, email_jsonb)
  values (${id}, '${name}', ${run ? `'${run}'` : "null"},
    '[{"email":"${name.toLowerCase()}@example.invalid","type":"Work"}]');`;

const FIXTURES = `
  insert into auth.users (id, email, is_sso_user, raw_app_meta_data) values
    ('${AGENT}', 'agent@example.invalid', false, '{"crm_role":"agent"}'),
    ('${OWNER}', 'owner@example.invalid', true, '{}'),
    ('${UNCONNECTED}', 'unconnected@example.invalid', true, '{}'),
    ('${APPROVER}', 'approver@example.invalid', true, '{"crm_role":"approver"}');
  update public.sales set administrator = true where user_id in ('${AGENT}', '${APPROVER}');
  insert into public.fixture_runs (run_id) values ('other-run');
  ${addContact(ADA, "Ada")} ${addContact(BO, "Bo")} ${addContact(CY, "Cy")}
  ${addContact(HIDDEN_PROVIDER, "Hidden", "other-run")}
  insert into public.contact_restrictions (contact_id, source, reason_code)
  values (${CY}, 'manual', 'requested');
  insert into public.crm_google_accounts
    (account_id, account_email, owner_sales_id, capabilities, status, connected_at)
  select inbox.account_id, inbox.email, member.id,
    '{https://www.googleapis.com/auth/gmail.send}', 'connected', now()
  from public.sales as member
  join (values
    ('${OWNER_INBOX}', 'owner@example.invalid', '${OWNER}'::uuid),
    ('${SECOND_INBOX}', 'approver@example.invalid', '${APPROVER}'::uuid)
  ) as inbox(account_id, email, user_id) on inbox.user_id = member.user_id;
`;

const CAMPAIGN_TABLES = [
  "crm_campaign_decisions",
  "crm_campaign_preparers",
  "crm_campaign_messages",
  "crm_campaign_people",
  "crm_campaign_steps",
  "crm_campaigns",
  "crm_campaign_sending_settings",
  "crm_campaign_inbox_limits",
];

const NO_EXCLUSIONS = {
  do_not_contact: 0,
  no_direct_address: 0,
  shared_address: 0,
  contacted_recently: 0,
  in_running_campaign: 0,
  closed_deal: 0,
  duplicate_address: 0,
};

const SCHEDULE = {
  start_date: "2027-02-01",
  daily_new_people: 20,
  sending_start_hour: 9,
  sending_end_hour: 17,
  time_zone: "America/Chicago",
  postal_address: "1 Synthetic Way",
  unsubscribe_line: "Tell us to stop and we will.",
};

const MESSAGE = {
  subject: "Faster payment for your practice",
  body: "Would a short call next week help?",
};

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

let database: PGlite;
let logged: unknown[];
let owner: number;
let unconnected: number;
let approver: number;
let keyCount = 0;
let contactCount = 950;

const rowsOf = async (sql: string) =>
  (await database.query<Record<string, unknown>>(sql)).rows;

const salesIdOf = async (userId: string) =>
  (await rowsOf(`select id from public.sales where user_id = '${userId}'`))[0]
    .id as number;

beforeAll(async () => {
  database = await createTestDatabase();
  await database.exec(FIXTURES);
  owner = await salesIdOf(OWNER);
  unconnected = await salesIdOf(UNCONNECTED);
  approver = await salesIdOf(APPROVER);
}, 120_000);

afterAll(() => database?.close());

beforeEach(async () => {
  logged = [];
  const record = (...line: unknown[]) => void logged.push(...line);
  vi.spyOn(console, "log").mockImplementation(record);
  vi.spyOn(console, "error").mockImplementation(record);
  await database.exec(`
    set session_replication_role = replica;
    ${CAMPAIGN_TABLES.map((table) => `delete from public.${table};`).join("\n")}
    delete from public.crm_request_keys;
    reset session_replication_role;
  `);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const callTool = <Output>(
  tool: Parameters<typeof openTool>[0],
  input: object,
): ReturnType<ReturnType<typeof openTool<Output>>> =>
  openTool<Output>(tool, poolOf(database), AGENT, AGENT_CLAIMS)(input);

async function answerOf<Output>(
  tool: Parameters<typeof openTool>[0],
  input: object,
) {
  const { content, structuredContent, isError } = await callTool<Output>(
    tool,
    input,
  );
  expect(isError, `${content[0].text}\n${logged.join("\n")}`).toBeUndefined();
  expect(JSON.parse(content[0].text)).toEqual(structuredContent);
  return structuredContent as Output;
}

const request = (operation: object) => ({
  request_key: `synthetic-${(keyCount += 1)}`,
  operation,
});

const creation = (overrides: object = {}) =>
  request({
    type: "create_campaign",
    name: "Spring practices",
    owner_sales_id: owner,
    provider_ids: [ADA, BO, CY],
    steps: [{ day_offset: 0, purpose: "Introduce the service" }],
    ...overrides,
  });

const prepare = (input: object) =>
  answerOf<PreparedCampaign>(prepareCampaign, input);
const preview = (input: object) =>
  answerOf<AudiencePreview>(previewCampaignAudience, input);
const read = (campaign_id: number) =>
  answerOf<CampaignView>(readCampaign, { campaign_id });

const changeOf = (
  type: string,
  { campaign_id, version }: PreparedCampaign,
  fields: object = {},
) => request({ type, campaign_id, expected_version: version, ...fields });

const messagesFor = (
  { audience, steps }: PreparedCampaign,
  content: object = MESSAGE,
) =>
  (audience?.included ?? []).map(({ person_id }) => ({
    person_id,
    step_id: steps[0].step_id,
    ...MESSAGE,
    ...content,
  }));

const storedState = () =>
  Promise.all(
    [...CAMPAIGN_TABLES, "crm_request_keys"].map((table) =>
      rowsOf(`select * from public.${table} order by 1, 2, 3`),
    ),
  );

async function refuse(input: object) {
  const before = await storedState();
  const { content, structuredContent, isError } =
    await callTool<PreparedCampaign>(prepareCampaign, input);
  expect(isError).toBe(true);
  expect(structuredContent).toBeUndefined();
  expect(await storedState()).toEqual(before);
  expect(content[0].text).toMatch(/^Error: nothing was written\. /);
  return content[0].text;
}

const runAs = (
  userId: string,
  sql: string,
  claims: Record<string, unknown> = {},
) =>
  createRlsPostgres(poolOf(database), {
    ...claims,
    role: "authenticated",
    sub: userId,
  }).query(sql);

const saveSql = (campaign_id: number, fields: object) =>
  `select public.save_campaign('${JSON.stringify({ id: campaign_id, ...fields })}')`;

const decideSql = (campaign_id: number, decision: string, reason = "") =>
  `select public.decide_campaign(id, approval_round, content_hash, '${decision}', nullif('${reason}', ''))
   from public.crm_campaigns where id = ${campaign_id}`;

const statusSql = (campaign_id: number, action: string) =>
  `select public.set_campaign_status(${campaign_id}, '${action}')`;

async function submitCampaign() {
  const creating = creation();
  const created = await prepare(creating);
  const { campaign_id } = created;
  const revising = changeOf("revise_campaign", created, {
    name: "Summer practices",
  });
  const messaging = changeOf("set_campaign_messages", await prepare(revising), {
    messages: messagesFor(created),
  });
  await prepare(messaging);
  await runAs(OWNER, saveSql(campaign_id, SCHEDULE));
  const submitting = changeOf("submit_for_approval", await read(campaign_id));
  const submitted = await prepare(submitting);
  return {
    submitted,
    messages: messagesFor(created),
    inputs: [creating, revising, messaging, submitting],
  };
}

type CampaignStatus = "needs_approval" | "approved" | "running" | "paused";

async function campaignIn(status: CampaignStatus): Promise<number> {
  const { campaign_id } = (await submitCampaign()).submitted;
  const moves = [
    decideSql(campaign_id, "approved"),
    statusSql(campaign_id, "start"),
    statusSql(campaign_id, "pause"),
  ].slice(
    0,
    ["needs_approval", "approved", "running", "paused"].indexOf(status),
  );
  for (const move of moves) await runAs(APPROVER, move);
  expect((await read(campaign_id)).status).toBe(status);
  return campaign_id;
}

describe("preview_campaign_audience", () => {
  it("previews two included and names do_not_contact for the restricted provider", async () => {
    const before = await storedState();

    const audience = await preview({ provider_ids: [ADA, BO, CY] });

    expect(audience).toEqual({
      included: [
        { provider_id: ADA, chosen_address: "ada@example.invalid" },
        { provider_id: BO, chosen_address: "bo@example.invalid" },
      ],
      excluded: [{ provider_id: CY, reason: "do_not_contact" }],
      excluded_counts: { ...NO_EXCLUSIONS, do_not_contact: 1 },
    });
    expect(await storedState()).toEqual(before);
  });

  it("names a provider the caller cannot see", async () => {
    const { content, isError } = await callTool(previewCampaignAudience, {
      provider_ids: [ADA, HIDDEN_PROVIDER],
    });

    expect(isError).toBe(true);
    expect(content[0].text).toBe(
      `Error: provider ${HIDDEN_PROVIDER} was not found, or you cannot access it.`,
    );
  });
});

describe("prepare_campaign and read_campaign", () => {
  it("builds a draft for the owner's connected inbox with two people and names the reason for the third", async () => {
    const campaign = await prepare(creation());

    expect(campaign).toMatchObject({ status: "draft", replayed: false });
    expect(campaign.audience).toEqual({
      included: [
        {
          person_id: expect.any(Number),
          provider_id: ADA,
          chosen_address: "ada@example.invalid",
        },
        {
          person_id: expect.any(Number),
          provider_id: BO,
          chosen_address: "bo@example.invalid",
        },
      ],
      excluded: [{ provider_id: CY, reason: "do_not_contact" }],
      excluded_counts: { ...NO_EXCLUSIONS, do_not_contact: 1 },
    });
    expect(
      await rowsOf(
        "select owner_sales_id, sending_account_ids from public.crm_campaigns",
      ),
    ).toEqual([{ owner_sales_id: owner, sending_account_ids: [OWNER_INBOX] }]);
  });

  it("shows the agent as the preparer, with the people, steps and messages", async () => {
    const campaign = await prepare(creation({ goal: "Book short calls" }));
    const messages = messagesFor(campaign);
    const saved = await prepare(
      changeOf("set_campaign_messages", campaign, { messages }),
    );

    const view = await read(campaign.campaign_id);

    expect(saved.version).not.toBe(campaign.version);
    expect(view).toMatchObject({
      campaign_id: campaign.campaign_id,
      name: "Spring practices",
      goal: "Book short calls",
      status: "draft",
      version: saved.version,
      owner_sales_id: owner,
      steps: [
        { step_order: 1, day_offset: 0, purpose: "Introduce the service" },
      ],
      people: [
        { provider_id: ADA, state: "included" },
        { provider_id: BO, state: "included" },
      ],
      messages,
      decisions: [],
      prepared_by: [
        {
          actor_type: "agent",
          actor_id: AGENT,
          prepared_at: expect.stringMatching(/Z$/),
        },
      ],
    });
  });

  it("refuses an owner without a connected sending inbox", async () => {
    const answer = await refuse(creation({ owner_sales_id: unconnected }));

    expect(answer).toContain(
      "The owner must be an active teammate with a connected sending inbox.",
    );
  });

  it.each(["sending_account_ids", "status", ...Object.keys(SCHEDULE)])(
    "takes no %s, which only a person sets",
    async (field) => {
      const campaign = await prepare(creation());
      const fields = { [field]: "2027-02-01" };

      for (const input of [
        creation(fields),
        changeOf("revise_campaign", campaign, fields),
      ]) {
        await expect(callTool(prepareCampaign, input)).rejects.toThrow(field);
      }
    },
  );

  it("takes no operation that only a person may do", async () => {
    const campaign = await prepare(creation());

    for (const type of FORBIDDEN_CAMPAIGN_TOOL_NAMES) {
      await expect(
        callTool(prepareCampaign, changeOf(type, campaign)),
      ).rejects.toThrow("operation");
    }
  });

  it("names a provider the caller cannot see, and keeps no half-built campaign", async () => {
    const answer = await refuse(
      creation({ provider_ids: [ADA, HIDDEN_PROVIDER] }),
    );

    expect(answer).toContain(`provider ${HIDDEN_PROVIDER} was not found`);
  });

  it.each([
    ["patient", "Patient Jane Roe, DOB 01/02/1980, MRN 445566", "subject"],
    ["patient", "Patient Jane Roe, DOB 01/02/1980, MRN 445566", "body"],
    ["dispute", "Claim number 12345678 was denied last week", "subject"],
    ["dispute", "Claim number 12345678 was denied last week", "body"],
  ])(
    "refuses a message with %s details (%s) in its %s, names the reason and stores nothing",
    async (kind, text, field) => {
      const campaign = await prepare(creation());
      const [first, second] = messagesFor(campaign);
      logged = [];

      const answer = await refuse(
        changeOf("set_campaign_messages", campaign, {
          messages: [first, { ...second, [field]: text }],
        }),
      );

      expect(answer).toBe(
        `Error: nothing was written. Message for person_id ${second.person_id}, step_id ${second.step_id}: remove the ${kind} detail.`,
      );
      expect(logged.join("\n")).not.toContain(text);
      expect((await read(campaign.campaign_id)).version).toBe(campaign.version);
    },
  );

  it.each([
    ["unsubscribe wording", "Reply to unsubscribe", "bulk-mail wording"],
    ["invisible text", "\u200b", "must have visible text"],
    [
      "a patient account that only the database recognizes",
      "Patient account 44556",
      "remove patient or dispute details",
    ],
  ])("refuses a message with %s", async (_case, body, reason) => {
    const campaign = await prepare(creation());

    const answer = await refuse(
      changeOf("set_campaign_messages", campaign, {
        messages: messagesFor(campaign, { body }),
      }),
    );

    expect(answer).toContain(reason);
  });

  it.each([
    ["name", { name: "Claim number 12345678" }],
    ["goal", { goal: "Claim number 12345678" }],
    [
      "step 1 purpose",
      { steps: [{ day_offset: 0, purpose: "Claim number 12345678" }] },
    ],
    ["audience_filter", { audience_filter: { note: "Claim no. 12345678" } }],
    ["audience_filter", { audience_filter: { claim_number: 12345678 } }],
  ])("refuses dispute details in the campaign's %s", async (field, fields) => {
    const campaign = await prepare(creation());

    const onCreate = await refuse(creation(fields));
    const onRevise = await refuse(
      changeOf("revise_campaign", campaign, fields),
    );

    expect(onCreate).toContain(`${field}: remove the dispute detail.`);
    expect(onRevise).toBe(onCreate);
  });

  it("takes messages for 50 people in one call but refuses 51", async () => {
    const people = Array.from({ length: 51 }, (_, index) => 5001 + index);
    await database.exec(
      people.map((id) => addContact(id, `P${id}`)).join("\n"),
    );
    const campaign = await prepare(creation({ provider_ids: people }));
    const messages = messagesFor(campaign);

    await expect(
      callTool(
        prepareCampaign,
        changeOf("set_campaign_messages", campaign, { messages }),
      ),
    ).rejects.toThrow("at most 50 people");
    expect((await read(campaign.campaign_id)).messages).toEqual([]);

    await prepare(
      changeOf("set_campaign_messages", campaign, {
        messages: messages.slice(1),
      }),
    );
    expect((await read(campaign.campaign_id)).messages).toHaveLength(50);
  });

  it("revises the content, steps and people of a draft", async () => {
    const campaign = await prepare(creation());
    const [ada, bo] = campaign.audience?.included ?? [];

    const revised = await prepare(
      changeOf("revise_campaign", campaign, {
        name: "Summer practices",
        audience_filter: { state: "TX" },
        remove_person_ids: [bo.person_id],
        steps: [
          { day_offset: 0, purpose: "Introduce the service" },
          { day_offset: 7, purpose: "Follow up" },
        ],
      }),
    );

    const view = await read(campaign.campaign_id);
    expect(view).toMatchObject({
      name: "Summer practices",
      audience_filter: { state: "TX" },
      version: revised.version,
      steps: [{ day_offset: 0 }, { day_offset: 7, purpose: "Follow up" }],
      people: [
        { person_id: ada.person_id, state: "included" },
        { person_id: bo.person_id, state: "removed" },
      ],
    });
    const rebuilt = await prepare(
      changeOf("revise_campaign", revised, { provider_ids: [BO, CY] }),
    );
    expect(rebuilt.audience).toMatchObject({
      included: [{ provider_id: BO }],
      excluded: [{ provider_id: CY, reason: "do_not_contact" }],
    });
  });

  it("refuses a stale version and names the current one", async () => {
    const campaign = await prepare(creation());
    const current = await prepare(
      changeOf("revise_campaign", campaign, { name: "Summer practices" }),
    );

    for (const stale of [
      changeOf("revise_campaign", campaign, { name: "Autumn practices" }),
      changeOf("set_campaign_messages", campaign, {
        messages: messagesFor(campaign),
      }),
      changeOf("submit_for_approval", campaign),
    ]) {
      expect(await refuse(stale)).toContain(
        `Its current version is ${current.version}.`,
      );
    }
  });

  it("repeats a saved call without writing again, and refuses its key for other input", async () => {
    const input = creation();
    const { audience, ...first } = await prepare(input);
    const stored = await storedState();

    const second = await prepare(input);

    expect(audience?.included).toHaveLength(2);
    expect(second).toEqual({ ...first, replayed: true });
    expect(await storedState()).toEqual(stored);
    expect(
      await refuse({
        ...creation({ name: "Other" }),
        request_key: input.request_key,
      }),
    ).toContain("This request_key was already used with other input.");
  });

  it.each([
    [
      "an included provider became restricted",
      (included: number) => `
        insert into public.contact_restrictions (contact_id, source, reason_code)
        values (${included}, 'manual', 'requested')`,
    ],
    [
      "a provider left out was deleted",
      (_included: number, excluded: number) =>
        `delete from public.contacts where id = ${excluded}`,
    ],
    [
      "an included provider was merged into another",
      (included: number) => `select public.merge_contacts(${included}, ${BO})`,
    ],
  ])(
    "repeats saved calls that gave provider_ids after %s",
    async (_case, changeSql) => {
      const [included, excluded] = [(contactCount += 1), (contactCount += 1)];
      await database.exec(`
        ${addContact(included, `Included${included}`)}
        insert into public.contacts (id, first_name) values (${excluded}, 'No address');`);
      const provider_ids = [included, excluded];
      const creating = creation({ provider_ids });
      const created = await prepare(creating);
      const revising = changeOf("revise_campaign", created, { provider_ids });
      const revised = await prepare(revising);
      for (const { audience } of [created, revised]) {
        expect(audience).toMatchObject({
          included: [{ provider_id: included }],
          excluded: [{ provider_id: excluded, reason: "no_direct_address" }],
        });
      }
      await database.exec(changeSql(included, excluded));
      const stored = await storedState();

      const replays = [await prepare(creating), await prepare(revising)];

      const { campaign_id, status, version, steps } = await read(
        created.campaign_id,
      );
      const current = { campaign_id, status, version, steps, replayed: true };
      expect(replays).toEqual([current, current]);
      expect(await storedState()).toEqual(stored);
    },
  );

  it("repeats a saved call after a later one replaced the people, and judges them only for a new key", async () => {
    const creating = creation();
    const created = await prepare(creating);
    const revised = await prepare(
      changeOf("revise_campaign", created, { provider_ids: [BO] }),
    );

    const replay = await prepare(creating);

    expect(replay).not.toHaveProperty("audience");
    expect(replay).toMatchObject({ version: revised.version, replayed: true });
    const rebuilt = await prepare(
      changeOf("revise_campaign", replay, { provider_ids: [ADA, CY] }),
    );
    expect(rebuilt).toMatchObject({
      replayed: false,
      audience: {
        included: [{ provider_id: ADA }],
        excluded: [{ provider_id: CY, reason: "do_not_contact" }],
      },
    });
  });

  it("sends a complete campaign for approval, and names what a person must still set", async () => {
    const campaign = await prepare(creation());
    const written = await prepare(
      changeOf("set_campaign_messages", campaign, {
        messages: messagesFor(campaign),
      }),
    );
    expect(await refuse(changeOf("submit_for_approval", written))).toContain(
      "It still needs: start_date, daily_new_people, sending_start_hour, sending_end_hour, time_zone, postal_address, unsubscribe_line.",
    );
    await database.exec(`
      update public.crm_campaigns set start_date = '2027-02-01', daily_new_people = 20, sending_start_hour = 9,
        sending_end_hour = 17, time_zone = 'America/Chicago', postal_address = '1 Synthetic Way',
        unsubscribe_line = 'Tell us to stop and we will.'`);
    const { version } = await read(campaign.campaign_id);

    const submitted = await prepare(
      changeOf("submit_for_approval", { ...written, version }),
    );

    expect(submitted.status).toBe("needs_approval");
    expect(await read(campaign.campaign_id)).toMatchObject({
      status: "needs_approval",
      approval_round: 1,
      decisions: [],
      prepared_by: [{ actor_type: "agent", actor_id: AGENT }],
    });
  });

  it("says when a campaign does not exist", async () => {
    const { content, isError } = await callTool(readCampaign, {
      campaign_id: 999_999,
    });

    expect(isError).toBe(true);
    expect(content[0].text).toBe(
      "Error: The campaign was not found, or you cannot access it.",
    );
  });

  it("hides a database failure behind a safe answer", async () => {
    await database.exec(
      "alter function public.campaign_version(bigint) rename to campaign_version_gone",
    );
    try {
      const { content, isError } = await callTool(prepareCampaign, creation());

      expect(isError).toBe(true);
      expect(content[0].text).toBe(
        "Error: could not save the campaign. Try again with the same request_key: a write that already went through is not repeated.",
      );
    } finally {
      await database.exec(
        "alter function public.campaign_version_gone(bigint) rename to campaign_version",
      );
    }
    expect(await rowsOf("select * from public.crm_campaigns")).toEqual([]);
  });
});

describe("a submitted campaign", () => {
  it.each([
    ["approved", null],
    ["rejected", "Shorten the message"],
  ])(
    "shows that a person %s it, and returns to draft when the agent changes it",
    async (decision, reason) => {
      const { submitted, messages } = await submitCampaign();
      const { campaign_id } = submitted;
      expect(await read(campaign_id)).toMatchObject({
        status: "needs_approval",
        approval_round: 1,
        decisions: [],
      });

      await runAs(
        APPROVER,
        decideSql(campaign_id, decision, reason ?? undefined),
      );

      const decided = await read(campaign_id);
      const decisions = [
        {
          approval_round: 1,
          decision,
          reason,
          decided_at: expect.stringMatching(/Z$/),
          decider_sales_id: approver,
        },
      ];
      expect(decided).toMatchObject({ status: decision, decisions });
      expect(decided.prepared_by).toMatchObject([
        { actor_type: "agent", actor_id: AGENT },
        { actor_type: "human", actor_id: OWNER, sales_id: owner },
      ]);
      const changed = await prepare(
        changeOf("set_campaign_messages", decided, {
          messages: [{ ...messages[0], body: "Could we talk next week?" }],
        }),
      );
      expect(changed.status).toBe("draft");
      expect(await read(campaign_id)).toMatchObject({ decisions });
    },
  );

  it("repeats every saved operation without writing again, before and after people change it", async () => {
    const { submitted, inputs } = await submitCampaign();
    const { campaign_id } = submitted;

    for (const change of [
      null,
      decideSql(campaign_id, "approved"),
      saveSql(campaign_id, { name: "Autumn practices", daily_new_people: 5 }),
    ]) {
      if (change) await runAs(APPROVER, change);
      const stored = await storedState();
      const { status, version, steps } = await read(campaign_id);

      for (const input of inputs) {
        expect(await prepare(input)).toEqual({
          campaign_id,
          status,
          version,
          steps,
          replayed: true,
        });
      }

      expect(await storedState()).toEqual(stored);
    }
  });

  it("refuses the key of every saved operation for other input", async () => {
    const { submitted, messages, inputs } = await submitCampaign();
    const { version } = submitted;
    const otherFields = [
      { name: "Other" },
      { name: "Other" },
      { messages: messages.slice(1) },
      { expected_version: version },
    ];

    for (const [index, { request_key, operation }] of inputs.entries()) {
      const other = { ...operation, ...otherFields[index] };

      expect(await refuse({ request_key, operation: other })).toContain(
        "This request_key was already used with other input.",
      );
    }
  });

  it.each([
    [
      "a teammate changed its schedule",
      OWNER,
      (id: number) => saveSql(id, { daily_new_people: 5 }),
    ],
    [
      "a person approved it",
      APPROVER,
      (id: number) => decideSql(id, "approved"),
    ],
    [
      "a person rejected it",
      APPROVER,
      (id: number) => decideSql(id, "rejected"),
    ],
  ])(
    "refuses a version read before %s, and takes the version it names",
    async (_case, userId, changeSql) => {
      const { submitted, messages } = await submitCampaign();
      const { campaign_id } = submitted;
      await runAs(userId, changeSql(campaign_id));
      const { version } = await read(campaign_id);

      for (const [type, fields] of [
        ["revise_campaign", { name: "Autumn practices" }],
        ["set_campaign_messages", { messages }],
        ["submit_for_approval", {}],
      ] as const) {
        expect(await refuse(changeOf(type, submitted, fields))).toContain(
          `Its current version is ${version}.`,
        );
      }

      const revised = await prepare(
        changeOf(
          "revise_campaign",
          { ...submitted, version },
          { name: "Autumn practices" },
        ),
      );
      expect(revised.replayed).toBe(false);
    },
  );
});

describe("the authority of an agent over campaigns", () => {
  it("has no tool to approve, start or send a campaign, or to change its inboxes or settings", () => {
    const offered = derivePrincipal(
      { userId: AGENT, client: "mcp" },
      {
        kind: "agent",
        userId: AGENT,
        agentId: "synthetic-agent",
        status: "active",
        scopes: ["crm:read", "crm:edit", "crm:approve", "crm:send"],
      },
    );
    if (!offered.ok) throw new Error(offered.denial.code);

    const names = registerCrmTools(
      { registerTool: () => {} } as never,
      CRM_TOOLS,
      offered.principal,
      { postgres: {} as never, userId: AGENT },
    );

    expect(names.filter((name) => name.includes("campaign"))).toEqual([
      "preview_campaign_audience",
      "prepare_campaign",
      "read_campaign",
    ]);
    expect(
      names.filter((name) => FORBIDDEN_CAMPAIGN_TOOL_NAMES.includes(name)),
    ).toEqual([]);
  });

  const APPROVAL = "crm_campaign_approval_forbidden";
  const CAMPAIGN = "crm_campaign_agent_forbidden";
  const SENDING = "crm_campaign_sending_forbidden";

  type SqlFor = (campaign_id: number) => string;
  type Attempt = [string, CampaignStatus, string, SqlFor];

  it.each<Attempt>([
    ["approve", "needs_approval", APPROVAL, (id) => decideSql(id, "approved")],
    ["reject", "needs_approval", APPROVAL, (id) => decideSql(id, "rejected")],
    ["start", "approved", CAMPAIGN, (id) => statusSql(id, "start")],
    ["resume", "paused", CAMPAIGN, (id) => statusSql(id, "resume")],
    ...Object.entries({
      sending_account_ids: [SECOND_INBOX],
      ...SCHEDULE,
    }).map(([field, value]): Attempt => [
      `set the ${field} of`,
      "needs_approval",
      CAMPAIGN,
      (id) => saveSql(id, { [field]: value }),
    ]),
    [
      "set the shared sending hours of",
      "needs_approval",
      SENDING,
      () => `select public.save_campaign_sending('{"sending_start_hour":7}')`,
    ],
    [
      "set the daily inbox limit of",
      "needs_approval",
      SENDING,
      () =>
        `select public.save_campaign_sending('{"account_id":"${OWNER_INBOX}","daily_limit":200}')`,
    ],
  ])(
    "cannot %s a campaign in the database, but a person can",
    async (_action, status, hint, sqlFor) => {
      const sql = sqlFor(await campaignIn(status));
      const before = await storedState();

      for (const claims of [AGENT_CLAIMS, {}]) {
        await expect(runAs(AGENT, sql, claims)).rejects.toMatchObject({
          code: "42501",
          hint,
        });
      }

      expect(await storedState()).toEqual(before);
      await expect(runAs(APPROVER, sql)).resolves.toHaveLength(1);
    },
  );

  it.each<[string, () => string]>([
    [
      "crm_campaign_decisions",
      () => `insert into public.crm_campaign_decisions
        (campaign_id, approval_round, content_hash, decision, decider_user_id, decider_sales_id)
        select id, approval_round, content_hash, 'approved', '${APPROVER}', ${approver} from public.crm_campaigns`,
    ],
    [
      "crm_campaigns",
      () => "update public.crm_campaigns set status = 'running'",
    ],
    [
      "crm_campaigns",
      () =>
        `update public.crm_campaigns set sending_account_ids = '{${SECOND_INBOX}}'`,
    ],
    [
      "crm_campaign_people",
      () =>
        `update public.crm_campaign_people set assigned_account_id = '${SECOND_INBOX}'`,
    ],
    [
      "crm_campaign_sending_settings",
      () =>
        "insert into public.crm_campaign_sending_settings (sending_start_hour) values (7)",
    ],
    [
      "crm_campaign_inbox_limits",
      () =>
        `insert into public.crm_campaign_inbox_limits (account_id, daily_limit) values ('${OWNER_INBOX}', 200)`,
    ],
    [
      "crm_google_accounts",
      () => "update public.crm_google_accounts set status = 'connected'",
    ],
  ])("cannot write to %s without a function", async (table, sqlFor) => {
    await campaignIn("approved");
    const before = await storedState();

    await expect(runAs(AGENT, sqlFor(), AGENT_CLAIMS)).rejects.toMatchObject({
      code: "42501",
      message: expect.stringContaining(`permission denied for table ${table}`),
    });

    expect(await storedState()).toEqual(before);
  });
});

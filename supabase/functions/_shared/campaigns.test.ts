// @vitest-environment node
import type { PGlite } from "@electric-sql/pglite";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { createTestDatabase } from "../mcp/testDatabase.ts";

const MEMBER = "00000000-0000-4000-8000-000000000001";
const RUN_MEMBER = "00000000-0000-4000-8000-000000000002";
const NON_MEMBER = "00000000-0000-4000-8000-000000000003";
const RUN = "synthetic-run";

const CAMPAIGN = 101;
const RUN_CAMPAIGN = 102;
const HASH = "a".repeat(64);
const SUBJECT = "Faster payment for your practice";
const BODY = "Would a short call next week help?";

const TABLES = [
  "crm_campaigns",
  "crm_campaign_steps",
  "crm_campaign_people",
  "crm_campaign_messages",
  "crm_campaign_decisions",
  "crm_campaign_preparers",
];

const memberId = (userId: string) =>
  `(select id from public.sales where user_id = '${userId}')`;

const seedCampaign = (id: number, userId: string, run: string | null) => {
  const marker = run ? `'${run}'` : "null";
  return `
    insert into public.contacts (id, last_name, fixture_run_id) values (${id}, 'Provider', ${marker});
    insert into public.crm_campaigns (id, name, audience_filter, owner_sales_id, fixture_run_id)
    overriding system value values (${id}, 'Spring practices', '{}', ${memberId(userId)}, ${marker});
    insert into public.crm_campaign_steps (id, campaign_id, step_order, day_offset, purpose, fixture_run_id)
    overriding system value values (${id}, ${id}, 1, 0, 'Introduce the service', ${marker});
    insert into public.crm_campaign_people (id, campaign_id, contact_id, chosen_address, fixture_run_id)
    overriding system value values (${id}, ${id}, ${id}, 'provider@example.test', ${marker});
    insert into public.crm_campaign_messages (campaign_id, person_id, step_id, subject, body, fixture_run_id)
    values (${id}, ${id}, ${id}, '${SUBJECT}', '${BODY}', ${marker});
    insert into public.crm_campaign_decisions
      (campaign_id, approval_round, content_hash, decision, decided_at, decider_user_id, decider_sales_id, fixture_run_id)
    values (${id}, 1, '${HASH}', 'approved', now(), '${userId}', ${memberId(userId)}, ${marker});
    insert into public.crm_campaign_preparers (campaign_id, actor_type, actor_id, sales_id, fixture_run_id)
    values (${id}, 'human', '${userId}', ${memberId(userId)}, ${marker});
  `;
};

let database: PGlite;

const rowsOf = async (sql: string) =>
  (await database.query<Record<string, unknown>>(sql)).rows;

const errorOf = async (sql: string) => {
  await database.exec("savepoint attempt");
  const error = await database.exec(sql).then(
    () => ({ code: "no error", message: "" }),
    ({ code, message }) => ({ code, message }),
  );
  await database.exec("rollback to savepoint attempt");
  return error;
};

const codeOf = async (sql: string) => (await errorOf(sql)).code;

const become = async (role: string, userId?: string) => {
  await database.exec("reset role");
  await database.query("select set_config('request.jwt.claims', $1, true)", [
    JSON.stringify({ role, sub: userId }),
  ]);
  await database.exec(`set local role ${role}`);
};

const campaignsSeen = async () =>
  Object.fromEntries(
    await Promise.all(
      TABLES.map(async (table) => [
        table,
        (await rowsOf(`select * from public.${table}`)).map((row) =>
          Number(table === "crm_campaigns" ? row.id : row.campaign_id),
        ),
      ]),
    ),
  );

const inEveryTable = (...campaigns: number[]) =>
  Object.fromEntries(TABLES.map((table) => [table, campaigns]));

beforeAll(async () => {
  database = await createTestDatabase();
  await database.exec(`
    insert into public.fixture_runs (run_id) values ('${RUN}');
    insert into auth.users (id, email, is_sso_user) values
      ('${MEMBER}', 'member@example.test', true),
      ('${RUN_MEMBER}', 'run-member@example.test', true),
      ('${NON_MEMBER}', 'visitor@example.test', true);
    delete from public.sales where user_id = '${NON_MEMBER}';
    update public.sales set fixture_run_id = '${RUN}' where user_id = '${RUN_MEMBER}';
    ${seedCampaign(CAMPAIGN, MEMBER, null)}
    ${seedCampaign(RUN_CAMPAIGN, RUN_MEMBER, RUN)}
  `);
}, 60_000);

afterAll(() => database?.close());

beforeEach(() => database.exec("begin"));

afterEach(() => database.exec("rollback"));

describe("campaign access", () => {
  it("a member cannot write campaign tables directly and message text is readable only by signed-in members", async () => {
    await become("authenticated", MEMBER);
    for (const table of TABLES) {
      const denied = {
        code: "42501",
        message: `permission denied for table ${table}`,
      };
      for (const write of [
        `insert into public.${table} default values`,
        `update public.${table} set fixture_run_id = null`,
        `delete from public.${table}`,
      ])
        expect({ write, ...(await errorOf(write)) }).toEqual({
          write,
          ...denied,
        });
    }
    expect(await campaignsSeen()).toEqual(inEveryTable(CAMPAIGN));
    expect(
      await rowsOf("select subject, body from public.crm_campaign_messages"),
    ).toEqual([{ subject: SUBJECT, body: BODY }]);

    await become("authenticated", RUN_MEMBER);
    expect(await campaignsSeen()).toEqual(inEveryTable(RUN_CAMPAIGN));

    await become("anon");
    for (const table of TABLES)
      expect({
        table,
        code: await codeOf(`select * from public.${table}`),
      }).toEqual({ table, code: "42501" });

    await become("authenticated", NON_MEMBER);
    expect(await campaignsSeen()).toEqual(inEveryTable());

    await database.exec(
      `reset role; update public.sales set disabled = true where user_id = '${MEMBER}'`,
    );
    await become("authenticated", MEMBER);
    expect(await campaignsSeen()).toEqual(inEveryTable());
  });

  it("lets the service role read the run marker and no message text", async () => {
    await become("service_role");

    expect(
      await codeOf("select fixture_run_id from public.crm_campaign_messages"),
    ).toBe("no error");
    expect(await codeOf("select body from public.crm_campaign_messages")).toBe(
      "42501",
    );
  });
});

describe("campaign records", () => {
  const addStep = (order: number) =>
    `insert into public.crm_campaign_steps (campaign_id, step_order, day_offset, purpose)
     values (${CAMPAIGN}, ${order}, 9, 'Follow up')`;
  const addPerson = (contactId: number, address: string) =>
    `insert into public.crm_campaign_people (campaign_id, contact_id, chosen_address)
     values (${CAMPAIGN}, ${contactId}, '${address}')`;
  const setAccounts = (...ids: string[]) =>
    `update public.crm_campaigns set sending_account_ids = array[${ids.map((id) => `'${id}'`)}]::text[] where id = ${CAMPAIGN}`;
  const setBody = (body: string) =>
    `update public.crm_campaign_messages set body = '${body}' where campaign_id = ${CAMPAIGN}`;

  it.each([
    ["accepts a fifth step", addStep(5), "no error"],
    ["refuses a sixth step", addStep(6), "23514"],
    [
      "refuses a contact that is already in the campaign",
      addPerson(CAMPAIGN, "second@example.test"),
      "23505",
    ],
    [
      "refuses an address that is already in the campaign",
      addPerson(RUN_CAMPAIGN, "provider@example.test"),
      "23505",
    ],
    ["accepts a sending inbox", setAccounts(HASH), "no error"],
    ["refuses a repeated sending inbox", setAccounts(HASH, HASH), "23514"],
    [
      "refuses a running campaign that nobody approved",
      `update public.crm_campaigns set status = 'running' where id = ${CAMPAIGN}`,
      "23514",
    ],
    ["refuses patient details in a message", setBody("MRN: 12345"), "23514"],
    [
      "refuses a message that mixes two campaigns",
      `update public.crm_campaign_messages set step_id = ${RUN_CAMPAIGN} where campaign_id = ${CAMPAIGN}`,
      "23503",
    ],
    [
      "refuses to change a decision",
      "update public.crm_campaign_decisions set decision = 'rejected'",
      "42501",
    ],
    [
      "refuses to delete a preparer",
      "delete from public.crm_campaign_preparers",
      "42501",
    ],
  ])("%s", async (_name, sql, code) => {
    expect(await codeOf(sql)).toBe(code);
  });
});

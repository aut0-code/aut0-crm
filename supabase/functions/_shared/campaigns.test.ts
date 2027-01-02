// @vitest-environment node
import { createHash } from "node:crypto";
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
const APPROVER = "00000000-0000-4000-8000-000000000004";
const SECOND_APPROVER = "00000000-0000-4000-8000-000000000005";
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

const inboxId = (email: string) =>
  createHash("sha256").update(email).digest("hex");

const addInbox = (email: string) => `
  insert into public.crm_google_accounts
    (account_id, account_email, owner_sales_id, capabilities, status, connected_at)
  values ('${inboxId(email)}', '${email}', ${memberId(MEMBER)}, '{https://www.googleapis.com/auth/gmail.send}', 'connected', now());`;

const withoutStatusMachine = (sql: string) => `
  alter table public.crm_campaigns disable trigger check_campaign_status_move;
  ${sql};
  alter table public.crm_campaigns enable trigger check_campaign_status_move;`;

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

const addContact = (id: number, email?: string, run?: string) => `
  insert into public.contacts (id, last_name, fixture_run_id, email_jsonb)
  values (${id}, 'Provider', ${run ? `'${run}'` : "null"},
    '${JSON.stringify(email ? [{ email, type: "Work" }] : [])}');`;
const addCompany = (id: number, email: string, contactId: number) => `
  insert into public.companies (id, name) values (${id}, 'Practice');
  insert into public.contact_channels (company_id, kind, value) values (${id}, 'email', '${email}');
  update public.contacts set company_id = ${id} where id = ${contactId};`;
const restrict = (id: number) => `
  insert into public.contact_restrictions (contact_id, source, reason_code)
  values (${id}, 'manual', 'requested');`;
const logActivity = (id: number, daysAgo: number, direction = "outbound") => `
  insert into public.crm_activity_events
    (source, source_event_id, channel, direction, occurred_at, summary, contact_id, actor_type, actor_id)
  values ('synthetic', 'event-${id}-${daysAgo}', 'email', '${direction}', now() - interval '${daysAgo} days',
    'Sent an introduction', ${id}, 'human', 'synthetic');`;
const addCampaign = (id: number, status: string, contactId: number) => `
  ${withoutStatusMachine(`
    insert into public.crm_campaigns (id, name, audience_filter, owner_sales_id, status, approved_content_hash)
    overriding system value values (${id}, 'Other', '{}', ${memberId(MEMBER)}, '${status}', '${HASH}')`)}
  insert into public.crm_campaign_people (campaign_id, contact_id, chosen_address)
  values (${id}, ${contactId}, 'provider-${contactId}@example.test');`;
const addDeal = (id: number, stage: string, contactId: number) => `
  insert into public.deals (id, name, stage, contact_ids, signed_on, signature_evidence, lost_reason)
  values (${id}, 'Deal', '${stage}', '{${contactId}}',
    ${stage === "won" ? "current_date, 'Signed order form', null" : "null, null, 'No budget'"});`;
const ONE_OF_EACH_EXCLUSION = `
  ${addContact(201, "blocked@example.test")} ${restrict(201)}
  ${addContact(202)}
  ${addContact(203)} ${addCompany(301, "office@example.test", 203)}
  ${addContact(204, "recent@example.test")} ${logActivity(204, 10)}
  ${addContact(205, "busy@example.test")} ${addCampaign(401, "running", 205)}
  ${addContact(206, "customer@example.test")} ${addDeal(501, "won", 206)}
  ${addContact(207, "Same@Example.test")}
  ${addContact(208, "same@example.test")}
  ${addContact(209, "clean-one@example.test")}
  ${addContact(210, "clean-two@example.test")}`;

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

const failureOf = async (sql: string) => {
  await database.exec("savepoint attempt");
  const failure = await database.exec(sql).then(
    () => null,
    ({ code, hint, detail }) => ({ code, hint, ...(detail && { detail }) }),
  );
  await database.exec("rollback to savepoint attempt");
  return failure;
};

const become = async (
  role: string,
  userId?: string,
  appMetadata?: Record<string, string>,
) => {
  await database.exec("reset role");
  await database.query("select set_config('request.jwt.claims', $1, true)", [
    JSON.stringify({ role, sub: userId, app_metadata: appMetadata }),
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
    alter table public.crm_campaign_people alter column id restart with 1000;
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
      "22023",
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

describe("building the people list", () => {
  const INBOXES = ["sales-a@example.test", "sales-b@example.test"];

  const buildSql = (ids: number[], campaign = CAMPAIGN) =>
    `select public.build_campaign_people(${campaign}, '{${ids}}') as result`;
  const build = async (ids: number[]) =>
    (await rowsOf(buildSql(ids)))[0].result as {
      included: Record<string, unknown>[];
      excluded: Record<string, number>;
    };
  const asOwner = (sql: string) => database.exec(`reset role; ${sql}`);
  const campaignRow = async () =>
    (
      await rowsOf(
        `select status, content_hash from public.crm_campaigns where id = ${CAMPAIGN}`,
      )
    )[0];
  const peopleOf = (campaign = CAMPAIGN) =>
    rowsOf(
      `select contact_id, chosen_address, assigned_account_id, state, stop_reason
       from public.crm_campaign_people where campaign_id = ${campaign} order by id`,
    );
  const person = (
    contact_id: number,
    chosen_address: string,
    inbox: string | null = null,
  ) => ({
    contact_id,
    chosen_address,
    assigned_account_id: inbox && inboxId(inbox),
  });
  const included = { state: "included", stop_reason: null };
  const stopped = { state: "stopped", stop_reason: "restricted" };

  const NOBODY_EXCLUDED = {
    do_not_contact: 0,
    no_direct_address: 0,
    shared_address: 0,
    contacted_recently: 0,
    in_running_campaign: 0,
    closed_deal: 0,
    duplicate_address: 0,
  };

  it("ten synthetic contacts with one of each exclusion give the right people and counts", async () => {
    await database.exec(`
      ${INBOXES.map(addInbox).join("")}
      update public.crm_campaigns
      set sending_account_ids = '{${INBOXES.map(inboxId)}}', daily_new_people = 20 where id = ${CAMPAIGN};
      ${ONE_OF_EACH_EXCLUSION}
    `);
    const people = [
      person(207, "same@example.test", INBOXES[0]),
      person(209, "clean-one@example.test", INBOXES[1]),
      person(210, "clean-two@example.test", INBOXES[0]),
    ];

    await become("authenticated", MEMBER);
    const result = await build([
      201, 202, 203, 204, 205, 206, 207, 208, 209, 210,
    ]);

    expect(result.included).toEqual(
      people.map((row) => ({ person_id: expect.any(Number), ...row })),
    );
    expect(result.excluded).toEqual({
      do_not_contact: 1,
      no_direct_address: 1,
      shared_address: 1,
      contacted_recently: 1,
      in_running_campaign: 1,
      closed_deal: 1,
      duplicate_address: 1,
    });
    expect(await peopleOf()).toEqual(
      people.map((row) => ({ ...row, ...included })),
    );
    expect(await campaignRow()).toEqual({
      status: "draft",
      content_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
  });

  it("keeps people on the safe side of each rule and counts a repeated contact once", async () => {
    await database.exec(`
      ${addContact(201, "old@example.test")} ${logActivity(201, 31)}
      ${addContact(202, "wrote-to-us@example.test")} ${logActivity(202, 2, "inbound")}
      ${addContact(203, "draft@example.test")} ${addCampaign(401, "draft", 203)}
      ${addContact(204, "office@example.test")} ${addContact(205)}
      ${addCompany(301, "office@example.test", 205)}
    `);
    await become("authenticated", MEMBER);

    const result = await build([203, 201, 202, 203, 204]);

    expect(result.included.map((row) => row.contact_id)).toEqual([
      203, 201, 202,
    ]);
    expect(result.excluded).toEqual({ ...NOBODY_EXCLUDED, shared_address: 1 });
  });

  it("accepts 1,000 people and refuses 1,001 without touching the saved list", async () => {
    await database.exec(`
      insert into public.contacts (id, last_name, email_jsonb)
      select id, 'Provider', jsonb_build_array(jsonb_build_object('email', 'bulk-' || id || '@example.test'))
      from generate_series(2001, 3001) as id`);
    const ids = Array.from({ length: 1001 }, (_, index) => 2001 + index);
    await become("authenticated", MEMBER);

    expect((await build(ids.slice(0, 1000))).included).toHaveLength(1000);

    const saved = await peopleOf();
    expect(await errorOf(buildSql(ids))).toEqual({
      code: "22023",
      message: "a campaign holds at most 1000 people",
    });
    expect(await peopleOf()).toEqual(saved);
  }, 30_000);

  it.each(["needs_approval", "approved", "running", "paused", "rejected"])(
    "returns a campaign that was %s to draft and records who rebuilt the list",
    async (status) => {
      await database.exec(`
        ${addContact(201, "new@example.test")}
        ${withoutStatusMachine(`
          update public.crm_campaigns
          set status = '${status}', content_hash = '${HASH}', approved_content_hash = '${HASH}'
          where id = ${CAMPAIGN}`)}`);
      await become("authenticated", MEMBER, { actor_type: "agent" });

      await build([201]);

      const campaign = await campaignRow();
      expect(campaign.status).toBe("draft");
      expect(campaign.content_hash).not.toBe(HASH);
      expect(
        await rowsOf(
          `select actor_type, actor_id from public.crm_campaign_preparers
           where campaign_id = ${CAMPAIGN} order by id`,
        ),
      ).toEqual([
        { actor_type: "human", actor_id: MEMBER },
        { actor_type: "agent", actor_id: MEMBER },
      ]);
    },
  );

  it.each([
    [
      "keeps its content hash when a person is taken out",
      `update public.crm_campaign_people set state = 'removed' where campaign_id = ${CAMPAIGN}`,
      true,
    ],
    [
      "changes its content hash with one word",
      `update public.crm_campaign_messages set body = body || ' Thanks' where campaign_id = ${CAMPAIGN}`,
      false,
    ],
    [
      "changes its content hash with the footer",
      `update public.crm_campaigns set postal_address = '1 Synthetic Way' where id = ${CAMPAIGN}`,
      false,
    ],
  ])("%s", async (_name, change, isSame) => {
    const hash = async () =>
      (
        await rowsOf(
          `select crm_private.campaign_content_hash(${CAMPAIGN}) as hash`,
        )
      )[0].hash;
    const before = await hash();

    await database.exec(change);

    expect((await hash()) === before).toBe(isSame);
  });

  it("refuses a finished campaign, a bad list, an unknown inbox and anyone outside the campaign's scope", async () => {
    await database.exec(`
      ${addContact(201, "run@example.test", RUN)}
      ${addContact(202, "new@example.test")}
      ${addCampaign(401, "finished", 202)}
      insert into public.crm_campaigns (id, name, audience_filter, owner_sales_id, sending_account_ids)
      overriding system value values (402, 'Unknown inbox', '{}', ${memberId(MEMBER)}, '{${HASH}}')`);

    await become("authenticated", MEMBER);
    for (const [sql, code] of [
      [buildSql([202], 401), "22023"],
      [buildSql([202], 402), "22023"],
      [`select public.build_campaign_people(${CAMPAIGN}, null)`, "22023"],
      [
        `select public.build_campaign_people(${CAMPAIGN}, '{202,null}')`,
        "22023",
      ],
      [buildSql([202], 999), "P0002"],
      [buildSql([202], RUN_CAMPAIGN), "P0002"],
      [buildSql([201]), "42501"],
      [`select crm_private.campaign_content_hash(${CAMPAIGN})`, "42501"],
      [
        `select crm_private.campaign_person_exclusion(${CAMPAIGN}, 202)`,
        "42501",
      ],
    ])
      expect({ sql, code: await codeOf(sql) }).toEqual({ sql, code });

    await become("anon");
    expect(await codeOf(buildSql([202]))).toBe("42501");
    await become("authenticated", NON_MEMBER);
    expect(await codeOf(buildSql([202]))).toBe("42501");
    await asOwner(
      `update public.sales set disabled = true where user_id = '${MEMBER}'`,
    );
    await become("authenticated", MEMBER);
    expect(await codeOf(buildSql([202]))).toBe("42501");
  });

  it.each([
    ["nothing changed", "", null],
    ["the contact asked for no contact", restrict(201), "do_not_contact"],
    [
      "the chosen address was retired",
      `insert into public.contact_channels (contact_id, kind, value, retired_at)
       values (201, 'email', 'provider-201@example.test', now());`,
      "no_direct_address",
    ],
    [
      "the chosen address became an office address",
      `${addContact(202)} ${addCompany(301, "provider-201@example.test", 202)}`,
      "shared_address",
    ],
    ["someone wrote to the contact", logActivity(201, 1), "contacted_recently"],
    [
      "another campaign took the contact",
      addCampaign(401, "approved", 201),
      "in_running_campaign",
    ],
    ["a deal was lost", addDeal(501, "lost", 201), "closed_deal"],
  ])("checks a saved address again when %s", async (_name, change, reason) => {
    await database.exec(`${addContact(201, "provider-201@example.test")}
      update public.contacts set email_jsonb = email_jsonb || '[{"email": "another@example.test"}]' where id = 201;
      ${change}`);

    expect(
      await rowsOf(
        `select exclusion_reason from crm_private.campaign_person_exclusion(${CAMPAIGN}, 201, 'provider-201@example.test')`,
      ),
    ).toEqual([{ exclusion_reason: reason }]);
  });

  describe("when contacts are merged", () => {
    const merge = (loser: number, winner: number) =>
      database.exec(`select public.merge_contacts(${loser}, ${winner})`);

    it("moves the person and their message to the kept contact", async () => {
      await database.exec(addContact(201, "kept@example.test"));
      await become("authenticated", MEMBER);

      await merge(CAMPAIGN, 201);

      expect(await peopleOf()).toEqual([
        { ...person(201, "provider@example.test"), ...included },
      ]);
      expect(
        await rowsOf(
          "select person_id, subject from public.crm_campaign_messages",
        ),
      ).toEqual([{ person_id: CAMPAIGN, subject: SUBJECT }]);
      expect((await campaignRow()).content_hash).toMatch(/^[0-9a-f]{64}$/);
    });

    it.each([
      ["stays in", "included", null, included],
      [
        "stays out when the merged contact was taken out",
        "removed",
        null,
        { state: "removed", stop_reason: null },
      ],
      [
        "stays stopped when the merged contact was stopped",
        "stopped",
        "restricted",
        stopped,
      ],
    ])(
      "keeps one person when both were in the campaign, who %s",
      async (_name, state, stopReason, expected) => {
        await database.exec(`
          ${addContact(201, "kept@example.test")}
          insert into public.crm_campaign_people (campaign_id, contact_id, chosen_address)
          values (${CAMPAIGN}, 201, 'kept@example.test');
          update public.crm_campaign_people
          set state = '${state}', stop_reason = ${stopReason ? `'${stopReason}'` : "null"}
          where id = ${CAMPAIGN}`);
        await become("authenticated", MEMBER);

        await merge(CAMPAIGN, 201);

        expect(await peopleOf()).toEqual([
          { ...person(201, "kept@example.test"), ...expected },
        ]);
      },
    );

    it("stops the kept person when either contact was restricted", async () => {
      await database.exec(`
        ${addContact(201, "kept@example.test")} ${restrict(201)}
        ${addContact(202, "restricted@example.test")} ${restrict(202)}
        ${addContact(203, "other@example.test")}
        ${addCampaign(401, "running", 203)}`);
      await become("authenticated", MEMBER);

      await merge(CAMPAIGN, 201);
      await database.exec("select crm_private.copy_contact_reach(202, 203)");

      expect(await peopleOf()).toEqual([
        { ...person(201, "provider@example.test"), ...stopped },
      ]);
      expect(await peopleOf(401)).toEqual([
        { ...person(203, "provider-203@example.test"), ...stopped },
      ]);
    });

    const LIVE = ["approved", "running", "paused"];
    const signOff = (status: string) => `
      ${withoutStatusMachine(`
        update public.crm_campaigns
        set status = '${status}', approval_round = 2,
          content_hash = crm_private.campaign_content_hash(id),
          approved_content_hash = crm_private.campaign_content_hash(id)
        where id = ${CAMPAIGN}`)}
      insert into public.crm_campaign_decisions
        (campaign_id, approval_round, content_hash, decision, decided_at, decider_user_id, decider_sales_id)
      select id, 2, approved_content_hash, 'approved', now(), '${MEMBER}', owner_sales_id
      from public.crm_campaigns where id = ${CAMPAIGN};`;
    const approvalOf = async () => {
      await database.exec("reset role");
      return (
        await rowsOf(`
          select campaign.status,
            campaign.content_hash = crm_private.campaign_content_hash(campaign.id) as is_hash_current,
            campaign.content_hash = decision.content_hash as is_approved_content,
            campaign.approved_content_hash = decision.content_hash as is_decision_kept
          from public.crm_campaigns as campaign
          join public.crm_campaign_decisions as decision
            on decision.campaign_id = campaign.id and decision.approval_round = 2
          where campaign.id = ${CAMPAIGN}`)
      )[0];
    };
    const addKeptPerson = `
      insert into public.crm_campaign_people (campaign_id, contact_id, chosen_address)
      values (${CAMPAIGN}, 201, 'kept@example.test');`;

    it.each(
      ["needs_approval", ...LIVE, "rejected"].flatMap((status) => [
        [status, "the recipient's contact changes", ""],
        [status, "two of its people become one", addKeptPerson],
      ]),
    )(
      "returns a campaign that was %s to draft when %s",
      async (status, _change, setup) => {
        await database.exec(
          `${addContact(201, "kept@example.test")} ${setup} ${signOff(status)}`,
        );
        await become("authenticated", MEMBER);

        await merge(CAMPAIGN, 201);

        expect(await approvalOf()).toEqual({
          status: "draft",
          is_hash_current: true,
          is_approved_content: false,
          is_decision_kept: true,
        });
      },
    );

    it.each(
      LIVE.flatMap(
        (status) =>
          [
            [
              status,
              "another contact is merged into a recipient",
              "",
              included,
            ],
            [
              status,
              "a merge only stops a restricted recipient",
              restrict(CAMPAIGN),
              stopped,
            ],
          ] as const,
      ),
    )("keeps a campaign %s when %s", async (status, _change, setup, state) => {
      await database.exec(
        `${addContact(201, "other@example.test")} ${setup} ${signOff(status)}`,
      );
      await become("authenticated", MEMBER);

      await merge(201, CAMPAIGN);

      expect(await peopleOf()).toEqual([
        { ...person(CAMPAIGN, "provider@example.test"), ...state },
      ]);
      expect(await approvalOf()).toEqual({
        status,
        is_hash_current: true,
        is_approved_content: true,
        is_decision_kept: true,
      });
    });

    it("leaves a finished campaign finished", async () => {
      await database.exec(
        `${addContact(201, "kept@example.test")} ${signOff("finished")}`,
      );
      await become("authenticated", MEMBER);

      await merge(CAMPAIGN, 201);

      expect((await campaignRow()).status).toBe("finished");
    });

    it("refuses to move people for a caller outside the contacts' scope", async () => {
      await database.exec(addContact(201, "run@example.test", RUN));
      const move = (loser: number, winner: number) =>
        codeOf(`select crm_private.move_campaign_people(${loser}, ${winner})`);

      await become("authenticated", MEMBER);
      expect(await move(RUN_CAMPAIGN, 201)).toBe("42501");
      await become("authenticated", NON_MEMBER);
      expect(await move(RUN_CAMPAIGN, 201)).toBe("42501");
      await become("anon");
      expect(await move(RUN_CAMPAIGN, 201)).toBe("42501");
    });
  });
});

describe("previewing the people list", () => {
  const previewSql = (ids: string, campaign: number | null = null) =>
    `select public.preview_campaign_people(${ids}, ${campaign}) as result`;
  const preview = async (ids: number[], campaign: number | null = null) =>
    (await rowsOf(previewSql(`'{${ids}}'`, campaign)))[0].result as {
      included: Record<string, unknown>[];
      excluded: Record<string, unknown>[];
      excluded_counts: Record<string, number>;
    };
  const asReader = async (userId: string) => {
    await become("authenticated", userId);
    await database.exec("set transaction read only");
  };
  const EACH_ID = [201, 202, 203, 204, 205, 206, 207, 208, 209, 210];
  const EACH_JUDGED = {
    included: [
      { contact_id: 207, chosen_address: "same@example.test" },
      { contact_id: 209, chosen_address: "clean-one@example.test" },
      { contact_id: 210, chosen_address: "clean-two@example.test" },
    ],
    excluded: [
      { contact_id: 201, reason: "do_not_contact" },
      { contact_id: 202, reason: "no_direct_address" },
      { contact_id: 203, reason: "shared_address" },
      { contact_id: 204, reason: "contacted_recently" },
      { contact_id: 205, reason: "in_running_campaign" },
      { contact_id: 206, reason: "closed_deal" },
      { contact_id: 208, reason: "duplicate_address" },
    ],
    excluded_counts: {
      do_not_contact: 1,
      no_direct_address: 1,
      shared_address: 1,
      contacted_recently: 1,
      in_running_campaign: 1,
      closed_deal: 1,
      duplicate_address: 1,
    },
  };

  it("three synthetic contacts with one restricted give two included and name the restricted one, in a read-only transaction", async () => {
    await database.exec(`
      ${addContact(201, "blocked@example.test")} ${restrict(201)}
      ${addContact(202, "one@example.test")}
      ${addContact(203, "two@example.test")}`);
    await asReader(MEMBER);

    expect(await preview([201, 202, 203])).toEqual({
      included: [
        { contact_id: 202, chosen_address: "one@example.test" },
        { contact_id: 203, chosen_address: "two@example.test" },
      ],
      excluded: [{ contact_id: 201, reason: "do_not_contact" }],
      excluded_counts: {
        do_not_contact: 1,
        no_direct_address: 0,
        shared_address: 0,
        contacted_recently: 0,
        in_running_campaign: 0,
        closed_deal: 0,
        duplicate_address: 0,
      },
    });
  });

  it("names the reason for each exclusion without a campaign, in the order asked and once per contact", async () => {
    await database.exec(ONE_OF_EACH_EXCLUSION);
    await asReader(MEMBER);

    expect(await preview([...EACH_ID, 201, 209])).toEqual(EACH_JUDGED);
    expect(
      (await preview([208, 207])).included.map((row) => row.contact_id),
    ).toEqual([208]);
    expect(await preview([])).toMatchObject({ included: [], excluded: [] });
  });

  it("previews for a campaign what building its list then keeps and leaves out", async () => {
    await database.exec(ONE_OF_EACH_EXCLUSION);
    await become("authenticated", MEMBER);

    const previewed = await preview(EACH_ID, CAMPAIGN);
    const built = (
      await rowsOf(
        `select public.build_campaign_people(${CAMPAIGN}, '{${EACH_ID}}') as result`,
      )
    )[0].result;

    expect(previewed).toEqual(EACH_JUDGED);
    expect(built).toMatchObject({
      included: previewed.included,
      excluded: previewed.excluded_counts,
    });
  });

  it("does not count a running campaign's own people against it", async () => {
    await database.exec(
      `${addContact(201, "busy@example.test")} ${addCampaign(401, "running", 201)}`,
    );
    await asReader(MEMBER);

    expect((await preview([201], 401)).excluded).toEqual([]);
    expect((await preview([201])).excluded).toEqual([
      { contact_id: 201, reason: "in_running_campaign" },
    ]);
  });

  it("judges a run member's contacts against their own run", async () => {
    await database.exec(`
      ${addContact(201, "run@example.test", RUN)}
      ${addContact(202, "recent-run@example.test", RUN)}
      insert into public.crm_activity_events
        (source, source_event_id, channel, direction, occurred_at, summary, contact_id, actor_type, actor_id, fixture_run_id)
      values ('synthetic', 'run-event', 'email', 'outbound', now(), 'Sent an introduction', 202, 'human', 'synthetic', '${RUN}');`);
    await asReader(RUN_MEMBER);

    for (const campaign of [null, RUN_CAMPAIGN])
      expect(await preview([201, 202], campaign)).toMatchObject({
        included: [{ contact_id: 201, chosen_address: "run@example.test" }],
        excluded: [{ contact_id: 202, reason: "contacted_recently" }],
      });
  });

  it("refuses a bad list and anything outside the caller's scope", async () => {
    await database.exec(`
      ${addContact(201, "run@example.test", RUN)}
      ${addContact(202, "new@example.test")}`);
    await asReader(MEMBER);

    const invalid = { code: "22023", hint: "crm_campaign_invalid" };
    const notFound = { code: "P0002", hint: "crm_campaign_not_found" };
    for (const [sql, failure] of [
      [previewSql("null"), invalid],
      [previewSql("'{202,null}'"), invalid],
      [previewSql("'{{202},{202}}'"), invalid],
      [previewSql("'{202}'", 999), notFound],
      [previewSql("'{202}'", RUN_CAMPAIGN), notFound],
      [previewSql("'{201,202}'"), { code: "42501" }],
      [previewSql("'{202,999}'"), { code: "23503" }],
    ] as const)
      expect({ sql, failure: await failureOf(sql) }).toEqual({ sql, failure });

    for (const [role, userId] of [["anon"], ["authenticated", NON_MEMBER]]) {
      await become(role, userId);
      expect({ role, code: await codeOf(previewSql("'{202}'")) }).toEqual({
        role,
        code: "42501",
      });
    }
  });
});

describe("creating a campaign for an owner", () => {
  const AGENT = "00000000-0000-4000-8000-000000000006";
  const INBOX = "sales@example.test";
  const LATER_INBOX = "later@example.test";
  const addAgent = `
    insert into auth.users (id, email, is_sso_user, raw_app_meta_data)
    values ('${AGENT}', 'agent@example.test', true, '{"actor_type": "agent"}');`;
  const changeInbox = (change: string, email = INBOX) =>
    `update public.crm_google_accounts set ${change} where account_id = '${inboxId(email)}';`;
  const create = (owner: number, rest = "'Spring practices'") =>
    `select public.create_campaign_for_owner(${owner}, ${rest}) as id`;
  const salesIdOf = async (userId: string) =>
    Number((await rowsOf(`select ${memberId(userId)} as id`))[0].id);
  const campaignCount = async () => {
    await database.exec("reset role");
    return (
      await rowsOf("select count(*)::int as count from public.crm_campaigns")
    )[0].count;
  };

  const callers: [string, () => Promise<void>, string][] = [
    [
      "an agent",
      () => become("authenticated", AGENT, { actor_type: "agent" }),
      AGENT,
    ],
    [
      "a service caller acting for an agent",
      async () => {
        await become("service_role");
        await database.exec("set local crm.audit_actor_type = 'agent'");
      },
      "system",
    ],
  ];
  it.each(callers)(
    "%s creates a draft owned by a connected teammate with that owner's inbox and is recorded as its preparer",
    async (_caller, becomeCaller, actorId) => {
      await database.exec(`
        ${addAgent} ${addInbox(LATER_INBOX)} ${addInbox(INBOX)}
        ${changeInbox("connected_at = now() - interval '1 day'")}`);
      const owner = await salesIdOf(MEMBER);
      await becomeCaller();

      const [{ id }] = await rowsOf(
        create(
          owner,
          `'Spring practices', '{"state": "TX"}', 'Book a short call'`,
        ),
      );

      await database.exec("reset role");
      expect(
        await rowsOf(`
          select name, audience_filter, goal, status, owner_sales_id, sending_account_ids, content_hash, fixture_run_id
          from public.crm_campaigns where id = ${id}`),
      ).toEqual([
        {
          name: "Spring practices",
          audience_filter: { state: "TX" },
          goal: "Book a short call",
          status: "draft",
          owner_sales_id: owner,
          sending_account_ids: [inboxId(INBOX)],
          content_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
          fixture_run_id: null,
        },
      ]);
      expect(
        await rowsOf(
          `select actor_type, actor_id from public.crm_campaign_preparers where campaign_id = ${id}`,
        ),
      ).toEqual([{ actor_type: "agent", actor_id: actorId }]);
    },
  );

  const changeMember = (change: string) =>
    `update auth.users set ${change} where id = '${MEMBER}';`;
  it.each([
    [
      "is disabled",
      `delete from public.crm_google_accounts where account_id = '${inboxId(INBOX)}';
       update public.sales set disabled = true where user_id = '${MEMBER}';
       ${addInbox(INBOX)}`,
    ],
    ["is banned", changeMember("banned_until = now() + interval '1 day'")],
    ["is deleted", changeMember("deleted_at = now()")],
    [
      "is an agent",
      changeMember(`raw_app_meta_data = '{"actor_type": "agent"}'`),
    ],
    [
      "is an agent marked only by its CRM role",
      changeMember(`raw_app_meta_data = '{"crm_role": "agent"}'`),
    ],
    [
      "has no inbox",
      `delete from public.crm_google_accounts where account_id = '${inboxId(INBOX)}';`,
    ],
    [
      "must reconnect",
      changeInbox("status = 'reconnect_needed', capabilities = '{}'"),
    ],
    [
      "did not allow sending",
      changeInbox(
        "capabilities = '{https://www.googleapis.com/auth/gmail.readonly}'",
      ),
    ],
    [
      "belongs to another run",
      `update public.sales set fixture_run_id = '${RUN}' where user_id = '${MEMBER}';`,
    ],
    [
      "has an inbox only in another run",
      changeInbox(`fixture_run_id = '${RUN}'`),
    ],
  ])("refuses an owner who %s", async (_name, change) => {
    await database.exec(`${addAgent} ${addInbox(INBOX)}`);
    const owner = await salesIdOf(MEMBER);
    await become("authenticated", AGENT, { actor_type: "agent" });
    expect(await failureOf(create(owner))).toBeNull();
    await database.exec(`reset role; ${change}`);
    await become("authenticated", AGENT, { actor_type: "agent" });

    expect(await failureOf(create(owner))).toEqual({
      code: "22023",
      hint: "crm_campaign_owner_not_connected",
    });
  });

  it("refuses an owner in another run exactly as it refuses an unknown one", async () => {
    await database.exec(`
      ${addInbox(INBOX)}
      ${changeInbox(`owner_sales_id = ${memberId(RUN_MEMBER)}, fixture_run_id = '${RUN}'`)}`);
    const runOwner = await salesIdOf(RUN_MEMBER);
    await become("authenticated", RUN_MEMBER);
    expect(await failureOf(create(runOwner))).toBeNull();

    await become("authenticated", MEMBER);
    const refusal = await errorOf(create(runOwner));
    expect(refusal.code).toBe("22023");
    expect(await errorOf(create(999_999))).toEqual(refusal);
  });

  it("refuses invalid settings without echoing them, and callers who are not members", async () => {
    await database.exec(addInbox(INBOX));
    const owner = await salesIdOf(MEMBER);
    const before = await campaignCount();
    await become("authenticated", MEMBER);

    for (const rest of [
      "null",
      "''",
      "' '",
      `'${"n".repeat(121)}'`,
      "'Spring', null",
      "'Spring', '[]'",
      "'Spring', '{}', 'Patient name: Jane Roe'",
    ]) {
      const sql = create(owner, rest);
      expect({ sql, failure: await failureOf(sql) }).toEqual({
        sql,
        failure: { code: "22023", hint: "crm_campaign_invalid" },
      });
      expect((await errorOf(sql)).message).toBe("invalid campaign settings");
    }

    for (const [role, userId] of [["anon"], ["authenticated", NON_MEMBER]]) {
      await become(role, userId);
      for (const id of [owner, 999_999])
        expect({ role, code: await codeOf(create(id)) }).toEqual({
          role,
          code: "42501",
        });
    }
    expect(await campaignCount()).toBe(before);
  });
});

describe("campaign lifecycle", () => {
  const INBOX = "sales@example.test";
  const AGENT = { actor_type: "agent" };
  const STATUSES = [
    "draft",
    "needs_approval",
    "approved",
    "running",
    "paused",
    "finished",
    "rejected",
  ];
  const ALLOWED_MOVES: Record<string, string[]> = {
    draft: ["needs_approval"],
    needs_approval: ["draft", "approved", "rejected"],
    approved: ["draft", "running"],
    running: ["draft", "paused", "finished"],
    paused: ["draft", "running", "finished"],
    finished: [],
    rejected: ["draft"],
  };
  const STATUS_INVALID = {
    code: "22023",
    hint: "crm_campaign_status_invalid",
  };
  const AGENT_FORBIDDEN = {
    code: "42501",
    hint: "crm_campaign_agent_forbidden",
  };
  const NOT_FOUND = { code: "P0002", hint: "crm_campaign_not_found" };

  const READY = `
    ${addInbox(INBOX)}
    update public.crm_campaigns
    set start_date = '2027-02-01', daily_new_people = 20, sending_start_hour = 9, sending_end_hour = 17,
      time_zone = 'America/New_York', sending_account_ids = '{${inboxId(INBOX)}}',
      postal_address = '1 Synthetic Way', unsubscribe_line = 'Reply stop and we will not write again',
      approval_round = 1
    where id = ${CAMPAIGN};
    update public.crm_campaign_people set assigned_account_id = '${inboxId(INBOX)}' where id = ${CAMPAIGN};`;
  const moveTo = (status: string) =>
    `update public.crm_campaigns set status = '${status}' where id = ${CAMPAIGN};`;
  const decide = (decision: string, round: number) => `
    insert into public.crm_campaign_decisions
      (campaign_id, approval_round, content_hash, decision, decided_at, decider_user_id, decider_sales_id)
    select id, ${round}, content_hash, '${decision}', now(), '${MEMBER}', owner_sales_id
    from public.crm_campaigns where id = ${CAMPAIGN};`;
  const seedStatus = (status: string, round = 2) =>
    withoutStatusMachine(`
      update public.crm_campaigns
      set status = '${status}', approval_round = ${round},
        content_hash = crm_private.campaign_content_hash(id),
        approved_content_hash = crm_private.campaign_content_hash(id)
      where id = ${CAMPAIGN}`);
  const submit = `select public.submit_campaign(${CAMPAIGN});`;
  const act = (action: string, campaign = CAMPAIGN) =>
    `select public.set_campaign_status(${campaign}, '${action}');`;
  const remove = (personId: number, campaign = CAMPAIGN) =>
    `select public.remove_campaign_person(${campaign}, ${personId});`;
  const campaignState = async () => {
    await database.exec("reset role");
    return (
      await rowsOf(`
        select status, approval_round,
          content_hash = crm_private.campaign_content_hash(id) as is_hash_current,
          content_hash = approved_content_hash as is_approved_content
        from public.crm_campaigns where id = ${CAMPAIGN}`)
    )[0];
  };
  const personState = async () =>
    (
      await rowsOf(
        `select state from public.crm_campaign_people where id = ${CAMPAIGN}`,
      )
    )[0].state;

  it("taking a person out keeps a seeded approval, and the status machine refuses moves it does not allow", async () => {
    await database.exec(READY);
    await become("authenticated", MEMBER);
    await database.exec(submit);
    await database.exec(
      `reset role; ${decide("approved", 2)} ${moveTo("approved")}`,
    );

    await become("authenticated", MEMBER);
    await database.exec(remove(CAMPAIGN));

    expect(await campaignState()).toEqual({
      status: "approved",
      approval_round: 2,
      is_hash_current: true,
      is_approved_content: true,
    });
    expect(await personState()).toBe("removed");

    await database.exec(decide("rejected", 3));
    for (const from of STATUSES)
      for (const to of STATUSES.filter((status) => status !== from)) {
        await database.exec(seedStatus(from, to === "rejected" ? 3 : 2));
        expect({ from, to, failure: await failureOf(moveTo(to)) }).toEqual({
          from,
          to,
          failure: ALLOWED_MOVES[from].includes(to) ? null : STATUS_INVALID,
        });
      }

    await database.exec(seedStatus("needs_approval", 4));
    for (const undecided of ["approved", "rejected"])
      expect(await failureOf(moveTo(undecided))).toEqual(STATUS_INVALID);
    await database.exec(`
      ${seedStatus("needs_approval")}
      update public.crm_campaigns set content_hash = '${HASH}' where id = ${CAMPAIGN}`);
    expect(await failureOf(moveTo("approved"))).toEqual(STATUS_INVALID);
    await database.exec(`
      ${seedStatus("approved")}
      update public.crm_campaigns set content_hash = '${HASH}' where id = ${CAMPAIGN}`);
    expect(await failureOf(moveTo("running"))).toEqual(STATUS_INVALID);
    expect(
      await failureOf(`
        insert into public.crm_campaigns (name, audience_filter, owner_sales_id, status, approved_content_hash)
        values ('Other', '{}', ${memberId(MEMBER)}, 'running', '${HASH}')`),
    ).toEqual(STATUS_INVALID);

    for (const [status, action] of [
      ["approved", "start"],
      ["paused", "resume"],
    ]) {
      await database.exec(`reset role; ${seedStatus(status)}`);
      await become("authenticated", MEMBER, AGENT);
      expect(await failureOf(act(action))).toEqual(AGENT_FORBIDDEN);
      expect((await campaignState()).status).toBe(status);

      await become("authenticated", MEMBER);
      await database.exec(act(action));
      expect((await campaignState()).status).toBe("running");
    }
  });

  const MARKED_BY_ROLE = `update auth.users set raw_app_meta_data = '{"crm_role": "agent"}' where id = '${MEMBER}';`;
  const becomeServiceAgent = async () => {
    await become("service_role");
    await database.exec("set local crm.audit_actor_type = 'agent'");
  };

  it.each([
    ["an agent session", "", () => become("authenticated", MEMBER, AGENT)],
    [
      "an agent account marked only by its CRM role",
      MARKED_BY_ROLE,
      () => become("authenticated", MEMBER),
    ],
    ["a service caller acting for an agent", "", becomeServiceAgent],
  ])(
    "%s can neither start nor resume a campaign, whatever its status",
    async (_caller, setup, becomeAgent) => {
      await database.exec(setup);

      for (const status of STATUSES)
        for (const action of ["start", "resume"]) {
          await database.exec(`reset role; ${seedStatus(status)}`);
          await becomeAgent();
          expect({
            status,
            action,
            failure: await failureOf(act(action)),
          }).toEqual({ status, action, failure: AGENT_FORBIDDEN });
          expect((await campaignState()).status).toBe(status);
        }
    },
  );

  it("names the status problem to a human who starts or resumes a draft, and hides another run's campaign from an agent", async () => {
    await database.exec(seedStatus("draft"));

    await become("authenticated", MEMBER);
    for (const action of ["start", "resume"])
      expect(await failureOf(act(action))).toEqual(STATUS_INVALID);

    await become("authenticated", MEMBER, AGENT);
    expect(await failureOf(act("pause"))).toEqual(STATUS_INVALID);
    for (const action of ["start", "resume"])
      expect(await failureOf(act(action, RUN_CAMPAIGN))).toEqual(NOT_FOUND);
  });

  it("a human starts, pauses, resumes and finishes a campaign, and an agent may pause and withdraw", async () => {
    await database.exec(seedStatus("approved"));
    await become("authenticated", MEMBER);

    for (const [action, status, refused] of [
      ["start", "running", ["start", "resume", "withdraw"]],
      ["pause", "paused", ["start", "pause", "withdraw"]],
      ["resume", "running", ["start", "resume"]],
      [
        "finish",
        "finished",
        ["start", "pause", "resume", "finish", "withdraw"],
      ],
    ] as const) {
      expect(await rowsOf(act(action))).toEqual([
        { set_campaign_status: status },
      ]);
      for (const next of refused)
        expect({ status, next, failure: await failureOf(act(next)) }).toEqual({
          status,
          next,
          failure: STATUS_INVALID,
        });
    }
    expect(await failureOf(act("approve"))).toEqual({
      code: "22023",
      hint: "crm_campaign_invalid",
    });

    for (const [from, action, to] of [
      ["running", "pause", "paused"],
      ["needs_approval", "withdraw", "draft"],
      ["approved", "withdraw", "draft"],
      ["rejected", "withdraw", "draft"],
    ]) {
      await database.exec(`reset role; ${seedStatus(from)}`);
      await become("authenticated", MEMBER, AGENT);
      await database.exec(act(action));
      expect((await campaignState()).status).toBe(to);
    }
  });

  const unset = (column: string) =>
    `update public.crm_campaigns set ${column} = null where id = ${CAMPAIGN}`;
  const changeInbox = (change: string) =>
    `update public.crm_google_accounts set ${change} where account_id = '${inboxId(INBOX)}'`;

  it.each([
    ...[
      "start_date",
      "daily_new_people",
      "sending_start_hour",
      "sending_end_hour",
      "time_zone",
      "postal_address",
      "unsubscribe_line",
    ].map((column) => [column, unset(column)]),
    [
      "sending_account_ids, person_inboxes",
      `update public.crm_campaigns set sending_account_ids = '{}' where id = ${CAMPAIGN}`,
    ],
    [
      "person_inboxes",
      `update public.crm_campaign_people set assigned_account_id = null where id = ${CAMPAIGN}`,
    ],
    [
      "steps",
      `delete from public.crm_campaign_steps where campaign_id = ${CAMPAIGN}`,
    ],
    [
      "people",
      `update public.crm_campaign_people set state = 'removed' where id = ${CAMPAIGN}`,
    ],
    [
      "messages",
      `insert into public.crm_campaign_steps (campaign_id, step_order, day_offset, purpose)
       values (${CAMPAIGN}, 2, 3, 'Follow up')`,
    ],
  ])(
    "submit refuses an incomplete campaign and names what is missing: %s",
    async (detail, change) => {
      await database.exec(`${READY} ${change}`);
      await become("authenticated", MEMBER);

      expect(await failureOf(submit)).toEqual({
        code: "22023",
        hint: "crm_campaign_incomplete",
        detail,
      });
    },
  );

  it.each([
    [
      "disconnected",
      changeInbox(
        "status = 'disconnected', capabilities = '{}', disconnected_at = now()",
      ),
    ],
    [
      "waiting for a reconnect",
      changeInbox("status = 'reconnect_needed', capabilities = '{}'"),
    ],
    [
      "connected without permission to send",
      changeInbox(
        "capabilities = '{https://www.googleapis.com/auth/gmail.readonly}'",
      ),
    ],
    ["in another fixture run", changeInbox(`fixture_run_id = '${RUN}'`)],
    [
      "unknown, next to a usable one",
      `update public.crm_campaigns set sending_account_ids = sending_account_ids || '${HASH}'::text where id = ${CAMPAIGN}`,
    ],
  ])("submit refuses a sending inbox that is %s", async (_name, change) => {
    await database.exec(`${READY} ${change}`);
    await become("authenticated", MEMBER);

    expect(await failureOf(submit)).toEqual({
      code: "22023",
      hint: "crm_campaign_incomplete",
      detail: "sending_account_ids",
    });
    expect((await campaignState()).status).toBe("draft");
  });

  const WITHOUT_ADDRESS = `
    ${READY} update public.crm_campaigns set postal_address = null where id = ${CAMPAIGN};`;
  const savedAddress = async () => {
    await database.exec("reset role");
    return (
      await rowsOf(
        `select postal_address from public.crm_campaigns where id = ${CAMPAIGN}`,
      )
    )[0].postal_address;
  };

  it("refuses to submit a campaign when neither it nor the sending settings have a postal address", async () => {
    await database.exec(`
      ${WITHOUT_ADDRESS}
      insert into public.crm_campaign_sending_settings (postal_address, fixture_run_id)
      values (null, null), ('9 Other Run Road', '${RUN}');`);
    await become("authenticated", MEMBER);

    expect(await failureOf(submit)).toEqual({
      code: "22023",
      hint: "crm_campaign_incomplete",
      detail: "postal_address",
    });
    expect((await campaignState()).status).toBe("draft");
    expect(await savedAddress()).toBeNull();
  });

  it("submits a campaign with the sending settings' postal address when it has none", async () => {
    await database.exec(`
      ${WITHOUT_ADDRESS}
      insert into public.crm_campaign_sending_settings (postal_address)
      values ('5 Workspace Street');`);
    await become("authenticated", MEMBER);

    await database.exec(submit);

    expect(await savedAddress()).toBe("5 Workspace Street");
    const submitted = {
      status: "needs_approval",
      approval_round: 2,
      is_hash_current: true,
      is_approved_content: null,
    };
    expect(await campaignState()).toEqual(submitted);

    await database.exec(
      "update public.crm_campaign_sending_settings set postal_address = '6 Later Street'",
    );
    expect(await savedAddress()).toBe("5 Workspace Street");
    expect(await campaignState()).toEqual(submitted);
  });

  it("submits a campaign with its own postal address when the sending settings have another", async () => {
    await database.exec(`
      ${READY}
      insert into public.crm_campaign_sending_settings (postal_address)
      values ('5 Workspace Street');`);
    await become("authenticated", MEMBER);

    await database.exec(submit);

    expect(await savedAddress()).toBe("1 Synthetic Way");
  });

  it("submits a complete campaign once, for a new approval round, and records who submitted it", async () => {
    await database.exec(READY);
    await become("authenticated", MEMBER, AGENT);

    await database.exec(submit);

    expect(await failureOf(submit)).toEqual(STATUS_INVALID);
    expect(await campaignState()).toEqual({
      status: "needs_approval",
      approval_round: 2,
      is_hash_current: true,
      is_approved_content: null,
    });
    expect(
      await rowsOf(
        `select actor_type from public.crm_campaign_preparers where campaign_id = ${CAMPAIGN} order by id`,
      ),
    ).toEqual([{ actor_type: "human" }, { actor_type: "agent" }]);
  });

  it("a content change through note_campaign_change returns an approved campaign to draft", async () => {
    await database.exec(`
      ${seedStatus("approved")}
      update public.crm_campaign_messages set body = body || ' Thanks' where campaign_id = ${CAMPAIGN};
      select crm_private.note_campaign_change(${CAMPAIGN})`);

    expect(await campaignState()).toEqual({
      status: "draft",
      approval_round: 2,
      is_hash_current: true,
      is_approved_content: false,
    });
  });

  it("removing a person refuses another campaign's person, a finished campaign and a caller outside the scope", async () => {
    await database.exec(seedStatus("finished"));

    await become("authenticated", MEMBER);
    expect(await failureOf(remove(RUN_CAMPAIGN))).toEqual({
      code: "P0002",
      hint: "crm_campaign_person_not_found",
    });
    expect(await failureOf(remove(CAMPAIGN))).toEqual(STATUS_INVALID);
    for (const call of [
      remove(RUN_CAMPAIGN, RUN_CAMPAIGN),
      act("finish", RUN_CAMPAIGN),
      `select public.submit_campaign(${RUN_CAMPAIGN})`,
    ])
      expect({ call, failure: await failureOf(call) }).toEqual({
        call,
        failure: NOT_FOUND,
      });
    for (const [role, userId] of [["anon"], ["authenticated", NON_MEMBER]]) {
      await become(role, userId);
      for (const call of [remove(CAMPAIGN), act("finish"), submit])
        expect({ role, call, code: await codeOf(call) }).toEqual({
          role,
          call,
          code: "42501",
        });
    }
  });

  it("leaves a stopped person stopped when someone takes them out", async () => {
    await database.exec(`
      update public.crm_campaign_people set state = 'stopped', stop_reason = 'restricted' where id = ${CAMPAIGN}`);
    await become("authenticated", MEMBER);

    await database.exec(remove(CAMPAIGN));

    expect(await personState()).toBe("stopped");
  });

  const INVALID = { code: "22023", hint: "crm_campaign_invalid" };
  const PERSON_NOT_FOUND = {
    code: "P0002",
    hint: "crm_campaign_person_not_found",
  };
  const SECOND_INBOX = "second@example.test";
  const BACK_TO_DRAFT = {
    status: "draft",
    approval_round: 2,
    is_hash_current: true,
    is_approved_content: false,
  };
  const STILL_APPROVED = {
    ...BACK_TO_DRAFT,
    status: "approved",
    is_approved_content: true,
  };
  const TWO_ADDRESSES = `
    update public.contacts
    set email_jsonb = '[{"email": "provider@example.test", "type": "Work"}, {"email": "desk@example.test", "type": "Work"}]'
    where id = ${CAMPAIGN};`;
  const APPROVED = `
    ${READY} ${addInbox(SECOND_INBOX)} ${TWO_ADDRESSES} ${seedStatus("approved")};`;
  const save = (settings: unknown) =>
    `select public.save_campaign('${JSON.stringify(settings)}') as id;`;
  const setAddress = (
    address: string,
    personId = CAMPAIGN,
    campaign = CAMPAIGN,
  ) =>
    `select public.set_campaign_person_address(${campaign}, ${personId}, '${address}');`;
  const excluded = (detail: string) => ({
    code: "22023",
    hint: "crm_campaign_person_excluded",
    detail,
  });
  const savedPerson = async () =>
    (
      await rowsOf(
        `select chosen_address, assigned_account_id from public.crm_campaign_people where id = ${CAMPAIGN}`,
      )
    )[0];

  it("an address or inbox change returns a seeded approved campaign to draft", async () => {
    await database.exec(APPROVED);
    for (const change of [
      setAddress("Desk@Example.test"),
      save({
        id: CAMPAIGN,
        sending_account_ids: [inboxId(INBOX), inboxId(SECOND_INBOX)],
      }),
    ]) {
      await database.exec(`reset role; ${seedStatus("approved")}`);
      await become("authenticated", MEMBER);
      await database.exec(change);

      expect({ change, ...(await campaignState()) }).toEqual({
        change,
        ...BACK_TO_DRAFT,
      });
    }
    expect(await savedPerson()).toEqual({
      chosen_address: "desk@example.test",
      assigned_account_id: inboxId(INBOX),
    });

    await become("authenticated", MEMBER);
    const [{ id }] = await rowsOf(
      save({ name: "Autumn practices", audience_filter: {} }),
    );
    await database.exec("reset role");
    expect(
      await rowsOf(`
        select campaign.status, campaign.owner_sales_id = ${memberId(MEMBER)} as is_owner,
          campaign.content_hash = crm_private.campaign_content_hash(campaign.id) as is_hash_current,
          preparer.actor_id
        from public.crm_campaigns as campaign
        join public.crm_campaign_preparers as preparer on preparer.campaign_id = campaign.id
        where campaign.id = ${id}`),
    ).toEqual([
      {
        status: "draft",
        is_owner: true,
        is_hash_current: true,
        actor_id: MEMBER,
      },
    ]);

    await database.exec(seedStatus("approved"));
    await become("authenticated", MEMBER);
    for (const forged of [
      { status: "running" },
      { owner_sales_id: 1 },
      { content_hash: HASH },
      { approved_content_hash: HASH },
      { approval_round: 9 },
      { fixture_run_id: RUN },
    ])
      for (const target of [
        { id: CAMPAIGN },
        { name: "Other", audience_filter: {} },
      ]) {
        const call = save({ ...target, ...forged });
        expect({ call, failure: await failureOf(call) }).toEqual({
          call,
          failure: INVALID,
        });
      }
    expect(await campaignState()).toEqual(STILL_APPROVED);
  });

  it("saving campaign settings refuses invalid or out-of-scope changes and keeps an approval they do not touch", async () => {
    await database.exec(`
      ${APPROVED}
      ${addInbox("run@example.test")}
      update public.crm_google_accounts set fixture_run_id = '${RUN}' where account_id = '${inboxId("run@example.test")}';`);
    await become("authenticated", MEMBER);

    for (const settings of [
      null,
      [],
      "name",
      { id: "abc" },
      { id: null, name: "Other", audience_filter: {} },
      { name: "No audience" },
      { id: CAMPAIGN, name: " " },
      { id: CAMPAIGN, daily_new_people: 0 },
      { id: CAMPAIGN, daily_new_people: "many" },
      { id: CAMPAIGN, sending_start_hour: 18 },
      { id: CAMPAIGN, sending_account_ids: null },
      { id: CAMPAIGN, time_zone: "Mars/Olympus" },
    ])
      expect({ settings, failure: await failureOf(save(settings)) }).toEqual({
        settings,
        failure: INVALID,
      });
    expect(
      await errorOf(save({ id: CAMPAIGN, goal: "Patient name: Jane Roe" })),
    ).toEqual({ code: "22023", message: "invalid campaign settings" });
    for (const account of [HASH, inboxId("run@example.test")])
      expect(
        await failureOf(save({ id: CAMPAIGN, sending_account_ids: [account] })),
      ).toEqual({ code: "22023", hint: "crm_campaign_account_invalid" });
    expect(await failureOf(save({ id: RUN_CAMPAIGN, name: "Other" }))).toEqual(
      NOT_FOUND,
    );

    await database.exec(
      save({
        id: CAMPAIGN,
        name: "Renamed",
        goal: "Book a call",
        time_zone: "Europe/Paris",
      }),
    );
    expect(await campaignState()).toEqual(STILL_APPROVED);
    expect(
      await rowsOf(
        `select name, goal, time_zone, daily_new_people from public.crm_campaigns where id = ${CAMPAIGN}`,
      ),
    ).toEqual([
      {
        name: "Renamed",
        goal: "Book a call",
        time_zone: "Europe/Paris",
        daily_new_people: 20,
      },
    ]);

    await become("authenticated", MEMBER);
    for (const [accounts, assigned] of [
      [[inboxId(SECOND_INBOX)], inboxId(SECOND_INBOX)],
      [[], null],
      [[inboxId(INBOX)], inboxId(INBOX)],
    ]) {
      await database.exec(
        save({ id: CAMPAIGN, sending_account_ids: accounts }),
      );
      expect((await savedPerson()).assigned_account_id).toBe(assigned);
    }

    await database.exec(`reset role; ${seedStatus("finished")}`);
    await become("authenticated", MEMBER);
    expect(await failureOf(save({ id: CAMPAIGN, name: "Other" }))).toEqual(
      STATUS_INVALID,
    );

    const create = save({ name: "Other", audience_filter: {} });
    await become("service_role");
    expect(await failureOf(create)).toEqual({
      code: "42501",
      hint: "crm_campaign_owner_required",
    });
    for (const [role, userId] of [["anon"], ["authenticated", NON_MEMBER]]) {
      await become(role, userId);
      expect({ role, code: await codeOf(create) }).toEqual({
        role,
        code: "42501",
      });
    }
  });

  it.each([
    [
      "an agent session",
      "",
      () => become("authenticated", MEMBER, AGENT),
      { actor_type: "agent", actor_id: MEMBER },
    ],
    [
      "an agent account marked only by its CRM role",
      MARKED_BY_ROLE,
      () => become("authenticated", MEMBER),
      { actor_type: "agent", actor_id: MEMBER },
    ],
    [
      "a service caller acting for an agent",
      "",
      becomeServiceAgent,
      { actor_type: "agent", actor_id: "system" },
    ],
  ])(
    "%s can describe a campaign but not set its inboxes or sending settings",
    async (_caller, setup, becomeAgent, preparer) => {
      await database.exec(`${APPROVED} ${setup}`);
      const savedCampaigns = async () => {
        await database.exec("reset role");
        return rowsOf("select * from public.crm_campaigns order by id");
      };
      const before = await savedCampaigns();
      await becomeAgent();

      for (const setting of [
        { sending_account_ids: [inboxId(SECOND_INBOX)] },
        { sending_account_ids: [] },
        { start_date: "2027-03-01" },
        { daily_new_people: 30 },
        { daily_new_people: 20 },
        { daily_new_people: "many" },
        { sending_start_hour: 8 },
        { sending_end_hour: 18 },
        { time_zone: "Europe/Paris" },
        { time_zone: "Mars/Olympus" },
        { postal_address: "2 Synthetic Way" },
        { unsubscribe_line: null },
      ])
        for (const target of [
          { id: CAMPAIGN, name: "Renamed" },
          { name: "New", audience_filter: {} },
        ]) {
          const settings = { ...target, ...setting };
          expect({
            settings,
            failure: await failureOf(save(settings)),
          }).toEqual({ settings, failure: AGENT_FORBIDDEN });
        }
      expect(await savedCampaigns()).toEqual(before);

      await becomeAgent();
      await database.exec(
        save({ id: CAMPAIGN, name: "Renamed", goal: "Book a call" }),
      );
      const [renamed] = await savedCampaigns();
      expect(renamed).toEqual({
        ...before[0],
        name: "Renamed",
        goal: "Book a call",
        updated_at: expect.any(Date),
      });
      expect(
        await rowsOf(
          `select actor_type, actor_id from public.crm_campaign_preparers
           where campaign_id = ${CAMPAIGN} and actor_type <> 'human'`,
        ),
      ).toEqual([preparer]);
    },
  );

  it("a submitted campaign keeps its whole schedule, and a draft can clear it", async () => {
    await database.exec(APPROVED);
    const fields = [
      "start_date",
      "sending_start_hour",
      "sending_end_hour",
      "time_zone",
    ];
    const noSchedule = Object.fromEntries(fields.map((key) => [key, null]));
    const schedule = async () => {
      await database.exec("reset role");
      return (
        await rowsOf(
          `select status, start_date::text, sending_start_hour, sending_end_hour, time_zone
           from public.crm_campaigns where id = ${CAMPAIGN}`,
        )
      )[0];
    };
    const moved = {
      start_date: "2027-03-01",
      sending_start_hour: 8,
      sending_end_hour: 12,
      time_zone: "Europe/Paris",
    };

    for (const status of ["needs_approval", "approved", "running", "paused"]) {
      await database.exec(`reset role; ${seedStatus(status)}`);
      await become("authenticated", MEMBER);
      for (const cleared of [
        ...fields.map((key) => ({ [key]: null })),
        noSchedule,
      ])
        expect({
          status,
          cleared,
          failure: await failureOf(save({ id: CAMPAIGN, ...cleared })),
        }).toEqual({ status, cleared, failure: INVALID });

      await database.exec(save({ id: CAMPAIGN, ...moved }));
      expect(await schedule()).toEqual({ status, ...moved });
    }

    await database.exec(seedStatus("approved"));
    await become("authenticated", MEMBER);
    await database.exec(
      save({ id: CAMPAIGN, daily_new_people: 30, start_date: null }),
    );
    expect(await schedule()).toEqual({
      ...moved,
      status: "draft",
      start_date: null,
    });

    await become("authenticated", MEMBER);
    await database.exec(save({ id: CAMPAIGN, ...noSchedule }));
    expect(await failureOf(submit)).toEqual({
      code: "22023",
      hint: "crm_campaign_incomplete",
      detail: fields.join(", "),
    });
    expect(await schedule()).toEqual({ ...noSchedule, status: "draft" });
  });

  it("changing a person's address refuses an excluded, duplicate or foreign address", async () => {
    await database.exec(`
      ${APPROVED}
      insert into public.contacts (id, last_name, email_jsonb)
      values (301, 'Provider', '[{"email": "other@example.test", "type": "Work"}, {"email": "desk@example.test", "type": "Work"}]');
      insert into public.crm_campaign_people (campaign_id, contact_id, chosen_address, assigned_account_id)
      values (${CAMPAIGN}, 301, 'desk@example.test', '${inboxId(INBOX)}');
      ${seedStatus("approved")}`);
    await become("authenticated", MEMBER);

    await database.exec(setAddress(" Provider@example.test "));
    for (const [call, failure] of [
      [setAddress("desk@example.test"), excluded("duplicate_address")],
      [setAddress("other@example.test"), excluded("no_direct_address")],
      [setAddress(" "), INVALID],
      [
        `select public.set_campaign_person_address(${CAMPAIGN}, ${CAMPAIGN}, null)`,
        INVALID,
      ],
      [setAddress("desk@example.test", RUN_CAMPAIGN), PERSON_NOT_FOUND],
      [setAddress("desk@example.test", RUN_CAMPAIGN, RUN_CAMPAIGN), NOT_FOUND],
    ] as const)
      expect({ call, failure: await failureOf(call) }).toEqual({
        call,
        failure,
      });
    expect(await campaignState()).toEqual(STILL_APPROVED);

    await database.exec(`
      insert into public.contact_restrictions (contact_id, source, reason_code)
      values (${CAMPAIGN}, 'manual', 'requested')`);
    await become("authenticated", MEMBER);
    expect(await failureOf(setAddress("desk@example.test"))).toEqual(
      excluded("do_not_contact"),
    );

    await database.exec(remove(CAMPAIGN));
    expect(await failureOf(setAddress("desk@example.test"))).toEqual(INVALID);

    for (const [role, userId] of [["anon"], ["authenticated", NON_MEMBER]]) {
      await become(role, userId);
      expect({
        role,
        code: await codeOf(setAddress("desk@example.test")),
      }).toEqual({ role, code: "42501" });
    }
  });

  const SECOND_STEP = 202;
  const TWO_STEPS = [
    { day_offset: 0, purpose: "Introduce the service" },
    { day_offset: 3, purpose: "Follow up" },
  ];
  const TWO_STEP_CAMPAIGN = `
    ${READY} ${addInbox(SECOND_INBOX)} ${TWO_ADDRESSES}
    insert into public.crm_campaign_steps (id, campaign_id, step_order, day_offset, purpose)
    overriding system value values (${SECOND_STEP}, ${CAMPAIGN}, 2, 3, 'Follow up');
    insert into public.crm_campaign_messages (campaign_id, person_id, step_id, subject, body)
    values (${CAMPAIGN}, ${CAMPAIGN}, ${SECOND_STEP}, '${SUBJECT}', '${BODY}');`;
  const LIMIT_EXCEEDED = {
    code: "22023",
    hint: "crm_campaign_limit_exceeded",
  };
  const setSteps = (steps: unknown, campaign = CAMPAIGN) =>
    `select public.set_campaign_steps(${campaign}, '${JSON.stringify(steps)}') as steps;`;
  const setMessages = (messages: unknown, campaign = CAMPAIGN) =>
    `select public.set_campaign_messages(${campaign}, '${JSON.stringify(messages)}');`;
  const message = (change: Record<string, unknown> = {}) => ({
    person_id: CAMPAIGN,
    step_id: CAMPAIGN,
    subject: SUBJECT,
    body: BODY,
    ...change,
  });
  const savedSteps = () =>
    rowsOf(`
      select id, step_order, day_offset, purpose from public.crm_campaign_steps
      where campaign_id = ${CAMPAIGN} order by step_order`);
  const savedMessages = () =>
    rowsOf(`
      select person_id, step_id, subject, body from public.crm_campaign_messages
      where campaign_id = ${CAMPAIGN} order by person_id, step_id`);

  it("a content change returns a seeded approved campaign to draft", async () => {
    await database.exec(TWO_STEP_CAMPAIGN);
    for (const change of [
      setMessages([message({ body: BODY.replace("short", "quick") })]),
      setAddress("Desk@Example.test"),
      save({
        id: CAMPAIGN,
        sending_account_ids: [inboxId(INBOX), inboxId(SECOND_INBOX)],
      }),
      setSteps([
        { day_offset: 0, purpose: "Follow up" },
        { day_offset: 3, purpose: "Introduce the service" },
      ]),
    ]) {
      await database.exec(`reset role; ${seedStatus("approved")}`);
      expect(await campaignState()).toEqual(STILL_APPROVED);
      await become("authenticated", MEMBER);
      await database.exec(change);

      expect({ change, ...(await campaignState()) }).toEqual({
        change,
        ...BACK_TO_DRAFT,
      });
    }

    await database.exec(`reset role; ${seedStatus("approved")}`);
    const [{ id: stepId }] = await savedSteps();
    await become("authenticated", MEMBER);
    const unsafe = setMessages([
      message({ step_id: stepId, body: "Patient name: Jane Roe" }),
    ]);
    expect(await failureOf(unsafe)).toEqual(INVALID);
    expect(await errorOf(unsafe)).toEqual({
      code: "22023",
      message: "invalid campaign message",
    });
    expect(await campaignState()).toEqual(STILL_APPROVED);
  });

  it.each(["needs_approval", "running", "paused", "rejected"])(
    "a step or message change returns a %s campaign to draft",
    async (status) => {
      await database.exec(TWO_STEP_CAMPAIGN);
      for (const change of [
        setMessages([message({ subject: "A new subject" })]),
        setSteps([TWO_STEPS[0], { ...TWO_STEPS[1], day_offset: 4 }]),
      ]) {
        await database.exec(`reset role; ${seedStatus(status)}`);
        await become("authenticated", MEMBER, AGENT);
        await database.exec(change);

        expect({ change, ...(await campaignState()) }).toEqual({
          change,
          ...BACK_TO_DRAFT,
        });
      }
      expect(
        await rowsOf(
          `select actor_type from public.crm_campaign_preparers where campaign_id = ${CAMPAIGN} order by id`,
        ),
      ).toEqual([{ actor_type: "human" }, { actor_type: "agent" }]);
    },
  );

  it("replacing the steps drops their messages, and saving the same steps again changes nothing", async () => {
    await database.exec(`${TWO_STEP_CAMPAIGN} ${seedStatus("approved")}`);
    const messages = await savedMessages();
    await become("authenticated", MEMBER);

    expect(await rowsOf(setSteps(TWO_STEPS))).toEqual([
      {
        steps: [
          { step_id: CAMPAIGN, step_order: 1 },
          { step_id: SECOND_STEP, step_order: 2 },
        ],
      },
    ]);
    expect(await campaignState()).toEqual(STILL_APPROVED);
    expect(await savedMessages()).toEqual(messages);

    const fiveSteps = [0, 2, 5, 9, 365].map((day_offset, index) => ({
      day_offset,
      purpose: `Touch ${index + 1}`,
    }));
    await become("authenticated", MEMBER);
    const [{ steps }] = await rowsOf(setSteps(fiveSteps));
    await database.exec("reset role");
    const saved = await savedSteps();
    expect(saved).toEqual(
      fiveSteps.map((step, index) => ({
        ...step,
        id: expect.any(Number),
        step_order: index + 1,
      })),
    );
    expect(steps).toEqual(
      saved.map(({ id, step_order }) => ({ step_id: id, step_order })),
    );
    expect(await savedMessages()).toEqual([]);
  });

  it("setting steps refuses invalid, finished or out-of-scope changes without echoing the text", async () => {
    await database.exec(`${TWO_STEP_CAMPAIGN} ${seedStatus("approved")}`);
    const [first, second] = TWO_STEPS;
    await become("authenticated", MEMBER);

    for (const steps of [
      null,
      {},
      "steps",
      [],
      [null],
      ["step"],
      [[]],
      [{ day_offset: 0 }],
      [{ purpose: "Follow up" }],
      [{ ...first, step_order: 1 }],
      [{ ...first, day_offset: "0" }],
      [{ ...first, day_offset: 1.5 }],
      [{ ...first, day_offset: -1 }],
      [{ ...first, day_offset: 366 }],
      [{ ...first, day_offset: null }],
      [{ ...first, purpose: null }],
      [{ ...first, purpose: 7 }],
      [{ ...first, purpose: " " }],
      [{ ...first, purpose: "a".repeat(201) }],
      [{ ...first, purpose: "Patient name: Jane Roe" }],
      [second, first],
      [first, { ...second, day_offset: 0 }],
      [first, {}],
    ]) {
      const call = setSteps(steps);
      expect({ steps, failure: await failureOf(call) }).toEqual({
        steps,
        failure: INVALID,
      });
      expect((await errorOf(call)).message).toBe("invalid campaign steps");
    }
    expect(
      await failureOf(`select public.set_campaign_steps(${CAMPAIGN}, null)`),
    ).toEqual(INVALID);
    expect(
      await failureOf(
        setSteps(
          Array.from({ length: 6 }, (_, day_offset) => ({
            ...first,
            day_offset,
          })),
        ),
      ),
    ).toEqual(LIMIT_EXCEEDED);
    expect(await failureOf(setSteps(TWO_STEPS, RUN_CAMPAIGN))).toEqual(
      NOT_FOUND,
    );
    expect(await campaignState()).toEqual(STILL_APPROVED);

    await database.exec(seedStatus("finished"));
    await become("authenticated", MEMBER);
    expect(await failureOf(setSteps(TWO_STEPS))).toEqual(STATUS_INVALID);
    for (const [role, userId] of [["anon"], ["authenticated", NON_MEMBER]]) {
      await become(role, userId);
      expect({ role, code: await codeOf(setSteps(TWO_STEPS)) }).toEqual({
        role,
        code: "42501",
      });
    }
  });

  it("setting messages adds and updates several at once, and saving the same text again changes nothing", async () => {
    await database.exec(`
      ${TWO_STEP_CAMPAIGN}
      delete from public.crm_campaign_messages where step_id = ${SECOND_STEP};
      ${seedStatus("approved")}`);
    await become("authenticated", MEMBER);

    for (const unchanged of [[], [message()]]) {
      await database.exec(setMessages(unchanged));
      expect(await campaignState()).toEqual(STILL_APPROVED);
      await become("authenticated", MEMBER);
    }

    const messages = [
      message({ subject: "A new subject" }),
      message({ step_id: SECOND_STEP, body: "Did you see my last note?" }),
    ];
    await database.exec(setMessages(messages));

    expect(await campaignState()).toEqual(BACK_TO_DRAFT);
    expect(await savedMessages()).toEqual(messages);
  });

  it("setting messages refuses invalid, finished or out-of-scope changes without echoing the text", async () => {
    await database.exec(`
      ${TWO_STEP_CAMPAIGN}
      insert into public.contacts (id, last_name) values (301, 'Provider'), (302, 'Provider');
      insert into public.crm_campaign_people (id, campaign_id, contact_id, chosen_address, state, stop_reason)
      overriding system value values
        (301, ${CAMPAIGN}, 301, 'removed@example.test', 'removed', null),
        (302, ${CAMPAIGN}, 302, 'stopped@example.test', 'stopped', 'restricted');
      ${seedStatus("approved")}`);
    const messages = await savedMessages();
    await become("authenticated", MEMBER);

    for (const refused of [
      null,
      {},
      "messages",
      [null],
      ["message"],
      [[]],
      [{ person_id: CAMPAIGN, step_id: CAMPAIGN, subject: SUBJECT }],
      [message({ campaign_id: CAMPAIGN })],
      [message({ person_id: `${CAMPAIGN}` })],
      [message({ person_id: null })],
      [message({ person_id: 1.5 })],
      [message({ step_id: -1 })],
      [message({ subject: null })],
      [message({ subject: " " })],
      [message({ subject: "Hello\nthere" })],
      [message({ subject: "a".repeat(201) })],
      [message({ subject: "Patient name: Jane Roe" })],
      [message({ subject: "Automatic reply" })],
      [message({ body: 7 })],
      [message({ body: "" })],
      [message({ body: "a ".repeat(2001) })],
      [message({ body: "Click here to UNSUBSCRIBE" })],
      [message({ person_id: RUN_CAMPAIGN })],
      [message({ person_id: 301 })],
      [message({ person_id: 302 })],
      [message({ step_id: RUN_CAMPAIGN })],
      [message({ body: "First" }), message({ body: "Second" })],
      [
        message({ body: "Changed" }),
        message({ step_id: SECOND_STEP, body: "" }),
      ],
    ]) {
      const call = setMessages(refused);
      expect({ refused, failure: await failureOf(call) }).toEqual({
        refused,
        failure: INVALID,
      });
      expect((await errorOf(call)).message).toBe("invalid campaign message");
    }
    expect(
      await failureOf(`select public.set_campaign_messages(${CAMPAIGN}, null)`),
    ).toEqual(INVALID);
    expect(
      await failureOf(setMessages(Array.from({ length: 5001 }, () => null))),
    ).toEqual(LIMIT_EXCEEDED);
    expect(await failureOf(setMessages([message()], RUN_CAMPAIGN))).toEqual(
      NOT_FOUND,
    );
    expect(await campaignState()).toEqual(STILL_APPROVED);
    expect(await savedMessages()).toEqual(messages);

    await database.exec(seedStatus("finished"));
    await become("authenticated", MEMBER);
    for (const call of [setMessages([message()]), setMessages([])])
      expect(await failureOf(call)).toEqual(STATUS_INVALID);
    for (const [role, userId] of [["anon"], ["authenticated", NON_MEMBER]]) {
      await become(role, userId);
      expect({ role, code: await codeOf(setMessages([message()])) }).toEqual({
        role,
        code: "42501",
      });
    }
  });

  const FORBIDDEN = {
    code: "42501",
    hint: "crm_campaign_approval_forbidden",
  };
  const STALE = { code: "40001", hint: "crm_campaign_stale" };
  const CONFLICT = { code: "23505", hint: "crm_campaign_decision_conflict" };
  const NEEDS_APPROVAL = {
    ...BACK_TO_DRAFT,
    status: "needs_approval",
    is_approved_content: null,
  };
  const CURRENT_HASH = `(select content_hash from public.crm_campaigns where id = ${CAMPAIGN})`;
  const addMember = (userId: string, appMetadata: Record<string, string>) => `
    insert into auth.users (id, email, is_sso_user, raw_app_meta_data)
    values ('${userId}', '${userId}@example.test', true, '${JSON.stringify(appMetadata)}');`;
  const mark = (userId: string, appMetadata: Record<string, string>) =>
    `update auth.users set raw_app_meta_data = '${JSON.stringify(appMetadata)}' where id = '${userId}';`;
  const SUBMITTED = `
    ${TWO_STEP_CAMPAIGN}
    ${addMember(APPROVER, { crm_role: "approver" })}
    ${addMember(SECOND_APPROVER, { crm_role: "approver" })}
    ${submit}`;
  const decideCampaign = ({
    campaign = CAMPAIGN as number | null,
    round = "2",
    hash = CURRENT_HASH,
    decision = "'approved'",
    reason = "null",
  } = {}) =>
    `select * from public.decide_campaign(${campaign}, ${round}, ${hash}, ${decision}, ${reason});`;
  const approve = decideCampaign();
  const decisionsOf = (round: number) =>
    rowsOf(`
      select decision, decider_user_id, reason from public.crm_campaign_decisions
      where campaign_id = ${CAMPAIGN} and approval_round = ${round}`);

  it("approval is lost on a changed word, address, inbox or order but kept when a person is taken out", async () => {
    await database.exec(SUBMITTED);
    await become("authenticated", APPROVER);
    await database.exec(approve);
    expect(await campaignState()).toEqual(STILL_APPROVED);

    const word = setMessages([
      message({ body: BODY.replace("short", "quick") }),
    ]);
    const running = { ...STILL_APPROVED, status: "running" };
    for (const [name, change, expected] of [
      ["one word", word, BACK_TO_DRAFT],
      ["one address", setAddress("desk@example.test"), BACK_TO_DRAFT],
      [
        "one inbox",
        save({ id: CAMPAIGN, sending_account_ids: [inboxId(SECOND_INBOX)] }),
        BACK_TO_DRAFT,
      ],
      [
        "the order",
        setSteps([
          { ...TWO_STEPS[1], day_offset: 0 },
          { ...TWO_STEPS[0], day_offset: 3 },
        ]),
        BACK_TO_DRAFT,
      ],
      [
        "the daily number",
        save({ id: CAMPAIGN, daily_new_people: 21 }),
        BACK_TO_DRAFT,
      ],
      [
        "the footer",
        save({ id: CAMPAIGN, postal_address: "2 Synthetic Way" }),
        BACK_TO_DRAFT,
      ],
      ["a word while running", act("start") + word, BACK_TO_DRAFT],
      ["a person taken out", remove(CAMPAIGN), STILL_APPROVED],
      [
        "a person taken out while running",
        act("start") + remove(CAMPAIGN),
        running,
      ],
    ] as const) {
      await database.exec("savepoint change");
      await become("authenticated", MEMBER);
      await database.exec(change);

      expect({ name, ...(await campaignState()) }).toEqual({
        name,
        ...expected,
      });
      if (expected === BACK_TO_DRAFT) {
        await become("authenticated", MEMBER);
        expect({ name, failure: await failureOf(act("start")) }).toEqual({
          name,
          failure: STATUS_INVALID,
        });
      }
      await database.exec("rollback to savepoint change");
    }
  });

  it("an agent, a teammate without the role and the author with someone else's inbox cannot approve", async () => {
    await database.exec(`
      ${TWO_STEP_CAMPAIGN}
      ${addMember(APPROVER, { crm_role: "approver" })}
      ${addMember(SECOND_APPROVER, {})}
      ${mark(MEMBER, { crm_role: "approver" })}
      update public.crm_google_accounts set owner_sales_id = ${memberId(APPROVER)}
      where account_id = '${inboxId(SECOND_INBOX)}';
      update public.crm_campaigns
      set sending_account_ids = '{${inboxId(INBOX)},${inboxId(SECOND_INBOX)}}' where id = ${CAMPAIGN};
      ${submit}`);

    for (const [caller, userId, stored, claimed] of [
      ["an agent session", APPROVER, { crm_role: "approver" }, AGENT],
      [
        "a session with the agent role",
        APPROVER,
        { crm_role: "approver" },
        { crm_role: "agent" },
      ],
      ["an agent account", APPROVER, { crm_role: "agent" }, {}],
      [
        "an approver account marked as an agent",
        APPROVER,
        { crm_role: "approver", ...AGENT },
        {},
      ],
      ["a teammate without the role", SECOND_APPROVER, {}, {}],
      [
        "a teammate who claims the role",
        SECOND_APPROVER,
        {},
        { crm_role: "approver" },
      ],
      [
        "the author with someone else's inbox",
        MEMBER,
        { crm_role: "approver" },
        { crm_role: "approver" },
      ],
    ] as const) {
      await database.exec(`reset role; ${mark(userId, stored)}`);
      await become("authenticated", userId, claimed);
      for (const decision of ["'approved'", "'rejected'"])
        expect({
          caller,
          failure: await failureOf(decideCampaign({ decision })),
        }).toEqual({ caller, failure: FORBIDDEN });
      expect({ caller, decisions: await decisionsOf(2) }).toEqual({
        caller,
        decisions: [],
      });
    }
    expect(await campaignState()).toEqual(NEEDS_APPROVAL);

    await become("authenticated", MEMBER);
    await database.exec(
      save({ id: CAMPAIGN, sending_account_ids: [inboxId(INBOX)] }) + submit,
    );
    await database.exec(decideCampaign({ round: "3" }));

    expect(await decisionsOf(3)).toEqual([
      { decision: "approved", decider_user_id: MEMBER, reason: null },
    ]);
    expect(await campaignState()).toEqual({
      ...STILL_APPROVED,
      approval_round: 3,
    });
  });

  it("two approvals at the same time leave one decision", async () => {
    await database.exec(SUBMITTED);
    await become("authenticated", APPROVER);

    const [first, second] = await Promise.all([
      rowsOf(approve),
      rowsOf(approve),
    ]);

    expect(first).toEqual([
      expect.objectContaining({
        approval_round: 2,
        decision: "approved",
        decider_user_id: APPROVER,
      }),
    ]);
    expect(second).toEqual(first);
    expect(await decisionsOf(2)).toHaveLength(1);

    for (const other of [
      decideCampaign({ decision: "'rejected'" }),
      decideCampaign({ reason: "'Looks right'" }),
    ])
      expect(await failureOf(other)).toEqual(CONFLICT);
    await become("authenticated", SECOND_APPROVER);
    expect(await failureOf(approve)).toEqual(CONFLICT);
    expect(await campaignState()).toEqual(STILL_APPROVED);
  });

  it.each([
    [
      "a teammate who prepared part of it",
      APPROVER,
      `insert into public.crm_campaign_preparers (campaign_id, actor_type, actor_id, sales_id)
       values (${CAMPAIGN}, 'human', '${APPROVER}', ${memberId(APPROVER)})`,
      FORBIDDEN,
    ],
    [
      "a teammate whose agent prepared part of it",
      APPROVER,
      `insert into public.crm_campaign_preparers (campaign_id, actor_type, actor_id, sales_id)
       values (${CAMPAIGN}, 'agent', 'synthetic-agent', ${memberId(APPROVER)})`,
      FORBIDDEN,
    ],
    [
      "a banned approver",
      APPROVER,
      `update auth.users set banned_until = now() + interval '1 day' where id = '${APPROVER}'`,
      FORBIDDEN,
    ],
    [
      "a deleted approver",
      APPROVER,
      `update auth.users set deleted_at = now() where id = '${APPROVER}'`,
      FORBIDDEN,
    ],
    [
      "a disabled approver",
      APPROVER,
      `update public.sales set disabled = true where user_id = '${APPROVER}'`,
      { code: "42501" },
    ],
    [
      "an approver in another fixture run",
      APPROVER,
      `update public.sales set fixture_run_id = '${RUN}' where user_id = '${APPROVER}'`,
      NOT_FOUND,
    ],
    [
      "the author whose inbox waits for a reconnect",
      MEMBER,
      changeInbox("status = 'reconnect_needed', capabilities = '{}'"),
      FORBIDDEN,
    ],
    [
      "the author whose inbox may not send",
      MEMBER,
      changeInbox(
        "capabilities = '{https://www.googleapis.com/auth/gmail.readonly}'",
      ),
      FORBIDDEN,
    ],
    [
      "someone who is not a member",
      NON_MEMBER,
      mark(NON_MEMBER, { crm_role: "approver" }),
      { code: "42501" },
    ],
  ])("refuses a decision by %s", async (_name, userId, change, failure) => {
    await database.exec(`
      ${SUBMITTED} ${mark(MEMBER, { crm_role: "approver" })} ${change}`);
    await become("authenticated", userId, { crm_role: "approver" });

    expect(
      await failureOf(decideCampaign({ hash: `'${HASH}'` })),
    ).toMatchObject(failure);
  });

  it("lets only signed-in callers reach the decision", async () => {
    await database.exec(SUBMITTED);
    for (const role of ["anon", "service_role"]) {
      await become(role, APPROVER, { crm_role: "approver" });
      expect({
        role,
        ...(await errorOf(decideCampaign({ hash: `'${HASH}'` }))),
      }).toEqual({
        role,
        code: "42501",
        message: "permission denied for function decide_campaign",
      });
    }
  });

  it("refuses an approval of an old round, other content or a withdrawn campaign", async () => {
    await database.exec(SUBMITTED);
    await become("authenticated", APPROVER);
    for (const stale of [
      decideCampaign({ round: "1" }),
      decideCampaign({ round: "3" }),
      decideCampaign({ hash: `'${HASH}'` }),
    ])
      expect({ stale, failure: await failureOf(stale) }).toEqual({
        stale,
        failure: STALE,
      });

    await database.exec(
      `reset role; update public.crm_campaign_messages set body = 'Edited' where campaign_id = ${CAMPAIGN}`,
    );
    await become("authenticated", APPROVER);
    expect(await failureOf(approve)).toEqual(STALE);

    await become("authenticated", MEMBER);
    await database.exec(act("withdraw"));
    await become("authenticated", APPROVER);
    expect(await failureOf(approve)).toEqual(STALE);
    expect(await decisionsOf(2)).toEqual([]);
  });

  it.each([
    ["do_not_contact", restrict(CAMPAIGN)],
    [
      "no_direct_address",
      `update public.contacts set email_jsonb = '[{"email": "desk@example.test", "type": "Work"}]' where id = ${CAMPAIGN};`,
    ],
    ["shared_address", addCompany(301, "provider@example.test", CAMPAIGN)],
    ["contacted_recently", logActivity(CAMPAIGN, 10)],
    ["in_running_campaign", addCampaign(401, "running", CAMPAIGN)],
    ["closed_deal", addDeal(501, "won", CAMPAIGN)],
  ])(
    "refuses to approve, but not to reject, a person who is now excluded: %s",
    async (reason, change) => {
      await database.exec(`${SUBMITTED} ${change}`);
      await become("authenticated", APPROVER);

      expect(await failureOf(approve)).toEqual({
        code: "22023",
        hint: "crm_campaign_people_excluded",
        detail: JSON.stringify({ [reason]: 1 }).replace(":", ": "),
      });
      expect(await campaignState()).toEqual(NEEDS_APPROVAL);

      await become("authenticated", APPROVER);
      await database.exec(decideCampaign({ decision: "'rejected'" }));
      expect((await campaignState()).status).toBe("rejected");
    },
  );

  it("does not check a person who was taken out", async () => {
    await database.exec(`
      ${SUBMITTED}
      ${addContact(301, "other@example.test")} ${restrict(301)}
      insert into public.crm_campaign_people (campaign_id, contact_id, chosen_address, state)
      values (${CAMPAIGN}, 301, 'other@example.test', 'removed');
      update public.crm_campaigns set content_hash = crm_private.campaign_content_hash(id) where id = ${CAMPAIGN}`);
    await become("authenticated", APPROVER);

    await database.exec(approve);

    expect(await campaignState()).toEqual(STILL_APPROVED);
  });

  it.each([
    [
      "sending_account_ids",
      changeInbox("status = 'reconnect_needed', capabilities = '{}'"),
    ],
    ["people", remove(CAMPAIGN)],
  ])(
    "refuses to approve a campaign that lost what it needs after it was submitted: %s",
    async (detail, change) => {
      await database.exec(`${SUBMITTED} ${change}`);
      await become("authenticated", APPROVER);

      expect(await failureOf(approve)).toEqual({
        code: "22023",
        hint: "crm_campaign_incomplete",
        detail,
      });
      expect(await decisionsOf(2)).toEqual([]);
    },
  );

  it("records a rejection with its reason and refuses an invalid decision without echoing the text", async () => {
    await database.exec(SUBMITTED);
    await become("authenticated", APPROVER);

    for (const invalid of [
      { campaign: null },
      { round: "null" },
      { round: "0" },
      { hash: "null" },
      { hash: "'abc'" },
      { decision: "null" },
      { decision: "'maybe'" },
      { reason: "' '" },
      { reason: `'${"a".repeat(501)}'` },
      { reason: "'Patient name: Jane Roe'" },
    ]) {
      const call = decideCampaign(invalid);
      expect({ invalid, failure: await failureOf(call) }).toEqual({
        invalid,
        failure: INVALID,
      });
      expect((await errorOf(call)).message).toBe("invalid campaign decision");
    }

    await database.exec(
      decideCampaign({ decision: "'rejected'", reason: "'Too long'" }),
    );

    expect(await decisionsOf(2)).toEqual([
      {
        decision: "rejected",
        decider_user_id: APPROVER,
        reason: "Too long",
      },
    ]);
    expect(await campaignState()).toEqual({
      ...NEEDS_APPROVAL,
      status: "rejected",
    });
  });

  describe("versions", () => {
    const readVersion = async (campaign = CAMPAIGN) =>
      (
        await rowsOf(`select public.campaign_version(${campaign}) as version`)
      )[0].version as string;
    const assertVersion = (version: string | null, campaign = CAMPAIGN) =>
      `select public.assert_campaign_version(${campaign}, ${version === null ? "null" : `'${version}'`});`;

    it("refuses a version that any change made stale and gives the current one", async () => {
      await database.exec(TWO_STEP_CAMPAIGN);
      await become("authenticated", MEMBER);
      let seen = await readVersion();
      expect(seen).toMatch(/^[0-9a-f]{64}$/);

      for (const change of [
        save({ id: CAMPAIGN, name: "Renamed" }),
        save({ id: CAMPAIGN, sending_end_hour: 18 }),
        setMessages([message({ body: "Changed" })]),
        setAddress("desk@example.test"),
        submit,
        act("withdraw"),
        remove(CAMPAIGN),
      ]) {
        expect(await failureOf(assertVersion(seen))).toBeNull();

        await database.exec(change);

        const current = await readVersion();
        expect({
          change,
          failure: await failureOf(assertVersion(seen)),
        }).toEqual({
          change,
          failure: {
            code: "40001",
            hint: "crm_campaign_version_stale",
            detail: current,
          },
        });
        expect(current).not.toBe(seen);
        seen = current;
      }
    });

    it("keeps the version across repeated saves, session time zones and read-only reads", async () => {
      await become("authenticated", MEMBER);
      await database.exec(save({ id: CAMPAIGN, name: "Renamed" }));
      const version = await readVersion();

      await database.exec("reset role; savepoint later");
      await database.exec(
        `update public.crm_campaigns set updated_at = now() + interval '1 hour' where id = ${CAMPAIGN};
         set local time zone 'Asia/Tokyo'`,
      );
      await become("authenticated", MEMBER);
      expect(await readVersion()).toBe(version);

      await database.exec("set transaction read only");
      expect(await readVersion()).toBe(version);
    });

    it("refuses a missing version, a campaign outside the scope and a caller who is not signed in", async () => {
      await become("authenticated", MEMBER);
      for (const missing of [null, "", " "])
        expect(await failureOf(assertVersion(missing))).toEqual(INVALID);
      for (const call of [
        `select public.campaign_version(${RUN_CAMPAIGN})`,
        assertVersion(HASH, RUN_CAMPAIGN),
      ])
        expect({ call, failure: await failureOf(call) }).toEqual({
          call,
          failure: NOT_FOUND,
        });

      for (const [role, userId] of [["anon"], ["authenticated", NON_MEMBER]]) {
        await become(role, userId);
        for (const call of [
          `select public.campaign_version(${CAMPAIGN})`,
          assertVersion(HASH),
        ])
          expect({ role, call, code: await codeOf(call) }).toEqual({
            role,
            call,
            code: "42501",
          });
      }
    });

    it("a request key keeps the campaign it made", async () => {
      await become("authenticated", MEMBER);
      const claim = () =>
        rowsOf(`
          select replayed, result_entity_type, result_entity_id
          from crm_private.claim_request_key('save_campaign', 'synthetic-key', '${HASH}')`);
      const complete = (entityType: string) =>
        `select crm_private.complete_request_key(
          'save_campaign', 'synthetic-key', '${HASH}', '${entityType}', ${CAMPAIGN}, gen_random_uuid());`;
      expect((await claim())[0].replayed).toBe(false);
      expect(await codeOf(complete("campaigns"))).toBe("22023");

      await database.exec(complete("crm_campaigns"));

      expect(await claim()).toEqual([
        {
          replayed: true,
          result_entity_type: "crm_campaigns",
          result_entity_id: CAMPAIGN,
        },
      ]);
    });
  });
});

describe("campaign sending settings", () => {
  const INBOX = "sales@example.test";
  const RUN_INBOX = "run@example.test";
  const DEFAULTS = {
    postal_address: null,
    sending_start_hour: 8,
    sending_end_hour: 17,
    weekdays_only: true,
  };
  const SAVED = {
    postal_address: "1 Synthetic Way\nSpringfield",
    sending_start_hour: 9,
    sending_end_hour: 16,
    weekdays_only: false,
  };
  const FORBIDDEN = { code: "42501", hint: "crm_campaign_sending_forbidden" };
  const SETTINGS_TABLES = [
    "crm_campaign_sending_settings",
    "crm_campaign_inbox_limits",
  ];
  const SETUP = `
    update public.sales set administrator = user_id in ('${MEMBER}', '${RUN_MEMBER}');
    insert into auth.users (id, email, is_sso_user) values ('${APPROVER}', 'teammate@example.test', true);
    ${addInbox(INBOX)}
    ${addInbox(RUN_INBOX)}
    update public.crm_google_accounts set owner_sales_id = ${memberId(RUN_MEMBER)}, fixture_run_id = '${RUN}'
    where account_id = '${inboxId(RUN_INBOX)}';`;

  const save = (settings: unknown) =>
    `select public.save_campaign_sending('${JSON.stringify(settings)}');`;
  const read = async (dayStart = "null") =>
    (
      await rowsOf(`select public.get_campaign_sending(${dayStart}) as sending`)
    )[0].sending;
  const inbox = (email: string, daily_limit = 40, sent_today = 0) => ({
    account_id: inboxId(email),
    account_email: email,
    daily_limit,
    sent_today,
  });
  const limit = (email: string, daily_limit: number) => ({
    account_id: inboxId(email),
    daily_limit,
  });
  const reassign = async (email: string, from: string, to: string) => {
    const record = (userId: string, state: string) =>
      `select crm_private.record_google_account('${inboxId(email)}', '${email}', ${memberId(userId)}, ${state});`;
    await database.exec(`
      reset role;
      ${record(from, "'{}', 'disconnected', now(), now()")}
      ${record(to, "'{https://www.googleapis.com/auth/gmail.send}', 'connected', now()")}`);
  };
  const savedRows = async () => {
    await database.exec("reset role");
    return Promise.all(
      SETTINGS_TABLES.map((table) =>
        rowsOf(`select * from public.${table} order by fixture_run_id`),
      ),
    );
  };

  beforeEach(() => database.exec(SETUP));

  it.each([
    ["the workspace", MEMBER, INBOX, RUN_MEMBER, RUN_INBOX],
    ["a fixture run", RUN_MEMBER, RUN_INBOX, MEMBER, INBOX],
  ])(
    "an administrator of %s saves settings that stay in that scope",
    async (_name, admin, adminInbox, outsider, outsiderInbox) => {
      await become("authenticated", admin);
      expect(await read()).toEqual({
        ...DEFAULTS,
        can_edit: true,
        default_inbox: inbox(adminInbox),
        inbox_limits: [],
      });

      await database.exec(
        save({ ...SAVED, account_id: inboxId(adminInbox), daily_limit: 200 }),
      );

      expect(await read()).toEqual({
        ...SAVED,
        can_edit: true,
        default_inbox: inbox(adminInbox, 200),
        inbox_limits: [limit(adminInbox, 200)],
      });
      await become("authenticated", outsider);
      expect(await read()).toEqual({
        ...DEFAULTS,
        can_edit: true,
        default_inbox: inbox(outsiderInbox),
        inbox_limits: [],
      });
    },
  );

  it("saves only the settings it is given", async () => {
    await become("authenticated", MEMBER);
    await database.exec(save(SAVED));

    await database.exec(save({ sending_end_hour: 24 }));
    await database.exec(save(limit(INBOX, 1)));
    await database.exec(save({ postal_address: null }));
    await database.exec(save({}));

    expect(await read()).toEqual({
      ...SAVED,
      sending_end_hour: 24,
      postal_address: null,
      can_edit: true,
      default_inbox: inbox(INBOX, 1),
      inbox_limits: [limit(INBOX, 1)],
    });
  });

  it("refuses invalid settings without echoing them or changing what is saved", async () => {
    const account_id = inboxId(INBOX);
    await become("authenticated", MEMBER);
    await database.exec(save({ ...SAVED, account_id, daily_limit: 50 }));
    const before = await savedRows();

    await become("authenticated", MEMBER);
    for (const settings of [
      null,
      [],
      "postal_address",
      { fixture_run_id: RUN },
      { postal_address: 5 },
      { postal_address: " " },
      { postal_address: "x".repeat(301) },
      { sending_start_hour: -1 },
      { sending_start_hour: 8.5 },
      { sending_start_hour: "8" },
      { sending_start_hour: null },
      { sending_start_hour: 16 },
      { sending_end_hour: 25 },
      { sending_end_hour: 100_000 },
      { weekdays_only: "true" },
      { weekdays_only: null },
      { account_id },
      { daily_limit: 40 },
      { account_id: "abc", daily_limit: 40 },
      { account_id: null, daily_limit: null },
      { account_id, daily_limit: 0 },
      { account_id, daily_limit: 201 },
      { account_id, daily_limit: "40" },
      { postal_address: "2 Changed Way", account_id, daily_limit: 201 },
    ])
      expect({ settings, failure: await failureOf(save(settings)) }).toEqual({
        settings,
        failure: { code: "22023", hint: "crm_campaign_invalid" },
      });
    expect(
      await errorOf(save({ postal_address: "Patient name: Jane Roe" })),
    ).toEqual({ code: "22023", message: "invalid campaign sending settings" });
    for (const unknown of [HASH, inboxId(RUN_INBOX)])
      expect(
        await failureOf(
          save({
            postal_address: "2 Changed Way",
            account_id: unknown,
            daily_limit: 40,
          }),
        ),
      ).toEqual({ code: "22023", hint: "crm_campaign_account_invalid" });

    expect(await savedRows()).toEqual(before);
  });

  it("a teammate reads the same settings and cannot save them", async () => {
    await become("authenticated", MEMBER);
    await database.exec(
      save({ ...SAVED, account_id: inboxId(INBOX), daily_limit: 50 }),
    );
    const before = await savedRows();

    await become("authenticated", APPROVER);
    expect(await read()).toEqual({
      ...SAVED,
      can_edit: false,
      default_inbox: null,
      inbox_limits: [limit(INBOX, 50)],
    });
    for (const settings of [
      { ...DEFAULTS, postal_address: "2 Changed Way" },
      { account_id: inboxId(INBOX), daily_limit: 60 },
      { unknown: true },
    ])
      expect(await failureOf(save(settings))).toEqual(FORBIDDEN);

    expect(await savedRows()).toEqual(before);
  });

  it("returns every limit saved for the scope, whoever owns the inbox", async () => {
    const teammateInbox = "teammate@example.test";
    await database.exec(`
      ${addInbox(teammateInbox)}
      update public.crm_google_accounts set owner_sales_id = ${memberId(APPROVER)}
      where account_id = '${inboxId(teammateInbox)}';`);
    await become("authenticated", MEMBER);
    await database.exec(save(limit(teammateInbox, 73)));
    await database.exec(save(limit(INBOX, 20)));
    const limits = [limit(teammateInbox, 73), limit(INBOX, 20)].sort((a, b) =>
      a.account_id < b.account_id ? -1 : 1,
    );

    expect(await read()).toMatchObject({
      default_inbox: inbox(INBOX, 20),
      inbox_limits: limits,
    });
    await become("authenticated", APPROVER);
    expect(await read()).toMatchObject({
      default_inbox: inbox(teammateInbox, 73),
      inbox_limits: limits,
    });
    await become("authenticated", RUN_MEMBER);
    expect(await read()).toMatchObject({ inbox_limits: [] });
  });

  it.each([
    ["the workspace", MEMBER, INBOX, RUN_MEMBER],
    ["a fixture run", RUN_MEMBER, RUN_INBOX, MEMBER],
  ])(
    "an inbox that leaves %s keeps the limit saved there",
    async (_from, owner, email, nextOwner) => {
      await become("authenticated", owner);
      await database.exec(save(limit(email, 55)));

      await reassign(email, owner, nextOwner);
      await become("authenticated", nextOwner);
      expect(await read()).toMatchObject({ inbox_limits: [] });
      await database.exec(save(limit(email, 31)));
      await database.exec(save(limit(email, 32)));

      expect(await read()).toMatchObject({ inbox_limits: [limit(email, 32)] });
      await become("authenticated", owner);
      expect(await read()).toMatchObject({ inbox_limits: [] });
      await reassign(email, nextOwner, owner);
      await become("authenticated", owner);
      expect(await read()).toMatchObject({
        default_inbox: { daily_limit: 55 },
        inbox_limits: [limit(email, 55)],
      });
    },
  );

  const changeUser = (change: string) =>
    `update auth.users set ${change} where id = '${MEMBER}'`;

  it.each<[string, string, Record<string, string>?]>([
    ["banned", changeUser("banned_until = now() + interval '1 day'")],
    ["deleted", changeUser("deleted_at = now()")],
    [
      "marked as an agent by its account role",
      changeUser(`raw_app_meta_data = '{"crm_role": "agent"}'`),
    ],
    [
      "marked as an agent by its account type",
      changeUser(`raw_app_meta_data = '{"actor_type": "agent"}'`),
    ],
    ["marked as an agent by its token role", "select 1", { crm_role: "agent" }],
    [
      "marked as an agent by its token type",
      "select 1",
      { actor_type: "agent" },
    ],
  ])(
    "an administrator who is %s cannot save",
    async (_name, change, appMetadata) => {
      await database.exec(change);
      await become("authenticated", MEMBER, appMetadata);

      expect(await read()).toMatchObject({ can_edit: false });
      expect(await failureOf(save(SAVED))).toEqual(FORBIDDEN);
      expect(await savedRows()).toEqual([[], []]);
    },
  );

  it("refuses to read or save for anyone who is not an active member", async () => {
    await database.exec(`
      delete from public.crm_google_accounts;
      update public.sales set disabled = true where user_id = '${MEMBER}';`);

    for (const [role, userId] of [
      ["authenticated", MEMBER],
      ["authenticated", NON_MEMBER],
      ["service_role"],
      ["anon"],
    ]) {
      await become(role, userId);
      for (const call of [save(SAVED), "select public.get_campaign_sending()"])
        expect({ role, call, code: await codeOf(call) }).toEqual({
          role,
          call,
          code: "42501",
        });
    }
    expect(await savedRows()).toEqual([[], []]);
  });

  it("members read the rows of their own scope, and nobody writes them directly", async () => {
    for (const [admin, account] of [
      [MEMBER, INBOX],
      [RUN_MEMBER, RUN_INBOX],
    ]) {
      await become("authenticated", admin);
      await database.exec(
        save({ ...SAVED, account_id: inboxId(account), daily_limit: 50 }),
      );
    }

    for (const table of SETTINGS_TABLES) {
      const runs = `select fixture_run_id from public.${table}`;
      for (const [userId, seen] of [
        [MEMBER, [{ fixture_run_id: null }]],
        [RUN_MEMBER, [{ fixture_run_id: RUN }]],
        [NON_MEMBER, []],
      ] as const) {
        await become("authenticated", userId);
        expect(await rowsOf(runs)).toEqual(seen);
      }
      for (const [role, userId] of [
        ["authenticated", MEMBER],
        ["service_role"],
        ["anon"],
      ]) {
        await become(role, userId);
        for (const write of [
          `insert into public.${table} default values`,
          `update public.${table} set updated_at = now()`,
          `delete from public.${table}`,
        ])
          expect({ role, write, code: await codeOf(write) }).toEqual({
            role,
            write,
            code: "42501",
          });
      }
      await become("service_role");
      expect(await codeOf(runs)).toBe("no error");
      expect(await codeOf(`select updated_at from public.${table}`)).toBe(
        "42501",
      );
      await become("anon");
      expect(await codeOf(runs)).toBe("42501");
    }
  });

  it("counts what the inbox sent since the start of the day", async () => {
    const addAttempt = (
      id: number,
      state: string,
      settledAt: string,
      email = INBOX,
      run = "null",
    ) => `
      insert into public.crm_outreach_draft_revisions
        (id, draft_id, revision_number, content_hash, recipient_count, actor_type, actor_id, sender_account_id, fixture_run_id)
      overriding system value
      values (${id}, ${id}, 1, '${HASH}', 1, 'human', 'synthetic', '${inboxId(email)}', ${run});
      insert into public.crm_delivery_attempts
        (draft_id, revision_id, contact_id, content_hash, state, failure_code, settled_at, fixture_run_id)
      values (${id}, ${id}, ${CAMPAIGN}, '${HASH}', '${state}',
        ${state === "failed" ? "'refused'" : "null"}, ${settledAt}, ${run});`;
    await database.exec(`
      set local session_replication_role = replica;
      ${addAttempt(901, "sent", "now()")}
      ${addAttempt(902, "sent", "now() - interval '2 hours'")}
      ${addAttempt(903, "sent", "now() - interval '5 hours'")}
      ${addAttempt(904, "failed", "now()")}
      ${addAttempt(905, "claimed", "null")}
      ${addAttempt(906, "sent", "now()", RUN_INBOX)}
      ${addAttempt(907, "sent", "now()", INBOX, `'${RUN}'`)}
      set local session_replication_role = origin;`);
    await become("authenticated", MEMBER);

    expect(await read("now() - interval '2 hours'")).toMatchObject({
      default_inbox: inbox(INBOX, 40, 2),
    });
    for (const dayStart of [
      "now() - interval '49 hours'",
      "now() + interval '16 minutes'",
      "'infinity'",
    ])
      expect(
        await failureOf(`select public.get_campaign_sending(${dayStart})`),
      ).toEqual({ code: "22023", hint: "crm_campaign_invalid" });
  });

  it.each([
    [
      "disconnected",
      "status = 'disconnected', capabilities = '{}', disconnected_at = now()",
    ],
    [
      "connected without permission to send",
      "capabilities = '{https://www.googleapis.com/auth/gmail.readonly}'",
    ],
  ])("shows no default inbox when it is %s", async (_name, change) => {
    await database.exec(
      `update public.crm_google_accounts set ${change} where account_id = '${inboxId(INBOX)}'`,
    );
    await become("authenticated", MEMBER);

    expect(await read()).toMatchObject({ default_inbox: null });
  });
});

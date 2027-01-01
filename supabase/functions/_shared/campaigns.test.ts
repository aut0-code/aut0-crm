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

describe("building the people list", () => {
  const INBOXES = ["sales-a@example.test", "sales-b@example.test"];
  const inboxId = (email: string) =>
    createHash("sha256").update(email).digest("hex");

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
    insert into public.crm_campaigns (id, name, audience_filter, owner_sales_id, status, approved_content_hash)
    overriding system value values (${id}, 'Other', '{}', ${memberId(MEMBER)}, '${status}', '${HASH}');
    insert into public.crm_campaign_people (campaign_id, contact_id, chosen_address)
    values (${id}, ${contactId}, 'provider-${contactId}@example.test');`;
  const addDeal = (id: number, stage: string, contactId: number) => `
    insert into public.deals (id, name, stage, contact_ids, signed_on, signature_evidence, lost_reason)
    values (${id}, 'Deal', '${stage}', '{${contactId}}',
      ${stage === "won" ? "current_date, 'Signed order form', null" : "null, null, 'No budget'"});`;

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
      ${INBOXES.map(
        (email) => `
        insert into public.crm_google_accounts
          (account_id, account_email, owner_sales_id, capabilities, status, connected_at)
        values ('${inboxId(email)}', '${email}', ${memberId(MEMBER)}, '{https://www.googleapis.com/auth/gmail.send}', 'connected', now());`,
      ).join("")}
      update public.crm_campaigns
      set sending_account_ids = '{${INBOXES.map(inboxId)}}', daily_new_people = 20 where id = ${CAMPAIGN};
      ${addContact(201, "blocked@example.test")} ${restrict(201)}
      ${addContact(202)}
      ${addContact(203)} ${addCompany(301, "office@example.test", 203)}
      ${addContact(204, "recent@example.test")} ${logActivity(204, 10)}
      ${addContact(205, "busy@example.test")} ${addCampaign(401, "running", 205)}
      ${addContact(206, "customer@example.test")} ${addDeal(501, "won", 206)}
      ${addContact(207, "Same@Example.test")}
      ${addContact(208, "same@example.test")}
      ${addContact(209, "clean-one@example.test")}
      ${addContact(210, "clean-two@example.test")}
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
        update public.crm_campaigns
        set status = '${status}', content_hash = '${HASH}', approved_content_hash = '${HASH}'
        where id = ${CAMPAIGN}`);
      await database.query(
        "select set_config('request.jwt.claims', $1, true)",
        [
          JSON.stringify({
            role: "authenticated",
            sub: MEMBER,
            app_metadata: { actor_type: "agent" },
          }),
        ],
      );
      await database.exec("set local role authenticated");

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
      update public.crm_campaigns
      set status = '${status}', approval_round = 2,
        content_hash = crm_private.campaign_content_hash(id),
        approved_content_hash = crm_private.campaign_content_hash(id)
      where id = ${CAMPAIGN};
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

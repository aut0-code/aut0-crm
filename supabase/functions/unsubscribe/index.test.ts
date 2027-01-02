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
  vi,
} from "vitest";
import { createTestDatabase } from "../mcp/testDatabase.ts";

const harness = vi.hoisted(() => ({
  database: undefined as PGlite | undefined,
  serve: undefined as ((req: Request) => Promise<Response>) | undefined,
  queries: 0,
  failure: undefined as Error | undefined,
}));

vi.mock("../_shared/db.ts", () => ({ db: {} }));
vi.mock("../_vendor/esm/kysely.js", () => ({
  sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({
    execute: async () => {
      harness.queries += 1;
      if (harness.failure) throw harness.failure;
      return harness.database!.query(
        strings.reduce((text, part, index) => `${text}$${index}${part}`),
        values,
      );
    },
  }),
}));

const MEMBER = "00000000-0000-4000-8000-000000000001";
const RUN = "synthetic-run";
const ADDRESS = "provider@example.test";
const ONE_CLICK = "List-Unsubscribe=One-Click";
const WRONG_TOKEN = "w".repeat(43);

const PERSON = 101;
const SAME_CONTACT_PERSON = 102;
const SAME_ADDRESS_PERSON = 103;
const FINISHED_PERSON = 104;
const OTHER_PERSON = 105;
const RUN_PERSON = 106;

const addCampaign = (
  id: number,
  contactId: number,
  address: string,
  { status = "draft", run = null as string | null } = {},
) => `
  insert into public.crm_campaigns
    (id, name, audience_filter, owner_sales_id, status, approved_content_hash, fixture_run_id)
  overriding system value
  select ${id}, 'Spring practices', '{}', id, '${status}', '${"a".repeat(64)}', ${run ? `'${run}'` : "null"}
  from public.sales where user_id = '${MEMBER}';
  insert into public.crm_campaign_people (id, campaign_id, contact_id, chosen_address, fixture_run_id)
  overriding system value values (${id}, ${id}, ${contactId}, '${address}', ${run ? `'${run}'` : "null"});`;

const SEED = `
  insert into auth.users (id, email, is_sso_user) values ('${MEMBER}', 'member@example.test', true);
  insert into public.fixture_runs (run_id) values ('${RUN}');
  insert into public.contacts (id, last_name, fixture_run_id) values
    (201, 'Provider', null), (202, 'Colleague', null), (203, 'Other', null), (204, 'Provider', '${RUN}');
  alter table public.crm_campaigns disable trigger user;
  ${addCampaign(PERSON, 201, ADDRESS, { status: "running" })}
  ${addCampaign(SAME_CONTACT_PERSON, 201, "provider.home@example.test")}
  ${addCampaign(SAME_ADDRESS_PERSON, 202, ADDRESS, { status: "paused" })}
  ${addCampaign(FINISHED_PERSON, 201, ADDRESS, { status: "finished" })}
  ${addCampaign(OTHER_PERSON, 203, "other@example.test", { status: "running" })}
  ${addCampaign(RUN_PERSON, 204, ADDRESS, { status: "running", run: RUN })}
  alter table public.crm_campaigns enable trigger user;`;

const rowsOf = async (sql: string) =>
  (await harness.database!.query<Record<string, unknown>>(sql)).rows;

const issueToken = async (personId = PERSON) => {
  const [{ token }] = await rowsOf(
    `select crm_private.issue_campaign_unsubscribe_token(${personId}) as token`,
  );
  return token as string;
};

const linkTo = (token: string) =>
  `https://example.test/functions/v1/unsubscribe?t=${token}`;
const send = (url: string, init?: RequestInit) =>
  harness.serve!(new Request(url, init));
const open = (token: string) => send(linkTo(token));
const confirm = (token: string) =>
  send(linkTo(token), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: ONE_CLICK,
  });

const restrictions = () =>
  rowsOf(
    "select contact_id, source, reason_code, restricted_by from public.contact_restrictions order by id",
  );
const timeline = () =>
  rowsOf(`
    select contact_id, entry_kind, direction, actor_kind, summary
    from public.contact_timeline where summary is not null order by id`);
const people = async () =>
  Object.fromEntries(
    (
      await rowsOf(
        "select id, state, stop_reason from public.crm_campaign_people order by id",
      )
    ).map(({ id, state, stop_reason }) => [id, stop_reason ?? state]),
  );
const records = async () => ({
  restrictions: await restrictions(),
  timeline: await timeline(),
  people: await people(),
  campaigns: await rowsOf("select * from public.crm_campaigns order by id"),
});

beforeAll(async () => {
  harness.database = await createTestDatabase();
  vi.stubGlobal("Deno", {
    serve: (handler: typeof harness.serve) => {
      harness.serve = handler;
    },
  });
  await import("./index.ts");
}, 120_000);

afterAll(async () => {
  vi.unstubAllGlobals();
  await harness.database?.close();
});

beforeEach(async () => {
  harness.queries = 0;
  harness.failure = undefined;
  await harness.database!.exec(`begin; ${SEED}`);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await harness.database!.exec("rollback");
});

describe("the unsubscribe link", () => {
  it("GET any number of times leaves restrictions, campaign people and the timeline unchanged", async () => {
    const token = await issueToken();
    const before = await records();

    const responses = [];
    for (let visit = 0; visit < 15; visit += 1) {
      responses.push(await open(token));
    }

    expect(responses.map(({ status }) => status)).toEqual(Array(15).fill(200));
    expect(await records()).toEqual(before);
    const page = await responses[0].text();
    expect(page).toContain("aut0");
    expect(page.match(/<button/g)).toHaveLength(1);
    expect(page).toMatch(/<form method="post">/);
    expect(page).not.toMatch(/<script|provider/i);
    expect((await confirm(token)).status).toBe(200);
    expect(await restrictions()).toHaveLength(1);
  });

  it("one POST adds one unsubscribe restriction, stops the person's campaigns and writes one timeline entry, and a second POST changes nothing", async () => {
    const token = await issueToken();

    const first = await confirm(token);
    const after = await records();
    const second = await confirm(token);

    expect(first.status).toBe(200);
    expect(after.restrictions).toEqual([
      {
        contact_id: 201,
        source: "unsubscribe_link",
        reason_code: "unsubscribe",
        restricted_by: null,
      },
    ]);
    expect(after.timeline).toEqual([
      {
        contact_id: 201,
        entry_kind: "email",
        direction: "inbound",
        actor_kind: null,
        summary: "Opted out of campaign emails",
      },
    ]);
    expect(after.people).toEqual({
      [PERSON]: "unsubscribe",
      [SAME_CONTACT_PERSON]: "unsubscribe",
      [SAME_ADDRESS_PERSON]: "unsubscribe",
      [FINISHED_PERSON]: "included",
      [OTHER_PERSON]: "included",
      [RUN_PERSON]: "included",
    });
    expect(second.status).toBe(200);
    expect(await second.text()).toBe(await first.text());
    expect(await records()).toEqual(after);
  });

  it("a second link of the same contact stops the people at its own address, without a second restriction or timeline entry", async () => {
    await harness.database!.exec(
      `update public.crm_campaign_people set chosen_address = 'old@example.test' where id = ${FINISHED_PERSON}`,
    );
    const older = await issueToken(FINISHED_PERSON);
    const current = await issueToken(PERSON);

    await confirm(older);
    expect(await people()).toMatchObject({
      [PERSON]: "unsubscribe",
      [SAME_ADDRESS_PERSON]: "included",
    });
    const before = await records();
    await confirm(current);

    const after = await records();
    expect(after).toEqual({
      ...before,
      people: { ...before.people, [SAME_ADDRESS_PERSON]: "unsubscribe" },
    });
    await confirm(older);
    await confirm(current);
    expect(await records()).toEqual(after);
  });

  it("a repeat POST leaves a person added at the same address after the first one unchanged", async () => {
    const token = await issueToken();
    await confirm(token);
    await harness.database!.exec(`
      insert into public.crm_campaign_people (id, campaign_id, contact_id, chosen_address)
      overriding system value values (302, ${OTHER_PERSON}, 202, '${ADDRESS}')`);
    const before = await records();

    await confirm(token);

    expect(await records()).toEqual(before);
    await confirm(await issueToken(302));
    expect(await people()).toMatchObject({ 302: "unsubscribe" });
  });

  it("accepts the RFC 8058 List-Unsubscribe=One-Click body with no cookie, Authorization or apikey header", async () => {
    const multipart = new FormData();
    multipart.append("List-Unsubscribe", "One-Click");

    const urlencoded = new Request(linkTo(await issueToken()), {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: ONE_CLICK,
    });
    expect([...urlencoded.headers.keys()]).toEqual(["content-type"]);
    expect((await harness.serve!(urlencoded)).status).toBe(200);
    expect(await restrictions()).toMatchObject([{ contact_id: 201 }]);

    const response = await send(linkTo(await issueToken(OTHER_PERSON)), {
      method: "POST",
      body: multipart,
    });
    expect(response.status).toBe(200);
    expect(await restrictions()).toMatchObject([
      { contact_id: 201 },
      { contact_id: 203 },
    ]);
  });

  it("a wrong or malformed token gets the same status and body as a right one for GET and POST, and no console output contains the token", async () => {
    const output = (["debug", "log", "info", "warn", "error"] as const).map(
      (level) => vi.spyOn(console, level).mockImplementation(() => {}),
    );
    const token = await issueToken();
    const answerOf = async (response: Response) => ({
      status: response.status,
      headers: [...response.headers],
      body: await response.text(),
    });
    const before = await records();

    for (const visit of [open, confirm]) {
      const wrong = await answerOf(await visit(WRONG_TOKEN));
      const malformed = await answerOf(await visit("not-a-token"));
      expect(await records()).toEqual(before);

      const right = await answerOf(await visit(token));
      expect(right.status).toBe(200);
      expect(wrong).toEqual(right);
      expect(malformed).toEqual(right);
    }

    harness.failure = new Error(`query failed for ${token}`);
    const failed = await confirm(token);
    expect(failed.status).toBe(500);
    expect(await failed.text()).not.toContain(token);

    const logged = JSON.stringify(output.flatMap((spy) => spy.mock.calls));
    expect(logged).toContain("internal_error");
    for (const secret of [token, WRONG_TOKEN, "not-a-token"]) {
      expect(logged).not.toContain(secret);
    }
  });

  it("refuses the eleventh POST of an hour for a right and a wrong token alike, without blocking other tokens", async () => {
    const token = await issueToken();
    const attempt = async (value: string) => {
      const statuses = [];
      for (let count = 0; count < 11; count += 1) {
        statuses.push((await confirm(value)).status);
      }
      return statuses;
    };
    const limited = [...Array(10).fill(200), 429];

    expect(await attempt(token)).toEqual(limited);
    expect(await attempt(WRONG_TOKEN)).toEqual(limited);
    expect((await confirm(await issueToken(OTHER_PERSON))).status).toBe(200);

    const refused = await confirm(token);
    expect(refused.headers.get("Retry-After")).toBe("3600");

    await harness.database!.exec(
      "update crm_private.unsubscribe_request_counts set window_start = window_start - interval '1 hour'",
    );
    expect((await confirm(token)).status).toBe(200);
    expect(
      await rowsOf(
        "select request_count from crm_private.unsubscribe_request_counts",
      ),
    ).toEqual([{ request_count: 1 }]);
  });

  it.each([
    ["no token", "", {}, 400],
    ["a second token", `?t=${WRONG_TOKEN}&t=${WRONG_TOKEN}`, {}, 400],
    ["another parameter", `?t=${WRONG_TOKEN}&email=x`, {}, 400],
    ["another method", `?t=${WRONG_TOKEN}`, { method: "PUT" }, 405],
    [
      "another form field",
      `?t=${WRONG_TOKEN}`,
      { method: "POST", body: new URLSearchParams(`${ONE_CLICK}&email=x`) },
      400,
    ],
    [
      "a broken multipart body",
      `?t=${WRONG_TOKEN}`,
      {
        method: "POST",
        headers: { "Content-Type": "multipart/form-data" },
        body: ONE_CLICK,
      },
      400,
    ],
    [
      "an oversized body",
      `?t=${WRONG_TOKEN}`,
      { method: "POST", body: "x".repeat(5000) },
      413,
    ],
  ])(
    "refuses %s without a query",
    async (_case, search, init: RequestInit, status) => {
      const response = await send(
        `https://example.test/unsubscribe${search}`,
        init,
      );

      expect(response.status).toBe(status);
      expect(harness.queries).toBe(0);
    },
  );

  it("is open to callers without a CRM token in both Supabase configs", async () => {
    const { readFile } = await import("node:fs/promises");

    for (const name of ["config.toml", "config.e2e.toml"]) {
      const config = await readFile(
        new URL(`../../${name}`, import.meta.url),
        "utf8",
      );
      expect(config).toMatch(
        /^\[functions\.unsubscribe\]\nverify_jwt = false$/m,
      );
    }
  });
});

describe("unsubscribe tokens", () => {
  it("stores only the hash of a 256-bit token, in the person's run", async () => {
    const token = await issueToken(RUN_PERSON);

    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await issueToken(RUN_PERSON)).not.toBe(token);
    const stored = await rowsOf(`
      select token_hash = encode(sha256('${token}'), 'hex') as is_hash, fixture_run_id, to_jsonb(stored)::text as text
      from crm_private.campaign_unsubscribe_tokens as stored order by is_hash desc`);
    expect(stored[0]).toMatchObject({ is_hash: true, fixture_run_id: RUN });
    expect(JSON.stringify(stored)).not.toContain(token);
  });

  it("stops only the run's own people", async () => {
    await confirm(await issueToken(RUN_PERSON));

    expect(await people()).toMatchObject({
      [PERSON]: "included",
      [RUN_PERSON]: "unsubscribe",
    });
  });

  it.each([
    ["moves to the kept contact", ""],
    [
      "moves to the kept person when both were in the campaign",
      `insert into public.crm_campaign_people (id, campaign_id, contact_id, chosen_address)
       overriding system value values (301, ${PERSON}, 203, 'kept@example.test');`,
    ],
  ])("a link still works after a merge: it %s", async (_case, setup) => {
    await harness.database!.exec(setup);
    const token = await issueToken();
    await harness.database!.exec("select public.merge_contacts(201, 203)");

    await confirm(token);

    expect(await restrictions()).toMatchObject([{ contact_id: 203 }]);
    expect(
      await rowsOf(
        "select distinct stop_reason from public.crm_campaign_people where contact_id = 203 and campaign_id <> 104",
      ),
    ).toEqual([{ stop_reason: "unsubscribe" }]);
  });

  it("a merged contact's unused link stops the people at its address when the kept contact had already unsubscribed", async () => {
    const token = await issueToken();
    await confirm(await issueToken(OTHER_PERSON));
    await harness.database!.exec("select public.merge_contacts(201, 203)");
    const before = await records();
    expect(before.people).toMatchObject({ [SAME_ADDRESS_PERSON]: "included" });

    await confirm(token);

    expect(await records()).toEqual({
      ...before,
      people: { ...before.people, [SAME_ADDRESS_PERSON]: "unsubscribe" },
    });
  });

  it("a link still works after the campaign's people list is rebuilt without the person", async () => {
    const token = await issueToken();
    await harness.database!.exec(
      `select public.build_campaign_people(${PERSON}, '{}')`,
    );

    await confirm(token);

    expect(await restrictions()).toMatchObject([{ contact_id: 201 }]);
    expect(await people()).toMatchObject({
      [SAME_CONTACT_PERSON]: "unsubscribe",
      [SAME_ADDRESS_PERSON]: "unsubscribe",
    });
  });

  it.each(["anon", "authenticated"])(
    "%s can neither issue nor use a token, nor read either table",
    async (role) => {
      const attempts = [
        `select crm_private.issue_campaign_unsubscribe_token(${PERSON})`,
        "select crm_private.count_unsubscribe_request(repeat('a', 64))",
        "select public.unsubscribe_campaign_person(repeat('a', 64))",
        "select * from crm_private.campaign_unsubscribe_tokens",
        "select * from crm_private.unsubscribe_request_counts",
      ];
      await harness.database!.exec(`set local role ${role}; savepoint attempt`);

      for (const attempt of attempts) {
        await expect(harness.database!.query(attempt)).rejects.toMatchObject({
          code: "42501",
        });
        await harness.database!.exec("rollback to savepoint attempt");
      }
    },
  );

  it("the service role issues and uses tokens but cannot read or write the tables", async () => {
    await harness.database!.exec("set local role service_role");
    const token = await issueToken();
    await confirm(token);
    await harness.database!.exec("savepoint attempt");

    for (const table of [
      "campaign_unsubscribe_tokens",
      "unsubscribe_request_counts",
    ]) {
      await expect(
        harness.database!.query(`select * from crm_private.${table}`),
      ).rejects.toMatchObject({ code: "42501" });
      await harness.database!.exec("rollback to savepoint attempt");
    }

    await harness.database!.exec("reset role");
    expect(await restrictions()).toHaveLength(1);
  });
});

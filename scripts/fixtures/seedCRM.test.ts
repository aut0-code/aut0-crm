import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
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
import { createTestDatabase } from "../../supabase/functions/mcp/testDatabase.ts";
import {
  type Connection,
  connectWithSupabaseCli,
  EXPECTED_COUNTS,
  identitiesOf,
  localDatabaseUrl,
  readCounts,
  seedCRM,
} from "./seedCRM.ts";

const RUN = "synthetic-alpha";
const OTHER_RUN = "synthetic-beta";
const ORDINARY_USER = "00000000-0000-4000-8000-000000000001";
// Linux refuses one argument over 128 KiB, and macOS refuses 1 MiB of arguments.
const LARGER_THAN_ANY_ARGUMENT = 2 * 1024 * 1024;
const CLI_TIMEOUT_MS = 30_000;

const AUTH_AND_HTTP_STUBS = `
  alter table auth.users
    add column instance_id uuid,
    add column aud text,
    add column role text,
    add column encrypted_password text,
    add column email_confirmed_at timestamptz,
    add column updated_at timestamptz,
    add column confirmation_token text,
    add column recovery_token text,
    add column email_change_token_new text,
    add column email_change text;
  create table public.recorded_http_lookups (url text);
  grant insert on public.recorded_http_lookups to authenticated;
  create function extensions.http_set_curlopt(text, text) returns boolean
    language sql as $$ select true $$;
  create function extensions.http_get(url text, out status integer) language plpgsql
    as $$ begin insert into public.recorded_http_lookups values (url); status := 404; end $$;
  grant execute on function extensions.http_set_curlopt(text, text), extensions.http_get(text) to authenticated;
`;

const ORDINARY_RECORDS = `
  insert into auth.users (id, email, is_sso_user)
  values ('${ORDINARY_USER}', 'ordinary@example.invalid', false);
  with company as (
    insert into public.companies (name, logo) values ('Ordinary Practice', '{}') returning id
  )
  insert into public.deals (name, company_id, stage, amount)
  select 'Ordinary deal', id, 'initial', 100 from company;
`;

let database: PGlite;
let connection: Connection;
let emptyInitState: Record<string, unknown>;
let fixtureOnlyInitState: Record<string, unknown>;

const rowsOf = async (sql: string) =>
  (await connection.query(sql)).rows as Record<string, unknown>[];

const rowsAs = async (userId: string, appMetadata: object, sql: string) => {
  const claims = JSON.stringify({ sub: userId, app_metadata: appMetadata });
  await database.exec("begin");
  try {
    await database.query(
      "select set_config('request.jwt.claims', $1, true), set_config('role', 'authenticated', true)",
      [claims],
    );
    return (await database.query<Record<string, unknown>>(sql)).rows;
  } finally {
    await database.exec("rollback");
  }
};

const readInitStateAsAnon = async () => {
  await database.exec("begin; set local role anon");
  try {
    const { rows } = await database.query<Record<string, unknown>>(
      "select * from public.init_state",
    );
    return rows[0];
  } finally {
    await database.exec("rollback");
  }
};

const idsOf = (runId: string) =>
  Object.fromEntries(
    identitiesOf(runId).map(({ role, userId }) => [role, userId]),
  );

beforeAll(async () => {
  database = await createTestDatabase();
  await database.exec(AUTH_AND_HTTP_STUBS);
  connection = {
    query: async (sql) => ({
      rows: (await database.query<Record<string, unknown>>(sql)).rows,
    }),
  };
  emptyInitState = await readInitStateAsAnon();
  await seedCRM(connection, "synthetic-first");
  fixtureOnlyInitState = await readInitStateAsAnon();
  await database.exec(ORDINARY_RECORDS);
}, 120_000);

afterAll(() => database?.close());

describe("the state a visitor reads before signing in", () => {
  it("is uninitialized without fixtures on an empty database", () => {
    expect(emptyInitState).toEqual({
      is_initialized: 0,
      has_fixture_sales: false,
    });
  });

  it("reports fixtures apart from real accounts on a fixture-only database", () => {
    expect(fixtureOnlyInitState).toEqual({
      is_initialized: 0,
      has_fixture_sales: true,
    });
  });

  it("is initialized once a real administrator signs up", async () => {
    expect(await readInitStateAsAnon()).toEqual({
      is_initialized: 1,
      has_fixture_sales: true,
    });
  });
});

describe("a seeded run", () => {
  beforeEach(async () => {
    await seedCRM(connection, RUN);
  });

  it("links one RCM firm to the solo practice and the two-doctor group", async () => {
    const practices = await rowsOf(`
      select firm.name as firm, practice.name as practice, count(doctor.id)::int as doctors
      from public.rcm_practice_links link
      join public.companies firm on firm.id = link.rcm_company_id
      join public.companies practice on practice.id = link.practice_company_id
      left join public.contacts doctor on doctor.company_id = practice.id
      where firm.fixture_run_id = '${RUN}'
      group by firm.name, practice.name
      order by practice.name
    `);

    expect(practices).toEqual([
      {
        firm: "[TEST] RCM Firm",
        practice: "[TEST] Group Practice",
        doctors: 2,
      },
      {
        firm: "[TEST] RCM Firm",
        practice: "[TEST] Solo Practice",
        doctors: 1,
      },
    ]);
  });

  it("gives each lead the reach and restrictions its case needs", async () => {
    const leads = await rowsOf(`
      select origin.source_id as lead, reach.is_contactable,
        array_agg(channel.scope || ':' || coalesce(channel.denial, 'eligible'))
          filter (where channel.scope is not null) as channels
      from public.contact_sources origin
      join public.contact_reachability reach using (contact_id)
      left join public.contact_outreach_eligibility channel using (contact_id)
      where origin.fixture_run_id = '${RUN}'
      group by origin.source_id, reach.is_contactable
      order by origin.source_id
    `);

    expect(leads).toEqual([
      {
        lead: "group-doctor-a",
        is_contactable: true,
        channels: ["shared:eligible"],
      },
      {
        lead: "group-doctor-b",
        is_contactable: true,
        channels: ["shared:eligible"],
      },
      {
        lead: "rcm-manager",
        is_contactable: true,
        channels: expect.arrayContaining(["direct:eligible"]),
      },
      {
        lead: "solo-doctor",
        is_contactable: true,
        channels: ["direct:eligible"],
      },
      {
        lead: "suppressed-lead",
        is_contactable: true,
        channels: ["direct:contact_restricted"],
      },
      { lead: "unreachable-lead", is_contactable: false, channels: null },
    ]);
  });

  it("does not attribute the shared inbox to either doctor", async () => {
    const matches = await rowsOf(`
      select contact_id from public.email_reply_matches
      where fixture_run_id = '${RUN}' and email like 'group.inbox@%'
    `);

    expect(matches).toEqual([{ contact_id: null }]);
  });

  it("opens the solo deal from an interested inbound reply", async () => {
    const replies = await rowsOf(`
      select event.channel, event.direction, event.interest, deal.name, deal.stage
      from public.crm_activity_events event
      join public.deals deal on deal.id = event.deal_id
      where event.fixture_run_id = '${RUN}'
    `);

    expect(replies).toEqual([
      {
        channel: "email",
        direction: "inbound",
        interest: "expressed",
        name: "[TEST] Solo Practice",
        stage: "initial",
      },
    ]);
  });

  it("shows the member the overdue task and every deal stage", async () => {
    const [tasks, deals] = [
      await rowsAs(
        idsOf(RUN).member,
        {},
        "select text from public.overdue_tasks('America/New_York')",
      ),
      await rowsAs(
        idsOf(RUN).member,
        {},
        "select stage from public.deals order by stage",
      ),
    ];

    expect(tasks).toEqual([{ text: "[TEST] Call back about pricing" }]);
    expect(deals.map(({ stage }) => stage)).toEqual([
      "in-discussion",
      "initial",
      "lost",
      "won",
    ]);
  });

  it("leaves the agent's draft pending for the approver only", async () => {
    const { member, approver, agent } = idsOf(RUN);
    const decide = `
      select decided.decision
      from public.crm_outreach_approval_state state
      cross join lateral public.decide_outreach_draft(
        state.draft_id, state.current_revision_id, state.current_content_hash, 'approved'
      ) as decided`;

    const pending = await rowsAs(
      approver,
      {},
      `select state.decision, draft.created_by_actor_type
       from public.crm_outreach_approval_state state
       join public.crm_outreach_drafts draft on draft.id = state.draft_id`,
    );

    expect(pending).toEqual([
      { decision: null, created_by_actor_type: "agent" },
    ]);
    expect(await rowsAs(approver, {}, decide)).toEqual([
      { decision: "approved" },
    ]);
    await expect(rowsAs(member, {}, decide)).rejects.toThrow(
      /only a designated human/,
    );
    await expect(
      rowsAs(agent, { actor_type: "agent" }, decide),
    ).rejects.toThrow(/only a designated human/);
  });

  it("leaves the administrator role to the first real sign-up", async () => {
    const people = await rowsOf(`
      select sale.fixture_run_id, sale.administrator, account.encrypted_password
      from public.sales sale join auth.users account on account.id = sale.user_id
      where sale.fixture_run_id = 'synthetic-first' or sale.administrator
      order by sale.fixture_run_id
    `);

    const synthetic = {
      fixture_run_id: "synthetic-first",
      administrator: false,
      encrypted_password: "",
    };
    expect(people).toEqual([
      synthetic,
      synthetic,
      synthetic,
      { fixture_run_id: null, administrator: true, encrypted_password: null },
    ]);
    expect(await rowsOf("select * from public.user_invitations")).toEqual([]);
  });

  it("looks up no avatar or favicon", async () => {
    const images = await rowsOf(`
      select logo as image from public.companies where fixture_run_id = '${RUN}'
      union all select avatar from public.contacts where fixture_run_id = '${RUN}'
    `);

    expect(
      await rowsOf("select url from public.recorded_http_lookups"),
    ).toEqual([]);
    expect(images).toEqual(Array(9).fill({ image: {} }));
  });

  it("marks every visible record as test data", async () => {
    const labels = await rowsOf(`
      select name as label from public.companies where fixture_run_id = '${RUN}'
      union all select last_name from public.contacts where fixture_run_id = '${RUN}'
      union all select last_name from public.sales where fixture_run_id = '${RUN}'
      union all select name from public.deals where fixture_run_id = '${RUN}'
      union all select text from public.tasks where fixture_run_id = '${RUN}'
      union all select summary from public.crm_activity_events where fixture_run_id = '${RUN}'
      union all select subject from public.crm_outreach_draft_recipients where fixture_run_id = '${RUN}'
    `);

    expect(labels.map(({ label }) => label)).toEqual(
      labels.map(() => expect.stringContaining("[TEST]")),
    );
  });
});

describe("repeating a run", () => {
  const TABLES = [
    "auth.users",
    "auth.identities",
    "public.sales",
    "public.companies",
    "public.contacts",
    "public.contact_sources",
    "public.contact_channels",
    "public.contact_company_memberships",
    "public.contact_restrictions",
    "public.rcm_practice_links",
    "public.deals",
    "public.tasks",
    "public.crm_activity_events",
    "public.crm_outreach_drafts",
    "public.crm_outreach_draft_revisions",
    "public.crm_outreach_draft_recipients",
    "public.crm_audit_events",
  ];

  const snapshot = async () => {
    const entries: [string, unknown][] = [];
    for (const table of TABLES) {
      const [{ content }] = await rowsOf(
        `select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text), '[]') as content from ${table} t`,
      );
      entries.push([table, content]);
    }
    return Object.fromEntries(entries);
  };

  it("keeps the same counts and writes nothing the second time", async () => {
    const first = await seedCRM(connection, "synthetic-repeat");
    const before = await snapshot();

    const second = await seedCRM(connection, "synthetic-repeat");

    expect(first).toEqual({ status: "created", counts: EXPECTED_COUNTS });
    expect(second).toEqual({ status: "unchanged", counts: EXPECTED_COUNTS });
    expect(await snapshot()).toEqual(before);
  });

  it("keeps runs apart", async () => {
    await seedCRM(connection, RUN);
    await seedCRM(connection, OTHER_RUN);

    expect(await readCounts(connection, RUN)).toEqual(EXPECTED_COUNTS);
    expect(await readCounts(connection, OTHER_RUN)).toEqual(EXPECTED_COUNTS);
  });

  it("names the counts that changed since the run was seeded", async () => {
    await seedCRM(connection, "synthetic-drift");
    await database.exec(
      "update public.tasks set done_date = now() where fixture_run_id = 'synthetic-drift'",
    );

    await expect(seedCRM(connection, "synthetic-drift")).rejects.toThrow(
      "synthetic-drift: overdue_tasks is 0, expected 1",
    );
  });

  it("leaves nothing behind when a write fails", async () => {
    const { approver } = idsOf("synthetic-broken");
    await database.exec(
      `insert into public.user_invitations (user_id) values ('${approver}')`,
    );

    await expect(seedCRM(connection, "synthetic-broken")).rejects.toThrow();

    expect(
      await rowsOf(
        "select run_id from public.fixture_runs where run_id = 'synthetic-broken'",
      ),
    ).toEqual([]);
    await database.exec("delete from public.user_invitations");
  });
});

describe("ordinary metrics", () => {
  const ordinaryReport = () =>
    rowsAs(ORDINARY_USER, {}, "select * from public.get_sales_report()");

  it("do not change when a run is seeded", async () => {
    const before = await ordinaryReport();

    await seedCRM(connection, "synthetic-metrics");

    expect(before).toMatchObject([
      { report_mode: "default", company_count: 1, deal_amount: 100 },
    ]);
    expect(await ordinaryReport()).toEqual(before);
    expect(
      await rowsAs(ORDINARY_USER, {}, "select name from public.companies"),
    ).toEqual([{ name: "Ordinary Practice" }]);
  });

  it("report the seeded run in test mode", async () => {
    await seedCRM(connection, RUN);

    const report = await rowsAs(
      idsOf(RUN).member,
      {},
      `select * from public.get_sales_report(true, '${RUN}')`,
    );

    expect(report).toMatchObject([
      {
        report_mode: "test",
        fixture_run_id: RUN,
        company_count: 3,
        contact_count: 6,
        deal_count: 4,
        won_deal_count: 1,
        open_task_count: 2,
      },
    ]);
  });
});

describe("inputs", () => {
  it.each(["", "ab", "Synthetic-Run", "run'; drop table x", "run_1", "-run"])(
    "refuses the run id %j before any query",
    async (runId) => {
      const unused: Connection = {
        query: () => Promise.reject(new Error("queried")),
      };

      await expect(seedCRM(unused, runId)).rejects.toThrow(/Run id/);
    },
  );

  it("finds the database next to a local API", () => {
    expect(localDatabaseUrl("http://127.0.0.1:54361")).toBe(
      "postgresql://postgres:postgres@127.0.0.1:54362/postgres?sslmode=disable",
    );
  });

  it.each([
    "https://project.supabase.co",
    "http://127.0.0.1.example.invalid:54341",
    "http://localhost",
    "not a url",
  ])("refuses the API %j", (apiUrl) => {
    expect(() => localDatabaseUrl(apiUrl)).toThrow(/loopback/);
  });
});

describe("the Supabase CLI connection", () => {
  const ECHO_STDIN = `#!/usr/bin/env node
const sql = require("node:fs").readFileSync(0, "utf8");
process.stdout.write(JSON.stringify({ rows: [{ sql }] }));
`;
  let binDirectory: string;

  beforeEach(() => {
    binDirectory = mkdtempSync(path.join(tmpdir(), "fake-npx-"));
    writeFileSync(path.join(binDirectory, "npx"), ECHO_STDIN, { mode: 0o755 });
    vi.stubEnv("PATH", `${binDirectory}${path.delimiter}${process.env.PATH}`);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(binDirectory, { recursive: true });
  });

  it("delivers a statement longer than Linux allows in one argument", async () => {
    const maxArgumentBytes = 128 * 1024;
    const sql = `select '${"x".repeat(maxArgumentBytes)}'`;
    const cli = connectWithSupabaseCli(
      localDatabaseUrl("http://127.0.0.1:54341"),
    );

    const { rows } = await cli.query(sql);

    expect(rows).toEqual([{ sql }]);
  });
});

describe("the Supabase CLI connection", () => {
  it(
    "hands over a statement too large for a command argument",
    async () => {
      const { query } = connectWithSupabaseCli(
        "postgresql://postgres:postgres@127.0.0.1:1/postgres?sslmode=disable",
      );
      const statement = `select '${"x".repeat(LARGER_THAN_ANY_ARGUMENT)}'`;

      // Nothing listens on port 1, so only a CLI that started and read the statement reports this.
      await expect(query(statement)).rejects.toThrow(
        /failed to connect to postgres/,
      );
    },
    CLI_TIMEOUT_MS,
  );
});

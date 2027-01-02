import { readFile } from "node:fs/promises";
import type { PGlite } from "@electric-sql/pglite";
import { createFakeGmail, googleError } from "../_shared/fakeGmail.ts";
import { GOOGLE_CAPABILITIES } from "../_shared/googleCapabilities.ts";
import { GOOGLE_READ_SCOPES, toAccountId } from "../_shared/googleConsent.ts";
import type { SyncReport } from "../_shared/googleSync.ts";
import { installTestVault } from "../google-connect/testVault.ts";
import { createTestDatabase } from "../mcp/testDatabase.ts";
import type * as GoogleSync from "./index.ts";

const harness = vi.hoisted(() => ({
  database: undefined as PGlite | undefined,
  statements: [] as string[],
}));

vi.mock("../_shared/db.ts", () => {
  type Compiled = { sql: string; parameters: unknown[] };
  const connect = (connection: Pick<PGlite, "query">) => ({
    executeQuery: async ({ sql, parameters }: Compiled) => {
      harness.statements.push(sql);
      const { rows } = await connection.query(sql, parameters);
      return { rows };
    },
  });
  type Connection = ReturnType<typeof connect>;
  return {
    CompiledQuery: {
      raw: (sql: string, parameters: unknown[] = []) => ({ sql, parameters }),
    },
    db: {
      executeQuery: (compiled: Compiled) =>
        connect(harness.database!).executeQuery(compiled),
      transaction: () => ({
        execute: (run: (transaction: Connection) => Promise<unknown>) =>
          harness.database!.transaction((transaction) =>
            run(connect(transaction)),
          ),
      }),
    },
  };
});
vi.mock("../_vendor/esm/kysely.js", () => ({
  sql: (strings: TemplateStringsArray, ...parameters: unknown[]) => ({
    execute: (transaction: { executeQuery: (query: object) => unknown }) =>
      transaction.executeQuery({
        sql: strings.reduce((text, part, index) => `${text}$${index}${part}`),
        parameters,
      }),
  }),
}));

const SECRET = "synthetic-schedule-secret-0123456789abcdef";
const NOW = new Date("2026-12-29T10:00:00.000Z");
const RECEIVED_AT = new Date("2026-12-27T10:00:00.000Z");
const PEOPLE = [
  "00000000-0000-4000-8000-000000004271",
  "00000000-0000-4000-8000-000000004272",
  "00000000-0000-4000-8000-000000004273",
];
const LATEST = "latest@example.test";
const EARLIER = "earlier@example.test";
const NEVER = "never@example.test";

const LIVE_ENV: Record<string, string | undefined> = {
  SUPABASE_URL: "http://127.0.0.1:1",
  SUPABASE_SECRET_KEYS: '{"default":"synthetic"}',
  SB_PUBLISHABLE_KEY: "synthetic",
  GOOGLE_SYNC_MODE: "live",
  GOOGLE_SYNC_SCHEDULE_SECRET: SECRET,
  GOOGLE_ALLOWED_DOMAINS: "example.test",
  GOOGLE_OAUTH_CLIENT_ID: "synthetic-client-id",
  GOOGLE_OAUTH_CLIENT_SECRET: "synthetic-client-secret",
  GOOGLE_SYNC_GMAIL_LABEL_IDS: "INBOX",
  GOOGLE_SYNC_CALENDAR_ID: "primary",
};

type Mailbox = ReturnType<typeof createFakeGmail>;
type Answer = {
  status: number;
  body: { code?: string; data?: { reports: SyncReport[] } };
};

let database: PGlite;
let google: typeof GoogleSync;
let env: Record<string, string | undefined>;
let mailboxes: Map<string, Mailbox>;
let clock: Date;
let exposed: string[];
const replayReader = vi.fn();

const fetchSpy = vi.fn<typeof fetch>(async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  const email = new Headers(init?.headers)
    .get("Authorization")!
    .replace("Bearer access-", "");
  return url.hostname === "gmail.googleapis.com"
    ? mailboxes.get(email)!.fetch(input, init)
    : Response.json({ timeZone: "UTC", items: [], nextSyncToken: "sync-1" });
});

const query = async <Row>(text: string, values: unknown[] = []) =>
  (await database.query<Row>(text, values)).rows;

const withSecret = (secret: string) => ({ "x-google-sync-secret": secret });

const call = async (
  headers: Record<string, string>,
  { method = "POST", body }: { method?: string; body?: string } = {},
): Promise<Answer> => {
  const handler = google.createGoogleSyncHandler({
    getEnv: (name) => env[name],
    reader: { readPage: replayReader },
    fetch: fetchSpy,
    now: () => clock,
  });
  const response = await handler(
    new Request("http://localhost/functions/v1/google-sync", {
      method,
      headers,
      body,
    }),
  );
  const text = await response.text();
  exposed.push(text);
  return { status: response.status, body: JSON.parse(text) };
};

const expectNoWork = () => {
  expect(harness.statements).toEqual([]);
  expect(fetchSpy).not.toHaveBeenCalled();
  expect(replayReader).not.toHaveBeenCalled();
};

const connect = async (
  email: string,
  {
    owner,
    syncedAt,
    scopes = GOOGLE_READ_SCOPES,
  }: { owner: string; syncedAt?: string; scopes?: readonly string[] },
) => {
  const accountId = await toAccountId(email);
  const connectedAt = "2026-12-01T10:00:00.000Z";
  const [{ id: ownerSaleId }] = await query<{ id: number }>(
    `update public.sales set secondary_emails = jsonb_build_array($1::text)
     where user_id = $2 returning id`,
    [email, owner],
  );
  await query(
    `insert into public.crm_google_accounts
       (account_id, account_email, owner_sales_id, capabilities, status, connected_at)
     values ($1, $2, $3, $4, 'connected', $5)`,
    [accountId, email, ownerSaleId, scopes, connectedAt],
  );
  const credentialRef = `credential-${email}`;
  const secrets = {
    [`crm_google_connection:${accountId}`]: {
      accountId,
      accountEmail: email,
      connectedByUserId: owner,
      connectedAt,
      ownerSaleId,
      status: "connected",
      providerSubject: `subject-${email}`,
      credentialRef,
      scopes,
    },
    [`crm_google_credential:${credentialRef}`]: {
      accessToken: `access-${email}`,
      refreshToken: `refresh-${email}`,
      expiresAt: "2026-12-29T11:00:00.000Z",
    },
  };
  for (const [name, value] of Object.entries(secrets)) {
    await query("select vault.create_secret($1, $2)", [
      JSON.stringify(value),
      name,
    ]);
  }
  if (syncedAt) {
    await query(
      `insert into public.crm_google_sync_cursors (account_id, source, last_synced_at, updated_at)
       values ($1, 'gmail', $2, $2), ($1, 'calendar', $2, $2)`,
      [accountId, syncedAt],
    );
  }
  const mailbox = createFakeGmail();
  mailbox.acceptOnly(`access-${email}`);
  mailbox.deliver(["INBOX"], RECEIVED_AT);
  mailboxes.set(email, mailbox);
  return mailbox;
};

const connectTeam = async () => {
  await connect(LATEST, {
    owner: PEOPLE[0],
    syncedAt: "2026-12-28T10:00:00.000Z",
  });
  await connect(EARLIER, {
    owner: PEOPLE[1],
    syncedAt: "2026-12-20T10:00:00.000Z",
  });
  await connect(NEVER, { owner: PEOPLE[2] });
  harness.statements = [];
};

const accountIds = (...emails: string[]) =>
  Promise.all(emails.map(toAccountId));

const startedAccounts = ({ body }: Answer) => [
  ...new Set(body.data?.reports.map(({ accountId }) => accountId)),
];

beforeAll(async () => {
  env = LIVE_ENV;
  database = await createTestDatabase();
  harness.database = database;
  await installTestVault(database);
  for (const userId of PEOPLE) {
    await query(
      `insert into auth.users (id, email, is_sso_user) values ($1::uuid, $2, true)`,
      [userId, `person-${userId.slice(-4)}@example.test`],
    );
  }
  vi.stubGlobal("fetch", fetchSpy);
  vi.stubGlobal("Deno", {
    env: { get: (name: string) => env[name] },
    serve: () => {},
  });
  google = await import("./index.ts");
}, 120_000);

afterAll(async () => {
  vi.unstubAllGlobals();
  await database?.close();
});

beforeEach(async () => {
  await database.exec(`
    delete from public.crm_match_queue;
    delete from public.crm_activity_events;
    delete from crm_private.gmail_message_copies;
    delete from crm_private.gmail_held_participants;
    delete from public.crm_google_sync_cursors;
    delete from public.crm_google_accounts;
    delete from vault.secrets;
  `);
  env = { ...LIVE_ENV };
  mailboxes = new Map();
  clock = NOW;
  exposed = [];
  harness.statements = [];
  fetchSpy.mockClear();
  replayReader.mockClear();
  for (const method of ["warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((...line) => {
      exposed.push(line.join(" "));
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const text of exposed) expect(text).not.toContain(SECRET);
});

describe("a scheduled call", () => {
  it("runs with the right secret", async () => {
    await connectTeam();

    const answer = await call(withSecret(SECRET));

    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({ mode: "live", isLive: true });
    expect(answer.body.data?.reports).toHaveLength(6);
    for (const report of answer.body.data!.reports) {
      expect(report).toMatchObject({ outcome: "completed", pages: 1 });
    }
    expect(startedAccounts(answer).sort()).toEqual(
      (await accountIds(LATEST, EARLIER, NEVER)).sort(),
    );
    const logged = exposed.filter((line) => line.startsWith("google-sync "));
    expect(
      logged.map((line) => JSON.parse(line.replace("google-sync ", ""))),
    ).toEqual([
      {
        caller: "schedule",
        mode: "live",
        isLive: true,
        occurredAt: NOW.toISOString(),
        outcome: "ran",
        reports: { completed: 6 },
      },
    ]);
  });

  it.each<[string, Record<string, string>, object, string]>([
    ["a wrong secret", withSecret(`${SECRET}x`), {}, "401 schedule_refused"],
    ["an empty secret", withSecret(""), {}, "401 schedule_refused"],
    ["no secret", {}, {}, "401 undefined"],
    [
      "a secret while none is configured",
      withSecret(SECRET),
      { GOOGLE_SYNC_SCHEDULE_SECRET: undefined },
      "401 schedule_refused",
    ],
    [
      "an empty secret while a blank one is configured",
      withSecret(""),
      { GOOGLE_SYNC_SCHEDULE_SECRET: "  " },
      "401 schedule_refused",
    ],
    [
      "the configured secret when it is under 32 bytes",
      withSecret("x".repeat(31)),
      { GOOGLE_SYNC_SCHEDULE_SECRET: "x".repeat(31) },
      "401 schedule_refused",
    ],
  ])(
    "refuses a wrong, empty or missing secret before any database statement: %s",
    async (_name, headers, overrides, refusal) => {
      await connectTeam();
      env = { ...env, ...overrides };

      const answer = await call(headers);

      expect(`${answer.status} ${answer.body.code}`).toBe(refusal);
      expectNoWork();
    },
  );

  it("the shared JWT gate refuses the schedule secret as a bearer token", async () => {
    const { AuthMiddleware } = await import("../_shared/authentication.ts");
    const headers = { Authorization: `Bearer ${SECRET}` };
    const next = vi.fn();

    const gate = await AuthMiddleware(
      new Request("http://localhost/functions/v1/users", { headers }),
      next,
    );
    const answer = await call(headers);

    expect(gate.status).toBe(401);
    expect(next).not.toHaveBeenCalled();
    expect(answer.status).toBe(401);
    expectNoWork();
  });

  it("with the mode unset, the right secret gets 404 with no database statement and no reader call", async () => {
    await connectTeam();
    env.GOOGLE_SYNC_MODE = undefined;

    const answer = await call(withSecret(SECRET));

    expect(`${answer.status} ${answer.body.code}`).toBe("404 sync_disabled");
    expectNoWork();
  });

  it.each<[string, { method?: string; body?: string }, string, string]>([
    ["in replay mode", {}, "replay", "403 schedule_live_only"],
    ["with GET", { method: "GET" }, "live", "405 undefined"],
    [
      "that names an account",
      { body: JSON.stringify({ accounts: [NEVER] }) },
      "live",
      "400 invalid_input",
    ],
  ])(
    "is refused before any database statement %s",
    async (_name, request, mode, refusal) => {
      await connectTeam();
      env.GOOGLE_SYNC_MODE = mode;

      const answer = await call(withSecret(SECRET), request);

      expect(`${answer.status} ${answer.body.code}`).toBe(refusal);
      expectNoWork();
    },
  );

  it("lists connected accounts by who waited longest", async () => {
    await connectTeam();
    mailboxes.get(EARLIER)!.onRequest(() => {
      clock = new Date(NOW.getTime() + 90_000);
    });

    const first = await call(withSecret(SECRET));
    const second = await call(withSecret(SECRET));

    expect(startedAccounts(first)).toEqual(await accountIds(NEVER, EARLIER));
    expect(startedAccounts(second)).toEqual(
      await accountIds(LATEST, NEVER, EARLIER),
    );
  });

  describe("when one account uses up the time limit in every run", () => {
    const BUSY = NEVER;
    const WAITING = EARLIER;

    it.each<
      [
        string,
        { scopes?: readonly string[]; beforeRun?: () => Promise<unknown> },
      ]
    >([
      [
        "allows only Gmail",
        {
          scopes: [
            GOOGLE_CAPABILITIES.read_mail,
            GOOGLE_CAPABILITIES.send_mail,
          ],
        },
      ],
      [
        "has its calendar in backoff",
        {
          beforeRun: async () =>
            query(
              `insert into public.crm_google_sync_cursors
                 (account_id, source, status, failure_count, last_error_code, next_attempt_at, updated_at)
               values ($1, 'calendar', 'backoff', 1, 'rate_limited', now() + interval '1 hour', $2)
               on conflict do nothing`,
              [await toAccountId(BUSY), "2026-12-10T10:00:00.000Z"],
            ),
        },
      ],
      ["never gets as far as its calendar", {}],
      [
        "fails again after each backoff",
        {
          beforeRun: async () => {
            await query(
              "update public.crm_google_sync_cursors set next_attempt_at = null",
            );
            mailboxes.get(BUSY)!.interceptNext(/./, () => googleError(500));
          },
        },
      ],
    ])(
      "still reaches the account behind one that %s",
      async (_name, { scopes, beforeRun }) => {
        const busy = await connect(BUSY, { owner: PEOPLE[0], scopes });
        await connect(WAITING, {
          owner: PEOPLE[1],
          syncedAt: "2026-12-20T10:00:00.000Z",
        });
        busy.onRequest(() => {
          clock = new Date(NOW.getTime() + 90_000);
        });
        const runs: unknown[] = [];

        for (let run = 0; run < 3; run += 1) {
          clock = NOW;
          await beforeRun?.();
          runs.push(startedAccounts(await call(withSecret(SECRET))));
        }

        expect(runs).toEqual([
          await accountIds(BUSY),
          await accountIds(WAITING, BUSY),
          await accountIds(WAITING, BUSY),
        ]);
      },
    );
  });
});

describe("the five-minute schedule", () => {
  const ADMIN = PEOPLE[0];
  const TEAMMATE = PEOPLE[1];
  const FIXTURE_ADMIN = "00000000-0000-4000-8000-000000004274";
  const FUNCTION_URL = "http://127.0.0.1:1/functions/v1/google-sync";
  const SWITCH = "select public.set_google_sync_schedule($1)";

  const runAs = async (
    role: "anon" | "authenticated" | "service_role",
    statement: string,
    values: unknown[] = [],
    claims: object = {},
  ) =>
    database.transaction(async (transaction) => {
      await transaction.query(
        "select set_config('request.jwt.claims', $1, true)",
        [JSON.stringify({ role, ...claims })],
      );
      await transaction.exec(`set local role ${role}`);
      return (await transaction.query(statement, values)).rows;
    });

  const switchAs = (userId: string, isEnabled: boolean | null, claims = {}) =>
    runAs("authenticated", SWITCH, [isEnabled], { sub: userId, ...claims });

  const tick = () => query("select crm_private.run_google_sync_schedule()");
  const requests = () => query("select * from net.requests");
  const schedule = () =>
    query(
      `select enabled, user_id as updated_by
       from public.crm_google_sync_schedule as schedule
       left join public.sales on sales.id = schedule.updated_by_sales_id`,
    );

  const storeSecrets = async (secrets: Record<string, string>) => {
    for (const [name, value] of Object.entries(secrets)) {
      await query("select vault.create_secret($1, $2)", [value, name]);
    }
  };

  let migrated: unknown[];

  beforeAll(async () => {
    migrated = await schedule();
    await database.exec(`
      create schema net;
      create table net.requests (
        url text, body jsonb, params jsonb, headers jsonb, timeout_milliseconds integer
      );
      create function net.http_post(
        url text, body jsonb, params jsonb, headers jsonb, timeout_milliseconds integer
      ) returns bigint language sql as $$
        insert into net.requests values ($1, $2, $3, $4, $5) returning 1::bigint
      $$;
      insert into auth.users (id, email, is_sso_user)
      values ('${FIXTURE_ADMIN}', 'fixture-admin@example.test', true);
      insert into public.fixture_runs (run_id) values ('schedule-run');
      set session_replication_role = replica;
      update public.sales set fixture_run_id = 'schedule-run'
      where user_id = '${FIXTURE_ADMIN}';
      set session_replication_role = origin;
      update public.sales set administrator = user_id in ('${ADMIN}', '${FIXTURE_ADMIN}');
    `);
  });

  beforeEach(async () => {
    await database.exec(`
      truncate net.requests;
      update public.crm_google_sync_schedule set enabled = false, updated_by_sales_id = null;
      update auth.users set banned_until = null;
      update public.sales set disabled = false;
    `);
  });

  it("is off after the migration", () => {
    expect(migrated).toEqual([{ enabled: false, updated_by: null }]);
  });

  it("makes no call while the schedule row is off, and one call when an administrator turns it on", async () => {
    await storeSecrets({
      google_sync_function_url: FUNCTION_URL,
      google_sync_schedule_secret: SECRET,
    });

    await tick();
    const whileOff = await requests();
    await switchAs(ADMIN, true);
    const switchedOn = await schedule();
    await tick();
    const whileOn = await requests();
    await switchAs(ADMIN, false);
    await tick();

    expect(whileOff).toEqual([]);
    expect(switchedOn).toEqual([{ enabled: true, updated_by: ADMIN }]);
    expect(whileOn).toEqual([
      {
        url: FUNCTION_URL,
        body: { action: "run" },
        params: {},
        headers: {
          "Content-Type": "application/json",
          "x-google-sync-secret": SECRET,
        },
        timeout_milliseconds: 120_000,
      },
    ]);
    expect(await requests()).toHaveLength(1);
    expect(await schedule()).toEqual([{ enabled: false, updated_by: ADMIN }]);
  });

  it("sends a request that the function accepts", async () => {
    await connectTeam();
    await storeSecrets({
      google_sync_function_url: FUNCTION_URL,
      google_sync_schedule_secret: SECRET,
    });
    await switchAs(ADMIN, true);
    await tick();
    const [request] = (await requests()) as {
      headers: Record<string, string>;
      body: object;
    }[];

    const answer = await call(request.headers, {
      body: JSON.stringify(request.body),
    });

    expect(answer.status).toBe(200);
    expect(answer.body.data?.reports).toHaveLength(6);
  });

  it.each<[string, Record<string, string>, string]>([
    [
      "the URL is missing",
      { google_sync_schedule_secret: SECRET },
      "google_sync_function_url",
    ],
    [
      "the secret is missing",
      { google_sync_function_url: FUNCTION_URL },
      "google_sync_schedule_secret",
    ],
    [
      "the secret is blank",
      {
        google_sync_function_url: FUNCTION_URL,
        google_sync_schedule_secret: "  ",
      },
      "google_sync_schedule_secret",
    ],
  ])(
    "makes no call and warns with only the name when %s",
    async (_name, secrets, missing) => {
      await storeSecrets(secrets);
      await switchAs(ADMIN, true);
      const warnings: string[] = [];

      await database.query(
        "select crm_private.run_google_sync_schedule()",
        [],
        {
          onNotice: ({ severity, message }) => {
            if (severity === "WARNING") warnings.push(message ?? "");
          },
        },
      );

      expect(await requests()).toEqual([]);
      expect(warnings).toEqual([
        `Google capture was not called: missing Vault secret ${missing}`,
      ]);
    },
  );

  it("a non-administrator cannot switch the schedule, and API roles cannot write the row", async () => {
    const forbidden = { code: "42501" };
    const refusedSwitch = {
      ...forbidden,
      hint: "crm_google_sync_schedule_forbidden",
    };

    await expect(switchAs(TEAMMATE, true)).rejects.toMatchObject(refusedSwitch);
    await expect(switchAs(FIXTURE_ADMIN, true)).rejects.toMatchObject(
      refusedSwitch,
    );
    await expect(
      switchAs(ADMIN, true, { app_metadata: { crm_role: "agent" } }),
    ).rejects.toMatchObject(refusedSwitch);
    for (const suspension of [
      `update auth.users set banned_until = now() + interval '1 day' where id = '${ADMIN}'`,
      `update public.sales set disabled = true where user_id = '${ADMIN}'`,
    ]) {
      await query(suspension);
      await expect(switchAs(ADMIN, true)).rejects.toMatchObject(refusedSwitch);
      await query("update auth.users set banned_until = null");
    }
    for (const role of ["anon", "service_role"] as const) {
      await expect(runAs(role, SWITCH, [true])).rejects.toMatchObject(
        forbidden,
      );
    }
    for (const role of ["anon", "authenticated", "service_role"] as const) {
      for (const statement of [
        "select enabled from public.crm_google_sync_schedule",
        "insert into public.crm_google_sync_schedule (enabled) values (true)",
        "update public.crm_google_sync_schedule set enabled = true",
        "delete from public.crm_google_sync_schedule",
        "select crm_private.run_google_sync_schedule()",
      ]) {
        await expect(
          runAs(role, statement, [], { sub: ADMIN }),
        ).rejects.toMatchObject(forbidden);
      }
    }
    expect(await schedule()).toEqual([{ enabled: false, updated_by: null }]);
  });

  it("refuses a switch that is neither on nor off", async () => {
    await expect(switchAs(ADMIN, null)).rejects.toMatchObject({
      code: "22023",
      hint: "crm_google_sync_schedule_invalid",
    });
    expect(await schedule()).toEqual([{ enabled: false, updated_by: null }]);
  });
});

describe("the operator guide", () => {
  const readLastResults = async () => {
    const guide = await readFile(
      new URL("../../../docs/google-capture.md", import.meta.url),
      "utf8",
    );
    const [, section] = guide.split("### Read the last result of each account");
    const [, statement] = section.match(/```sql\n([\s\S]*?)```/)!;
    return query<Record<string, unknown>>(statement);
  };

  it("shows both sources of an account before its first run", async () => {
    await connect(NEVER, { owner: PEOPLE[0] });

    const results = await readLastResults();

    expect(results).toMatchObject(
      ["calendar", "gmail"].map((source) => ({
        account_email: NEVER,
        connection: "connected",
        source,
        status: null,
        has_pending_pages: false,
        last_synced_at: null,
      })),
    );
  });

  it("tells a paused source from a completed one, without its page token", async () => {
    const mailbox = await connect(NEVER, { owner: PEOPLE[0] });
    const MORE_THAN_ONE_PAGE = 51;
    const pauseAfterNextPage = () => {
      for (let count = 0; count < MORE_THAN_ONE_PAGE; count += 1) {
        mailbox.deliver(["INBOX"], RECEIVED_AT);
      }
      clock = NOW;
      mailbox.onRequest(() => {
        clock = new Date(NOW.getTime() + 90_000);
      });
    };
    const finish = () => {
      clock = NOW;
      mailbox.onRequest(() => {});
    };

    pauseAfterNextPage();
    await call(withSecret(SECRET));
    const pausedFirst = await readLastResults();
    finish();
    await call(withSecret(SECRET));
    const completed = await readLastResults();
    pauseAfterNextPage();
    await call(withSecret(SECRET));
    const pausedLater = await readLastResults();
    const tokens = await query<{ page_token: string }>(
      "select page_token from public.crm_google_sync_cursors where page_token is not null",
    );

    expect(pausedFirst).toMatchObject([
      { source: "calendar", status: null, has_pending_pages: false },
      {
        source: "gmail",
        status: "idle",
        has_pending_pages: true,
        last_synced_at: null,
      },
    ]);
    expect(completed).toMatchObject(
      ["calendar", "gmail"].map((source) => ({
        source,
        status: "idle",
        has_pending_pages: false,
        last_synced_at: expect.any(Date),
      })),
    );
    expect(pausedLater).toMatchObject([
      { source: "calendar", status: "idle", has_pending_pages: false },
      {
        source: "gmail",
        status: "idle",
        has_pending_pages: true,
        last_synced_at: completed[1].last_synced_at,
      },
    ]);
    expect(tokens).toHaveLength(1);
    expect(JSON.stringify(pausedLater)).not.toContain(tokens[0].page_token);
  });
});

it.each(["config.toml", "config.e2e.toml"])(
  "%s lets a scheduled call without a JWT reach the function",
  async (name) => {
    const config = await readFile(
      new URL(`../../${name}`, import.meta.url),
      "utf8",
    );

    expect(config).toMatch(/^\[functions\.google-sync\]\nverify_jwt = false$/m);
  },
);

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

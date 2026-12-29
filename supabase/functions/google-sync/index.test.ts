import type { PGlite } from "@electric-sql/pglite";
import { toAccountId } from "../_shared/googleConsent.ts";
import type {
  ReadPageRequest,
  ReadPageResult,
  SyncReport,
} from "../_shared/googleSync.ts";
import { createTestDatabase } from "../mcp/testDatabase.ts";
import type * as GoogleSync from "./index.ts";

const BIGINT_OID = 20;

const harness = vi.hoisted(() => ({
  database: undefined as PGlite | undefined,
  statements: [] as string[],
  failOn: null as { statement: string; message: string } | null,
}));

vi.mock("jsr:@supabase/functions-js/edge-runtime.d.ts", () => ({}));
vi.mock("../_shared/db.ts", () => {
  type Compiled = { sql: string; parameters: unknown[] };
  const connect = (connection: Pick<PGlite, "query">) => ({
    executeQuery: async ({ sql, parameters }: Compiled) => {
      harness.statements.push(sql);
      if (harness.failOn && sql.includes(harness.failOn.statement)) {
        throw new Error(harness.failOn.message);
      }
      const { rows } = await connection.query(sql, parameters, {
        parsers: { [BIGINT_OID]: BigInt },
      });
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
        execute: (run: (transaction: Connection) => Promise<void>) =>
          harness.database!.transaction((transaction) =>
            run(connect(transaction)),
          ),
      }),
    },
  };
});
vi.mock("../_shared/authentication.ts", async () => {
  const { createMembershipLookup, respondWithPrincipal } =
    await import("../_shared/principal.ts");
  type Next = (req: Request, extra?: unknown) => Promise<Response>;
  const readRow = async (query: string, userId: string) => {
    harness.statements.push(query);
    const { rows } = await harness.database!.query<{ value: never }>(query, [
      userId,
    ]);
    return rows[0]?.value ?? null;
  };
  const lookup = createMembershipLookup({
    findSale: (userId) =>
      readRow(
        "select to_jsonb(sale) as value from public.sales as sale where user_id = $1",
        userId,
      ),
    findAuthUser: (userId) =>
      readRow(
        `select to_jsonb(account) || jsonb_build_object('app_metadata', raw_app_meta_data) as value
         from auth.users as account where id = $1`,
        userId,
      ),
  });
  return {
    AuthMiddleware: (req: Request, next: Next) => next(req),
    UserMiddleware: (req: Request, next: Next) => {
      const id = req.headers.get("x-test-user");
      return next(req, id ? { id } : undefined);
    },
    PrincipalMiddleware:
      (action: "approve") =>
      (req: Request, user: { id: string } | undefined, next: Next) =>
        respondWithPrincipal(
          user ? { userId: user.id, client: "web" } : null,
          lookup,
          action,
          (principal) => next(req, principal),
        ),
  };
});

const ADMIN = "00000000-0000-4000-8000-000000004261";
const TEAMMATE = "00000000-0000-4000-8000-000000004262";
const APPROVER = "00000000-0000-4000-8000-000000004263";
const AGENT = "00000000-0000-4000-8000-000000004264";
const PEOPLE: [string, object][] = [
  [ADMIN, {}],
  [TEAMMATE, {}],
  [APPROVER, { crm_role: "approver" }],
  [
    AGENT,
    {
      crm_role: "agent",
      crm_agent_id: "synthetic-agent",
      crm_scopes: ["crm:read", "crm:edit"],
    },
  ],
];

const SALES = "sales@example.test";
const OUTSIDER = "outsider@example.test";
const MARKER = "SYNTHETIC-PAYLOAD-MARKER";
const NOW = new Date("2026-12-29T10:00:00.000Z");
const REPLAY_LABEL = { mode: "replay", isLive: false };

const REPLAY_ENV: Record<string, string | undefined> = {
  GOOGLE_SYNC_MODE: "replay",
  GOOGLE_DESIGNATED_ACCOUNTS: " Sales@Example.test ",
  GOOGLE_SYNC_GMAIL_LABEL_IDS: "Label_sales, Label_events",
  GOOGLE_SYNC_GMAIL_QUERY: "newer_than:30d",
  GOOGLE_SYNC_CALENDAR_ID: "sales-calendar",
};

type Handler = (req: Request) => Promise<Response>;
type Answer = {
  status: number;
  cacheControl: string | null;
  body: {
    code?: string;
    mode?: string;
    isLive?: boolean;
    data?: { mode: string; isLive: boolean; reports: SyncReport[] };
  };
};

let database: PGlite;
let google: typeof GoogleSync;
let deployed: Handler;
let env: Record<string, string | undefined>;
let exposed: string[];
let requests: ReadPageRequest[];
let onRead: () => ReadPageResult;
const fetchSpy = vi.fn();

const query = async <Row>(text: string, values: unknown[] = []) =>
  (await database.query<Row>(text, values)).rows;

const putConnection = async (email: string, record: unknown) =>
  query("insert into vault.secrets (name, decrypted_secret) values ($1, $2)", [
    `crm_google_connection:${await toAccountId(email)}`,
    typeof record === "string" ? record : JSON.stringify(record),
  ]);

const readCursors = () =>
  query(
    `select account_id, source, status, failure_count, last_error_code
     from public.crm_google_sync_cursors order by source`,
  );

const createHandler = (): Handler =>
  google.createGoogleSyncHandler({
    getEnv: (name) => env[name],
    reader: {
      readPage: async (request) => {
        requests.push(request);
        return onRead();
      },
    },
    now: () => NOW,
  });

const call = async ({
  user = APPROVER as string | null,
  method = "POST",
  body = undefined as string | undefined,
  handler = createHandler(),
} = {}): Promise<Answer> => {
  const response = await handler(
    new Request("http://localhost/functions/v1/google-sync", {
      method,
      headers: user ? { "x-test-user": user } : {},
      body,
    }),
  );
  const text = await response.text();
  exposed.push(text);
  return {
    status: response.status,
    cacheControl: response.headers.get("cache-control"),
    body: JSON.parse(text),
  };
};

const expectNoSyncActivity = async () => {
  expect(requests).toEqual([]);
  expect(
    harness.statements.filter((text) => /google_sync|vault\./.test(text)),
  ).toEqual([]);
  expect(await readCursors()).toEqual([]);
};

const expectLabelledRefusal = async (answer: Answer, refusal: string) => {
  expect(`${answer.status} ${answer.body.code}`).toBe(refusal);
  expect(answer.body).toMatchObject(REPLAY_LABEL);
  await expectNoSyncActivity();
};

beforeAll(async () => {
  database = await createTestDatabase();
  harness.database = database;
  await database.exec(`
    alter table auth.users
      add column raw_app_meta_data jsonb,
      add column banned_until timestamptz,
      add column deleted_at timestamptz;
    alter table vault.secrets add column decrypted_secret text, add unique (name);
    create view vault.decrypted_secrets as select name, decrypted_secret from vault.secrets;
  `);
  for (const [userId, metadata] of PEOPLE) {
    await query(
      `insert into auth.users (id, email, is_sso_user, raw_app_meta_data)
       values ($1::uuid, $2, true, $3)`,
      [userId, `person-${userId.slice(-4)}@example.test`, metadata],
    );
  }
  await query("update public.sales set administrator = (user_id = $1)", [
    ADMIN,
  ]);
  vi.stubGlobal("fetch", fetchSpy);
  vi.stubGlobal("Deno", {
    env: { get: (name: string) => env[name] },
    serve: (handler: Handler) => {
      deployed = handler;
    },
  });
  google = await import("./index.ts");
}, 120_000);

afterAll(async () => {
  vi.unstubAllGlobals();
  await database?.close();
});

beforeEach(async () => {
  await database.exec(`
    delete from public.crm_google_sync_cursors;
    delete from vault.secrets;
  `);
  await putConnection(SALES, { status: "connected" });
  env = { ...REPLAY_ENV };
  exposed = [];
  requests = [];
  onRead = () => ({
    ok: true,
    items: [{ providerItemId: "item-1", payload: MARKER }],
    nextPageToken: null,
    checkpoint: "checkpoint-1",
  });
  harness.statements = [];
  harness.failOn = null;
  fetchSpy.mockReset();
  for (const method of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((...line) => {
      exposed.push(line.map((part) => String(part?.stack ?? part)).join(" "));
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  expect(fetchSpy).not.toHaveBeenCalled();
  for (const text of exposed) {
    expect(text).not.toMatch(/"isLive":true|"mode":"live"/);
    expect(text).not.toContain(MARKER);
    expect(text).not.toContain("@example.test");
  }
});

describe("the sync mode", () => {
  it.each([
    ["the deployed function without a mode", undefined, () => deployed],
    ["a blank mode", "  ", createHandler],
  ])("is disabled by default: %s", async (_name, mode, getHandler) => {
    env.GOOGLE_SYNC_MODE = mode;

    const answer = await call({ handler: getHandler() });

    expect(answer.status).toBe(404);
    expect(answer.body).toEqual({
      status: 404,
      message: expect.any(String),
      code: "sync_disabled",
    });
    expect(harness.statements).toEqual([]);
    await expectNoSyncActivity();
  });

  it.each(["live", "test"])("refuses the unknown mode %s", async (mode) => {
    env.GOOGLE_SYNC_MODE = mode;

    const answer = await call();

    expect(answer.status).toBe(503);
    expect(answer.body).toEqual({
      status: 503,
      message: expect.any(String),
      code: "config_invalid",
    });
    expect(harness.statements).toEqual([]);
    await expectNoSyncActivity();
  });
});

describe("a browser preflight", () => {
  it.each([
    ["disabled", undefined, () => deployed],
    ["blank", "  ", createHandler],
    ["invalid", "live", createHandler],
    ["replay", "replay", createHandler],
  ])(
    "is answered without signing in or running a sync: %s mode",
    async (_name, mode, getHandler) => {
      env.GOOGLE_SYNC_MODE = mode;

      const response = await getHandler()(
        new Request("http://localhost/functions/v1/google-sync", {
          method: "OPTIONS",
          headers: {
            origin: "http://localhost:5173",
            "access-control-request-method": "POST",
            "access-control-request-headers": "authorization, content-type",
          },
        }),
      );

      expect(response.status).toBe(204);
      expect(await response.text()).toBe("");
      expect(response.headers.get("access-control-allow-origin")).toBe("*");
      expect(response.headers.get("access-control-allow-methods")).toContain(
        "POST",
      );
      expect(response.headers.get("access-control-allow-headers")).toContain(
        "authorization",
      );
      expect(harness.statements).toEqual([]);
      await expectNoSyncActivity();
    },
  );
});

describe("a refused invocation", () => {
  it.each([
    ["nobody signed in", null, "401 unauthenticated"],
    ["an agent", AGENT, "403 approval_forbidden"],
    ["a teammate without approve", TEAMMATE, "403 approval_forbidden"],
    ["an administrator without approve", ADMIN, "403 approval_forbidden"],
  ])("refuses callers without approval: %s", async (_name, user, refusal) => {
    const answer = await call({ user });

    await expectLabelledRefusal(answer, refusal);
  });

  it.each([
    ["accounts", JSON.stringify({ accounts: [OUTSIDER] })],
    ["a selection", JSON.stringify({ selection: { gmail: {} } })],
    ["a page cap", JSON.stringify({ maxPagesPerRun: 1000 })],
    ["a lease", JSON.stringify({ leaseSeconds: 900 })],
    ["a live action", JSON.stringify({ action: "live" })],
    ["text that is not JSON", "run"],
    ["an oversize body", `{"action":"run"${" ".repeat(1024)}}`],
  ])("refuses a caller who sends %s", async (_name, body) => {
    const answer = await call({ body });

    await expectLabelledRefusal(answer, "400 invalid_input");
  });

  it("refuses a method other than POST", async () => {
    const answer = await call({ method: "GET" });

    await expectLabelledRefusal(answer, "405 undefined");
  });

  it("answers a preflight without running a sync", async () => {
    const response = await createHandler()(
      new Request("http://localhost/functions/v1/google-sync", {
        method: "OPTIONS",
      }),
    );

    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    await expectNoSyncActivity();
  });

  it.each([
    ["no designated account", { GOOGLE_DESIGNATED_ACCOUNTS: undefined }],
    [
      "an invalid designated account",
      { GOOGLE_DESIGNATED_ACCOUNTS: `${SALES},sales` },
    ],
    ["no Gmail label", { GOOGLE_SYNC_GMAIL_LABEL_IDS: undefined }],
    ["a blank Gmail label", { GOOGLE_SYNC_GMAIL_LABEL_IDS: "Label_sales, " }],
    ["no calendar", { GOOGLE_SYNC_CALENDAR_ID: " " }],
  ])("refuses server config with %s", async (_name, overrides) => {
    env = { ...env, ...overrides };

    const answer = await call();

    await expectLabelledRefusal(answer, "503 config_invalid");
  });
});

describe("an approved replay", () => {
  const readReports = ({ body }: Answer) =>
    body.data?.reports.map(({ source, outcome, errorCode }) => [
      source,
      outcome,
      errorCode,
    ]);

  it.each([undefined, "{}", '{"action":"run"}'])(
    "runs only the designated account and is never labelled live: body %s",
    async (body) => {
      await putConnection(OUTSIDER, { status: "connected" });
      const accountId = await toAccountId(SALES);

      const answer = await call({ body });

      expect(answer.status).toBe(200);
      expect(answer.cacheControl).toBe("no-store");
      const failed = {
        accountId,
        outcome: "failed",
        pages: 0,
        items: 0,
        errorCode: "processing_failed",
      };
      expect(answer.body).toEqual({
        ...REPLAY_LABEL,
        data: {
          ...REPLAY_LABEL,
          reports: [
            { ...failed, source: "gmail" },
            { ...failed, source: "calendar" },
          ],
        },
      });
      expect(
        requests.map(({ stream, selection }) => ({ stream, selection })),
      ).toEqual(
        ["gmail", "calendar"].map((source) => ({
          stream: { accountEmail: SALES, accountId, source },
          selection: {
            gmail: {
              labelIds: ["Label_sales", "Label_events"],
              query: "newer_than:30d",
            },
            calendar: { calendarId: "sales-calendar" },
          },
        })),
      );
      const cursor = {
        account_id: accountId,
        status: "backoff",
        failure_count: 1,
        last_error_code: "processing_failed",
      };
      expect(await readCursors()).toEqual([
        { ...cursor, source: "calendar" },
        { ...cursor, source: "gmail" },
      ]);
      expect(await query("select 1 from public.crm_activity_events")).toEqual(
        [],
      );
    },
  );

  it("logs who ran it and the outcome counts", async () => {
    await call();

    const logged = exposed.filter((line) => line.startsWith("google-sync "));
    expect(logged).toHaveLength(1);
    expect(JSON.parse(logged[0].replace("google-sync ", ""))).toEqual({
      ...REPLAY_LABEL,
      actorUserId: APPROVER,
      occurredAt: NOW.toISOString(),
      outcome: "ran",
      reports: { failed: 2 },
    });
  });

  it.each([
    ["disconnected", { status: "disconnected" }, "disconnected"],
    ["absent", null, "disconnected"],
    [
      "waiting for a reconnect",
      { status: "reconnect_needed" },
      "access_revoked",
    ],
    ["unreadable", MARKER, "access_revoked"],
  ])(
    "does not read an account whose connection is %s",
    async (_name, record, errorCode) => {
      await query("delete from vault.secrets");
      if (record) await putConnection(SALES, record);

      const answer = await call();

      expect(answer.status).toBe(200);
      expect(readReports(answer)).toEqual([
        ["gmail", "failed", errorCode],
        ["calendar", "failed", errorCode],
      ]);
      expect(requests).toEqual([]);
    },
  );

  it("returns no provider text", async () => {
    onRead = () => {
      throw new Error(MARKER);
    };

    const answer = await call();

    expect(answer.status).toBe(200);
    expect(readReports(answer)).toEqual([
      ["gmail", "failed", "provider_unavailable"],
      ["calendar", "failed", "provider_unavailable"],
    ]);
  });

  it("returns no database text", async () => {
    harness.failOn = {
      statement: "claim_google_sync_stream",
      message: MARKER,
    };

    const answer = await call();

    expect(answer.status).toBe(500);
    expect(answer.body).toEqual({
      ...REPLAY_LABEL,
      status: 500,
      message: expect.any(String),
      code: "internal_error",
    });
  });

  it("has no provider to read from when deployed", async () => {
    const answer = await call({ handler: deployed });

    expect(answer.body).toMatchObject(REPLAY_LABEL);
    expect(readReports(answer)).toEqual([
      ["gmail", "failed", "provider_unavailable"],
      ["calendar", "failed", "provider_unavailable"],
    ]);
  });
});

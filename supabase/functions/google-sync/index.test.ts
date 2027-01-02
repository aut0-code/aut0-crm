import type { PGlite } from "@electric-sql/pglite";
import { createCalendarReader } from "../_shared/calendarReader.ts";
import { createFakeGmail, SYNTHETIC_MARKER } from "../_shared/fakeGmail.ts";
import { createGmailReader } from "../_shared/gmailReader.ts";
import { GOOGLE_READ_SCOPES, toAccountId } from "../_shared/googleConsent.ts";
import {
  sha256Hex,
  type ReadPageRequest,
  type ReadPageResult,
  type SyncReport,
} from "../_shared/googleSync.ts";
import { installTestVault } from "../google-connect/testVault.ts";
import { createTestDatabase } from "../mcp/testDatabase.ts";
import type * as GoogleSync from "./index.ts";
import {
  JANE,
  lastPage,
  MARKER,
  meeting,
  OFFICE,
  OTHER_OFFICE,
  readCalendar,
  readGmail,
  SALES,
} from "./testPages.ts";

const BIGINT_OID = 20;

const harness = vi.hoisted(() => ({
  database: undefined as PGlite | undefined,
  statements: [] as string[],
  failOn: null as { statement: string; message: string } | null,
}));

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
      (action: "approve" | "edit") =>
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

const TEAMMATE_EMAIL = "person-4262@example.test";
const APPROVER_EMAIL = "person-4263@example.test";
const FOUNDER = "founder@example.test";
const OUTSIDER = "outsider@example.test";
const COMPANY_ID = 301;
const JANE_ID = 101;
const OMAR_ID = 102;
const EMAIL_LEAK = /@[\w.-]*example\.test/;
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
let onRead: (request: ReadPageRequest) => ReadPageResult;
const fetchSpy = vi.fn();

const query = async <Row>(text: string, values: unknown[] = []) =>
  (await database.query<Row>(text, values)).rows;

const putConnection = async (email: string, record: unknown) =>
  query("select vault.create_secret($1, $2)", [
    typeof record === "string" ? record : JSON.stringify(record),
    `crm_google_connection:${await toAccountId(email)}`,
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
        return onRead(request);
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
  await installTestVault(database);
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
  await database.exec(`
    insert into public.companies (id, name, logo) values (${COMPANY_ID}, 'Synthetic Clinic', '{}');
    insert into public.contacts (id, first_name, last_name, company_id, email_jsonb) values
      (${JANE_ID}, 'Jane', 'Synthetic', ${COMPANY_ID}, '[{"email": "${JANE}"}, {"email": "${OFFICE}"}]'),
      (${OMAR_ID}, 'Omar', 'Synthetic', ${COMPANY_ID}, '[{"email": "${OFFICE}"}]');
    insert into public.companies (id, name, logo) values (302, 'Other Clinic', '{}');
    insert into public.contact_channels (company_id, kind, value) values (302, 'email', '${OTHER_OFFICE}');
  `);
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
    delete from public.crm_match_queue;
    delete from public.crm_activity_events;
    delete from public.deals;
    delete from public.crm_calendar_copies;
    delete from crm_private.calendar_guest_lists;
    delete from crm_private.gmail_message_copies;
    delete from crm_private.gmail_held_participants;
    delete from public.crm_google_sync_cursors;
    delete from public.crm_google_accounts;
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
    if (env.GOOGLE_SYNC_MODE !== "live") {
      expect(text).not.toMatch(/"isLive":true|"mode":"live"/);
    }
    expect(text).not.toContain(MARKER);
    expect(text).not.toMatch(EMAIL_LEAK);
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

  it.each(["LIVE", "test"])("refuses the unknown mode %s", async (mode) => {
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
    ["invalid", "test", createHandler],
    ["live", "live", createHandler],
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
      const completed = {
        accountId,
        outcome: "completed",
        pages: 1,
        items: 1,
      };
      expect(answer.body).toEqual({
        ...REPLAY_LABEL,
        data: {
          ...REPLAY_LABEL,
          reports: [
            { ...completed, source: "gmail" },
            { ...completed, source: "calendar" },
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
        status: "idle",
        failure_count: 0,
        last_error_code: null,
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
      reports: { completed: 2 },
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

  it("a replay with the same account written twice reports each stream once", async () => {
    env.GOOGLE_DESIGNATED_ACCOUNTS = "Sales@Example.test, sales@example.test";

    const answer = await call({ handler: deployed });

    expect(readReports(answer)).toEqual([
      ["gmail", "failed", "provider_unavailable"],
      ["calendar", "failed", "provider_unavailable"],
    ]);
  });
});

describe("capture through the Gmail reader", () => {
  const RECEIVED_AT = new Date("2026-12-27T10:00:00.000Z");
  const completed = { source: "gmail", outcome: "completed", pages: 1 };
  let gmail: ReturnType<typeof createFakeGmail>;

  const runGmail = async () => {
    const handler = google.createGoogleSyncHandler({
      getEnv: (name) => env[name],
      reader: google.readerBySource({
        gmail: createGmailReader({
          getAccess: async () => "token-1",
          fetch: gmail.fetch,
          now: () => NOW,
        }),
      }),
      now: () => NOW,
    });
    const { body } = await call({ handler });
    return body.data?.reports.find(({ source }) => source === "gmail");
  };

  const toEventId = (messageId: string) =>
    sha256Hex(`<${messageId}@mail.example.test>`);

  const readEvents = () =>
    query<{ id: number; source_event_id: string; contact_id: number }>(
      "select id, source_event_id, contact_id from public.crm_activity_events order by id",
    );

  const readCopies = () =>
    query(
      "select source_event_id, copy_key from crm_private.gmail_message_copies order by copy_key",
    );

  const endResyncDelay = () =>
    query(
      "update public.crm_google_sync_cursors set next_attempt_at = now() - interval '1 second'",
    );

  beforeEach(() => {
    gmail = createFakeGmail();
    env.GOOGLE_SYNC_GMAIL_LABEL_IDS = "INBOX";
    env.GOOGLE_SYNC_GMAIL_QUERY = undefined;
  });

  afterEach(() => {
    for (const text of exposed) expect(text).not.toContain(SYNTHETIC_MARKER);
  });

  it("a live Gmail read captures a message that arrived during the first run on the next run", async () => {
    const early = gmail.deliver(["INBOX"], RECEIVED_AT, 2);
    const late: string[] = [];
    gmail.onRequest(({ path }) => {
      if (late.length > 0 || !path.startsWith("messages/")) return;
      late.push(...gmail.deliver(["INBOX"], NOW));
    });

    const first = await runGmail();
    const afterFirst = await readEvents();
    const second = await runGmail();
    const afterSecond = await readEvents();

    expect(first).toMatchObject({ ...completed, items: 2 });
    expect(afterFirst.map((event) => event.source_event_id).sort()).toEqual(
      (await Promise.all(early.map(toEventId))).sort(),
    );
    expect(second).toMatchObject({ ...completed, items: 1 });
    expect(afterSecond.slice(0, 2)).toEqual(afterFirst);
    expect(afterSecond.slice(2)).toMatchObject([
      { source_event_id: await toEventId(late[0]), contact_id: JANE_ID },
    ]);
  });

  it("an expired Gmail history restarts from the 30-day window and adds no second activity", async () => {
    gmail.deliver(["INBOX"], RECEIVED_AT, 2);
    const first = await runGmail();
    const events = await readEvents();
    const copies = await readCopies();
    gmail.expireHistory();

    const second = await runGmail();
    await endResyncDelay();
    const restartedAt = gmail.requests.length;
    const third = await runGmail();

    expect(first).toMatchObject({ ...completed, items: 2 });
    expect(events).toHaveLength(2);
    expect(copies).toHaveLength(2);
    expect(second).toMatchObject({
      outcome: "failed",
      errorCode: "cursor_expired",
    });
    expect(third).toMatchObject({ ...completed, items: 2 });
    expect(
      gmail.requests
        .slice(restartedAt, restartedAt + 2)
        .map(({ path }) => path),
    ).toEqual(["profile", "messages"]);
    expect(await readEvents()).toEqual(events);
    expect(await readCopies()).toEqual(copies);
  });
});

const createFakeCalendar = () => {
  type Event = { id: string; updated: string } & Record<string, unknown>;
  const googleError = (status: number, reason: string) =>
    Response.json({ error: { errors: [{ reason }] } }, { status });
  const changes: Event[] = [];
  const requests: Record<string, string>[] = [];
  let oldestValidToken = 0;

  const fetch = async (input: RequestInfo | URL) => {
    const params = Object.fromEntries(new URL(String(input)).searchParams);
    requests.push(params);
    const { syncToken, timeMin, timeMax } = params;
    if (syncToken && (timeMin || timeMax)) return googleError(400, "invalid");
    const since = syncToken ? Number(syncToken.replace("sync-", "")) : 0;
    if (syncToken && since < oldestValidToken) {
      return googleError(410, "fullSyncRequired");
    }
    const latest = new Map(
      changes.slice(since).map((event) => [event.id, event]),
    );
    return Response.json({
      timeZone: "UTC",
      items: [...latest.values()],
      nextSyncToken: `sync-${changes.length}`,
    });
  };

  return {
    fetch,
    requests,
    save: (...events: Event[]) => {
      changes.push(...events);
    },
    expireSyncTokens: () => {
      oldestValidToken = changes.length + 1;
    },
  };
};

describe("capture through the Calendar reader", () => {
  const completed = { source: "calendar", outcome: "completed", pages: 1 };
  const CHANGED_AT = "2026-12-28T10:00:00Z";
  let calendar: ReturnType<typeof createFakeCalendar>;

  const event = (overrides: Parameters<typeof meeting>[0]) =>
    meeting({ updated: "2026-12-27T10:00:00Z", ...overrides }).payload;

  const runCalendar = async () => {
    const handler = google.createGoogleSyncHandler({
      getEnv: (name) => env[name],
      reader: google.readerBySource({
        calendar: createCalendarReader({
          getAccess: async () => "token-1",
          fetch: calendar.fetch,
          now: () => NOW,
        }),
      }),
      now: () => NOW,
    });
    const { body } = await call({ handler });
    return body.data?.reports.find(({ source }) => source === "calendar");
  };

  const readEvents = () =>
    query<{ source_event_id: string; contact_id: number; summary: string }>(
      `select id, source_event_id, contact_id, summary
       from public.crm_activity_events order by id`,
    );

  const readCopies = () =>
    query("select * from public.crm_calendar_copies order by meeting_key");

  const readCheckpoint = async () => {
    const [cursor] = await query<{ checkpoint: string | null }>(
      `select split_part(checkpoint, '.', 2) as checkpoint
       from public.crm_google_sync_cursors where source = 'calendar'`,
    );
    return cursor.checkpoint;
  };

  const endResyncDelay = () =>
    query(
      "update public.crm_google_sync_cursors set next_attempt_at = now() - interval '1 second'",
    );

  beforeEach(() => {
    calendar = createFakeCalendar();
    env.GOOGLE_SYNC_CALENDAR_ID = "primary";
  });

  it("a later run with the sync token alone captures a moved, a declined and a cancelled meeting", async () => {
    calendar.save(
      event({ id: "moved", day: "2027-01-04" }),
      event({ id: "declined", day: "2027-01-05" }),
      event({ id: "cancelled", day: "2027-01-06" }),
    );
    const first = await runCalendar();
    const afterFirst = await readEvents();
    const firstCheckpoint = await readCheckpoint();
    const firstRunRequests = calendar.requests.length;
    calendar.save(
      event({ id: "moved", day: "2027-01-08", updated: CHANGED_AT }),
      event({
        id: "declined",
        day: "2027-01-05",
        updated: CHANGED_AT,
        attendees: [{ email: JANE, responseStatus: "declined" }],
      }),
      { id: "cancelled", status: "cancelled", updated: CHANGED_AT },
    );

    const second = await runCalendar();

    const afterSecond = await readEvents();
    const laterRequests = calendar.requests.slice(firstRunRequests);
    expect(first).toMatchObject({ ...completed, items: 3 });
    expect(afterFirst.map(({ summary }) => summary)).toEqual([
      expect.stringMatching(/^Meeting accepted: 2027-01-04/),
      expect.stringMatching(/^Meeting accepted: 2027-01-05/),
      expect.stringMatching(/^Meeting accepted: 2027-01-06/),
    ]);
    expect(firstCheckpoint).toBe("sync-3");
    expect(second).toMatchObject({ ...completed, items: 3 });
    expect(laterRequests).toHaveLength(1);
    expect(laterRequests[0]).toMatchObject({ syncToken: "sync-3" });
    expect(laterRequests[0]).not.toHaveProperty("timeMin");
    expect(laterRequests[0]).not.toHaveProperty("timeMax");
    expect(await readCheckpoint()).toBe("sync-6");
    expect(afterSecond.slice(0, 3)).toEqual(afterFirst);
    expect(afterSecond.slice(3)).toMatchObject([
      {
        contact_id: JANE_ID,
        summary: expect.stringMatching(/^Meeting accepted: 2027-01-08/),
      },
      {
        contact_id: JANE_ID,
        summary: expect.stringMatching(/^Meeting declined: 2027-01-05/),
      },
      {
        contact_id: JANE_ID,
        summary: expect.stringMatching(/^Meeting cancelled: 2027-01-06/),
      },
    ]);
  });

  it("an expired sync token restarts from the first-run window and adds no second activity", async () => {
    calendar.save(
      event({ id: "first", day: "2027-01-04" }),
      event({ id: "second", day: "2027-01-05" }),
    );
    const first = await runCalendar();
    const events = await readEvents();
    const copies = await readCopies();
    calendar.expireSyncTokens();

    const second = await runCalendar();
    const clearedCheckpoint = await readCheckpoint();
    await endResyncDelay();
    const restartedAt = calendar.requests.length;
    const third = await runCalendar();

    const restartRequests = calendar.requests.slice(restartedAt);
    expect(first).toMatchObject({ ...completed, items: 2 });
    expect(events).toHaveLength(2);
    expect(copies).toHaveLength(2);
    expect(second).toMatchObject({
      outcome: "failed",
      errorCode: "cursor_expired",
    });
    expect(clearedCheckpoint).toBeNull();
    expect(third).toMatchObject({ ...completed, items: 2 });
    expect(restartRequests).toHaveLength(1);
    expect(restartRequests[0]).toMatchObject({
      timeMin: "2026-11-29T10:00:00.000Z",
      timeMax: "2027-03-29T10:00:00.000Z",
    });
    expect(restartRequests[0]).not.toHaveProperty("syncToken");
    expect(await readEvents()).toEqual(events);
    expect(await readCopies()).toEqual(copies);
  });
});

describe("a captured replay", () => {
  const reportsOf = ({ body }: Answer) =>
    body.data?.reports.map(({ accountId: _accountId, ...report }) => report);

  const readPositions = () =>
    query(
      `select source, status, failure_count,
         split_part(checkpoint, '.', 2) as checkpoint,
         split_part(page_token, '.', 2) as page_token
       from public.crm_google_sync_cursors order by source`,
    );

  const readTimeline = () =>
    query<{ source: string; source_event_id: string }>(
      `select source, source_event_id, contact_id, summary
       from public.crm_activity_events order by source, occurred_at, id`,
    );

  const readDeals = () => query("select stage, contact_ids from public.deals");

  const readQueue = () =>
    query<{ id: number }>("select * from public.crm_match_queue");

  const resolveAsApprover = (itemId: number, contactId: number) =>
    database.transaction(async (transaction) => {
      await transaction.query(
        "select set_config('request.jwt.claims', $1, true)",
        [JSON.stringify({ sub: APPROVER, role: "authenticated" })],
      );
      await transaction.exec("set local role authenticated");
      const { rows } = await transaction.query(
        "select * from public.resolve_crm_match($1, $2, null, 'Omar confirmed by phone')",
        [itemId, contactId],
      );
      return rows;
    });

  it("replays an allowed account twice with one timeline per event, updated meeting state, recoverable ambiguous matches and bounded resumption", async () => {
    await putConnection(OUTSIDER, { status: "connected" });
    onRead = (request) =>
      request.stream.source === "gmail"
        ? readGmail(request)
        : readCalendar(request);
    const directActivity = {
      source: "gmail",
      contact_id: JANE_ID,
      summary: "Received a sales email",
    };
    const acceptedActivity = {
      source: "google_calendar",
      contact_id: JANE_ID,
      summary: expect.stringMatching(/^Meeting accepted: 2026-03-05/),
    };

    const first = await call();

    expect(reportsOf(first)).toEqual([
      { source: "gmail", outcome: "paused", pages: 10, items: 1 },
      { source: "calendar", outcome: "completed", pages: 1, items: 1 },
    ]);
    expect(await readPositions()).toEqual([
      {
        source: "calendar",
        status: "idle",
        failure_count: 0,
        checkpoint: "cal-cp-1",
        page_token: null,
      },
      {
        source: "gmail",
        status: "idle",
        failure_count: 0,
        checkpoint: null,
        page_token: "gmail-p11",
      },
    ]);
    expect(await readTimeline()).toMatchObject([
      directActivity,
      acceptedActivity,
    ]);

    const firstRunReads = requests.length;
    const second = await call();

    expect(reportsOf(second)).toEqual([
      { source: "gmail", outcome: "completed", pages: 1, items: 2 },
      { source: "calendar", outcome: "completed", pages: 1, items: 3 },
    ]);
    expect(requests.slice(firstRunReads)).toMatchObject([
      {
        stream: { source: "gmail" },
        checkpoint: null,
        pageToken: "gmail-p11",
      },
      {
        stream: { source: "calendar" },
        checkpoint: "cal-cp-1",
        pageToken: null,
      },
    ]);
    expect(new Set(requests.map(({ stream }) => stream.accountEmail))).toEqual(
      new Set([SALES]),
    );
    const settled = { status: "idle", failure_count: 0, page_token: null };
    expect(await readPositions()).toEqual([
      { ...settled, source: "calendar", checkpoint: "cal-cp-2" },
      { ...settled, source: "gmail", checkpoint: "gmail-cp-1" },
    ]);

    const timeline = await readTimeline();
    expect(timeline).toMatchObject([
      directActivity,
      acceptedActivity,
      {
        contact_id: JANE_ID,
        summary: expect.stringMatching(/^Meeting accepted: 2026-03-10/),
      },
      {
        contact_id: JANE_ID,
        summary: expect.stringMatching(/^Meeting cancelled: 2026-03-10/),
      },
    ]);
    expect(
      new Set(timeline.map((row) => `${row.source}:${row.source_event_id}`))
        .size,
    ).toBe(timeline.length);
    const janeDeal = { stage: "initial", contact_ids: [JANE_ID] };
    expect(await readDeals()).toEqual([janeDeal]);

    const queue = await readQueue();
    expect(queue).toMatchObject([
      { source: "gmail", resolved_at: null, event_id: null },
    ]);
    const resolved = await resolveAsApprover(queue[0].id, OMAR_ID);

    expect(resolved).toEqual([
      { event_id: expect.any(Number), replayed: false },
    ]);
    expect(await readQueue()).toMatchObject([
      { resolved_at: expect.any(Date), resolved_contact_id: OMAR_ID },
    ]);
    const recovered = await readTimeline();
    expect(recovered).toHaveLength(timeline.length + 1);
    expect(recovered.filter(({ source }) => source === "gmail")).toMatchObject([
      directActivity,
      { ...directActivity, contact_id: OMAR_ID },
    ]);
    expect(await readDeals()).toEqual([janeDeal]);

    expect(
      await query(
        `select id from public.crm_outreach_drafts
         union all select id from public.crm_delivery_attempts`,
      ),
    ).toEqual([]);
    const stored = JSON.stringify([
      await query("select * from public.crm_activity_events"),
      await readQueue(),
      await query("select * from public.deals"),
      await query("select * from public.crm_google_sync_cursors"),
    ]);
    expect(stored).not.toContain(MARKER);
    expect(stored).not.toMatch(EMAIL_LEAK);
  });

  const readCalendarPage = (...items: ReturnType<typeof meeting>[]) => {
    onRead = ({ stream }) =>
      stream.source === "gmail"
        ? lastPage("gmail-cp-1", [])
        : lastPage("cal-cp-1", items);
  };

  const readHeldMeetings = () =>
    query("select * from crm_private.calendar_held_meetings");

  const readMeetings = () =>
    query(
      `select contact_id, interest, split_part(summary, ' ', 2) as state,
         split_part(summary, ' ', 3) as day
       from public.crm_activity_events order by occurred_at, id`,
    );

  const unclear = { id: "unclearmeeting", guest: OFFICE };
  const moved = {
    ...unclear,
    day: "2026-03-10",
    updated: "2026-01-06T10:00:00Z",
  };
  const cancelled = {
    ...moved,
    updated: "2026-01-07T10:00:00Z",
    status: "cancelled",
  };

  it("logs a clear meeting, holds an unclear one and moves the calendar to its next checkpoint", async () => {
    readCalendarPage(meeting(), meeting(unclear));

    const answer = await call();

    expect(reportsOf(answer)).toEqual([
      { source: "gmail", outcome: "completed", pages: 1, items: 0 },
      { source: "calendar", outcome: "completed", pages: 1, items: 2 },
    ]);
    expect(await readPositions()).toMatchObject([
      {
        source: "calendar",
        status: "idle",
        failure_count: 0,
        checkpoint: "cal-cp-1",
      },
      { source: "gmail" },
    ]);
    expect(await readTimeline()).toMatchObject([
      {
        source: "google_calendar",
        contact_id: JANE_ID,
        summary: expect.stringMatching(/^Meeting accepted: 2026-03-05/),
      },
    ]);
    const queue = await readQueue();
    expect(queue).toMatchObject([
      {
        source: "google_calendar",
        channel: "meeting",
        direction: "outbound",
        summary: expect.stringMatching(/^Meeting accepted: 2026-03-05/),
        source_url:
          "https://calendar.google.com/calendar/event?eid=c3ludGhldGlj",
        resolved_at: null,
      },
    ]);
    const stored = JSON.stringify([queue, await readHeldMeetings()]);
    expect(stored).not.toContain(MARKER);
    expect(stored).not.toMatch(EMAIL_LEAK);
  });

  it("keeps at most one item for a replayed, moved and cancelled held meeting", async () => {
    readCalendarPage(meeting(unclear));
    await call();
    const held = await readQueue();
    expect(held).toHaveLength(1);

    await call();
    expect(await readQueue()).toEqual(held);

    readCalendarPage(meeting(moved));
    await call();
    expect(await readQueue()).toMatchObject([
      {
        id: held[0].id,
        summary: expect.stringMatching(/^Meeting accepted: 2026-03-10/),
      },
    ]);

    readCalendarPage(meeting(cancelled));
    await call();
    expect(await readQueue()).toEqual([]);
    expect(await readHeldMeetings()).toEqual([]);
    expect(await readTimeline()).toEqual([]);
  });

  it("keeps a resolved meeting with its contact when it moves", async () => {
    readCalendarPage(meeting(unclear));
    await call();
    const [item] = await readQueue();

    await resolveAsApprover(item.id, OMAR_ID);

    const resolved = {
      contact_id: OMAR_ID,
      interest: "meeting_accepted",
      state: "accepted:",
      day: "2026-03-05",
    };
    expect(await readMeetings()).toEqual([resolved]);
    const closedQueue = await readQueue();
    expect(closedQueue).toMatchObject([
      { id: item.id, resolved_contact_id: OMAR_ID, has_logged_event: true },
    ]);

    await call();
    expect(await readMeetings()).toEqual([resolved]);

    readCalendarPage(meeting(moved));
    await call();
    await call();
    const followed = { ...resolved, interest: null, day: "2026-03-10" };
    expect(await readMeetings()).toEqual([resolved, followed]);

    readCalendarPage(meeting(cancelled));
    await call();
    expect(await readMeetings()).toEqual([
      resolved,
      followed,
      { ...followed, state: "cancelled:" },
    ]);
    expect(await readQueue()).toEqual(closedQueue);
    expect(await readDeals()).toEqual([
      { stage: "initial", contact_ids: [OMAR_ID] },
    ]);
  });

  it("adds nothing when another account syncs the same version of a resolved meeting", async () => {
    await putConnection(FOUNDER, { status: "connected" });
    env = {
      ...REPLAY_ENV,
      GOOGLE_DESIGNATED_ACCOUNTS: `${SALES}, ${FOUNDER}`,
    };
    const readCopiesOf = (...accounts: string[]) => {
      onRead = ({ stream }) =>
        stream.source === "calendar" && accounts.includes(stream.accountEmail)
          ? lastPage("cal-cp-1", [meeting(unclear)])
          : lastPage("empty-cp-1", []);
    };
    readCopiesOf(SALES);
    await call();
    const [item] = await readQueue();
    await resolveAsApprover(item.id, OMAR_ID);
    const timeline = await readTimeline();

    readCopiesOf(SALES, FOUNDER);
    await call();

    expect(
      await query("select 1 from public.crm_calendar_copies"),
    ).toHaveLength(2);
    expect(await readTimeline()).toEqual(timeline);
  });

  it("follows a resolved meeting to the contact its own was merged into, and logs nothing once that contact is deleted", async () => {
    readCalendarPage(meeting(unclear));
    await call();
    const [item] = await readQueue();
    await query(
      "insert into public.contacts (id, first_name, last_name) values (103, 'Omar', 'Duplicate'), (104, 'Omar', 'Kept')",
    );
    await resolveAsApprover(item.id, 103);

    await query("select public.merge_contacts(103, 104)");
    readCalendarPage(meeting(moved));
    await call();
    expect(await readTimeline()).toMatchObject([
      { contact_id: 104 },
      { contact_id: 104, summary: expect.stringContaining("2026-03-10") },
    ]);

    await query("delete from public.contacts where id = 104");
    readCalendarPage(
      meeting({ ...moved, day: "2026-03-12", updated: "2026-01-07T10:00:00Z" }),
    );
    const answer = await call();
    expect(reportsOf(answer)).toMatchObject([
      { source: "gmail" },
      { source: "calendar", outcome: "completed" },
    ]);
    expect(await readTimeline()).toEqual([]);
    expect(await readQueue()).toMatchObject([
      { id: item.id, resolved_contact_id: 103 },
    ]);
  });

  it("logs a clear meeting once when a partial list leaves out a teammate, and again when a full list does", async () => {
    const guest = { email: JANE, responseStatus: "accepted" };
    const teammate = { email: TEAMMATE_EMAIL, responseStatus: "accepted" };
    const updated = "2026-01-06T10:00:00Z";
    readCalendarPage(
      meeting({ attendees: [guest, teammate] }),
      meeting({ attendees: [guest], attendeesOmitted: true, updated }),
    );
    await call();
    expect(await readTimeline()).toHaveLength(1);

    readCalendarPage(
      meeting({ attendees: [guest], updated: "2026-01-07T10:00:00Z" }),
    );
    await call();

    expect(await readTimeline()).toHaveLength(2);
  });

  describe("teammates on a guest list", () => {
    const listed = (...emails: string[]) =>
      emails.map((email) => ({ email, responseStatus: "accepted" }));

    const version = (
      updatedDay: number,
      emails: string[],
      { isPartial = true, day = "2026-03-05" } = {},
    ) =>
      meeting({
        attendees: listed(...emails),
        attendeesOmitted: isPartial,
        day,
        updated: `2026-01-0${updatedDay}T10:00:00Z`,
      });

    const sync = async (...versions: ReturnType<typeof meeting>[]) => {
      readCalendarPage(...versions);
      expect(reportsOf(await call())).toMatchObject([
        { source: "gmail" },
        { source: "calendar", outcome: "completed" },
      ]);
    };

    const readEntries = (contactId: number) =>
      query<{ state: string; team: string | null; sales_ids: number[] }>(
        `select split_part(entry.summary, ' (UTC)', 1) as state,
           split_part(entry.summary, 'team member IDs ', 2) as team,
           array(
             select sales_id::int from public.crm_activity_participants
             where event_id = entry.event_id and sales_id is not null order by 1
           ) as sales_ids
         from public.contact_timeline as entry
         where entry.contact_id = $1 and entry.event_id is not null
         order by entry.occurred_at, entry.event_id`,
        [contactId],
      );

    const on = (day: string, ...ids: number[]) => ({
      state: expect.stringContaining(`Meeting accepted: ${day}`),
      team: ids.join(", "),
      sales_ids: ids,
    });
    const MARCH_5 = "2026-03-05";
    const MARCH_10 = "2026-03-10";

    it.each([true, false])(
      "records a newly listed teammate once when attendeesOmitted is %s",
      async (isPartial) => {
        await sync(version(5, [JANE], { isPartial: false }));

        const added = version(6, [JANE, TEAMMATE_EMAIL], { isPartial });
        await sync(added);
        await sync(added);

        expect(await readEntries(JANE_ID)).toEqual([
          on(MARCH_5),
          on(MARCH_5, 2),
        ]);
      },
    );

    it("keeps known teammates when a partial list names another one, moves the meeting or names none", async () => {
      await sync(version(4, [JANE, TEAMMATE_EMAIL], { isPartial: false }));
      await sync(version(5, [JANE, APPROVER_EMAIL]));
      await sync(version(6, [JANE], { day: MARCH_10 }));
      await sync(version(7, [JANE], { day: MARCH_10 }));

      expect(await readEntries(JANE_ID)).toEqual([
        on(MARCH_5, 2),
        on(MARCH_5, 2, 3),
        on(MARCH_10, 2, 3),
      ]);
    });

    it("drops a teammate that a full list leaves out, also for later partial lists", async () => {
      await sync(version(4, [JANE, TEAMMATE_EMAIL], { isPartial: false }));
      await sync(version(5, [JANE], { isPartial: false }));
      await sync(version(6, [JANE], { day: MARCH_10 }));

      expect(await readEntries(JANE_ID)).toEqual([
        on(MARCH_5, 2),
        on(MARCH_5),
        on(MARCH_10),
      ]);
    });

    it.each([
      ["a newer version", 6, MARCH_10],
      ["the same version", 5, MARCH_5],
    ])(
      "records a new teammate for guests whom a partial list of %s leaves out",
      async (_label, updatedDay, day) => {
        await sync(version(5, [JANE, OFFICE], { isPartial: false }));

        const added = version(updatedDay, [TEAMMATE_EMAIL], { day });
        await sync(added);
        await sync(added);
        const [item] = await readQueue();
        await resolveAsApprover(item.id, OMAR_ID);

        const latest = (await readEntries(JANE_ID)).slice(1);
        expect(latest).toEqual([on(day, 2)]);
        expect(await readEntries(OMAR_ID)).toEqual([on(day, 2)]);
      },
    );

    it("keeps known teammates when a cancelled meeting returns with a partial list", async () => {
      await sync(version(4, [JANE, TEAMMATE_EMAIL], { isPartial: false }));
      await sync(
        meeting({ updated: "2026-01-05T10:00:00Z", status: "cancelled" }),
      );
      await sync(version(6, [JANE]));

      expect((await readEntries(JANE_ID)).slice(1)).toEqual([
        {
          ...on(MARCH_5, 2),
          state: expect.stringContaining("Meeting cancelled"),
        },
        on(MARCH_5, 2),
      ]);
    });

    it("gives a contact whom a held meeting resolves to every known teammate", async () => {
      await sync(version(4, [OFFICE, TEAMMATE_EMAIL], { isPartial: false }));
      await sync(version(5, [OFFICE], { day: MARCH_10 }));
      await sync(version(6, [APPROVER_EMAIL], { day: MARCH_10 }));
      const [item] = await readQueue();

      await resolveAsApprover(item.id, OMAR_ID);
      await sync(version(7, [JANE], { day: MARCH_10 }));

      expect(await readEntries(OMAR_ID)).toEqual([on(MARCH_10, 2, 3)]);
      expect(await readEntries(JANE_ID)).toEqual([on(MARCH_10, 2, 3)]);
    });

    it("keeps known teammates for a contact who was resolved before a partial list moved the meeting", async () => {
      await sync(version(4, [OFFICE, TEAMMATE_EMAIL], { isPartial: false }));
      const [item] = await readQueue();
      await resolveAsApprover(item.id, OMAR_ID);

      await sync(version(5, [APPROVER_EMAIL], { day: MARCH_10 }));

      expect(await readEntries(OMAR_ID)).toEqual([
        on(MARCH_5, 2),
        on(MARCH_10, 2, 3),
      ]);
    });

    describe("when the meeting resolves to a contact who already accepted it", () => {
      const JANES_ACCEPTANCE = { ...on(MARCH_5, 2), team: "" };

      const resolveToJane = async ({ isPartial = false } = {}) => {
        await sync(version(5, [JANE], { isPartial: false }));
        await sync(version(6, [OFFICE, TEAMMATE_EMAIL], { isPartial }));
        const [item] = await readQueue();
        await resolveAsApprover(item.id, JANE_ID);
      };

      it.each([
        ["full", false, [JANES_ACCEPTANCE]],
        ["partial", true, [on(MARCH_5), on(MARCH_5, 2)]],
      ])(
        "keeps the teammate of a %s list when a partial list moves the meeting",
        async (_label, isPartial, acceptances) => {
          await resolveToJane({ isPartial });
          expect(await readEntries(JANE_ID)).toEqual(acceptances);

          const movedMeeting = version(7, [OFFICE], { day: MARCH_10 });
          await sync(movedMeeting);
          await sync(movedMeeting);

          expect(await readEntries(JANE_ID)).toEqual([
            ...acceptances,
            on(MARCH_10, 2),
          ]);
          expect(
            await query(
              "select contact_id from public.crm_activity_events where interest is not null",
            ),
          ).toEqual([{ contact_id: JANE_ID }]);
        },
      );

      it("adds no second acceptance when later lists change nothing", async () => {
        await resolveToJane();

        await sync(version(6, [OFFICE, TEAMMATE_EMAIL], { isPartial: false }));
        await sync(version(7, [OFFICE]));

        expect(await readEntries(JANE_ID)).toEqual([JANES_ACCEPTANCE]);
      });

      it("keeps the teammate when the meeting is cancelled and returns with a partial list", async () => {
        await resolveToJane();

        await sync(
          meeting({ updated: "2026-01-07T10:00:00Z", status: "cancelled" }),
        );
        await sync(version(8, [OFFICE], { day: MARCH_10 }));

        expect(await readEntries(JANE_ID)).toEqual([
          JANES_ACCEPTANCE,
          {
            ...on(MARCH_5, 2),
            state: expect.stringContaining("Meeting cancelled"),
          },
          on(MARCH_10, 2),
        ]);
      });

      it("keeps the teammate when another contact's entry is newer than the acceptance", async () => {
        await query(
          `update public.contacts set email_jsonb = '[{"email": "omar@other.example.test", "type": "Work"}]' where id = $1`,
          [OMAR_ID],
        );
        await sync(version(4, [JANE], { isPartial: false }));
        await sync(
          version(5, [JANE, "omar@other.example.test"], { isPartial: false }),
        );
        await sync(version(6, [OFFICE, TEAMMATE_EMAIL], { isPartial: false }));
        const [item] = await readQueue();
        await resolveAsApprover(item.id, JANE_ID);

        await sync(version(7, [OFFICE], { day: MARCH_10 }));

        expect(await readEntries(JANE_ID)).toEqual([
          JANES_ACCEPTANCE,
          on(MARCH_10, 2),
        ]);
      });

      it("drops the teammate when a full list leaves them out, also for later partial lists", async () => {
        await resolveToJane();

        await sync(version(7, [OFFICE], { isPartial: false }));
        await sync(version(8, [OFFICE], { day: MARCH_10 }));

        expect(await readEntries(JANE_ID)).toEqual([
          JANES_ACCEPTANCE,
          on(MARCH_5),
          on(MARCH_10),
        ]);
      });
    });

    it("keeps a teammate whom only the summary of an older entry names", async () => {
      await sync(version(5, [JANE, TEAMMATE_EMAIL], { isPartial: false }));
      await query("delete from public.crm_activity_participants");

      await sync(version(6, [JANE], { day: MARCH_10 }));

      expect((await readEntries(JANE_ID)).at(-1)).toEqual(on(MARCH_10, 2));
    });

    it("keeps a teammate through a full list without the contact, also for a later partial one", async () => {
      await sync(version(5, [JANE, TEAMMATE_EMAIL], { isPartial: false }));
      await sync(version(6, [TEAMMATE_EMAIL], { isPartial: false }));
      expect((await readEntries(JANE_ID)).at(-1)?.state).toMatch(/no longer/);

      const returned = version(7, [JANE], { day: MARCH_10 });
      await sync(returned);
      await sync(returned);

      expect((await readEntries(JANE_ID)).slice(2)).toEqual([on(MARCH_10, 2)]);
    });

    it("keeps a teammate through a full list without the resolved guest, also for a later partial one", async () => {
      await sync(version(5, [OFFICE, TEAMMATE_EMAIL], { isPartial: false }));
      const [item] = await readQueue();
      await resolveAsApprover(item.id, JANE_ID);
      await sync(version(6, [TEAMMATE_EMAIL], { isPartial: false }));
      expect((await readEntries(JANE_ID)).at(-1)?.state).toMatch(/no longer/);

      const returned = version(7, [OFFICE], { day: MARCH_10 });
      await sync(returned);
      await sync(returned);

      expect((await readEntries(JANE_ID)).slice(2)).toEqual([on(MARCH_10, 2)]);
    });

    it.each([
      ["", false],
      [", also when that list is replayed", true],
    ])(
      "replaces the teammates of an older acceptance with those of the full list that the meeting resolves from%s",
      async (_label, isReplayed) => {
        await sync(version(5, [JANE, TEAMMATE_EMAIL], { isPartial: false }));
        const replaced = version(6, [OFFICE, APPROVER_EMAIL], {
          isPartial: false,
        });
        await sync(replaced);
        const [item] = await readQueue();
        await resolveAsApprover(item.id, JANE_ID);
        const resolved = [on(MARCH_5, 2), on(MARCH_5, 3)];
        expect(await readEntries(JANE_ID)).toEqual(resolved);

        if (isReplayed) await sync(replaced);
        expect(await readEntries(JANE_ID)).toEqual(resolved);

        const movedMeeting = version(7, [OFFICE], { day: MARCH_10 });
        await sync(movedMeeting);
        await sync(movedMeeting);

        expect(await readEntries(JANE_ID)).toEqual([
          ...resolved,
          on(MARCH_10, 3),
        ]);
        expect(
          await query(
            "select contact_id from public.crm_activity_events where interest is not null",
          ),
        ).toEqual([{ contact_id: JANE_ID }]);
      },
    );

    it("keeps known teammates of a meeting that was logged before guest lists were stored", async () => {
      await sync(version(5, [JANE, TEAMMATE_EMAIL], { isPartial: false }));
      await query("delete from crm_private.calendar_guest_lists");

      await sync(version(6, [JANE], { day: MARCH_10 }));

      expect((await readEntries(JANE_ID)).at(-1)).toEqual(on(MARCH_10, 2));
    });
  });

  describe("after a shared guest is resolved", () => {
    type Guests = Record<string, string>;

    const version = (
      updatedDay: number,
      day: string,
      guests: Guests,
      attendeesOmitted = false,
      title = MARKER,
    ) =>
      meeting({
        id: "unclearmeeting",
        day,
        updated: `2026-01-${String(updatedDay).padStart(2, "0")}T10:00:00Z`,
        attendees: Object.entries(guests).map(([email, responseStatus]) => ({
          email,
          responseStatus,
        })),
        attendeesOmitted,
        title,
      });

    const capture = async (...versions: ReturnType<typeof meeting>[]) => {
      readCalendarPage(...versions);
      expect(reportsOf(await call())).toMatchObject([
        { source: "gmail" },
        { source: "calendar", outcome: "completed" },
      ]);
    };

    const connectFounder = async () => {
      await putConnection(FOUNDER, { status: "connected" });
      env = {
        ...REPLAY_ENV,
        GOOGLE_DESIGNATED_ACCOUNTS: `${SALES}, ${FOUNDER}`,
      };
    };

    const captureFrom = async (
      account: string,
      item: ReturnType<typeof meeting>,
    ) => {
      onRead = ({ stream }) =>
        stream.source === "calendar" && stream.accountEmail === account
          ? lastPage("cal-cp-1", [item])
          : lastPage("empty-cp-1", []);
      await call();
    };

    const resolveHeld = async (contactId: number) => {
      const [item] = await readQueue();
      await resolveAsApprover(item.id, contactId);
    };

    const readStatesOf = async (contactId: number) =>
      (
        await query<{ summary: string }>(
          `select summary from public.contact_timeline
           where contact_id = $1 and event_id is not null order by occurred_at, event_id`,
          [contactId],
        )
      ).map(
        ({ summary }) =>
          /^Meeting (.+): (\d{4}-\d{2}-\d{2})/
            .exec(summary)
            ?.slice(1)
            .join(" ") ?? "withdrawn",
      );

    const omarsDeal = { stage: "initial", contact_ids: [OMAR_ID] };

    it.each([
      ["accepted", "accepted", [omarsDeal]],
      ["needsAction", "invitation pending", []],
      ["declined", "declined", []],
    ])(
      "follows a move whose partial guest list names nobody, with the last response %s",
      async (response, label, deals) => {
        await capture(version(5, "2026-03-05", { [OFFICE]: response }));
        await resolveHeld(OMAR_ID);

        await capture(version(6, "2026-03-22", {}, true));
        await call();

        expect(await readStatesOf(OMAR_ID)).toEqual([
          `${label} 2026-03-05`,
          `${label} 2026-03-22`,
        ]);
        expect(await readDeals()).toEqual(deals);
      },
    );

    it("resolves to the new time when a partial list moved the held meeting", async () => {
      await capture(version(5, "2026-03-05", { [OFFICE]: "accepted" }));
      await capture(version(6, "2026-03-22", {}, true));
      expect(await readQueue()).toMatchObject([
        { summary: expect.stringMatching(/^Meeting accepted: 2026-03-22/) },
      ]);

      await resolveHeld(OMAR_ID);

      expect(await readStatesOf(OMAR_ID)).toEqual(["accepted 2026-03-22"]);
      expect(await readDeals()).toEqual([omarsDeal]);
    });

    it("keeps an acceptance when a partial list names only another shared guest", async () => {
      await capture(
        version(5, "2026-03-05", {
          [OFFICE]: "accepted",
          [OTHER_OFFICE]: "needsAction",
        }),
      );
      await resolveHeld(OMAR_ID);

      await capture(
        version(6, "2026-03-22", { [OTHER_OFFICE]: "needsAction" }, true),
      );

      expect(await readStatesOf(OMAR_ID)).toEqual([
        "accepted 2026-03-05",
        "accepted 2026-03-22",
      ]);
    });

    it("carries the response given after the resolution through a partial list", async () => {
      await capture(version(5, "2026-03-05", { [OFFICE]: "accepted" }));
      await resolveHeld(OMAR_ID);

      await capture(version(6, "2026-03-05", { [OFFICE]: "declined" }));
      await capture(version(7, "2026-03-22", {}, true));

      expect(await readStatesOf(OMAR_ID)).toEqual([
        "accepted 2026-03-05",
        "declined 2026-03-05",
        "declined 2026-03-22",
      ]);
    });

    it("gives a replacement guest's acceptance to nobody and withdraws the removed guest", async () => {
      await capture(version(5, "2026-03-05", { [OFFICE]: "needsAction" }));
      await resolveHeld(OMAR_ID);
      expect(await readDeals()).toEqual([]);

      await capture(version(6, "2026-03-22", { [OTHER_OFFICE]: "accepted" }));
      await capture(version(7, "2026-03-23", {}, true));

      expect(await readStatesOf(OMAR_ID)).toEqual([
        "invitation pending 2026-03-05",
        "withdrawn",
      ]);
      expect(await readDeals()).toEqual([]);
      expect(await readQueue()).toHaveLength(1);
    });

    it("keeps the resolved guest's own response beside a new guest who accepted", async () => {
      await capture(version(5, "2026-03-05", { [OFFICE]: "needsAction" }));
      await resolveHeld(OMAR_ID);

      await capture(
        version(6, "2026-03-22", {
          [OTHER_OFFICE]: "accepted",
          [OFFICE]: "needsAction",
        }),
      );
      expect(await readDeals()).toEqual([]);
      await capture(
        version(7, "2026-03-22", {
          [OTHER_OFFICE]: "accepted",
          [OFFICE]: "accepted",
        }),
      );

      expect(await readStatesOf(OMAR_ID)).toEqual([
        "invitation pending 2026-03-05",
        "invitation pending 2026-03-22",
        "accepted 2026-03-22",
      ]);
      expect(await readDeals()).toEqual([omarsDeal]);
    });

    it("withdraws the contact only when the account that saw the guest shows them gone", async () => {
      await connectFounder();
      await captureFrom(
        SALES,
        version(5, "2026-03-05", { [OFFICE]: "accepted" }),
      );
      await resolveHeld(OMAR_ID);
      await captureFrom(FOUNDER, version(6, "2026-03-22", {}, true));
      await captureFrom(FOUNDER, version(7, "2026-03-22", {}));
      const followed = ["accepted 2026-03-05", "accepted 2026-03-22"];
      expect(await readStatesOf(OMAR_ID)).toEqual(followed);

      await captureFrom(SALES, version(8, "2026-03-22", {}));

      expect(await readStatesOf(OMAR_ID)).toEqual([...followed, "withdrawn"]);
    });

    it("stays with its contact when the shared address later names someone else", async () => {
      await query(
        `insert into public.contacts (id, first_name, last_name, email_jsonb) values
           (105, 'Pat', 'Duplicate', '[{"email": "pair@clinic.example.test"}]'),
           (106, 'Pat', 'Kept', '[{"email": "pair@clinic.example.test"}]')`,
      );
      const pair = { "pair@clinic.example.test": "accepted" };
      await capture(version(5, "2026-03-05", pair));
      await resolveHeld(OMAR_ID);

      await query("select public.merge_contacts(105, 106)");
      await capture(version(6, "2026-03-22", pair));

      expect(await readStatesOf(OMAR_ID)).toEqual([
        "accepted 2026-03-05",
        "accepted 2026-03-22",
      ]);
      expect(await readStatesOf(106)).toEqual([]);
    });

    it.each([
      ["accepted", "accepted", ["accepted"]],
      ["accepted", "needsAction", ["accepted"]],
      ["needsAction", "accepted", ["invitation pending", "accepted"]],
    ])(
      "logs one state per version for a contact whose own address is %s and shared one is %s",
      async (own, shared, labels) => {
        await capture(
          version(5, "2026-03-05", { [JANE]: own, [OFFICE]: shared }),
        );

        await resolveHeld(JANE_ID);

        const resolved = labels.map((label) => `${label} 2026-03-05`);
        expect(await readStatesOf(JANE_ID)).toEqual(resolved);
        expect(await readQueue()).toMatchObject([
          { event_id: expect.any(Number), has_logged_event: true },
        ]);

        await capture(
          version(6, "2026-03-10", { [JANE]: own, [OFFICE]: shared }),
        );
        await capture(version(7, "2026-03-22", {}, true));
        await capture(version(8, "2026-03-23", { [OFFICE]: shared }, true));

        expect(await readStatesOf(JANE_ID)).toEqual([
          ...resolved,
          "accepted 2026-03-10",
          "accepted 2026-03-22",
          "accepted 2026-03-23",
        ]);
        expect(await readDeals()).toEqual([
          { stage: "initial", contact_ids: [JANE_ID] },
        ]);
      },
    );

    it.each<[string, [Guests, "partial"?][], string[]]>([
      [
        "a title edit",
        [
          [{ [JANE]: "accepted", [OFFICE]: "accepted" }],
          [{ [JANE]: "accepted", [OFFICE]: "accepted" }],
        ],
        ["accepted"],
      ],
      [
        "a title edit beside a pending shared address",
        [
          [{ [JANE]: "accepted", [OFFICE]: "needsAction" }],
          [{ [JANE]: "accepted", [OFFICE]: "needsAction" }],
        ],
        ["accepted"],
      ],
      [
        "a title edit beside an accepted shared address",
        [
          [{ [JANE]: "needsAction", [OFFICE]: "accepted" }],
          [{ [JANE]: "needsAction", [OFFICE]: "accepted" }],
        ],
        ["invitation pending", "accepted"],
      ],
      [
        "partial lists without the contact's own address",
        [
          [{ [JANE]: "accepted", [OFFICE]: "needsAction" }],
          [{}, "partial"],
          [{ [OFFICE]: "needsAction" }, "partial"],
        ],
        ["accepted"],
      ],
      [
        "a partial list without the contact's own address and a teammate",
        [
          [
            {
              [JANE]: "accepted",
              [OFFICE]: "accepted",
              [TEAMMATE_EMAIL]: "accepted",
            },
          ],
          [{ [OFFICE]: "accepted" }, "partial"],
        ],
        ["accepted"],
      ],
      [
        "a partial list that first names the shared address",
        [[{ [JANE]: "accepted" }], [{ [OFFICE]: "needsAction" }, "partial"]],
        ["accepted"],
      ],
      [
        "the shared address accepting later",
        [
          [{ [JANE]: "accepted", [OFFICE]: "needsAction" }],
          [{ [JANE]: "accepted", [OFFICE]: "accepted" }],
        ],
        ["accepted"],
      ],
      [
        "the shared address being invited later",
        [
          [{ [JANE]: "accepted" }],
          [{ [JANE]: "accepted", [OFFICE]: "accepted" }],
        ],
        ["accepted"],
      ],
      [
        "the contact's own address leaving an accepted shared one",
        [
          [{ [JANE]: "accepted", [OFFICE]: "accepted" }],
          [{ [OFFICE]: "accepted" }],
        ],
        ["accepted"],
      ],
      [
        "the contact's own address leaving a pending shared one",
        [
          [{ [JANE]: "accepted", [OFFICE]: "needsAction" }],
          [{ [OFFICE]: "needsAction" }],
          [{}, "partial"],
        ],
        ["accepted", "invitation pending"],
      ],
    ])(
      "logs each state of the contact once when the meeting is resolved after %s",
      async (_change, versions, labels) => {
        for (const [index, [guests, partial]] of versions.entries()) {
          await capture(
            version(
              5 + index,
              "2026-03-05",
              guests,
              partial === "partial",
              `Synthetic title ${index}`,
            ),
          );
        }
        expect(await readStatesOf(JANE_ID)).toHaveLength(1);

        await resolveHeld(JANE_ID);
        await call();

        expect(await readStatesOf(JANE_ID)).toEqual(
          labels.map((label) => `${label} 2026-03-05`),
        );
        expect(await readQueue()).toMatchObject([
          { event_id: expect.any(Number), has_logged_event: true },
        ]);
        expect(await readDeals()).toEqual([
          { stage: "initial", contact_ids: [JANE_ID] },
        ]);
      },
    );

    it("shows each guest only their own response", async () => {
      await capture(
        version(5, "2026-03-05", { [JANE]: "declined", [OFFICE]: "accepted" }),
      );

      await resolveHeld(OMAR_ID);

      const readEntriesOf = (contactId: number) =>
        query(
          `select split_part(summary, ' ', 2) as state, interest
           from public.contact_timeline where contact_id = $1 and event_id is not null`,
          [contactId],
        );
      expect(await readEntriesOf(JANE_ID)).toEqual([
        { state: "declined:", interest: null },
      ]);
      expect(await readEntriesOf(OMAR_ID)).toEqual([
        { state: "accepted:", interest: "meeting_accepted" },
      ]);
    });

    it("gives a resolved guest's response to nobody else once their contact is deleted", async () => {
      await query(
        `insert into public.contacts (id, first_name, last_name, email_jsonb) values
           (107, 'Ola', 'Synthetic', '[{"email": "ola@other.example.test"}]'),
           (108, 'Lee', 'One', '[{"email": "lee@other.example.test"}]'),
           (109, 'Lee', 'Two', '[{"email": "lee@other.example.test"}]')`,
      );
      const guests = { "lee@other.example.test": "accepted" };
      await capture(version(5, "2026-03-05", guests));
      await resolveHeld(109);
      await query("delete from public.contacts where id = 109");
      expect(await readTimeline()).toEqual([]);

      await capture(version(6, "2026-03-10", guests));
      await capture(
        version(7, "2026-03-12", {
          ...guests,
          "ola@other.example.test": "accepted",
        }),
      );

      expect(await readStatesOf(108)).toEqual([]);
      expect(await readStatesOf(107)).toEqual(["accepted 2026-03-12"]);
    });

    it("keeps an own acceptance that a partial list leaves out when the shared address declines", async () => {
      await capture(
        version(5, "2026-03-05", { [JANE]: "accepted", [OFFICE]: "accepted" }),
      );
      await resolveHeld(JANE_ID);

      const declined = version(6, "2026-03-22", { [OFFICE]: "declined" }, true);
      await capture(declined);
      await capture(declined);
      const followed = ["accepted 2026-03-05", "accepted 2026-03-22"];
      expect(await readStatesOf(JANE_ID)).toEqual(followed);

      await capture(version(7, "2026-03-22", { [OFFICE]: "declined" }));

      expect(await readStatesOf(JANE_ID)).toEqual([
        ...followed,
        "declined 2026-03-22",
      ]);
    });

    it("keeps an own acceptance when a partial list moves the meeting before its resolution", async () => {
      await capture(
        version(5, "2026-03-05", {
          [JANE]: "accepted",
          [OFFICE]: "needsAction",
        }),
      );
      await capture(
        version(6, "2026-03-22", { [OFFICE]: "needsAction" }, true),
      );

      await resolveHeld(JANE_ID);
      await call();

      expect(await readStatesOf(JANE_ID)).toEqual([
        "accepted 2026-03-05",
        "accepted 2026-03-22",
      ]);
      expect(await readDeals()).toEqual([
        { stage: "initial", contact_ids: [JANE_ID] },
      ]);
    });

    it("keeps one own address's acceptance when a partial list names only the contact's other one", async () => {
      const second = "jane@home.example.test";
      await query(
        `insert into public.contacts (id, first_name, last_name, email_jsonb) values
           (110, 'Two', 'Addresses', '[{"email": "two@clinic.example.test"}, {"email": "${second}"}]')`,
      );
      await capture(
        version(5, "2026-03-05", {
          "two@clinic.example.test": "accepted",
          [second]: "accepted",
        }),
      );

      await capture(version(6, "2026-03-22", { [second]: "declined" }, true));
      await capture(version(7, "2026-03-22", { [second]: "declined" }));

      expect(await readStatesOf(110)).toEqual([
        "accepted 2026-03-05",
        "accepted 2026-03-22",
        "declined 2026-03-22",
      ]);
    });

    it("keeps an own acceptance that was logged before guest lists were stored", async () => {
      await capture(version(5, "2026-03-05", { [JANE]: "accepted" }));
      await query("delete from crm_private.calendar_guest_lists");

      await capture(version(6, "2026-03-05", { [OFFICE]: "declined" }, true));
      await resolveHeld(JANE_ID);
      await capture(version(7, "2026-03-22", { [OFFICE]: "declined" }, true));

      expect(await readStatesOf(JANE_ID)).toEqual([
        "accepted 2026-03-05",
        "accepted 2026-03-22",
      ]);
    });

    describe("when a held guest's address comes to match one contact", () => {
      const pair = "twin@clinic.example.test";

      beforeEach(async () => {
        await query(
          `insert into public.contacts (id, first_name, last_name, email_jsonb) values
             (120, 'Pat', 'Kept', '[{"email": "${pair}"}]'),
             (121, 'Pat', 'Duplicate', '[{"email": "${pair}"}]')`,
        );
      });

      afterEach(async () => {
        await query("delete from public.contacts where id in (120, 121)");
        await query("delete from crm_private.contact_merges");
      });

      const mergePair = () => query("select public.merge_contacts(121, 120)");

      it.each([
        ["partial", true],
        ["full", false],
      ])(
        "drops the held acceptance when a %s list shows that they declined",
        async (_list, isPartial) => {
          await capture(version(5, "2026-03-05", { [pair]: "accepted" }));
          await mergePair();

          const declined = version(
            6,
            "2026-03-22",
            { [pair]: "declined" },
            isPartial,
          );
          await capture(declined);
          await capture(declined);

          expect(await readStatesOf(120)).toEqual(["declined 2026-03-22"]);
          expect(await readQueue()).toEqual([]);
          expect(await readDeals()).toEqual([]);
        },
      );

      it("drops the held acceptance when another account's list shows that they declined", async () => {
        await connectFounder();
        await captureFrom(
          SALES,
          version(5, "2026-03-05", { [pair]: "accepted" }),
        );
        await mergePair();

        await captureFrom(
          FOUNDER,
          version(6, "2026-03-22", { [pair]: "declined" }),
        );

        expect(await readStatesOf(120)).toEqual(["declined 2026-03-22"]);
        expect(await readQueue()).toEqual([]);
      });

      it("keeps only the response of a shared guest whom the partial list leaves out", async () => {
        await capture(
          version(5, "2026-03-05", {
            [pair]: "accepted",
            [OFFICE]: "needsAction",
          }),
        );
        await mergePair();

        await capture(version(6, "2026-03-22", { [pair]: "declined" }, true));
        expect(await readQueue()).toMatchObject([
          {
            summary: expect.stringMatching(
              /^Meeting invitation pending: 2026-03-22/,
            ),
          },
        ]);
        await resolveHeld(OMAR_ID);

        expect(await readStatesOf(120)).toEqual(["declined 2026-03-22"]);
        expect(await readStatesOf(OMAR_ID)).toEqual([
          "invitation pending 2026-03-22",
        ]);
        expect(await readDeals()).toEqual([]);
      });

      it("drops the held acceptance when the list is older than another account's cancelled copy", async () => {
        await connectFounder();
        await captureFrom(
          SALES,
          version(5, "2026-03-05", {
            [pair]: "accepted",
            [OFFICE]: "needsAction",
          }),
        );
        await captureFrom(FOUNDER, version(7, "2026-03-10", {}, true));
        await captureFrom(
          FOUNDER,
          meeting({
            id: "unclearmeeting",
            updated: "2026-01-08T10:00:00Z",
            status: "cancelled",
          }),
        );
        await mergePair();

        await captureFrom(
          SALES,
          version(6, "2026-03-22", { [pair]: "declined" }, true),
        );

        expect(await readStatesOf(120)).toEqual(["declined 2026-03-22"]);
        expect(await readQueue()).toMatchObject([
          { summary: expect.stringMatching(/^Meeting invitation pending: /) },
        ]);
      });

      it("keeps the held acceptance when a partial list leaves them out", async () => {
        await capture(version(5, "2026-03-05", { [pair]: "accepted" }));
        await mergePair();

        await capture(version(6, "2026-03-22", {}, true));
        await resolveHeld(120);

        expect(await readStatesOf(120)).toEqual(["accepted 2026-03-22"]);
        expect(await readDeals()).toEqual([
          { stage: "initial", contact_ids: [120] },
        ]);
      });
    });

    describe("when two accounts list different shared guests", () => {
      beforeEach(async () => {
        await connectFounder();
        await captureFrom(
          SALES,
          version(5, "2026-03-05", { [OFFICE]: "accepted" }),
        );
      });

      it("keeps the held acceptance until the account that saw it shows that guest gone", async () => {
        const readSummaries = async () =>
          (
            await query<{ summary: string }>(
              "select summary from public.crm_match_queue",
            )
          ).map(({ summary }) => summary.slice(0, 27));

        await captureFrom(
          FOUNDER,
          version(6, "2026-03-05", { [OTHER_OFFICE]: "needsAction" }),
        );
        expect(await readSummaries()).toEqual(["Meeting accepted: 2026-03-0"]);

        await captureFrom(
          SALES,
          version(7, "2026-03-05", { [OTHER_OFFICE]: "needsAction" }),
        );
        expect(await readSummaries()).toEqual(["Meeting invitation pending:"]);
      });

      it("moves the held meeting when the other account's full list names no shared guest", async () => {
        await captureFrom(
          FOUNDER,
          version(6, "2026-03-10", { [APPROVER_EMAIL]: "accepted" }),
        );

        expect(await readQueue()).toMatchObject([
          {
            summary: expect.stringMatching(
              /^Meeting accepted: 2026-03-10.*IDs 3$/,
            ),
          },
        ]);
      });

      it("keeps a resolved acceptance until the account that saw it shows that guest gone", async () => {
        await captureFrom(
          FOUNDER,
          version(6, "2026-03-05", { [OTHER_OFFICE]: "needsAction" }),
        );
        await resolveHeld(OMAR_ID);

        await captureFrom(
          FOUNDER,
          version(7, "2026-03-10", { [OTHER_OFFICE]: "needsAction" }),
        );
        const followed = ["accepted 2026-03-05", "accepted 2026-03-10"];
        expect(await readStatesOf(OMAR_ID)).toEqual(followed);

        await captureFrom(SALES, version(8, "2026-03-10", {}));
        expect(await readStatesOf(OMAR_ID)).toEqual([
          ...followed,
          "invitation pending 2026-03-10",
        ]);
      });
    });
  });
});

describe("a live run", () => {
  const LIVE_LABEL = { mode: "live", isLive: true };
  const SECOND = "second@example.test";
  const THIRD = "third@example.test";
  const COLLEAGUE = "colleague@example.test";
  const RECEIVED_AT = new Date("2026-12-27T10:00:00.000Z");
  const CLIENT_SECRET = "synthetic-client-secret";
  const FIXTURE_RUN = "synthetic-run";
  const TOKEN_LEAK = /synthetic-(?:access|refresh|client)/;

  type Mailbox = {
    gmail: ReturnType<typeof createFakeGmail>;
    calendar: ReturnType<typeof createFakeCalendar>;
    messageId: string;
    isDown: boolean;
  };
  let mailboxes: Map<string, Mailbox>;
  let tokenRequests: URLSearchParams[];

  const accessToken = (email: string) => `synthetic-access-${email}`;

  const saleIdOf = async (userId: string) => {
    const [sale] = await query<{ id: number }>(
      "select id from public.sales where user_id = $1",
      [userId],
    );
    return sale.id;
  };

  const register = async (
    email: string,
    {
      owner = TEAMMATE,
      status = "connected",
      connectedAt = "2026-12-01T10:00:00.000Z",
      scopes = GOOGLE_READ_SCOPES as readonly string[],
    } = {},
  ) =>
    query(
      `insert into public.crm_google_accounts
         (account_id, account_email, owner_sales_id, capabilities, status, connected_at, disconnected_at, fixture_run_id)
       values ($1, $2, $3, $4, $5, $6, $7, (select fixture_run_id from public.sales where id = $3))`,
      [
        await toAccountId(email),
        email,
        await saleIdOf(owner),
        status === "connected" ? scopes : [],
        status,
        connectedAt,
        status === "disconnected" ? connectedAt : null,
      ],
    );

  const connect = async (
    email: string,
    {
      owner = TEAMMATE,
      connectedAt = "2026-12-01T10:00:00.000Z",
      expiresAt = "2026-12-29T11:00:00.000Z",
      scopes = GOOGLE_READ_SCOPES as readonly string[],
    } = {},
  ) => {
    await register(email, { owner, connectedAt, scopes });
    const credentialRef = `credential-${email}`;
    await putConnection(email, {
      accountId: await toAccountId(email),
      accountEmail: email,
      connectedByUserId: owner,
      connectedAt,
      ownerSaleId: await saleIdOf(owner),
      status: "connected",
      providerSubject: `subject-${email}`,
      credentialRef,
      scopes,
    });
    await query("select vault.create_secret($1, $2)", [
      JSON.stringify({
        accessToken: accessToken(email),
        refreshToken: `synthetic-refresh-${email}`,
        expiresAt,
      }),
      `crm_google_credential:${credentialRef}`,
    ]);

    const gmail = createFakeGmail();
    gmail.acceptOnly(accessToken(email));
    // Each fake mailbox numbers its messages from one, so this keeps the ids apart.
    gmail.deliver(["ARCHIVED"], RECEIVED_AT, mailboxes.size + 1);
    const [messageId] = gmail.deliver(["INBOX"], RECEIVED_AT);
    const calendar = createFakeCalendar();
    calendar.save({
      ...meeting({
        id: `meeting${mailboxes.size}`,
        day: `2027-01-0${mailboxes.size + 4}`,
        updated: "2026-12-27T10:00:00Z",
      }).payload,
      organizer: { email, self: true },
    });
    const mailbox = { gmail, calendar, messageId, isDown: false };
    mailboxes.set(email, mailbox);
    return mailbox;
  };

  const googleFetch: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.href === "https://oauth2.googleapis.com/token") {
      const form = init?.body as URLSearchParams;
      tokenRequests.push(form);
      const email = form
        .get("refresh_token")
        ?.replace("synthetic-refresh-", "");
      const renewed = `synthetic-access-renewed-${email}`;
      mailboxes.get(email!)!.gmail.acceptOnly(renewed);
      return Response.json({ access_token: renewed, expires_in: 3600 });
    }
    const token = new Headers(init?.headers)
      .get("Authorization")
      ?.replace(/^Bearer synthetic-access-(?:renewed-)?/, "");
    const mailbox = mailboxes.get(token!)!;
    if (mailbox.isDown) return new Response(SYNTHETIC_MARKER, { status: 500 });
    return url.hostname === "gmail.googleapis.com"
      ? mailbox.gmail.fetch(input, init)
      : mailbox.calendar.fetch(url);
  };

  const runLive = ({
    now = () => NOW,
    ...options
  }: { user?: string | null; body?: string; now?: () => Date } = {}) =>
    call({
      user: TEAMMATE,
      ...options,
      handler: google.createGoogleSyncHandler({
        getEnv: (name) => env[name],
        reader: {
          readPage: async () => {
            throw new Error("A live run must not use the replay reader");
          },
        },
        fetch: googleFetch,
        now,
      }),
    });

  const reportsOf = async (answer: Answer, email: string) => {
    const accountId = await toAccountId(email);
    return answer.body.data?.reports
      .filter((report) => report.accountId === accountId)
      .map(({ source, outcome, errorCode }) => [source, outcome, errorCode]);
  };

  const captured = [
    ["gmail", "completed", undefined],
    ["calendar", "completed", undefined],
  ];

  const readTimeline = () =>
    query<{ source: string; source_event_id: string; summary: string }>(
      `select source, source_event_id, summary from public.crm_activity_events
       where contact_id = ${JANE_ID} order by source, summary, source_event_id`,
    );

  const emailIdsOf = async (...emails: string[]) =>
    (
      await Promise.all(
        emails.map((email) =>
          sha256Hex(`<${mailboxes.get(email)!.messageId}@mail.example.test>`),
        ),
      )
    ).sort();

  const listAccounts = async (owner: number | null = null) =>
    (
      await query<{ account_email: string }>(
        "select account_email from crm_private.list_google_sync_accounts($1)",
        [owner],
      )
    ).map(({ account_email }) => account_email);

  beforeEach(async () => {
    mailboxes = new Map();
    tokenRequests = [];
    env = {
      GOOGLE_SYNC_MODE: "live",
      GOOGLE_ALLOWED_DOMAINS: " Example.test ",
      GOOGLE_OAUTH_CLIENT_ID: "synthetic-client-id",
      GOOGLE_OAUTH_CLIENT_SECRET: CLIENT_SECRET,
      GOOGLE_SYNC_GMAIL_LABEL_IDS: "INBOX",
      GOOGLE_SYNC_CALENDAR_ID: "primary",
    };
    await query("delete from vault.secrets");
    await query(
      "insert into public.fixture_runs (run_id) values ($1) on conflict do nothing",
      [FIXTURE_RUN],
    );
    await query(
      `update public.sales set disabled = false, secondary_emails =
         case user_id when $1 then $2::jsonb when $3 then $4::jsonb else '[]' end`,
      [
        TEAMMATE,
        JSON.stringify([SECOND, THIRD]),
        APPROVER,
        JSON.stringify([COLLEAGUE]),
      ],
    );
  });

  afterEach(async () => {
    await query(
      "update public.sales set disabled = false, secondary_emails = '[]'",
    );
    for (const text of exposed) {
      expect(text).not.toContain(SYNTHETIC_MARKER);
      expect(text).not.toMatch(TOKEN_LEAK);
    }
  });

  it("a live run with three connected accounts captures the second and third when the first fails", async () => {
    const first = await connect(TEAMMATE_EMAIL);
    await connect(SECOND, { connectedAt: "2026-12-02T10:00:00.000Z" });
    await connect(THIRD, { connectedAt: "2026-12-03T10:00:00.000Z" });
    first.isDown = true;

    const answer = await runLive();

    expect(answer.status).toBe(200);
    expect(answer.cacheControl).toBe("no-store");
    expect(answer.body).toMatchObject({ ...LIVE_LABEL, data: LIVE_LABEL });
    expect(answer.body.data?.reports).toHaveLength(6);
    expect(await reportsOf(answer, TEAMMATE_EMAIL)).toEqual([
      ["gmail", "failed", "provider_unavailable"],
      ["calendar", "failed", "provider_unavailable"],
    ]);
    expect(await reportsOf(answer, SECOND)).toEqual(captured);
    expect(await reportsOf(answer, THIRD)).toEqual(captured);
    const timeline = await readTimeline();
    expect(
      timeline
        .filter(({ source }) => source === "gmail")
        .map((row) => row.source_event_id)
        .sort(),
    ).toEqual(await emailIdsOf(SECOND, THIRD));
    expect(
      timeline
        .filter(({ source }) => source === "google_calendar")
        .map(({ summary }) => summary),
    ).toEqual([
      expect.stringMatching(/^Meeting accepted: 2027-01-05/),
      expect.stringMatching(/^Meeting accepted: 2027-01-06/),
    ]);
    const logged = exposed.filter((line) => line.startsWith("google-sync "));
    expect(
      logged.map((line) => JSON.parse(line.replace("google-sync ", ""))),
    ).toEqual([
      {
        ...LIVE_LABEL,
        actorUserId: TEAMMATE,
        occurredAt: NOW.toISOString(),
        outcome: "ran",
        reports: { failed: 2, completed: 4 },
      },
    ]);
  });

  it.each([
    ["a teammate", TEAMMATE, SECOND],
    ["an approver", APPROVER, COLLEAGUE],
  ])(
    "captures only the caller's own connected accounts: %s",
    async (_name, user, own) => {
      await connect(SECOND);
      await connect(COLLEAGUE, { owner: APPROVER });
      await register(THIRD, { owner: user, status: "reconnect_needed" });
      await register(SALES, { owner: user, status: "disconnected" });

      const answer = await runLive({ user });

      expect(answer.body.data?.reports).toHaveLength(2);
      expect(await reportsOf(answer, own)).toEqual(captured);
      const emails = (await readTimeline()).filter(
        ({ source }) => source === "gmail",
      );
      expect(emails.map((row) => row.source_event_id)).toEqual(
        await emailIdsOf(own),
      );
    },
  );

  it("a run that reaches 90 seconds pauses, and the next run continues from the stored page without loss or duplicates", async () => {
    const PAGE_SIZE = 2;
    const { gmail, calendar, messageId } = await connect(SECOND);
    gmail.limitPages(PAGE_SIZE);
    const messageIds = [
      messageId,
      ...gmail.deliver(["INBOX"], RECEIVED_AT, 2 * PAGE_SIZE),
    ];
    const accountId = await toAccountId(SECOND);
    let elapsedMs = 0;
    gmail.onRequest(({ path, url }) => {
      const isSecondPage = url.searchParams.has("pageToken");
      if (path === "messages" && isSecondPage) elapsedMs = 90_000;
    });
    const now = () => new Date(NOW.getTime() + elapsedMs);
    const readMessages = () =>
      gmail.requests
        .filter(({ url }) => url.searchParams.get("format") === "metadata")
        .map(({ path }) => path);

    const first = await runLive({ now });
    const [paused, ...others] = await query(
      `select source, status, lease_id, last_synced_at, page_token is not null as has_page
       from public.crm_google_sync_cursors`,
    );
    const firstMessages = readMessages();
    const firstCalendarReads = calendar.requests.length;
    const second = await runLive({ now });

    expect(first.body.data?.reports).toEqual([
      {
        accountId,
        source: "gmail",
        outcome: "paused",
        pages: 2,
        items: 2 * PAGE_SIZE,
      },
    ]);
    expect(paused).toEqual({
      source: "gmail",
      status: "idle",
      lease_id: null,
      last_synced_at: null,
      has_page: true,
    });
    expect(others).toEqual([]);
    expect(firstMessages).toHaveLength(2 * PAGE_SIZE);
    expect(firstCalendarReads).toBe(0);
    expect(second.body.data?.reports).toMatchObject([
      { source: "gmail", outcome: "completed", pages: 1, items: 1 },
      { source: "calendar", outcome: "completed", pages: 1, items: 1 },
    ]);
    expect(readMessages().sort()).toEqual(
      messageIds.map((id) => `messages/${id}`).sort(),
    );
    const emails = (await readTimeline()).filter(
      ({ source }) => source === "gmail",
    );
    expect(emails.map((row) => row.source_event_id).sort()).toEqual(
      (
        await Promise.all(
          messageIds.map((id) => sha256Hex(`<${id}@mail.example.test>`)),
        )
      ).sort(),
    );
  });

  it("renews an expired access token with Google before it reads", async () => {
    await connect(SECOND, { expiresAt: "2026-12-29T09:00:00.000Z" });

    const answer = await runLive();

    expect(await reportsOf(answer, SECOND)).toEqual(captured);
    expect(tokenRequests.map((form) => Object.fromEntries(form))).toEqual([
      {
        grant_type: "refresh_token",
        refresh_token: `synthetic-refresh-${SECOND}`,
        client_id: "synthetic-client-id",
        client_secret: CLIENT_SECRET,
      },
    ]);
  });

  it("does not read a connected account outside the designated accounts and allowed domains", async () => {
    const { gmail, calendar } = await connect(SECOND);
    env.GOOGLE_ALLOWED_DOMAINS = undefined;
    env.GOOGLE_DESIGNATED_ACCOUNTS = SALES;

    const answer = await runLive();

    expect(await reportsOf(answer, SECOND)).toEqual([
      ["gmail", "failed", "provider_unavailable"],
      ["calendar", "failed", "access_revoked"],
    ]);
    expect([...gmail.requests, ...calendar.requests]).toEqual([]);
    expect(await readTimeline()).toEqual([]);
  });

  it("reports nothing for a caller without a connected account", async () => {
    await connect(SECOND);

    const answer = await runLive({ user: ADMIN });

    expect(answer.status).toBe(200);
    expect(answer.body.data).toEqual({ ...LIVE_LABEL, reports: [] });
  });

  it.each([
    ["nobody signed in", null, "401 unauthenticated"],
    ["an agent", AGENT, "403 human_required"],
    ["a disabled teammate", TEAMMATE, "403 membership_revoked"],
  ])("refuses %s", async (name, user, refusal) => {
    await connect(SECOND);
    if (name === "a disabled teammate") {
      await query(
        "update public.sales set disabled = true where user_id = $1",
        [user],
      );
    }
    harness.statements = [];

    const answer = await runLive({ user });

    expect(`${answer.status} ${answer.body.code}`).toBe(refusal);
    expect(answer.body).toMatchObject(LIVE_LABEL);
    await expectNoSyncActivity();
  });

  it("refuses a caller who names an account", async () => {
    await connect(COLLEAGUE, { owner: APPROVER });
    harness.statements = [];

    const answer = await runLive({
      body: JSON.stringify({ accounts: [COLLEAGUE] }),
    });

    expect(`${answer.status} ${answer.body.code}`).toBe("400 invalid_input");
    await expectNoSyncActivity();
  });

  it.each([
    ["no account or domain", { GOOGLE_ALLOWED_DOMAINS: " , " }],
    ["an invalid domain", { GOOGLE_ALLOWED_DOMAINS: "example.test,example" }],
    ["an invalid account", { GOOGLE_DESIGNATED_ACCOUNTS: `${SALES},sales` }],
    ["no client ID", { GOOGLE_OAUTH_CLIENT_ID: undefined }],
    ["a blank client secret", { GOOGLE_OAUTH_CLIENT_SECRET: " " }],
    ["no Gmail label", { GOOGLE_SYNC_GMAIL_LABEL_IDS: undefined }],
    ["no calendar", { GOOGLE_SYNC_CALENDAR_ID: undefined }],
    ["a Gmail query", { GOOGLE_SYNC_GMAIL_QUERY: "newer_than:30d" }],
    [
      "a calendar that is not primary",
      { GOOGLE_SYNC_CALENDAR_ID: "sales-calendar" },
    ],
  ])("refuses server config with %s", async (_name, overrides) => {
    await connect(SECOND);
    harness.statements = [];
    env = { ...env, ...overrides };

    const answer = await runLive();

    expect(`${answer.status} ${answer.body.code}`).toBe("503 config_invalid");
    expect(answer.body).toMatchObject(LIVE_LABEL);
    await expectNoSyncActivity();
  });

  describe("a meeting that another account organizes", () => {
    const guestCopy = (
      self: string,
      response: string,
      updated = "2026-12-27T10:00:00Z",
    ) => ({
      ...meeting({
        id: "sharedmeeting",
        day: "2027-01-08",
        updated,
        attendees: [
          { email: self, responseStatus: "accepted" },
          { email: JANE, responseStatus: response },
        ],
      }).payload,
      organizer: { email: COLLEAGUE, self: self === COLLEAGUE },
    });

    const cancelSeeded = ({ calendar }: Mailbox, id: string) =>
      calendar.save({
        id,
        status: "cancelled",
        updated: "2026-12-27T11:00:00Z",
      });

    const readSharedMeeting = async () =>
      (await readTimeline())
        .map(({ summary }) => summary)
        .filter((summary) => summary.includes("2027-01-08"));

    const readDealContacts = () =>
      query("select contact_ids from public.deals");

    it.each([
      [
        "is disconnected",
        async () => {
          env.GOOGLE_DESIGNATED_ACCOUNTS = COLLEAGUE;
          await register(COLLEAGUE, {
            owner: APPROVER,
            status: "disconnected",
          });
        },
      ],
      [
        "never connected",
        async () => {
          env.GOOGLE_DESIGNATED_ACCOUNTS = COLLEAGUE;
        },
      ],
      [
        "did not grant its calendar",
        async () => {
          await connect(COLLEAGUE, {
            owner: APPROVER,
            scopes: [GOOGLE_READ_SCOPES[0]],
          });
        },
      ],
      [
        "is no longer in an allowed domain",
        async () => {
          env.GOOGLE_ALLOWED_DOMAINS = "other.example.test";
          env.GOOGLE_DESIGNATED_ACCOUNTS = SECOND;
          await connect(COLLEAGUE, { owner: APPROVER });
        },
      ],
      [
        "is connected in another fixture run",
        async () => {
          await connect(COLLEAGUE, { owner: APPROVER });
          await query(
            "update public.crm_google_accounts set fixture_run_id = $1 where account_email = $2",
            [FIXTURE_RUN, COLLEAGUE],
          );
        },
      ],
    ])(
      "is captured from the guest when the organizer %s",
      async (_name, set) => {
        const { calendar } = await connect(SECOND);
        calendar.save(guestCopy(SECOND, "accepted"));
        await set();

        const answer = await runLive();

        expect(await reportsOf(answer, SECOND)).toEqual(captured);
        expect(await readSharedMeeting()).toEqual([
          expect.stringMatching(/^Meeting accepted: 2027-01-08/),
        ]);
      },
    );

    it("is captured only from the organizer when a teammate has connected that calendar", async () => {
      const guest = await connect(SECOND);
      cancelSeeded(guest, "meeting0");
      guest.calendar.save(guestCopy(SECOND, "accepted"));
      const organizer = await connect(COLLEAGUE, { owner: APPROVER });
      cancelSeeded(organizer, "meeting1");
      organizer.calendar.save(
        guestCopy(COLLEAGUE, "declined", "2026-12-28T10:00:00Z"),
      );

      const asGuest = await runLive();

      expect(await reportsOf(asGuest, SECOND)).toEqual(captured);
      expect(asGuest.body.data?.reports).toHaveLength(2);
      expect([
        ...organizer.gmail.requests,
        ...organizer.calendar.requests,
      ]).toEqual([]);
      expect(await readSharedMeeting()).toEqual([]);

      const asOrganizer = await runLive({ user: APPROVER });

      expect(await reportsOf(asOrganizer, COLLEAGUE)).toEqual(captured);
      expect(await readSharedMeeting()).toEqual([
        expect.stringMatching(/^Meeting declined: 2027-01-08/),
      ]);
      expect(await readDealContacts()).toEqual([]);
    });
  });

  describe("a caller in a fixture run", () => {
    const RUN_JANE_ID = 901;

    const readCaptured = () =>
      query(
        `select source, contact_id, fixture_run_id, actor_type
         from public.crm_activity_events order by contact_id, source`,
      );

    const activitiesOf = (contactId: number, runId: string | null) =>
      ["gmail", "google_calendar"].map((source) => ({
        source,
        contact_id: contactId,
        fixture_run_id: runId,
        actor_type: "system",
      }));

    beforeEach(async () => {
      await query(
        "update public.sales set fixture_run_id = $1 where user_id = $2",
        [FIXTURE_RUN, TEAMMATE],
      );
      await query(
        `insert into public.contacts (id, first_name, last_name, email_jsonb, fixture_run_id)
         values ($1, 'Jane', 'Synthetic', $2, $3)`,
        [RUN_JANE_ID, JSON.stringify([{ email: JANE }]), FIXTURE_RUN],
      );
    });

    afterEach(async () => {
      await database.exec(`
        delete from public.deals;
        delete from public.crm_activity_events;
        delete from public.contacts where id = ${RUN_JANE_ID};
        delete from public.crm_google_accounts;
        update public.sales set fixture_run_id = null;
      `);
    });

    it("captures their own accounts into that run, and a caller outside it captures into none", async () => {
      await connect(SECOND);
      await connect(COLLEAGUE, { owner: APPROVER });

      const inRun = await runLive();

      expect(inRun.body.data?.reports).toHaveLength(2);
      expect(await reportsOf(inRun, SECOND)).toEqual(captured);
      expect(await readCaptured()).toEqual(
        activitiesOf(RUN_JANE_ID, FIXTURE_RUN),
      );

      const outsideRun = await runLive({ user: APPROVER });

      expect(await reportsOf(outsideRun, COLLEAGUE)).toEqual(captured);
      expect(await readCaptured()).toEqual([
        ...activitiesOf(JANE_ID, null),
        ...activitiesOf(RUN_JANE_ID, FIXTURE_RUN),
      ]);
      expect(
        await query(
          "select contact_ids, sales_id, fixture_run_id from public.deals order by id",
        ),
      ).toEqual([
        {
          contact_ids: [RUN_JANE_ID],
          sales_id: null,
          fixture_run_id: FIXTURE_RUN,
        },
        { contact_ids: [JANE_ID], sales_id: null, fixture_run_id: null },
      ]);
    });

    it("does not let the run's copy of a meeting replace the copy of an account outside it", async () => {
      const shared = (updated: string) =>
        meeting({ id: "sharedmeeting", day: "2027-01-08", updated }).payload;
      const inRun = await connect(SECOND);
      inRun.calendar.save(shared("2026-12-28T10:00:00Z"));
      const outside = await connect(COLLEAGUE, { owner: APPROVER });
      outside.calendar.save(shared("2026-12-27T10:00:00Z"));

      await runLive();
      await runLive({ user: APPROVER });

      expect(
        (await readTimeline()).map(({ summary }) => summary),
      ).toContainEqual(expect.stringMatching(/^Meeting accepted: 2027-01-08/));
    });
  });

  describe("the account list", () => {
    const syncedAt = async (email: string, source: string, at: string) =>
      query(
        `insert into public.crm_google_sync_cursors (account_id, source, last_synced_at, updated_at)
         values ($1, $2, $3, $3)`,
        [await toAccountId(email), source, at],
      );

    it("puts an account that never ran first, then the one whose last turn is oldest", async () => {
      await register(SECOND, { connectedAt: "2026-12-01T10:00:00.000Z" });
      await syncedAt(SECOND, "gmail", "2026-12-20T10:00:00.000Z");
      await syncedAt(SECOND, "calendar", "2026-12-20T10:00:00.000Z");
      await register(THIRD, { connectedAt: "2026-12-02T10:00:00.000Z" });
      await syncedAt(THIRD, "gmail", "2026-12-28T10:00:00.000Z");
      await syncedAt(THIRD, "calendar", "2026-12-10T10:00:00.000Z");
      await register(COLLEAGUE, {
        owner: APPROVER,
        connectedAt: "2026-12-04T10:00:00.000Z",
      });
      await syncedAt(COLLEAGUE, "gmail", "2026-12-28T10:00:00.000Z");
      await register(SALES, {
        owner: APPROVER,
        connectedAt: "2026-12-03T10:00:00.000Z",
      });

      expect(await listAccounts()).toEqual([SALES, SECOND, THIRD, COLLEAGUE]);
      expect(await listAccounts(await saleIdOf(TEAMMATE))).toEqual([
        SECOND,
        THIRD,
      ]);
    });

    it("keeps the accounts of a fixture run apart", async () => {
      await register(SECOND);
      await register(COLLEAGUE, { owner: APPROVER });
      await query(
        "update public.crm_google_accounts set fixture_run_id = $1 where account_email = $2",
        [FIXTURE_RUN, COLLEAGUE],
      );

      const listed = await listAccounts();
      const listedInRun = await database.transaction(async (transaction) => {
        await transaction.query(
          "update public.sales set fixture_run_id = $1 where user_id = $2",
          [FIXTURE_RUN, APPROVER],
        );
        await transaction.query(
          "select set_config('request.jwt.claims', $1, true)",
          [JSON.stringify({ sub: APPROVER })],
        );
        const { rows } = await transaction.query(
          "select account_email from crm_private.list_google_sync_accounts()",
        );
        await transaction.rollback();
        return rows;
      });

      expect(listed).toEqual([SECOND]);
      expect(listedInRun).toEqual([{ account_email: COLLEAGUE }]);
    });

    it.each([
      ["anon", "42501"],
      ["authenticated", "42501"],
      ["service_role", "allowed"],
    ])("answers %s with %s", async (role, expected) => {
      const outcome = await database
        .transaction(async (transaction) => {
          await transaction.exec(`set local role ${role}`);
          await transaction.query(
            "select * from crm_private.list_google_sync_accounts()",
          );
          return "allowed";
        })
        .catch(({ code }) => code);

      expect(outcome).toBe(expected);
    });
  });
});

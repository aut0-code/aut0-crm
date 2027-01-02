// @vitest-environment node
import type { PGlite } from "@electric-sql/pglite";
import { createTestDatabase } from "../mcp/testDatabase.ts";
import { toAccountId, type GoogleConsentConfig } from "./googleConsent.ts";
import {
  createSqlSyncCursorStore,
  GOOGLE_SYNC_SOURCES,
  runGoogleSync,
  type GoogleConnectionStatus,
  type GoogleSyncOptions,
  type GoogleSyncSink,
  type GoogleSyncSource,
  type ReadPageRequest,
  type ReadPageResult,
  type SyncCursorStore,
  type SyncEvent,
} from "./googleSync.ts";

const SALES = "sales@example.test";
const FOUNDER = "founder@example.test";
const MARKER = "SYNTHETIC-PAYLOAD-MARKER";
const LAST_PAGE = 3;
const SELECTION_KEY_LENGTH = 64;
const LONGEST_TOKEN = "T".repeat(1024);
const STREAMS: [string, GoogleSyncSource][] = [
  [SALES, "gmail"],
  [SALES, "calendar"],
  [FOUNDER, "gmail"],
  [FOUNDER, "calendar"],
];

const CONFIG: GoogleConsentConfig = {
  designatedAccounts: [SALES, FOUNDER],
  allowedRedirectUris: [],
  clientId: "synthetic-client",
  authorizationEndpoint: "https://accounts.example.test/auth",
};
const SELECTION = {
  gmail: { labelIds: ["Label_sales"], query: "newer_than:30d" },
  calendar: { calendarId: "sales-calendar" },
};
const OPTIONS: GoogleSyncOptions = {
  accounts: [SALES, FOUNDER],
  selection: SELECTION,
  leaseSeconds: 300,
  maxPagesPerRun: 10,
};
const SALES_ONLY = { ...OPTIONS, accounts: [SALES] };

let database: PGlite;

beforeAll(async () => {
  database = await createTestDatabase();
}, 120_000);

afterAll(() => database?.close());

beforeEach(() => database.exec("delete from public.crm_google_sync_cursors"));

const createStore = () =>
  createSqlSyncCursorStore(
    (text, params) => database.query(text, params),
    (run) =>
      database.transaction((transaction) =>
        run((text, params) => transaction.query(text, params)),
      ),
  );

const checkpointOf = (email: string, source: string) =>
  `cp-${email.split("@")[0]}-${source}`;

function readFakePage({ stream, pageToken }: ReadPageRequest): ReadPageResult {
  const page = pageToken ? Number(pageToken.slice(1)) : 1;
  const items = ["a", "b"].map((suffix) => ({
    providerItemId: `item-${page}${suffix}`,
    payload: `${MARKER} ${stream.accountEmail} ${stream.source} ${page}${suffix}`,
  }));
  return page < LAST_PAGE
    ? { ok: true, items, nextPageToken: `p${page + 1}`, checkpoint: null }
    : {
        ok: true,
        items,
        nextPageToken: null,
        checkpoint: checkpointOf(stream.accountEmail, stream.source),
      };
}

function createWorld() {
  const requests: ReadPageRequest[] = [];
  const statuses = new Map<string, GoogleConnectionStatus>();
  const stored = new Map<string, unknown>();
  const deliveries: SyncEvent[] = [];
  const world = {
    requests,
    statuses,
    stored,
    deliveries,
    onRead: undefined as
      | ((
          request: ReadPageRequest,
        ) => ReadPageResult | void | Promise<ReadPageResult | void>)
      | undefined,
    onProcess: undefined as
      | ((
          events: SyncEvent[],
          query: Parameters<GoogleSyncSink["processPage"]>[2],
        ) => void | Promise<void>)
      | undefined,
    cursors: createStore(),
    now: new Date("2026-12-29T10:00:00.000Z"),
    run: (options = OPTIONS) =>
      runGoogleSync(options, {
        config: CONFIG,
        reader: {
          readPage: async (request) => {
            requests.push(request);
            return (await world.onRead?.(request)) ?? readFakePage(request);
          },
        },
        access: {
          connectionStatus: async (email) => statuses.get(email) ?? "connected",
        },
        sink: {
          processPage: async (_stream, events, query) => {
            deliveries.push(...events);
            await world.onProcess?.(events, query);
            for (const { eventKey, payload } of events) {
              stored.set(eventKey, payload);
            }
          },
        },
        cursors: world.cursors,
        now: () => world.now,
      }),
  };
  return world;
}

const isStream =
  (email: string, source: GoogleSyncSource, pageToken?: string | null) =>
  ({ stream, pageToken: requested }: ReadPageRequest) =>
    stream.accountEmail === email &&
    stream.source === source &&
    (pageToken === undefined || requested === pageToken);

const pagesRead = (
  requests: ReadPageRequest[],
  email: string,
  source: GoogleSyncSource,
) =>
  requests
    .filter(isStream(email, source))
    .map(({ checkpoint, pageToken }) => ({ checkpoint, pageToken }));

async function cursorOf(email: string, source: GoogleSyncSource) {
  const { rows } = await database.query<Record<string, unknown>>(
    `select status, substr(checkpoint, ${SELECTION_KEY_LENGTH + 2}) as checkpoint,
       substr(page_token, ${SELECTION_KEY_LENGTH + 2}) as page_token, failure_count, last_error_code, lease_id,
       extract(epoch from next_attempt_at - updated_at)::int as retry_seconds
     from public.crm_google_sync_cursors where account_id = $1 and source = $2`,
    [await toAccountId(email), source],
  );
  return rows[0];
}

const expireLeases = () =>
  database.exec(
    "update public.crm_google_sync_cursors set lease_expires_at = now() - interval '1 second' where lease_id is not null",
  );

const elapseBackoff = () =>
  database.exec(
    "update public.crm_google_sync_cursors set next_attempt_at = now() - interval '1 second' where next_attempt_at is not null",
  );

const outcomesOf = (reports: { outcome: string }[]) =>
  reports.map(({ outcome }) => outcome);

describe("runGoogleSync progress", () => {
  it("processes two accounts and both sources independently with paginated pages", async () => {
    const world = createWorld();

    const reports = await world.run();

    expect(reports).toEqual(
      await Promise.all(
        STREAMS.map(async ([email, source]) => ({
          accountId: await toAccountId(email),
          source,
          outcome: "completed",
          pages: LAST_PAGE,
          items: 6,
        })),
      ),
    );
    for (const [email, source] of STREAMS) {
      expect(await cursorOf(email, source)).toMatchObject({
        status: "idle",
        checkpoint: checkpointOf(email, source),
        page_token: null,
      });
      expect(pagesRead(world.requests, email, source)).toEqual([
        { checkpoint: null, pageToken: null },
        { checkpoint: null, pageToken: "p2" },
        { checkpoint: null, pageToken: "p3" },
      ]);
    }
    expect(world.deliveries).toHaveLength(24);
    expect(world.stored.size).toBe(24);
    expect(new Set(world.stored.values()).size).toBe(24);
  });

  it("does not advance the cursor until the sink has durably processed the page", async () => {
    const world = createWorld();
    world.onProcess = (events) => {
      if (events[0].payload === `${MARKER} ${SALES} gmail 2a`) {
        throw new Error("sink is down");
      }
    };

    const reports = await world.run();

    expect(reports[0]).toMatchObject({
      outcome: "failed",
      errorCode: "processing_failed",
      pages: 1,
      items: 2,
    });
    expect(await cursorOf(SALES, "gmail")).toMatchObject({
      status: "backoff",
      checkpoint: null,
      page_token: "p2",
    });
    expect(outcomesOf(reports.slice(1))).toEqual(Array(3).fill("completed"));
    expect(world.stored.size).toBe(2 + 18);
  });

  it("replaying a page after a crash between processing and advance adds no results", async () => {
    const world = createWorld();
    const { cursors } = world;
    let shouldCrash = true;
    world.cursors = {
      ...cursors,
      advance: async (stream, leaseId, position) => {
        if (shouldCrash && position.nextPageToken?.endsWith(".p3")) {
          shouldCrash = false;
          throw new Error("connection reset");
        }
        return cursors.advance(stream, leaseId, position);
      },
    };

    await expect(world.run(SALES_ONLY)).rejects.toMatchObject({
      errors: [expect.objectContaining({ message: "connection reset" })],
    });

    expect((await cursorOf(SALES, "calendar")).status).toBe("idle");
    expect((await cursorOf(SALES, "gmail")).page_token).toBe("p2");
    expect(world.stored.size).toBe(4 + 6);
    await expireLeases();
    world.requests.length = 0;
    world.deliveries.length = 0;

    const [resumed] = await world.run(SALES_ONLY);

    expect(resumed.outcome).toBe("completed");
    expect(pagesRead(world.requests, SALES, "gmail")).toEqual([
      { checkpoint: null, pageToken: "p2" },
      { checkpoint: null, pageToken: "p3" },
    ]);
    expect(world.deliveries[0].providerItemId).toBe("item-2a");
    expect(world.stored.size).toBe(12);
  });

  it("stops with lease_lost and leaves the new owner's cursor alone after a takeover", async () => {
    const world = createWorld();
    let takeover: Awaited<ReturnType<SyncCursorStore["claim"]>> = null;
    world.onRead = async (request) => {
      if (!isStream(SALES, "gmail", "p2")(request)) return;
      await expireLeases();
      takeover = await createStore().claim(request.stream, 300);
    };

    const [report] = await world.run(SALES_ONLY);

    expect(report).toMatchObject({ outcome: "lease_lost", pages: 1 });
    expect(takeover!.pageToken).toMatch(/\.p2$/);
    expect(await cursorOf(SALES, "gmail")).toMatchObject({
      status: "running",
      page_token: "p2",
      lease_id: takeover!.leaseId,
    });
    expect(pagesRead(world.requests, SALES, "gmail")).toHaveLength(2);
  });

  it.each(["completed", "still running"])(
    "a late page cannot replace newer data from a takeover that is %s",
    async (takeoverState) => {
      const world = createWorld();
      const isTakeoverRunning = takeoverState === "still running";
      const meetingAt = (version: string): ReadPageResult => {
        const items = [{ providerItemId: "meeting", payload: version }];
        return isTakeoverRunning && version === "v2"
          ? { ok: true, items, nextPageToken: "p2", checkpoint: null }
          : { ok: true, items, nextPageToken: null, checkpoint: version };
      };
      const unchanged = (): ReadPageResult => ({
        ok: true,
        items: [],
        nextPageToken: null,
        checkpoint: "v2",
      });
      let calendarReads = 0;
      world.onRead = async ({ stream }) => {
        if (stream.source !== "calendar") return unchanged();
        calendarReads += 1;
        if (calendarReads === 2) return meetingAt("v2");
        if (calendarReads > 2) return unchanged();
        await expireLeases();
        await world.run({ ...SALES_ONLY, maxPagesPerRun: 1 });
        return meetingAt("v1");
      };

      const [, late] = await world.run(SALES_ONLY);
      await expireLeases();
      await world.run(SALES_ONLY);

      expect(late).toMatchObject({ outcome: "lease_lost", pages: 0 });
      expect((await cursorOf(SALES, "calendar")).checkpoint).toBe("v2");
      expect([...world.stored.values()]).toEqual(["v2"]);
    },
  );

  it("rolls back what the sink wrote when a page fails part-way", async () => {
    const world = createWorld();
    await database.exec(
      "create temp table synthetic_events (event_key text primary key)",
    );
    world.onProcess = async ([first, second], query) => {
      const insert = "insert into synthetic_events values ($1)";
      await query(insert, [first.eventKey]);
      if (first.providerItemId === "item-2a") throw new Error("sink is down");
      await query(insert, [second.eventKey]);
    };

    const [gmail] = await world.run(SALES_ONLY);

    const { rows } = await database.query("select * from synthetic_events");
    expect(gmail).toMatchObject({ errorCode: "processing_failed", items: 2 });
    expect(rows).toHaveLength(2 + 2);
  });

  it("does not record a failure over the new owner's lease", async () => {
    const world = createWorld();
    world.onRead = async (request) => {
      if (!isStream(SALES, "gmail")(request)) return;
      await expireLeases();
      await createStore().claim(request.stream, 300);
      return { ok: false, reason: "cursor_expired" };
    };

    const [report] = await world.run(SALES_ONLY);

    expect(report.outcome).toBe("lease_lost");
    expect(await cursorOf(SALES, "gmail")).toMatchObject({
      status: "running",
      failure_count: 0,
    });
  });
});

describe("runGoogleSync recovery", () => {
  it("cursor expiry resets only the affected stream and resyncs the selection without duplicates", async () => {
    const world = createWorld();
    await world.run();
    world.requests.length = 0;
    world.onRead = (request) => {
      if (request.checkpoint === checkpointOf(SALES, "gmail")) {
        return { ok: false, reason: "cursor_expired" };
      }
    };

    const [expired, ...others] = await world.run();

    expect(expired).toMatchObject({
      outcome: "failed",
      errorCode: "cursor_expired",
    });
    expect(outcomesOf(others)).toEqual(Array(3).fill("completed"));
    expect(await cursorOf(SALES, "gmail")).toMatchObject({
      status: "resync_required",
      checkpoint: null,
      page_token: null,
      retry_seconds: 1,
    });
    expect((await cursorOf(FOUNDER, "gmail")).checkpoint).toBe(
      checkpointOf(FOUNDER, "gmail"),
    );
    await elapseBackoff();
    world.requests.length = 0;

    const [resynced] = await world.run(SALES_ONLY);

    expect(resynced).toMatchObject({ outcome: "completed", pages: LAST_PAGE });
    expect(world.requests[0]).toMatchObject({
      checkpoint: null,
      pageToken: null,
      selection: SELECTION,
    });
    expect(world.stored.size).toBe(24);
  });

  it("partial failure on page 2 keeps page 1 progress and resumes at page 2", async () => {
    const world = createWorld();
    world.onRead = (request) => {
      if (isStream(SALES, "gmail", "p2")(request)) throw new Error("timeout");
    };

    const [failed, calendar] = await world.run(SALES_ONLY);

    expect(failed).toMatchObject({
      outcome: "failed",
      errorCode: "provider_unavailable",
      pages: 1,
    });
    expect(calendar.outcome).toBe("completed");
    await elapseBackoff();
    world.requests.length = 0;
    world.onRead = undefined;

    const [resumed] = await world.run(SALES_ONLY);

    expect(resumed).toMatchObject({ outcome: "completed", pages: 2 });
    expect(world.requests[0].pageToken).toBe("p2");
    expect(world.stored.size).toBe(12);
  });

  it("backs off exponentially and honours retry-after, refusing early claims", async () => {
    const world = createWorld();
    const retryAfter = [undefined, undefined, 299.5, Number.NaN];
    const waits: unknown[] = [];

    for (const retryAfterSeconds of retryAfter) {
      world.onRead = () => ({
        ok: false,
        reason: "rate_limited",
        retryAfterSeconds,
      });
      await world.run(SALES_ONLY);
      waits.push((await cursorOf(SALES, "gmail")).retry_seconds);
      world.requests.length = 0;
      const early = await world.run(SALES_ONLY);
      expect(outcomesOf(early)).toEqual(["skipped", "skipped"]);
      expect(world.requests).toEqual([]);
      await elapseBackoff();
    }

    expect(waits).toEqual([60, 120, 300, 480]);
  });

  it("restarts the backoff once a page has succeeded", async () => {
    const world = createWorld();
    world.onRead = () => ({ ok: false, reason: "provider_unavailable" });
    await world.run(SALES_ONLY);
    await elapseBackoff();
    await world.run(SALES_ONLY);
    await elapseBackoff();
    world.onRead = ({ pageToken }) => {
      if (pageToken) return { ok: false, reason: "provider_unavailable" };
    };

    await world.run(SALES_ONLY);

    expect(await cursorOf(SALES, "gmail")).toMatchObject({
      failure_count: 1,
      retry_seconds: 60,
    });
  });

  it("disconnect mid-run halts that stream before the next read and resumes from the durable cursor after reconnect", async () => {
    const world = createWorld();
    world.onRead = (request) => {
      if (isStream(SALES, "gmail", null)(request)) {
        world.statuses.set(SALES, "disconnected");
      }
    };

    const reports = await world.run();

    expect(reports[0]).toMatchObject({
      outcome: "failed",
      errorCode: "disconnected",
      pages: 1,
    });
    expect(outcomesOf(reports)).toEqual([
      "failed",
      "failed",
      "completed",
      "completed",
    ]);
    expect(pagesRead(world.requests, SALES, "gmail")).toHaveLength(1);
    expect(pagesRead(world.requests, SALES, "calendar")).toEqual([]);
    expect(await cursorOf(SALES, "gmail")).toMatchObject({
      status: "reconnect_required",
      page_token: "p2",
    });
    world.statuses.set(SALES, "connected");
    world.onRead = undefined;
    world.requests.length = 0;
    await elapseBackoff();

    const resumed = await world.run(SALES_ONLY);

    expect(outcomesOf(resumed)).toEqual(["completed", "completed"]);
    expect(world.requests[0].pageToken).toBe("p2");
    expect(world.stored.size).toBe(24);
  });

  it.each([
    ["reconnect_needed", "access_revoked"],
    ["missing", "disconnected"],
  ] as const)(
    "reads nothing while the connection is %s",
    async (status, errorCode) => {
      const world = createWorld();
      world.statuses.set(SALES, status);

      const [report] = await world.run(SALES_ONLY);

      expect(report).toMatchObject({ outcome: "failed", errorCode });
      expect(world.requests).toEqual([]);
    },
  );

  it("pauses at maxPagesPerRun and the next run resumes from the durable page token at once", async () => {
    const world = createWorld();
    const options = { ...SALES_ONLY, maxPagesPerRun: 2 };

    const paused = await world.run(options);
    world.requests.length = 0;
    const resumed = await world.run(options);

    expect(outcomesOf(paused)).toEqual(["paused", "paused"]);
    expect(outcomesOf(resumed)).toEqual(["completed", "completed"]);
    expect(pagesRead(world.requests, SALES, "gmail")).toEqual([
      { checkpoint: null, pageToken: "p3" },
    ]);
    expect(world.stored.size).toBe(12);
  });
});

describe("runGoogleSync deadline", () => {
  const passDeadlineOn = (
    world: ReturnType<typeof createWorld>,
    isLastRead: (request: ReadPageRequest) => boolean,
  ): Date => {
    const deadline = new Date(world.now.getTime() + 90_000);
    world.onRead = (request) => {
      if (isLastRead(request)) world.now = deadline;
    };
    return deadline;
  };

  it("starts no new stream after the deadline", async () => {
    const world = createWorld();
    const deadline = passDeadlineOn(world, isStream(SALES, "gmail", "p3"));

    const reports = await world.run({ ...OPTIONS, deadline });

    expect(reports).toMatchObject([{ source: "gmail", outcome: "completed" }]);
    expect(world.requests).toHaveLength(LAST_PAGE);
    expect(await cursorOf(SALES, "calendar")).toBeUndefined();
    expect(await cursorOf(FOUNDER, "gmail")).toBeUndefined();
  });

  it("releases the lease of a paused stream", async () => {
    const world = createWorld();
    const deadline = passDeadlineOn(world, isStream(SALES, "gmail", null));

    const paused = await world.run({ ...SALES_ONLY, deadline });
    const cursor = await cursorOf(SALES, "gmail");
    world.onRead = undefined;
    world.requests.length = 0;
    const resumed = await world.run(SALES_ONLY);

    expect(paused).toMatchObject([{ outcome: "paused", pages: 1, items: 2 }]);
    expect(cursor).toMatchObject({
      status: "idle",
      lease_id: null,
      page_token: "p2",
    });
    expect(outcomesOf(resumed)).toEqual(["completed", "completed"]);
    expect(pagesRead(world.requests, SALES, "gmail")).toEqual([
      { checkpoint: null, pageToken: "p2" },
      { checkpoint: null, pageToken: "p3" },
    ]);
    expect(world.deliveries).toHaveLength(12);
    expect(world.stored.size).toBe(12);
  });

  it("does not release a lease that another worker took over", async () => {
    const world = createWorld();
    const { cursors } = world;
    let newOwner: Awaited<ReturnType<SyncCursorStore["claim"]>> = null;
    world.cursors = {
      ...cursors,
      release: async (stream, leaseId) => {
        await expireLeases();
        newOwner = await createStore().claim(stream, 300);
        return cursors.release(stream, leaseId);
      },
    };
    const deadline = passDeadlineOn(world, isStream(SALES, "gmail", null));

    const [report] = await world.run({ ...SALES_ONLY, deadline });

    expect(report).toMatchObject({ outcome: "lease_lost", pages: 1 });
    expect(await cursorOf(SALES, "gmail")).toMatchObject({
      status: "running",
      lease_id: newOwner!.leaseId,
    });
  });

  it.each([
    ["anon", "42501"],
    ["authenticated", "42501"],
    ["service_role", "released"],
  ])("answers a release by %s with %s", async (role, expected) => {
    const accountId = await toAccountId(SALES);
    const claim = await createStore().claim(
      { accountEmail: SALES, accountId, source: "gmail" },
      300,
    );

    const outcome = await database
      .transaction(async (transaction) => {
        await transaction.exec(`set local role ${role}`);
        await transaction.query(
          "select crm_private.release_google_sync_stream($1, $2, $3)",
          [accountId, "gmail", claim!.leaseId],
        );
        return "released";
      })
      .catch(({ code }) => code);

    expect(outcome).toBe(expected);
  });
});

describe("runGoogleSync selection changes", () => {
  const withLabels = (...labelIds: string[]) => ({
    ...SALES_ONLY,
    selection: { ...SELECTION, gmail: { ...SELECTION.gmail, labelIds } },
  });

  it("restarts at page 1 when the label changes after a disconnect mid-run", async () => {
    const world = createWorld();
    world.onRead = ({ stream, selection, pageToken }) => {
      if (stream.source !== "gmail") return;
      const [label] = selection.gmail.labelIds;
      if (label === "A") world.statuses.set(SALES, "disconnected");
      const items = [
        { providerItemId: `${label}-${pageToken ?? "p1"}`, payload: label },
      ];
      return pageToken
        ? { ok: true, items, nextPageToken: null, checkpoint: `cp-${label}` }
        : { ok: true, items, nextPageToken: "p2", checkpoint: null };
    };
    await world.run(withLabels("A"));
    world.statuses.set(SALES, "connected");
    await elapseBackoff();

    const [report] = await world.run(withLabels("B"));

    expect(report).toMatchObject({ outcome: "completed", pages: 2 });
    expect(
      world.deliveries
        .map(({ providerItemId }) => providerItemId)
        .filter((id) => !id.startsWith("item-")),
    ).toEqual(["A-p1", "B-p1", "B-p2"]);
  });

  it.each([
    ["label", "gmail", { gmail: { ...SELECTION.gmail, labelIds: ["B"] } }],
    ["query", "gmail", { gmail: { ...SELECTION.gmail, query: "is:unread" } }],
    ["calendar", "calendar", { calendar: { calendarId: "other-calendar" } }],
  ] as const)(
    "a changed %s resyncs only the %s stream, which is then incremental again",
    async (_field, changedSource, change) => {
      const world = createWorld();
      const changed = {
        ...SALES_ONLY,
        selection: { ...SELECTION, ...change },
      };
      const firstReads = () =>
        Object.fromEntries(
          GOOGLE_SYNC_SOURCES.map((source) => [
            source,
            pagesRead(world.requests, SALES, source)[0].checkpoint,
          ]),
        );
      const saved = {
        gmail: checkpointOf(SALES, "gmail"),
        calendar: checkpointOf(SALES, "calendar"),
      };
      await world.run(SALES_ONLY);
      world.requests.length = 0;

      await world.run(changed);
      const afterChange = firstReads();
      world.requests.length = 0;
      await world.run(changed);

      expect(afterChange).toEqual({ ...saved, [changedSource]: null });
      expect(firstReads()).toEqual(saved);
    },
  );

  it("never pairs one selection's page token with another's checkpoint", async () => {
    const world = createWorld();
    const onePage = { maxPagesPerRun: 1 };
    await world.run(withLabels("A"));
    world.requests.length = 0;

    await world.run({ ...withLabels("B"), ...onePage });
    await world.run({ ...withLabels("B"), ...onePage });
    await world.run({ ...withLabels("A"), ...onePage });

    expect(pagesRead(world.requests, SALES, "gmail")).toEqual([
      { checkpoint: null, pageToken: null },
      { checkpoint: null, pageToken: "p2" },
      { checkpoint: checkpointOf(SALES, "gmail"), pageToken: null },
    ]);
  });

  it.each([
    { nextPageToken: "", checkpoint: null },
    { nextPageToken: null, checkpoint: "" },
  ])("refuses to store an empty token: %j", async (position) => {
    const world = createWorld();
    world.onRead = () => ({ ok: true, items: [], ...position });

    await expect(world.run(SALES_ONLY)).rejects.toMatchObject({
      errors: [{ code: "22023" }, { code: "22023" }],
    });
  });

  it.each([
    [
      "page token reaches page two across runs",
      { nextPageToken: LONGEST_TOKEN, checkpoint: null },
      { checkpoint: null, pageToken: LONGEST_TOKEN },
    ],
    [
      "checkpoint starts the next run",
      { nextPageToken: null, checkpoint: LONGEST_TOKEN },
      { checkpoint: LONGEST_TOKEN, pageToken: null },
    ],
  ])("a 1024-character %s", async (_name, position, secondRead) => {
    const world = createWorld();
    const onePage = { ...SALES_ONLY, maxPagesPerRun: 1 };
    world.onRead = () => ({ ok: true, items: [], ...position });

    await world.run(onePage);
    await world.run(onePage);

    for (const source of GOOGLE_SYNC_SOURCES) {
      expect(pagesRead(world.requests, SALES, source)).toEqual([
        { checkpoint: null, pageToken: null },
        secondRead,
      ]);
    }
  });

  it("keeps the cursor when the same labels are listed in another order", async () => {
    const world = createWorld();
    await world.run({ ...withLabels("A", "B"), maxPagesPerRun: 1 });
    world.requests.length = 0;

    await world.run(withLabels("B", "A"));

    expect(world.requests[0].pageToken).toBe("p2");
  });
});

describe("runGoogleSync boundaries", () => {
  it("never reads undesignated accounts or unselected mail", async () => {
    const world = createWorld();
    const accounts = ["Stranger@example.test", ` ${SALES.toUpperCase()} `];

    const reports = await world.run({ ...OPTIONS, accounts });

    expect(outcomesOf(reports)).toEqual([
      "not_designated",
      "not_designated",
      "completed",
      "completed",
    ]);
    expect(world.requests).toHaveLength(6);
    for (const { stream, selection } of world.requests) {
      expect(stream.accountEmail).toBe(SALES);
      expect(selection).toEqual(SELECTION);
    }
    const { rows } = await database.query(
      "select distinct account_id from public.crm_google_sync_cursors",
    );
    expect(rows).toEqual([{ account_id: await toAccountId(SALES) }]);
  });

  it.each([
    { ...SELECTION, gmail: { labelIds: [], query: "newer_than:30d" } },
    { ...SELECTION, gmail: { labelIds: [" "] } },
    { ...SELECTION, calendar: { calendarId: "" } },
  ])(
    "refuses a selection that would scan everything: %j",
    async (selection) => {
      const world = createWorld();

      await expect(world.run({ ...OPTIONS, selection })).rejects.toThrow(
        "Google sync needs a Gmail label and a calendar",
      );

      expect(world.requests).toEqual([]);
      expect(await cursorOf(SALES, "gmail")).toBeUndefined();
    },
  );

  it("report and stored rows hold no payload or address", async () => {
    const world = createWorld();
    world.onRead = (request) => {
      if (isStream(SALES, "gmail", "p2")(request)) {
        throw new Error(`${MARKER} from ${SALES}`);
      }
    };
    world.onProcess = (events) => {
      if (String(events[0].payload).includes(`${FOUNDER} gmail`)) {
        throw new Error(`${MARKER} from ${FOUNDER}`);
      }
    };

    const reports = await world.run();

    expect(outcomesOf(reports)).toEqual([
      "failed",
      "completed",
      "failed",
      "completed",
    ]);
    const { rows } = await database.query(
      "select * from public.crm_google_sync_cursors",
    );
    expect(rows).toHaveLength(4);
    const visible = JSON.stringify({ reports, rows });
    expect(visible).not.toContain(MARKER);
    expect(visible).not.toContain("@example.test");
  });

  it("lets service_role claim a stream and denies authenticated the claim and the checkpoint", async () => {
    const stream = {
      accountEmail: SALES,
      accountId: await toAccountId(SALES),
      source: "gmail",
    } as const;
    const queryAs = async (role: string, text: string, params?: unknown[]) => {
      await database.exec(`set role ${role}`);
      try {
        return await database.query(text, params);
      } finally {
        await database.exec("reset role");
      }
    };
    const claimSql =
      "select page_token from crm_private.claim_google_sync_stream($1, $2, 300)";
    const denied = { code: "42501" };

    await expect(
      queryAs("authenticated", claimSql, [stream.accountId, stream.source]),
    ).rejects.toMatchObject(denied);
    await expect(
      queryAs(
        "authenticated",
        "select checkpoint, page_token from public.crm_google_sync_cursors",
      ),
    ).rejects.toMatchObject(denied);
    const { rows } = await queryAs("service_role", claimSql, [
      stream.accountId,
      stream.source,
    ]);

    expect(rows).toEqual([{ page_token: null }]);
  });
});

describe("createSqlSyncCursorStore", () => {
  const stream = {
    accountEmail: SALES,
    accountId: "a".repeat(64),
    source: "gmail",
  } as const;
  const position = { nextPageToken: "p2", checkpoint: null };

  it("recognizes a lost lease in the deno-postgres error shape", async () => {
    const store = createSqlSyncCursorStore(async () => {
      throw Object.assign(new Error("sync lease lost"), {
        fields: { code: "42501", hint: "crm_sync_lease_lost" },
      });
    }, vi.fn());

    expect(await store.advance(stream, "lease", position)).toBe("lease_lost");
  });

  it("rethrows any other database error", async () => {
    const claim = await createStore().claim(stream, 300);

    await expect(
      createStore().advance(stream, claim!.leaseId, {
        nextPageToken: "not a token",
        checkpoint: null,
      }),
    ).rejects.toMatchObject({ code: "22023" });
  });
});

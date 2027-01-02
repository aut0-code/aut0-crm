import type { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import type { StoredMeetingView } from "../_shared/calendarWriter.ts";
import {
  GOOGLE_CAPABILITIES,
  type GoogleCapability,
} from "../_shared/googleCapabilities.ts";
import { toAccountId } from "../_shared/googleConsent.ts";
import { installTestVault } from "../google-connect/testVault.ts";
import { createTestDatabase } from "../mcp/testDatabase.ts";
import {
  CALLER_BUSY,
  createFakeGoogle,
  DELETE_EVENT,
  FREE_BUSY,
  GET_EVENT,
  INSERT_EVENT,
  interceptFirst,
  interceptFirstInsert,
  LIST_EVENTS,
  loseAnswer,
  MARKER,
  PATCH_EVENT,
  RANGE,
  TEAMMATE_BUSY,
  type Intercept,
} from "./fakeGoogle.ts";
import type * as GoogleCalendar from "./index.ts";

const BIGINT_OID = 20;

const harness = vi.hoisted(() => ({
  database: undefined as PGlite | undefined,
  statements: [] as string[],
}));

vi.mock("../_shared/db.ts", () => {
  type Compiled = { sql: string; parameters: unknown[] };
  const connect = (connection: Pick<PGlite, "query">) => ({
    executeQuery: async ({ sql, parameters }: Compiled) => {
      harness.statements.push(sql);
      // The deployed Postgres driver decodes every bigint as a BigInt.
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
        `select jsonb_build_object('app_metadata', raw_app_meta_data) as value
         from auth.users where id = $1`,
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
      (action: "edit") =>
      (req: Request, user: { id: string } | undefined, next: Next) =>
        respondWithPrincipal(
          user ? { userId: user.id, client: "web" } : null,
          lookup,
          action,
          (principal) => next(req, principal),
        ),
  };
});

const RILEY = "00000000-0000-4000-8000-000000011331";
const SAM = "00000000-0000-4000-8000-000000011332";
const DISABLED = "00000000-0000-4000-8000-000000011333";
const AGENT = "00000000-0000-4000-8000-000000011334";
const RILEY_EMAIL = "riley@example.invalid";
const SAM_EMAIL = "sam@example.invalid";
const MEMBERS = [
  { id: RILEY, email: RILEY_EMAIL },
  { id: SAM, email: SAM_EMAIL },
  { id: DISABLED, email: "disabled@example.invalid" },
  {
    id: AGENT,
    email: "agent@example.invalid",
    metadata: {
      crm_role: "agent",
      crm_agent_id: "synthetic-agent",
      crm_scopes: ["crm:read", "crm:edit"],
    },
  },
];

const ANN = 1;
const DO_NOT_CONTACT = 2;
const OFFICE_ONLY = 3;

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const NOW = new Date("2027-01-01T10:00:00.000Z");
const IN_AN_HOUR = "2027-01-01T11:00:00.000Z";
const LIVE_ENV: Record<string, string> = {
  GOOGLE_CONNECT_MODE: "live",
  GOOGLE_ALLOWED_DOMAINS: "example.invalid",
  GOOGLE_OAUTH_CLIENT_ID: "synthetic-client",
  GOOGLE_OAUTH_CLIENT_SECRET: "SYNTH-CLIENT-SECRET",
  GOOGLE_CALENDAR_WRITE_MODE: "live",
};
const { GOOGLE_CALENDAR_WRITE_MODE: _mode, ...WRITES_OFF } = LIVE_ENV;

const CREATE = {
  command: "create",
  requestId: "request-1",
  title: "SYNTH-TITLE intro call",
  start: "2027-03-10T09:00",
  end: "2027-03-10T09:30",
  timeZone: "America/New_York",
  guestContactIds: [ANN],
  addMeet: true,
};
const AVAILABILITY = { command: "availability", ...RANGE };
const NEW_TIME = {
  start: "2027-03-15T09:00",
  end: "2027-03-15T09:30",
  timeZone: "America/New_York",
};
const THEIR_TIME = {
  start: {
    dateTime: "2027-03-11T11:00:00-05:00",
    timeZone: "America/New_York",
  },
  end: { dateTime: "2027-03-11T11:30:00-05:00", timeZone: "America/New_York" },
};
const CHANGES: [string, string, object][] = [
  ["move", PATCH_EVENT, NEW_TIME],
  ["cancel", DELETE_EVENT, {}],
];

type Handler = (req: Request) => Promise<Response>;
type Body = {
  code?: string;
  data?: { outcome?: string; meeting?: StoredMeetingView };
  current?: StoredMeetingView;
};

let database: PGlite;
let calendar: typeof GoogleCalendar;
let deployed: Handler;
let env: Record<string, string>;
let google: ReturnType<typeof createFakeGoogle>;
let ownersByToken: Map<string, string>;
let refreshes: number;
let logs: string[];

const query = async (text: string, values: unknown[] = []) =>
  (await database.query<Record<string, unknown>>(text, values)).rows;

const salesIdOf = async (userId: string) => {
  const [sale] = await query("select id from public.sales where user_id = $1", [
    userId,
  ]);
  return Number(sale.id);
};

const fetchGoogleAsTokenOwner: typeof fetch = async (input, init = {}) => {
  if (String(input) === TOKEN_URL) {
    refreshes++;
    const refreshToken = (init.body as URLSearchParams).get("refresh_token");
    const accessToken = `SYNTH-ACCESS-${crypto.randomUUID()}`;
    ownersByToken.set(accessToken, ownersByToken.get(refreshToken!)!);
    return Response.json({ access_token: accessToken, expires_in: 3600 });
  }
  const headers = new Headers(init.headers);
  const token = headers.get("Authorization")?.replace("Bearer ", "") ?? "";
  const owner = ownersByToken.get(token);
  if (!owner) return new Response("{}", { status: 401 });
  headers.set("Authorization", `Bearer vault ${owner}`);
  return google.fakeFetch(input, { ...init, headers });
};

const connect = async (
  userId: string,
  accountEmail: string,
  capability: GoogleCapability,
  expiresAt = IN_AN_HOUR,
) => {
  const { createVaultConsentStore } =
    await import("../_shared/googleConsentStore.ts");
  const accountId = await toAccountId(accountEmail);
  const credentialRef = crypto.randomUUID();
  const accessToken = `SYNTH-ACCESS-${crypto.randomUUID()}`;
  const refreshToken = `SYNTH-REFRESH-${crypto.randomUUID()}`;
  ownersByToken.set(accessToken, accountEmail);
  ownersByToken.set(refreshToken, accountEmail);
  const ownerSaleId = await salesIdOf(userId);
  await createVaultConsentStore().transact(async (tx) => {
    await tx.put("credential", credentialRef, {
      accessToken,
      refreshToken,
      expiresAt,
    });
    await tx.put("connection", accountId, {
      accountId,
      accountEmail,
      connectedByUserId: userId,
      connectedAt: NOW.toISOString(),
      ownerSaleId,
      status: "connected",
      providerSubject: `synthetic-subject:${accountEmail}`,
      credentialRef,
      scopes: [GOOGLE_CAPABILITIES[capability]],
    });
  });
  return accessToken;
};

const serve = (req: Request) =>
  calendar.createGoogleCalendarHandler({
    getEnv: (name) => env[name],
    now: () => NOW,
    fetch: fetchGoogleAsTokenOwner,
  })(req);

const send = async (
  body: object | string,
  { user = RILEY as string | null, method = "POST", handler = serve } = {},
) => {
  const response = await handler(
    new Request("http://localhost/functions/v1/google-calendar", {
      method,
      headers: user ? { "x-test-user": user } : {},
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
  const text = await response.text();
  return { response, text, body: JSON.parse(text) as Body };
};

const calls = () => google.requests.map(({ call }) => call);
const writes = () =>
  calls().filter((call) =>
    [INSERT_EVENT, PATCH_EVENT, DELETE_EVENT].some((write) =>
      call.startsWith(write),
    ),
  );

const countMeetings = async () =>
  (await query("select id from public.crm_meetings")).length;

const createShownMeeting = async () => {
  const { body } = await send(CREATE);
  const meeting = body.data!.meeting!;
  const [eventId] = google.events.keys();
  const shown = {
    meetingId: meeting.meetingId,
    expectedVersion: meeting.version,
    expectedEtag: '"1"',
  };
  google.requests.length = 0;
  return { meeting, eventId, shown };
};

const expectRefusal = (
  { response, body }: Awaited<ReturnType<typeof send>>,
  status: number,
  code: string,
) => {
  expect(body).toMatchObject({ status, code, message: expect.any(String) });
  expect(response.status).toBe(status);
};

beforeAll(async () => {
  database = await createTestDatabase();
  harness.database = database;
  await installTestVault(database);
  vi.stubGlobal("Deno", {
    env: { get: (name: string) => env[name] },
    serve: (handler: Handler) => {
      deployed = handler;
    },
  });
  calendar = await import("./index.ts");
  for (const { id, email, metadata = {} } of MEMBERS) {
    await query(
      `insert into auth.users (id, email, is_sso_user, raw_user_meta_data, raw_app_meta_data)
       values ($1, $2, true, '{}', $3)`,
      [id, email, metadata],
    );
    await query(
      "update public.sales set email = $2, disabled = $3 where user_id = $1",
      [id, email, id === DISABLED],
    );
  }
  await database.exec(`
    insert into public.companies (id, name) overriding system value
    values (1, 'Synthetic Practice');
    insert into public.contact_channels (company_id, kind, value)
    values (1, 'email', 'office@example.invalid');
    insert into public.contacts (id, last_name, company_id, email_jsonb) overriding system value
    values
      (${ANN}, 'Ann', null, '[{"email": "ann@example.invalid"}]'),
      (${DO_NOT_CONTACT}, 'Refused', null, '[{"email": "refused@example.invalid"}]'),
      (${OFFICE_ONLY}, 'Office', 1, '[]');
    insert into public.contact_restrictions (contact_id, source, reason_code)
    values (${DO_NOT_CONTACT}, 'manual', 'requested');
  `);
}, 120_000);

afterAll(async () => {
  vi.unstubAllGlobals();
  await database?.close();
});

beforeEach(async () => {
  env = { ...LIVE_ENV };
  google = createFakeGoogle([]);
  ownersByToken = new Map();
  refreshes = 0;
  logs = [];
  for (const level of ["debug", "error", "info", "log", "warn"] as const) {
    vi.spyOn(console, level).mockImplementation((...args) => {
      logs.push(args.join(" "));
    });
  }
  await database.exec(`
    delete from crm_private.calendar_write_requests;
    delete from crm_private.calendar_meeting_links;
    delete from crm_private.calendar_guest_lists;
    delete from public.crm_calendar_copies;
    delete from public.crm_match_queue;
    delete from public.crm_activity_events;
    delete from public.crm_meetings;
    delete from public.crm_google_accounts;
    delete from vault.secrets;
  `);
  await connect(RILEY, RILEY_EMAIL, "write_calendar");
  harness.statements = [];
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const line of logs) {
    expect(line).not.toMatch(/SYNTH-|example\.invalid/);
  }
});

describe("create", () => {
  it("creates one Google event and one meeting when the same request ID is posted twice", async () => {
    const first = await send(CREATE);
    const second = await send(CREATE);

    expect(first.response.status).toBe(200);
    expect(first.response.headers.get("Cache-Control")).toBe("no-store");
    expect(first.body.data).toMatchObject({
      outcome: "succeeded",
      meeting: { title: CREATE.title, startsAt: "2027-03-10T14:00:00.000Z" },
    });
    expect(second.response.status).toBe(200);
    expect(second.body).toEqual(first.body);
    expect(calls()).toEqual([INSERT_EVENT]);
    expect(google.requests[0]).toMatchObject({
      owner: RILEY_EMAIL,
      query: { sendUpdates: "all", conferenceDataVersion: "1" },
      body: { attendees: [{ email: "ann@example.invalid" }] },
    });
    expect(await countMeetings()).toBe(1);
  });

  it("answers unknown for a lost create answer, then reads the event back instead of inserting again", async () => {
    google = createFakeGoogle([], interceptFirstInsert(loseAnswer));

    const lost = await send(CREATE);
    const meetingsAfterLoss = await countMeetings();
    const retried = await send(CREATE);

    const [eventId] = google.events.keys();
    expect(lost.response.status).toBe(202);
    expect(lost.body).toEqual({ data: { outcome: "unknown" } });
    expect(meetingsAfterLoss).toBe(0);
    expect(retried.response.status).toBe(200);
    expect(retried.body.data?.meeting?.title).toBe(CREATE.title);
    expect(calls()).toEqual([INSERT_EVENT, GET_EVENT + eventId]);
    expect(await countMeetings()).toBe(1);
  });

  it("renews an expired token through the Vault before it calls Google", async () => {
    await connect(RILEY, RILEY_EMAIL, "write_calendar", NOW.toISOString());

    const first = await send(CREATE);
    const second = await send({ ...CREATE, requestId: "request-2" });

    expect(first.response.status).toBe(200);
    expect(second.response.status).toBe(200);
    expect(refreshes).toBe(1);
    expect(
      harness.statements.some((text) =>
        /pg_advisory_xact_lock\(hashtext\(\$1::text\)\)/.test(text),
      ),
    ).toBe(true);
  });

  it("renews a token that Google refuses and sends the event once more", async () => {
    ownersByToken.delete(await connect(RILEY, RILEY_EMAIL, "write_calendar"));

    const { response } = await send(CREATE);

    expect(response.status).toBe(200);
    expect(refreshes).toBe(1);
    expect(calls()).toEqual([INSERT_EVENT]);
  });
});

describe("refusals", () => {
  const shown = {
    requestId: "change-1",
    meetingId: 1,
    expectedVersion: 1,
  };
  const MOVE = { command: "move", ...shown, ...NEW_TIME };
  const CANCEL = { command: "cancel", ...shown };

  it.each<[string, number, string, object, object?]>([
    ["an agent", 403, "human_required", CREATE, { user: AGENT }],
    [
      "a disabled member",
      403,
      "membership_revoked",
      CREATE,
      { user: DISABLED },
    ],
    ["a caller without a user", 401, "unauthenticated", CREATE, { user: null }],
    [
      "a do-not-contact guest",
      403,
      "guest_do_not_contact",
      { ...CREATE, guestContactIds: [ANN, DO_NOT_CONTACT] },
    ],
    [
      "a guest with only a shared office address",
      403,
      "guest_shared_address_not_allowed",
      { ...CREATE, guestContactIds: [OFFICE_ONLY] },
    ],
    [
      "a guest address from the client",
      400,
      "invalid_request",
      { ...CREATE, guestEmails: ["other@example.invalid"] },
    ],
    [
      "an account from the client",
      400,
      "invalid_request",
      { ...CREATE, accountEmail: SAM_EMAIL },
    ],
    [
      "a body over 8 KiB",
      400,
      "invalid_request",
      { ...CREATE, title: "x".repeat(8 * 1024) },
    ],
  ])(
    "refuses %s before any Google request",
    async (_case, status, code, body, options = {}) => {
      const answer = await send(body, options);

      expectRefusal(answer, status, code);
      expect(calls()).toEqual([]);
      expect(await countMeetings()).toBe(0);
    },
  );

  it.each([CREATE, MOVE, CANCEL])(
    "refuses $command when the write mode is unset",
    async (body) => {
      env = { ...WRITES_OFF };

      const answer = await send(body);

      expectRefusal(answer, 403, "calendar_write_disabled");
      expect(calls()).toEqual([]);
    },
  );

  it("refuses a guest who is not on the two-address list in test mode", async () => {
    env = {
      ...LIVE_ENV,
      GOOGLE_CALENDAR_WRITE_MODE: "test",
      GOOGLE_CALENDAR_TEST_ALLOWLIST: "x@example.invalid,y@example.invalid",
    };

    const answer = await send(CREATE);

    expectRefusal(answer, 403, "guest_not_allowlisted");
    expect(calls()).toEqual([]);
  });

  it.each(CHANGES)(
    "refuses to %s a colleague's meeting",
    async (command, _call, fields) => {
      const { shown } = await createShownMeeting();
      await connect(SAM, SAM_EMAIL, "write_calendar");

      const answer = await send(
        { command, requestId: "change-1", ...shown, ...fields },
        { user: SAM },
      );

      expectRefusal(answer, 404, "meeting_not_found");
      expect(calls()).toEqual([]);
    },
  );

  it("creates nothing on a colleague's calendar for a caller who can only read", async () => {
    await connect(SAM, SAM_EMAIL, "read_calendar");

    const answer = await send(CREATE, { user: SAM });

    expectRefusal(answer, 403, "calendar_account_missing");
    expect(calls()).toEqual([]);
  });

  it("accepts only POST", async () => {
    const { response } = await send(CREATE, { method: "PUT" });

    expect(response.status).toBe(405);
    expect(calls()).toEqual([]);
  });

  it.each([
    ["unset", "calendar_write_disabled", {}, CREATE],
    ["unset", "config_invalid", {}, AVAILABILITY],
    [
      "set for simulated consent",
      "config_invalid",
      { ...LIVE_ENV, GOOGLE_CONNECT_MODE: "simulation" },
      CREATE,
    ],
  ])(
    "refuses in the deployed function with its settings %s: %s",
    async (_case, code, settings, body) => {
      env = settings;

      const answer = await send(body, { handler: deployed });

      expect(answer.body.code).toBe(code);
      expect(harness.statements).toEqual([]);
    },
  );
});

describe.each(CHANGES)("%s", (command, call, fields) => {
  const change = (shown: object) =>
    send({ command, requestId: "change-1", ...shown, ...fields });

  it("changes the caller's own meeting", async () => {
    const { eventId, shown } = await createShownMeeting();

    const { response, body } = await change(shown);

    expect(response.status).toBe(200);
    expect(body.data).toMatchObject({
      outcome: "succeeded",
      meeting: { meetingId: shown.meetingId },
    });
    expect(writes()).toEqual([call + eventId]);
    expect(google.requests[1]).toMatchObject({
      ifMatch: '"1"',
      query: { sendUpdates: "all" },
    });
  });

  it.each([
    ["before the change", false],
    ["while the change is sent", true],
  ])(
    "returns the current version when someone changed the meeting in Google %s",
    async (_case, isRace) => {
      const intercept: Intercept = interceptFirst(call, (sent, answer) => {
        google.changeEvent(sent.slice(call.length), THEIR_TIME);
        return answer();
      });
      google = createFakeGoogle([], isRace ? intercept : undefined);
      const { meeting, eventId, shown } = await createShownMeeting();
      if (!isRace) google.changeEvent(eventId, THEIR_TIME);

      const answer = await change(shown);

      expectRefusal(answer, 409, "meeting_changed");
      expect(answer.body.current).toEqual({
        ...meeting,
        version: Date.parse("2026-12-01T10:01:00.000Z"),
        startsAt: "2027-03-11T16:00:00.000Z",
        endsAt: "2027-03-11T16:30:00.000Z",
      });
      expect(writes()).toEqual(isRace ? [call + eventId] : []);
      expect(
        google.requests
          .filter((request) => request.call.startsWith(call))
          .every(({ ifMatch }) => ifMatch === '"1"'),
      ).toBe(true);
      expect(google.events.get(eventId)).toMatchObject({
        ...THEIR_TIME,
        status: "confirmed",
        etag: '"2"',
      });
    },
  );

  it("sends Google nothing when the shown version is not the stored one", async () => {
    const { meeting, shown } = await createShownMeeting();

    const answer = await change({
      ...shown,
      expectedVersion: shown.expectedVersion - 1,
    });

    expectRefusal(answer, 409, "meeting_changed");
    expect(answer.body.current).toEqual(meeting);
    expect(calls()).toEqual([]);
  });
});

describe("availability", () => {
  it("returns busy times only, with no title or guest of any event", async () => {
    await connect(RILEY, RILEY_EMAIL, "read_calendar");
    await connect(SAM, SAM_EMAIL, "write_calendar");

    const { response, text, body } = await send(AVAILABILITY);

    expect(response.status).toBe(200);
    expect(body).toEqual({
      data: {
        caller: CALLER_BUSY,
        teammates: [{ salesId: await salesIdOf(SAM), busy: TEAMMATE_BUSY }],
      },
    });
    expect(text).not.toContain(MARKER);
    expect(calls().sort()).toEqual([LIST_EVENTS, FREE_BUSY].sort());
  });

  it("works while calendar changes are turned off", async () => {
    env = { ...WRITES_OFF };

    const { response } = await send(AVAILABILITY);

    expect(response.status).toBe(200);
  });
});

describe("daylight saving changes", () => {
  it("keeps the chosen local time of a meeting on the day the clocks change", async () => {
    const { body } = await send({
      ...CREATE,
      start: "2027-03-14T09:00",
      end: "2027-03-14T09:30",
    });

    expect(google.requests[0].body).toMatchObject({
      start: {
        dateTime: "2027-03-14T09:00:00-04:00",
        timeZone: "America/New_York",
      },
    });
    expect(body.data?.meeting).toMatchObject({
      startsAt: "2027-03-14T13:00:00.000Z",
      timeZone: "America/New_York",
    });
  });

  it("keeps the chosen local time when a meeting moves across the change", async () => {
    const { meeting, shown } = await createShownMeeting();

    const { body } = await send({
      command: "move",
      requestId: "change-1",
      ...shown,
      ...NEW_TIME,
    });

    expect(meeting.startsAt).toBe("2027-03-10T14:00:00.000Z");
    expect(google.requests[1].body).toMatchObject({
      start: {
        dateTime: "2027-03-15T09:00:00-04:00",
        timeZone: "America/New_York",
      },
    });
    expect(body.data?.meeting?.startsAt).toBe("2027-03-15T13:00:00.000Z");
  });

  it("refuses a local time that the clocks skip", async () => {
    const answer = await send({
      ...CREATE,
      start: "2027-03-14T02:30",
      end: "2027-03-14T03:30",
    });

    expectRefusal(answer, 400, "invalid_local_time");
    expect(calls()).toEqual([]);
  });
});

describe("operations", () => {
  it("logs one redacted line for each request", async () => {
    await send(CREATE);
    await send({ ...CREATE, guestContactIds: [DO_NOT_CONTACT] });

    const line = { actorUserId: RILEY, occurredAt: NOW.toISOString() };
    expect(
      logs.map((text) => JSON.parse(text.replace("google-calendar ", ""))),
    ).toEqual([
      { command: "create", outcome: "succeeded", ...line },
      {
        command: "create",
        outcome: "refused",
        code: "guest_do_not_contact",
        ...line,
      },
    ]);
  });

  it("hides the cause of an unexpected failure", async () => {
    await database.exec(
      "alter table crm_private.calendar_meeting_links add constraint synthetic_failure check (false)",
    );

    const answer = await send(CREATE);
    await database.exec(
      "alter table crm_private.calendar_meeting_links drop constraint synthetic_failure",
    );

    expectRefusal(answer, 500, "internal_error");
    expect(answer.text + logs.join()).not.toContain("synthetic_failure");
  });

  it("is registered without the gateway's own token check", async () => {
    const config = await readFile(
      new URL("../../config.toml", import.meta.url),
      "utf8",
    );

    expect(config).toMatch(
      /^\[functions\.google-calendar\]\nverify_jwt = false$/m,
    );
  });
});

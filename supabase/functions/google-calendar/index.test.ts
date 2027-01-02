// @vitest-environment node
import type { PGlite } from "@electric-sql/pglite";
import {
  checkAvailability,
  createGoogleCalendarClient,
  type CalendarWriterDeps,
} from "../_shared/calendarWriter.ts";
import {
  GOOGLE_CAPABILITIES,
  type GoogleCapability,
} from "../_shared/googleCapabilities.ts";
import { toAccountId } from "../_shared/googleConsent.ts";
import type { AgentPrincipal } from "../_shared/principal.ts";
import { createTestDatabase } from "../mcp/testDatabase.ts";

const RUN = "synthetic-run";
const MARKER = "SYNTH-SENSITIVE";
const CALLER = "caller@example.invalid";
const TEAMMATE = "teammate@example.invalid";
const OUTSIDER = "outsider@example.invalid";
const DISABLED = "disabled@example.invalid";
const MAIL_ONLY = "mail-only@example.invalid";
const TEAMMATE_SECOND = "teammate-second@example.invalid";

const PEOPLE: { email: string; run: string | null; can: GoogleCapability }[] = [
  { email: CALLER, run: RUN, can: "read_calendar" },
  { email: TEAMMATE, run: RUN, can: "write_calendar" },
  { email: OUTSIDER, run: null, can: "read_calendar" },
  { email: DISABLED, run: RUN, can: "read_calendar" },
  { email: MAIL_ONLY, run: RUN, can: "send_mail" },
];

const FREE_BUSY = "POST /calendar/v3/freeBusy";
const LIST_EVENTS = "GET /calendar/v3/calendars/primary/events";

const RANGE = {
  timeMin: "2027-03-01T00:00:00Z",
  timeMax: "2027-03-15T00:00:00Z",
};
const CALLER_BUSY = [
  { start: "2027-03-02T15:00:00Z", end: "2027-03-02T15:30:00Z" },
  { start: "2027-03-04T09:00:00Z", end: "2027-03-04T10:00:00Z" },
];
const TEAMMATE_BUSY = [
  { start: "2027-03-03T09:00:00-05:00", end: "2027-03-03T10:00:00-05:00" },
];

const sensitive = {
  id: `${MARKER}-event`,
  summary: `${MARKER} title`,
  description: `${MARKER} agenda`,
  attendees: [{ email: `${MARKER}@example.invalid` }],
};

const toEvent = ({ start, end }: { start: string; end: string }) => ({
  ...sensitive,
  status: "confirmed",
  start: { dateTime: start },
  end: { dateTime: end },
});

const answerFreeBusy = () =>
  Response.json({
    ...sensitive,
    calendars: {
      primary: {
        busy: CALLER_BUSY.toReversed().map((time) => ({
          ...sensitive,
          ...time,
        })),
      },
    },
  });

const answerEvents = () =>
  Response.json({
    ...sensitive,
    timeZone: "America/New_York",
    items: [
      ...TEAMMATE_BUSY.map(toEvent),
      { ...toEvent(CALLER_BUSY[0]), status: "cancelled" },
      { ...toEvent(CALLER_BUSY[1]), transparency: "transparent" },
    ],
  });

type RecordedRequest = {
  owner: string;
  capability: string;
  call: string;
  query: Record<string, string>;
  body: unknown;
};

const createFakeGoogle = (failingOwners: readonly string[]) => {
  const requests: RecordedRequest[] = [];
  const fakeFetch: typeof fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const call = `${init.method} ${url.pathname}`;
    const [, capability = "", owner = ""] =
      new Headers(init.headers).get("Authorization")?.split(" ") ?? [];
    requests.push({
      owner,
      capability,
      call,
      query: Object.fromEntries(url.searchParams),
      body: init.body && JSON.parse(String(init.body)),
    });
    if (failingOwners.includes(owner)) return new Response("", { status: 500 });
    if (call === FREE_BUSY) return answerFreeBusy();
    if (call === LIST_EVENTS) return answerEvents();
    throw new Error(`unexpected request: ${call}`);
  };
  return { requests, fakeFetch };
};

let database: PGlite;
let saleIds: Map<string, number>;
let userIds: Map<string, string>;
let emailsByAccount: Map<string, string>;

const addAccount = async (
  email: string,
  ownerEmail: string,
  capability: GoogleCapability,
) => {
  const accountId = await toAccountId(email);
  await database.query(
    `insert into public.crm_google_accounts
       (account_id, account_email, owner_sales_id, capabilities, status, connected_at, fixture_run_id)
     select $1, $2, id, $3, 'connected', now(), fixture_run_id
     from public.sales where id = $4`,
    [
      accountId,
      email,
      [GOOGLE_CAPABILITIES[capability]],
      saleIds.get(ownerEmail),
    ],
  );
  emailsByAccount = new Map([...emailsByAccount, [accountId, email]]);
};

const open = ({ failing = [] }: { failing?: readonly string[] } = {}) => {
  const { requests, fakeFetch } = createFakeGoogle(failing);
  const queries: string[] = [];
  const query: CalendarWriterDeps["query"] = (text, params) => {
    queries.push(text);
    return database.query(text, params);
  };
  const deps: CalendarWriterDeps = {
    query,
    transaction: async (run) => {
      await database.exec("savepoint calendar_writer");
      try {
        const result = await run(query);
        await database.exec("release savepoint calendar_writer");
        return result;
      } catch (error) {
        await database.exec("rollback to savepoint calendar_writer");
        throw error;
      }
    },
    calendarFor: (capability) =>
      createGoogleCalendarClient({
        getAccess: async (accountId) =>
          `${capability} ${emailsByAccount.get(accountId)}`,
        fetch: fakeFetch,
      }),
    getEnv: () => undefined,
    designatedAccounts: [],
    now: () => new Date(RANGE.timeMin),
  };
  return { deps, requests, queries };
};

const person = (email: string) => ({
  kind: "human",
  userId: userIds.get(email),
  saleId: saleIds.get(email),
});

beforeAll(async () => {
  database = await createTestDatabase();
  emailsByAccount = new Map();
  await database.query("insert into public.fixture_runs (run_id) values ($1)", [
    RUN,
  ]);
  userIds = new Map(PEOPLE.map(({ email }) => [email, crypto.randomUUID()]));
  saleIds = new Map();
  for (const { email, run, can } of PEOPLE) {
    await database.query(
      "insert into auth.users (id, email, is_sso_user) values ($1, $2, true)",
      [userIds.get(email), email],
    );
    const { rows } = await database.query<{ id: number }>(
      `update public.sales set fixture_run_id = $2, disabled = $3
       where user_id = $1 returning id::float8 as id`,
      [userIds.get(email), run, email === DISABLED],
    );
    saleIds = new Map([...saleIds, [email, rows[0].id]]);
    await addAccount(email, email, can);
  }
}, 120_000);

afterAll(() => database?.close());

beforeEach(async () => {
  await database.exec("begin");
});
afterEach(async () => {
  await database.exec("rollback");
});

describe("checkAvailability", () => {
  it("returns caller and teammate busy times without any title or guest", async () => {
    const { deps, requests } = open();

    const result = await checkAvailability(person(CALLER), RANGE, deps);

    expect(result).toEqual({
      caller: CALLER_BUSY,
      teammates: [{ salesId: saleIds.get(TEAMMATE), busy: TEAMMATE_BUSY }],
    });
    expect(JSON.stringify(result)).not.toContain(MARKER);
    expect(
      requests
        .map(({ owner, capability, call }) => [owner, capability, call])
        .sort(),
    ).toEqual([
      [CALLER, "read_calendar", FREE_BUSY],
      [TEAMMATE, "write_calendar", LIST_EVENTS],
    ]);
  });

  it("keeps people of a fixture run out of everyone else's answer", async () => {
    const { deps } = open();

    expect(await checkAvailability(person(OUTSIDER), RANGE, deps)).toEqual({
      caller: CALLER_BUSY,
      teammates: [],
    });
  });

  it("gives a teammate whose read fails busy null and still returns the caller", async () => {
    const { deps } = open({ failing: [TEAMMATE] });

    expect(await checkAvailability(person(CALLER), RANGE, deps)).toEqual({
      caller: CALLER_BUSY,
      teammates: [{ salesId: saleIds.get(TEAMMATE), busy: null }],
    });
  });

  it("fails when the caller's own calendar cannot be read", async () => {
    const { deps } = open({ failing: [CALLER] });

    await expect(
      checkAvailability(person(CALLER), RANGE, deps),
    ).rejects.toMatchObject({ code: "calendar_unavailable" });
  });

  it("counts every connected calendar of a person, and none when one cannot be read", async () => {
    await addAccount(TEAMMATE_SECOND, TEAMMATE, "read_calendar");
    const salesId = saleIds.get(TEAMMATE);

    const all = await checkAvailability(person(CALLER), RANGE, open().deps);
    const partial = await checkAvailability(
      person(CALLER),
      RANGE,
      open({ failing: [TEAMMATE_SECOND] }).deps,
    );

    expect(all.teammates).toEqual([
      { salesId, busy: [CALLER_BUSY[0], ...TEAMMATE_BUSY, CALLER_BUSY[1]] },
    ]);
    expect(partial.teammates).toEqual([{ salesId, busy: null }]);
  });

  it("asks Google for exactly the window of up to 14 days", async () => {
    const { deps, requests } = open();

    await checkAvailability(
      person(CALLER),
      {
        timeMin: "2027-03-01T00:00:00-05:00",
        timeMax: "2027-03-15T00:00:00-05:00",
      },
      deps,
    );

    const window = {
      timeMin: "2027-03-01T05:00:00.000Z",
      timeMax: "2027-03-15T05:00:00.000Z",
    };
    const freeBusy = requests.find(({ call }) => call === FREE_BUSY);
    const listEvents = requests.find(({ call }) => call === LIST_EVENTS);
    expect(freeBusy?.body).toMatchObject(window);
    expect(listEvents?.query).toMatchObject(window);
  });

  it.each([
    [
      "longer than 14 days",
      { ...RANGE, timeMax: "2027-03-15T00:00:00.001Z" },
      "availability_window_too_long",
    ],
    [
      "that ends before it starts",
      { timeMin: RANGE.timeMax, timeMax: RANGE.timeMin },
      "invalid_request",
    ],
    [
      "that is empty",
      { timeMin: RANGE.timeMin, timeMax: RANGE.timeMin },
      "invalid_request",
    ],
    [
      "without an offset",
      { ...RANGE, timeMin: "2027-03-01T00:00:00" },
      "invalid_request",
    ],
  ])("refuses a window %s before any read", async (_case, range, code) => {
    const { deps, requests, queries } = open();

    await expect(
      checkAvailability(person(CALLER), range, deps),
    ).rejects.toMatchObject({ code, status: 400 });

    expect(requests).toEqual([]);
    expect(queries).toEqual([]);
  });

  const agent: AgentPrincipal = {
    kind: "agent",
    userId: "00000000-0000-4000-8000-000000000001",
    client: "mcp",
    agentId: "synthetic-agent",
    role: "agent",
    scopes: [],
    permissions: { read: true, edit: true, approve: false },
  };

  it.each([
    ["an agent", () => agent],
    ["an agent that names a salesperson", () => ({ ...agent, saleId: 1 })],
    ["the scheduled caller", () => ({ kind: "scheduled" })],
    ["nobody", () => null],
    [
      "a person without a sale",
      () => ({ ...person(CALLER), saleId: undefined }),
    ],
  ])("refuses %s before any read", async (_case, actor) => {
    const { deps, requests, queries } = open();

    await expect(checkAvailability(actor(), RANGE, deps)).rejects.toMatchObject(
      { code: "human_required", status: 403 },
    );

    expect(requests).toEqual([]);
    expect(queries).toEqual([]);
  });

  it.each([
    ["whose account was removed", CALLER, CALLER],
    ["who is disabled", DISABLED, null],
    ["who did not connect a calendar", MAIL_ONLY, null],
  ])("refuses a caller %s", async (_case, email, removed) => {
    await database.query(
      "delete from public.crm_google_accounts where account_email = $1",
      [removed],
    );
    const { deps, requests } = open();

    await expect(
      checkAvailability(person(email), RANGE, deps),
    ).rejects.toMatchObject({ code: "calendar_account_missing", status: 403 });

    expect(requests).toEqual([]);
  });

  it("refuses a sale that belongs to another user", async () => {
    const { deps, requests } = open();

    await expect(
      checkAvailability(
        { ...person(CALLER), saleId: saleIds.get(TEAMMATE) },
        RANGE,
        deps,
      ),
    ).rejects.toMatchObject({ code: "calendar_account_missing" });

    expect(requests).toEqual([]);
  });
});

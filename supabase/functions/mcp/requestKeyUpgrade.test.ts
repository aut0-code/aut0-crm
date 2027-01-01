import type { PGlite } from "@electric-sql/pglite";
import { createRlsPostgres } from "./rlsPostgres.ts";
import {
  applyMigrations,
  createTestDatabase,
  openTool,
  poolOf,
} from "./testDatabase.ts";
import { logActivity, type LoggedActivity } from "./tools/logActivity.ts";
import {
  manageOpportunity,
  type Opportunity,
} from "./tools/manageOpportunity.ts";

const MIGRATION = "20261231040000";
const MEMBER = "00000000-0000-4000-8000-000000000001";
const ADA = 911;
const BO = 912;
const DUE_DATE = "2030-01-02T09:00:00.000Z";

// The time a client sent, and the one that the tools stored and hashed before the upgrade.
const LEGACY_TIMES = [
  ["2026-01-01T00:00:00Z", "2026-01-01T00:00:00.000Z"],
  ["2026-01-01T00:00:00.123Z", "2026-01-01T00:00:00.123Z"],
  ["2026-01-01T00:00:00.000900Z", "2026-01-01T00:00:00.000Z"],
  ["2026-01-01T02:00:00.123456+02:00", "2026-01-01T00:00:00.123Z"],
  ["2026-01-01T00:00:00.1234567Z", "2026-01-01T00:00:00.123Z"],
  ["2026-01-01T00:00:00.123456789Z", "2026-01-01T00:00:00.123Z"],
] as const;

let database: PGlite;
let keyCount = 0;

const nextKey = () => `synthetic-${(keyCount += 1)}`;

const activity = (occurred_at: string, request_key = nextKey()) => ({
  request_key,
  channel: "call",
  direction: "outbound",
  occurred_at,
  summary: "Discussed pricing",
  provider_id: ADA,
  follow_up: { text: "Send the synthetic quote", due_date: DUE_DATE },
});

const interest = (occurred_at: string, request_key = nextKey()) => ({
  request_key,
  operation: {
    type: "log_interest",
    provider_id: BO,
    interest: "expressed",
    channel: "call",
    direction: "inbound",
    occurred_at,
    summary: "Asked for an agreement",
  },
});

const tools = [
  {
    name: "log_activity",
    build: activity,
    send: (input: object) =>
      openTool<LoggedActivity>(logActivity, poolOf(database), MEMBER)(input),
  },
  {
    name: "manage_opportunity",
    build: interest,
    send: (input: object) =>
      openTool<Opportunity>(manageOpportunity, poolOf(database), MEMBER)(input),
  },
];

// Replays the statements that each tool ran before the upgrade.
const writeLegacy = (
  operation: "log_activity" | "log_interest",
  key: string,
  facts: object,
  event: object,
  task?: object,
) =>
  createRlsPostgres(poolOf(database), {
    role: "authenticated",
    sub: MEMBER,
  }).transaction(async (query) => {
    const command =
      operation === "log_activity" ? "log_crm_activity" : "log_crm_interest";
    const [{ event_id }] = (await query(
      `select event_id from public.${command}($1::jsonb)`,
      [JSON.stringify({ ...facts, ...event, source: "mcp" })],
    )) as { event_id: number }[];
    await query(
      `select crm_private.complete_request_key(
         $1, $2, crm_private.request_payload_hash($3::jsonb), 'crm_activity_events', $4, gen_random_uuid()
       )`,
      [operation, key, JSON.stringify({ ...facts, follow_up: task }), event_id],
    );
    if (!task) return { event_id };
    const [{ task_id }] = (await query(
      `select result_entity_id as task_id
       from public.execute_crm_command($1, 'create_task', $2::jsonb)`,
      [key, JSON.stringify(task)],
    )) as { task_id: number }[];
    return { event_id, task_id };
  });

const legacyActivity = (key: string, occurred_at: string) =>
  writeLegacy(
    "log_activity",
    key,
    { channel: "call", direction: "outbound", occurred_at, contact_id: ADA },
    { source_event_id: `${MEMBER}:${key}`, summary: "Discussed pricing" },
    {
      contact_id: ADA,
      text: "Send the synthetic quote",
      due_date: DUE_DATE,
    },
  );

const legacyInterest = (key: string, occurred_at: string) =>
  writeLegacy(
    "log_interest",
    key,
    {
      channel: "call",
      direction: "inbound",
      occurred_at,
      contact_id: BO,
      interest: "expressed",
    },
    {
      source_event_id: `interest:${MEMBER}:${key}`,
      summary: "Asked for an agreement",
    },
  );

const storedRows = async () => {
  const { rows } = await database.query(`
    select
      (select jsonb_agg(event order by id) from public.crm_activity_events as event) as events,
      (select jsonb_agg(task order by id) from public.tasks as task) as tasks,
      (select count(*) from public.deals) as deals,
      (select count(*) from public.crm_request_keys) as keys`);
  return rows[0];
};

const legacyWrites = LEGACY_TIMES.map(([sent, hashed]) => ({
  sent,
  hashed,
  activityKey: nextKey(),
  interestKey: nextKey(),
}));
const savedActivities = new Map<string, object>();
const savedInterests = new Map<string, object>();

beforeAll(async () => {
  database = await createTestDatabase({ until: MIGRATION });
  await database.exec(`
    insert into auth.users (id, email) values ('${MEMBER}', 'member@example.invalid');
    insert into public.contacts (id, first_name) values (${ADA}, 'Ada'), (${BO}, 'Bo');`);
  for (const { hashed, activityKey, interestKey } of legacyWrites) {
    savedActivities.set(activityKey, await legacyActivity(activityKey, hashed));
    savedInterests.set(interestKey, await legacyInterest(interestKey, hashed));
  }
  await applyMigrations(database, { from: MIGRATION });
}, 120_000);

afterAll(() => database?.close());

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

const [logTool, interestTool] = tools;

describe("request keys saved before the microsecond upgrade", () => {
  it.each(legacyWrites)(
    "log_activity recovers the saved ids of a call sent at $sent",
    async ({ sent, activityKey }) => {
      const before = await storedRows();

      const answer = await logTool.send(activity(sent, activityKey));

      expect(answer.structuredContent, answer.content[0].text).toEqual({
        ...savedActivities.get(activityKey),
        replayed: true,
      });
      expect(await storedRows()).toEqual(before);
    },
  );

  it.each(legacyWrites)(
    "manage_opportunity recovers the saved ids of interest sent at $sent",
    async ({ sent, interestKey }) => {
      const before = await storedRows();

      const answer = await interestTool.send(interest(sent, interestKey));

      expect(answer.structuredContent, answer.content[0].text).toMatchObject({
        ...savedInterests.get(interestKey),
        replayed: true,
      });
      expect(await storedRows()).toEqual(before);
    },
  );

  it("still refuses other input for a saved key", async () => {
    const [, , { activityKey, interestKey }] = legacyWrites;
    const before = await storedRows();
    const otherTime = "2026-01-01T00:00:00.001900Z";

    const answers = [
      await logTool.send(activity(otherTime, activityKey)),
      await interestTool.send(interest(otherTime, interestKey)),
      await logTool.send({
        ...activity("2026-01-01T00:00:00.000900Z", activityKey),
        outcome: "spoke",
      }),
    ];

    for (const { isError, content } of answers) {
      expect(isError).toBe(true);
      expect(content[0].text).toContain("already used with other input");
    }
    expect(await storedRows()).toEqual(before);
  });
});

describe.each(tools)("request keys saved by $name today", ({ build, send }) => {
  it.each([
    ["2026-01-02T00:00:00.000900Z", "2026-01-02T00:00:00.000200Z"],
    ["2026-01-02T00:00:00.000Z", "2026-01-02T00:00:00.000900Z"],
    ["2026-01-02T00:00:00.000900Z", "2026-01-02T00:00:00.000Z"],
    ["2026-01-02T00:00:00.123456Z", "2026-01-02T00:00:00.1234567Z"],
    ["2026-01-02T00:00:00.123Z", "2026-01-02T00:00:00.1234567Z"],
  ])("replays %s and refuses %s", async (sent, other) => {
    const input = build(sent);
    const first = await send(input);
    const before = await storedRows();

    const replay = await send(input);
    const conflict = await send(build(other, input.request_key));

    expect(first.structuredContent, first.content[0].text).toMatchObject({
      replayed: false,
    });
    expect(replay.structuredContent).toEqual({
      ...first.structuredContent,
      replayed: true,
    });
    expect(conflict.isError).toBe(true);
    expect(conflict.content[0].text).toContain("already used with other input");
    expect(await storedRows()).toEqual(before);
  });

  it("refuses a new write finer than a microsecond", async () => {
    const before = await storedRows();

    const answer = await send(build("2026-01-02T00:00:00.1234567Z"));

    expect(answer.isError).toBe(true);
    expect(answer.content[0].text).toContain("to the microsecond at most");
    expect(await storedRows()).toEqual(before);
  });
});

import type { PGlite } from "@electric-sql/pglite";
import { derivePrincipal, type Principal } from "../../_shared/principal.ts";
import type { TaskResult } from "../crmCommands.ts";
import {
  claimsForPrincipal,
  createRlsPostgres,
  type RlsPostgres,
  type SqlPool,
} from "../rlsPostgres.ts";
import type { CrmTool } from "../registry.ts";
import { createTestDatabase, openTool, poolOf } from "../testDatabase.ts";
import { completeTask } from "./completeTask.ts";
import { logActivity, type LoggedActivity } from "./logActivity.ts";
import { readTimeline, type Timeline } from "./readTimeline.ts";

type Tool = CrmTool<never, { postgres: RlsPostgres; userId: string }>;

const MEMBER = "00000000-0000-4000-8000-000000000001";
const COLLEAGUE = "00000000-0000-4000-8000-000000000002";
const AGENT = "00000000-0000-4000-8000-000000000003";
const OTHER_RUN_MEMBER = "00000000-0000-4000-8000-000000000004";
const OUTSIDER = "00000000-0000-4000-8000-000000000005";
const MOVED_MEMBER = "00000000-0000-4000-8000-000000000006";

const PRACTICE = 901;
const OTHER_PRACTICE = 902;
const HIDDEN_PRACTICE = 909;
const PROVIDER = 911;
const OTHER_PROVIDER = 912;
const HIDDEN_PROVIDER = 919;
const DEAL = 921;
const HIDDEN_DEAL = 929;
const MISSING = 999_999;

const OFFICE_PHONE = "555-010-1000";
const RETIRED_EMAIL = "former@example.invalid";
const FAMILY_EMAIL = "family@example.invalid";
const PROVIDER_EMAIL = "ada@example.invalid";
const OTHER_EMAIL = "bo@example.invalid";

const FIXTURES = `
  insert into auth.users (id, email, is_sso_user) values
    ('${MEMBER}', 'member@example.invalid', false),
    ('${COLLEAGUE}', 'colleague@example.invalid', true),
    ('${AGENT}', 'agent@example.invalid', true),
    ('${OTHER_RUN_MEMBER}', 'other@example.invalid', true),
    ('${MOVED_MEMBER}', 'moved@example.invalid', true);
  insert into public.fixture_runs (run_id) values ('other-run');
  insert into public.companies (id, name, fixture_run_id) values
    (${PRACTICE}, 'Harbor Surgical', null),
    (${OTHER_PRACTICE}, 'Quiet Clinic', null),
    (${HIDDEN_PRACTICE}, 'Hidden Clinic', 'other-run');
  insert into public.contacts (id, first_name, company_id, email_jsonb, fixture_run_id) values
    (${PROVIDER}, 'Ada', ${PRACTICE}, '[{"email": "${PROVIDER_EMAIL}"}, {"email": "${FAMILY_EMAIL}"}]', null),
    (${OTHER_PROVIDER}, 'Bo', ${PRACTICE}, '[{"email": "${OTHER_EMAIL}"}, {"email": "${FAMILY_EMAIL}"}]', null),
    (${HIDDEN_PROVIDER}, 'Hidden', null, '[]', 'other-run');
  insert into public.contact_channels (contact_id, company_id, kind, value, retired_at) values
    (null, ${PRACTICE}, 'phone', '${OFFICE_PHONE}', null),
    (${PROVIDER}, null, 'email', '${RETIRED_EMAIL}', now());
  insert into public.deals (id, name, company_id, stage, fixture_run_id) values
    (${DEAL}, 'Synthetic deal', ${PRACTICE}, 'initial', null),
    (${HIDDEN_DEAL}, 'Hidden deal', ${HIDDEN_PRACTICE}, 'initial', 'other-run');
`;

const FOLLOW_UP = {
  text: "Send the synthetic quote",
  due_date: "2030-01-02T09:00:00Z",
};

const agentPrincipal = (): Principal => {
  const result = derivePrincipal(
    { userId: AGENT, client: "mcp" },
    {
      kind: "agent",
      userId: AGENT,
      agentId: "synthetic-agent",
      status: "active",
      scopes: ["crm:read", "crm:edit"],
    },
  );
  if (!result.ok) throw new Error(result.denial.code);
  return result.principal;
};

let database: PGlite;
let logged: unknown[];
let keyCount = 0;

beforeAll(async () => {
  database = await createTestDatabase();
  await database.exec(FIXTURES);
  await database.query(
    "update public.sales set fixture_run_id = 'other-run' where user_id = $1",
    [OTHER_RUN_MEMBER],
  );
}, 120_000);

afterAll(() => database?.close());

beforeEach(async () => {
  logged = [];
  const record = (...line: unknown[]) => void logged.push(...line);
  vi.spyOn(console, "log").mockImplementation(record);
  vi.spyOn(console, "error").mockImplementation(record);
  await database.exec(
    "delete from public.crm_activity_events; delete from public.tasks; delete from public.crm_request_keys;",
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

const nextKey = () => `synthetic-${(keyCount += 1)}`;

const call = <Output>(
  tool: Tool,
  args: object,
  userId = MEMBER,
  claims?: Record<string, unknown>,
) => openTool<Output>(tool, poolOf(database), userId, claims)(args);

async function succeed<Output>(...request: Parameters<typeof call>) {
  const { content, structuredContent, isError } = await call<Output>(
    ...request,
  );
  expect(isError, `${content[0].text}\n${logged.join("\n")}`).toBeUndefined();
  expect(JSON.parse(content[0].text)).toEqual(structuredContent);
  return structuredContent!;
}

async function refusal(...request: Parameters<typeof call>) {
  const { content, structuredContent, isError } = await call(...request);
  expect(isError).toBe(true);
  expect(structuredContent).toBeUndefined();
  return content[0].text;
}

const touch = (overrides: object = {}) => ({
  request_key: nextKey(),
  channel: "call",
  direction: "outbound",
  occurred_at: "2026-01-02T09:00:00Z",
  summary: "Discussed pricing",
  provider_id: PROVIDER,
  ...overrides,
});

const log = (args: object, userId?: string) =>
  succeed<LoggedActivity>(logActivity, args, userId);
const refuseLog = (args: object, userId?: string) =>
  refusal(logActivity, args, userId);
const complete = (args: object, userId?: string) =>
  succeed<TaskResult>(completeTask, args, userId);
const timeline = (args: object, userId?: string) =>
  succeed<Timeline>(readTimeline, args, userId);

async function rowsOf<Row>(sql: string, params: unknown[] = []) {
  return (await database.query<Row>(sql, params)).rows;
}

const storedOutcomes = () =>
  rowsOf<{ outcome: string | null }>(
    "select outcome from public.crm_activity_events order by id",
  );

const storedKeys = () => rowsOf("select * from public.crm_request_keys");

const storedEvents = () =>
  rowsOf<Record<string, unknown>>(
    `select id, channel, direction, summary, contact_id, company_id, deal_id,
       source, actor_type, actor_id
     from public.crm_activity_events order by id`,
  );

const storedTasks = () =>
  rowsOf<Record<string, unknown>>(
    `select id, contact_id, deal_id, sales_id, text, type, due_date, done_date
     from public.tasks order by id`,
  );

const auditOf = (taskId: number) =>
  rowsOf(
    `select operation, reason, actor_type, actor_id from public.crm_audit_events
     where entity_type = 'tasks' and entity_id = $1 order by id`,
    [taskId],
  );

const salesIdOf = async (userId: string) => {
  const [{ id }] = await rowsOf<{ id: number }>(
    "select id from public.sales where user_id = $1",
    [userId],
  );
  return id;
};

const addProvider = async (name: string) => {
  const [{ id }] = await rowsOf<{ id: number }>(
    "insert into public.contacts (first_name, company_id) values ($1, $2) returning id",
    [name, PRACTICE],
  );
  return id;
};

const mergeProviders = (loserId: number, winnerId: number) =>
  createRlsPostgres(poolOf(database), {
    role: "authenticated",
    sub: MEMBER,
  }).query("select public.merge_contacts($1, $2)", [loserId, winnerId]);

const counts = async () => ({
  events: (await storedEvents()).length,
  tasks: (await storedTasks()).length,
});

describe("log_activity", () => {
  it("logs a touch and its follow-up once, then completes the task once", async () => {
    const input = touch({
      organization_id: PRACTICE,
      deal_id: DEAL,
      follow_up: { ...FOLLOW_UP, type: "email" },
    });
    const completion = { request_key: nextKey() };

    const first = await log(input);
    const replay = await log(input);
    const done = await complete({ ...completion, id: first.task_id });
    const [{ done_date }] = await storedTasks();
    const doneReplay = await complete({ ...completion, id: first.task_id });

    expect(first).toEqual({
      event_id: expect.any(Number),
      task_id: expect.any(Number),
      replayed: false,
    });
    expect(replay).toEqual({ ...first, replayed: true });
    expect(done).toEqual({ task_id: first.task_id, replayed: false });
    expect(doneReplay).toEqual({ task_id: first.task_id, replayed: true });
    expect(await storedEvents()).toEqual([
      {
        id: first.event_id,
        channel: "call",
        direction: "outbound",
        summary: "Discussed pricing",
        contact_id: PROVIDER,
        company_id: PRACTICE,
        deal_id: DEAL,
        source: "mcp",
        actor_type: "human",
        actor_id: MEMBER,
      },
    ]);
    expect(done_date).not.toBeNull();
    expect(await storedTasks()).toEqual([
      {
        id: first.task_id,
        contact_id: PROVIDER,
        deal_id: DEAL,
        sales_id: await salesIdOf(MEMBER),
        text: FOLLOW_UP.text,
        type: "email",
        due_date: new Date(FOLLOW_UP.due_date),
        done_date,
      },
    ]);
    expect(await auditOf(first.task_id!)).toEqual([
      {
        operation: "insert",
        reason: "followup_scheduled",
        actor_type: "human",
        actor_id: MEMBER,
      },
      {
        operation: "update",
        reason: "followup_completed",
        actor_type: "human",
        actor_id: MEMBER,
      },
    ]);
  });

  it.each([
    ["call", "inbound"],
    ["text", "outbound"],
    ["note", "outbound"],
    ["email", "inbound"],
    ["meeting", "inbound"],
  ])("logs the %s channel, %s", async (channel, direction) => {
    const { task_id } = await log(touch({ channel, direction }));

    expect(task_id).toBeNull();
    expect(await storedEvents()).toMatchObject([{ channel, direction }]);
  });

  it("logs a call's outcome and reads it back", async () => {
    await log(touch({ outcome: "left_message" }));

    const { entries } = await timeline({ provider_id: PROVIDER });

    expect(entries).toMatchObject([
      { channel: "call", outcome: "left_message" },
    ]);
    expect(await storedOutcomes()).toEqual([{ outcome: "left_message" }]);
  });

  it.each([
    ["text", "spoke"],
    ["call", "went_well"],
    ["meeting", "no_answer"],
  ])(
    "refuses an outcome that does not fit the channel and writes nothing: %s, %s",
    async (channel, outcome) => {
      const message = await refuseLog(
        touch({ channel, outcome, follow_up: FOLLOW_UP }),
      );

      expect(message).toMatch(
        /^Error: nothing was written\. .*call.*left_message.*meeting.*did_not_show/,
      );
      expect(await counts()).toEqual({ events: 0, tasks: 0 });
      expect(await storedKeys()).toEqual([]);
    },
  );

  it("moves the provider's last_seen forward, never back", async () => {
    const provider_id = await addProvider("Synthetic regular");
    const lastSeenAfter = async (occurred_at: string) => {
      await log(touch({ provider_id, occurred_at }));
      const [{ last_seen }] = await rowsOf<{ last_seen: Date }>(
        "select last_seen from public.contacts where id = $1",
        [provider_id],
      );
      return last_seen.toISOString();
    };

    expect(await lastSeenAfter("2026-01-02T09:00:00Z")).toBe(
      "2026-01-02T09:00:00.000Z",
    );
    expect(await lastSeenAfter("2026-01-03T09:00:00Z")).toBe(
      "2026-01-03T09:00:00.000Z",
    );
    expect(await lastSeenAfter("2026-01-01T09:00:00Z")).toBe(
      "2026-01-03T09:00:00.000Z",
    );
  });

  it("attributes an agent's event and task to the agent, whatever the token says", async () => {
    const claims = claimsForPrincipal(
      { app_metadata: { actor_type: "human" } },
      agentPrincipal(),
    );

    const { task_id } = await succeed<LoggedActivity>(
      logActivity,
      touch({ follow_up: FOLLOW_UP }),
      AGENT,
      claims,
    );

    const actor = { actor_type: "agent", actor_id: AGENT };
    expect(await storedEvents()).toMatchObject([actor]);
    expect(await auditOf(task_id!)).toMatchObject([actor]);
  });

  it("gives the follow-up to the named owner", async () => {
    const owner_sales_id = await salesIdOf(COLLEAGUE);

    await log(touch({ follow_up: { ...FOLLOW_UP, owner_sales_id } }));

    expect(await storedTasks()).toMatchObject([{ sales_id: owner_sales_id }]);
  });

  it("keeps two members with the same request_key apart", async () => {
    const input = touch({ follow_up: FOLLOW_UP });

    const mine = await log(input);
    const theirs = await log(input, COLLEAGUE);

    expect(theirs.replayed).toBe(false);
    expect(theirs.event_id).not.toBe(mine.event_id);
    expect(theirs.task_id).not.toBe(mine.task_id);
    expect(await counts()).toEqual({ events: 2, tasks: 2 });
  });

  const later = { ...FOLLOW_UP, due_date: "2030-02-02T09:00:00Z" };
  it.each([
    ["adds a follow-up", {}, { follow_up: FOLLOW_UP }],
    ["drops the follow-up", { follow_up: FOLLOW_UP }, { follow_up: undefined }],
    ["moves the follow-up", { follow_up: FOLLOW_UP }, { follow_up: later }],
    ["names another provider", {}, { provider_id: OTHER_PROVIDER }],
    ["adds an organization", {}, { organization_id: PRACTICE }],
    ["changes the direction", {}, { direction: "inbound" }],
    ["adds an outcome", {}, { outcome: "spoke" }],
    ["changes the outcome", { outcome: "spoke" }, { outcome: "no_answer" }],
  ])("refuses a replay that %s", async (_label, original, change) => {
    const input = touch(original);
    await log(input);
    const before = [await storedEvents(), await storedTasks()];

    const message = await refuseLog({ ...input, ...change });

    expect(message).toContain("already used with other input");
    expect([await storedEvents(), await storedTasks()]).toEqual(before);
  });

  it.each([
    [
      "a task",
      { events: 0, tasks: 1 },
      "delete from public.crm_activity_events; delete from public.crm_request_keys where operation = 'log_activity'",
    ],
    [
      "an activity",
      { events: 1, tasks: 0 },
      "delete from public.tasks; delete from public.crm_request_keys",
    ],
  ])(
    "refuses a request_key that already created %s elsewhere",
    async (_label, remaining, leaveOnlyThat) => {
      const input = touch({ follow_up: FOLLOW_UP });
      await log(input);
      await database.exec(leaveOnlyThat);

      expect(await refuseLog(input)).toContain("already used with other input");
      expect(await counts()).toEqual(remaining);
    },
  );

  it("replays the original request after its provider was merged", async () => {
    const loser = await addProvider("Synthetic duplicate");
    const winner = await addProvider("Synthetic survivor");
    const input = touch({ provider_id: loser, follow_up: FOLLOW_UP });
    const first = await log(input);
    await mergeProviders(loser, winner);

    const replay = await log(input);

    expect(replay).toEqual({ ...first, replayed: true });
    expect(await storedEvents()).toMatchObject([
      { id: first.event_id, contact_id: winner },
    ]);
    expect(await storedTasks()).toMatchObject([
      { id: first.task_id, contact_id: winner },
    ]);
    for (const change of [
      { provider_id: winner },
      { organization_id: PRACTICE },
      { direction: "inbound" },
      { follow_up: later },
      { follow_up: undefined },
    ]) {
      expect(await refuseLog({ ...input, ...change })).toContain(
        "already used with other input",
      );
    }
    expect(await counts()).toEqual({ events: 1, tasks: 1 });
  });

  it("replays the original request after its deal was deleted", async () => {
    const [{ id: deal_id }] = await rowsOf<{ id: number }>(
      "insert into public.deals (name, company_id, stage) values ('Synthetic short deal', $1, 'initial') returning id",
      [PRACTICE],
    );
    const input = touch({ deal_id, follow_up: FOLLOW_UP });
    const first = await log(input);
    await database.query("delete from public.deals where id = $1", [deal_id]);

    expect(await log(input)).toEqual({ ...first, replayed: true });
    expect(await refuseLog({ ...input, deal_id: undefined })).toContain(
      "already used with other input",
    );
    expect(await counts()).toEqual({ events: 1, tasks: 1 });
  });

  it("does not replay an activity that the caller can no longer see", async () => {
    const input = touch({ follow_up: FOLLOW_UP });
    const { event_id } = await log(input, MOVED_MEMBER);
    await database.query(
      "update public.sales set fixture_run_id = 'other-run' where user_id = $1",
      [MOVED_MEMBER],
    );

    const message = await refuseLog(input, MOVED_MEMBER);

    expect(message).toContain("cannot access");
    expect(message).not.toContain(String(event_id));
    expect(await counts()).toEqual({ events: 1, tasks: 1 });
  });

  it("does not log an activity again after it was deleted", async () => {
    const input = touch();
    await log(input);
    await database.exec("delete from public.crm_activity_events");

    expect(await refuseLog(input)).toContain("already used");
    expect(await counts()).toEqual({ events: 0, tasks: 0 });
  });

  it("replays after the matched channel became shared", async () => {
    const value = "mobile@example.invalid";
    await database.query(
      "insert into public.contact_channels (contact_id, kind, value) values ($1, 'email', $2)",
      [PROVIDER, value],
    );
    const input = touch({ matched_channel: { kind: "email", value } });
    const first = await log(input);
    await database.query(
      "insert into public.contact_channels (company_id, kind, value) values ($1, 'email', $2)",
      [PRACTICE, value],
    );

    expect(await log(input)).toEqual({ ...first, replayed: true });
    expect(await refuseLog({ ...input, request_key: nextKey() })).toContain(
      "does not identify",
    );
  });

  it.each(["sms", "fax", "whatsapp", "CALL", ""])(
    "refuses the unsupported channel %j and names the supported ones",
    async (channel) => {
      await expect(call(logActivity, touch({ channel }))).rejects.toThrow(
        /expected one of .*call.*text.*note.*email.*meeting/,
      );
      expect(await counts()).toEqual({ events: 0, tasks: 0 });
    },
  );

  const followUp = (text: string) => ({ follow_up: { ...FOLLOW_UP, text } });
  it.each([
    ["patient detail", { summary: "Patient name: Synthetic Person" }],
    ["dispute detail", { summary: "Claim number 12345 was denied" }],
    ["raw mail", { summary: "Subject: hello\nsecret-text" }],
    ["raw mail", { summary: "Sub\u200bject: secret-text" }],
    ["attachment", { summary: "See attached secret-text" }],
    ["unrelated content", { summary: "> quoted secret-text" }],
    ["patient detail", followUp("Call about patient ID secret-text")],
    [
      "patient detail",
      { follow_up: { ...FOLLOW_UP, type: "MRN secret-text" } },
    ],
    [
      "raw mail",
      { source_url: "https://mail.google.com/mail/?su=secret-text" },
    ],
  ])("refuses %s in %j without repeating it", async (reason, unsafe) => {
    const message = await refuseLog(touch(unsafe));

    expect(message).toContain(`Remove the ${reason}`);
    expect(`${message}\n${logged.join("\n")}`).not.toMatch(
      /secret-text|Synthetic Person|12345/,
    );
    expect(await counts()).toEqual({ events: 0, tasks: 0 });
  });

  it.each([
    ["a blank summary", { summary: "  " }, "summary must"],
    ["a long summary", { summary: "a ".repeat(300) }, "summary must"],
    [
      "a public link",
      { source_url: "https://example.invalid/x" },
      "source_url must",
    ],
    [
      "a signed link",
      { source_url: "https://mail.google.com/mail/?token=x" },
      "source_url must",
    ],
    [
      "a time without an offset",
      { occurred_at: "2026-01-02T09:00:00" },
      "occurred_at must",
    ],
    [
      "a far future time",
      { occurred_at: "2099-01-02T09:00:00Z" },
      "occurred_at must",
    ],
  ])("explains how to correct %s", async (_label, args, rule) => {
    expect(await refuseLog(touch(args))).toContain(rule);
    expect(await counts()).toEqual({ events: 0, tasks: 0 });
  });

  it.each([
    [
      "no subject",
      { provider_id: undefined },
      "provider_id, organization_id or both",
    ],
    [
      "only a deal",
      { provider_id: undefined, deal_id: DEAL },
      "provider_id, organization_id or both",
    ],
    [
      "a follow-up without a provider",
      {
        provider_id: undefined,
        organization_id: PRACTICE,
        follow_up: FOLLOW_UP,
      },
      "provider_id that the follow_up is for",
    ],
    ["a forged actor", { actor_id: COLLEAGUE }, "Unrecognized key"],
    ["a forged source", { source: "gmail" }, "Unrecognized key"],
  ])("refuses %s", async (_label, args, message) => {
    await expect(call(logActivity, touch(args))).rejects.toThrow(message);
    expect(await counts()).toEqual({ events: 0, tasks: 0 });
  });

  it.each([
    ["a shared practice phone", { kind: "phone", value: "(555) 010 1000" }],
    ["a retired email", { kind: "email", value: RETIRED_EMAIL }],
    ["an email of two providers", { kind: "email", value: FAMILY_EMAIL }],
    ["an unknown email", { kind: "email", value: "who@example.invalid" }],
    ["someone else's email", { kind: "email", value: OTHER_EMAIL }],
  ])("refuses to name a provider from %s", async (_label, matched_channel) => {
    const message = await refuseLog(
      touch({
        organization_id: PRACTICE,
        matched_channel,
        follow_up: FOLLOW_UP,
      }),
    );

    expect(message).toContain(`does not identify provider ${PROVIDER}`);
    expect(`${message}\n${logged.join("\n")}`).not.toContain(
      matched_channel.value,
    );
    expect(await counts()).toEqual({ events: 0, tasks: 0 });
  });

  it("names the provider whose own email matched", async () => {
    await log(
      touch({
        matched_channel: { kind: "email", value: "ADA@example.invalid" },
      }),
    );

    expect(await storedEvents()).toMatchObject([{ contact_id: PROVIDER }]);
  });

  it("logs a shared practice phone on its own organization only", async () => {
    const input = {
      provider_id: undefined,
      matched_channel: { kind: "phone", value: OFFICE_PHONE },
    };

    await log(touch({ ...input, organization_id: PRACTICE }));
    const message = await refuseLog(
      touch({ ...input, organization_id: OTHER_PRACTICE }),
    );

    expect(message).toContain("not a current channel of organization");
    expect(await storedEvents()).toMatchObject([
      { contact_id: null, company_id: PRACTICE },
    ]);
  });

  it.each([
    ["provider", "provider_id", HIDDEN_PROVIDER],
    ["organization", "organization_id", HIDDEN_PRACTICE],
    ["deal", "deal_id", HIDDEN_DEAL],
  ])(
    "answers another run's %s like a missing one",
    async (type, field, hiddenId) => {
      const hidden = await refuseLog(touch({ [field]: hiddenId }));
      const missing = await refuseLog(touch({ [field]: MISSING }));

      expect(hidden).toContain(`${type} ${hiddenId} was not found`);
      expect(hidden.replace(String(hiddenId), "ID")).toBe(
        missing.replace(String(MISSING), "ID"),
      );
      expect(await counts()).toEqual({ events: 0, tasks: 0 });
    },
  );

  it("saves no event when the follow-up owner is not available", async () => {
    const hiddenOwner = await salesIdOf(OTHER_RUN_MEMBER);

    for (const owner_sales_id of [hiddenOwner, MISSING]) {
      const message = await refuseLog(
        touch({ follow_up: { ...FOLLOW_UP, owner_sales_id } }),
      );
      expect(message).toContain("not an active teammate");
    }
    expect(await counts()).toEqual({ events: 0, tasks: 0 });
  });

  it("saves nothing for a caller without a CRM membership", async () => {
    await refuseLog(touch(), OUTSIDER);

    expect(await counts()).toEqual({ events: 0, tasks: 0 });
  });

  it("hides database details and the input when the write fails", async () => {
    const failing: SqlPool = {
      connect: async () => {
        throw new Error("connection to synthetic-host refused");
      },
    };

    const { content, isError } = await openTool(
      logActivity,
      failing,
      MEMBER,
    )(touch({ summary: "Private summary" }));

    expect(isError).toBe(true);
    expect(content[0].text).toContain("Try again with the same request_key");
    expect(content[0].text).not.toContain("synthetic-host");
    expect(logged.join("\n")).toContain("synthetic-host");
    expect(logged.join("\n")).not.toContain("Private summary");
  });
});

describe("complete_task", () => {
  const schedule = async () => {
    const { task_id } = await log(touch({ follow_up: FOLLOW_UP }));
    return task_id!;
  };

  it("completes a task without a request_key once and audits it", async () => {
    const id = await schedule();

    const done = await complete({ id }, COLLEAGUE);
    const before = await storedTasks();
    const again = await complete({ id });

    expect(done).toEqual({ task_id: id, replayed: false });
    expect(again).toEqual({ task_id: id, replayed: true });
    expect(before[0].done_date).not.toBeNull();
    expect(await storedTasks()).toEqual(before);
    expect(await auditOf(id)).toMatchObject([
      { reason: "followup_scheduled", actor_id: MEMBER },
      { reason: "followup_completed", actor_id: COLLEAGUE },
    ]);
  });

  it("refuses a request_key that completed another task", async () => {
    const request_key = nextKey();
    const other = await schedule();
    await complete({ id: await schedule(), request_key });

    const message = await refusal(completeTask, { id: other, request_key });

    expect(message).toContain("already used with other input");
    expect(await storedTasks()).toMatchObject([
      { id: other, done_date: null },
      { done_date: expect.any(Date) },
    ]);
  });

  it.each([
    ["with", { request_key: "synthetic-missing" }],
    ["without", {}],
  ])(
    "answers a missing or hidden task %s a request_key",
    async (_label, key) => {
      const id = await schedule();

      for (const [taskId, userId] of [
        [MISSING, MEMBER],
        [id, OTHER_RUN_MEMBER],
      ] as const) {
        expect(
          await refusal(completeTask, { id: taskId, ...key }, userId),
        ).toContain("was not found");
      }
      expect(await storedTasks()).toMatchObject([{ id, done_date: null }]);
    },
  );
});

describe("read_timeline", () => {
  const at = (occurred_at: string, extra: object = {}) =>
    log(touch({ occurred_at, ...extra })).then(({ event_id }) => event_id);

  it("tells who, where from, when and which direction, oldest first with stable ties", async () => {
    const noon = await at("2026-01-02T12:00:00Z");
    const tie = await at("2026-01-02T14:00:00+02:00", {
      direction: "inbound",
      channel: "text",
    });
    const early = await at("2026-01-02T23:00:00+14:00");
    const late = await log(
      touch({ occurred_at: "2026-01-02T08:00:00-05:00" }),
      COLLEAGUE,
    );

    const { entries, has_more } = await timeline({ provider_id: PROVIDER });

    expect(entries.map(({ id }) => id)).toEqual([
      early,
      noon,
      tie,
      late.event_id,
    ]);
    expect(entries.map(({ id }) => id)).toEqual(
      (
        await rowsOf<{ id: number }>(
          "select id from public.crm_activity_events order by occurred_at, id",
        )
      ).map(({ id }) => id),
    );
    expect(entries[2]).toEqual({
      id: tie,
      actor_type: "human",
      actor_id: MEMBER,
      actor_sales_id: await salesIdOf(MEMBER),
      source: "mcp",
      channel: "text",
      direction: "inbound",
      occurred_at: "2026-01-02T12:00:00.000000Z",
      summary: "Discussed pricing",
      subject: null,
      source_url: null,
      provider_id: PROVIDER,
      organization_id: null,
      deal_id: null,
      outcome: null,
    });
    expect(entries[3].actor_id).toBe(COLLEAGUE);
    expect(has_more).toBe(false);
  });

  it("returns an email's subject to a member and an agent, and null for a call", async () => {
    const email = await at("2026-01-02T12:00:00Z", { channel: "email" });
    const phone = await at("2026-01-02T13:00:00Z");
    await database.query(
      "update public.crm_activity_events set subject = 'Pricing call' where id = $1",
      [email],
    );

    const asMember = await timeline({ provider_id: PROVIDER });
    const asAgent = await succeed<Timeline>(
      readTimeline,
      { provider_id: PROVIDER },
      AGENT,
      claimsForPrincipal({}, agentPrincipal()),
    );

    expect(
      asMember.entries.map(({ id, subject }) => ({ id, subject })),
    ).toEqual([
      { id: email, subject: "Pricing call" },
      { id: phone, subject: null },
    ]);
    expect(asAgent).toEqual(asMember);
  });

  it("pages back from the latest entries without a gap or a repeat", async () => {
    const time = "2026-01-02T12:00:00Z";
    const ids = [await at(time), await at(time), await at(time)];

    const latest = await timeline({ provider_id: PROVIDER, limit: 2 });
    const earlier = await timeline({
      provider_id: PROVIDER,
      limit: 2,
      before_id: latest.entries[0].id,
    });

    expect(latest.entries.map(({ id }) => id)).toEqual(ids.slice(1));
    expect(latest.has_more).toBe(true);
    expect(earlier.entries.map(({ id }) => id)).toEqual(ids.slice(0, 1));
    expect(earlier.has_more).toBe(false);
  });

  it("signals a stale before_id instead of an empty page", async () => {
    const contact = await addProvider("Synthetic short-lived");
    const organizationOnly = {
      provider_id: undefined,
      organization_id: PRACTICE,
    };
    const earlier = await at("2026-01-02T12:00:00Z", organizationOnly);
    await at("2026-01-02T13:00:00Z", {
      provider_id: contact,
      organization_id: PRACTICE,
    });
    const latest = await timeline({ organization_id: PRACTICE, limit: 1 });
    const before_id = latest.entries[0].id;
    await database.query("delete from public.contacts where id = $1", [
      contact,
    ]);

    const message = await refusal(readTimeline, {
      organization_id: PRACTICE,
      limit: 1,
      before_id,
    });
    const restarted = await timeline({ organization_id: PRACTICE, limit: 1 });

    expect(latest.has_more).toBe(true);
    expect(message).toContain(`before_id ${before_id}`);
    expect(message).toContain("without before_id");
    expect(restarted.entries.map(({ id }) => id)).toEqual([earlier]);
  });

  it("answers an empty page when nothing precedes before_id", async () => {
    const before_id = await at("2026-01-02T12:00:00Z");

    expect(await timeline({ provider_id: PROVIDER, before_id })).toEqual({
      entries: [],
      has_more: false,
    });
  });

  it("keeps the microseconds of two touches and orders them", async () => {
    const later = await at("2026-01-01T00:00:00.000900Z");
    const earlier = await at("2026-01-01T00:00:00.000200Z");

    const { entries } = await timeline({ provider_id: PROVIDER });

    expect(entries.map(({ id, occurred_at }) => ({ id, occurred_at }))).toEqual(
      [
        { id: earlier, occurred_at: "2026-01-01T00:00:00.000200Z" },
        { id: later, occurred_at: "2026-01-01T00:00:00.000900Z" },
      ],
    );
  });

  it("returns only entries that match every id", async () => {
    const time = "2026-01-02T12:00:00Z";
    const both = await at(time, { organization_id: PRACTICE, deal_id: DEAL });
    const own = await at(time);
    const practice = await at(time, {
      provider_id: undefined,
      organization_id: PRACTICE,
    });
    const idsFor = async (args: object) =>
      (await timeline(args)).entries.map(({ id }) => id);

    expect(await idsFor({ provider_id: PROVIDER })).toEqual([both, own]);
    expect(await idsFor({ organization_id: PRACTICE })).toEqual([
      both,
      practice,
    ]);
    expect(await idsFor({ deal_id: DEAL })).toEqual([both]);
    expect(
      await idsFor({ provider_id: PROVIDER, organization_id: PRACTICE }),
    ).toEqual([both]);
  });

  it("hides activity from another run and from outsiders", async () => {
    await at("2026-01-02T12:00:00Z");

    for (const userId of [OTHER_RUN_MEMBER, OUTSIDER]) {
      expect(await timeline({ provider_id: PROVIDER }, userId)).toEqual({
        entries: [],
        has_more: false,
      });
    }
  });

  it("asks for a record to read", async () => {
    await expect(call(readTimeline, {})).rejects.toThrow("at least one of");
  });
});

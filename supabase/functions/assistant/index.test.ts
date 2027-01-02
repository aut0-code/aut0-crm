// @vitest-environment node
import type { PGlite } from "@electric-sql/pglite";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { ASSISTANT_TASKS } from "../_shared/assistant.ts";
import { createTestDatabase } from "../mcp/testDatabase.ts";

const RILEY = "00000000-0000-4000-8000-000000000001";
const SAM = "00000000-0000-4000-8000-000000000002";
const RUN = "synthetic-run";
const DAILY_LIMIT = 50;
const UTC_MIDNIGHT = "date_trunc('day', now(), 'UTC')";
const CLAIM = "select crm_private.claim_assistant_request($1, $2, $3) as id";

type Row = Record<string, unknown>;

describe("usage store", () => {
  let database: PGlite;
  let riley: number;
  let sam: number;

  const query = async (sql: string, params: unknown[] = []) =>
    (await database.query<Row>(sql, params)).rows;

  const attempt = async (sql: string, params: unknown[] = []) => {
    await database.exec("savepoint attempt");
    const error = await query(sql, params).then(
      () => "no error",
      ({ code, hint, constraint }) => ({ code, hint, constraint }),
    );
    await database.exec("rollback to savepoint attempt");
    return error;
  };

  const claim = async (
    salesId: number,
    limit = DAILY_LIMIT,
    task = "email_draft",
  ) => (await query(CLAIM, [salesId, task, limit]))[0].id;

  const claimTimes = async (salesId: number, times: number) => {
    const ids: unknown[] = [];
    for (let count = 0; count < times; count += 1)
      ids.push(await claim(salesId));
    return ids;
  };

  const rowsOf = (salesId: number) =>
    query(
      "select * from crm_private.assistant_requests where sales_id = $1 order by id",
      [salesId],
    );

  const salesIdOf = async (userId: string) =>
    Number(
      (
        await query("select id from public.sales where user_id = $1", [userId])
      )[0].id,
    );

  beforeAll(async () => {
    database = await createTestDatabase();
    await query(
      `insert into auth.users (id, email, is_sso_user, raw_app_meta_data) values
        ($1, 'riley@example.test', true, '{}'), ($2, 'sam@example.test', true, '{}')`,
      [RILEY, SAM],
    );
    riley = await salesIdOf(RILEY);
    sam = await salesIdOf(SAM);
  }, 120_000);

  afterAll(() => database?.close());

  beforeEach(() => database.exec("begin"));
  afterEach(() => database.exec("rollback"));

  it("claims at most the daily limit per person", async () => {
    const ids = await claimTimes(riley, DAILY_LIMIT);

    expect(ids).not.toContain(null);
    expect(new Set(ids).size).toBe(DAILY_LIMIT);
    expect(await claim(riley)).toBeNull();
    expect(await rowsOf(riley)).toHaveLength(DAILY_LIMIT);
    expect(await claim(sam)).not.toBeNull();
  });

  it.each(["UTC", "America/New_York", "Asia/Tokyo"])(
    "counts only requests since UTC midnight when the session is in %s",
    async (timezone) => {
      await query("select set_config('timezone', $1, true)", [timezone]);
      const claimsAt = (salesId: number, requestedAt: string) =>
        query(
          `insert into crm_private.assistant_requests (sales_id, task, requested_at)
           select $1, 'email_draft', ${requestedAt} from generate_series(1, 2)`,
          [salesId],
        );
      await claimsAt(riley, `${UTC_MIDNIGHT} - interval '1 microsecond'`);
      await claimsAt(sam, UTC_MIDNIGHT);

      expect(await claim(riley, 1)).not.toBeNull();
      expect(await claim(riley, 1)).toBeNull();
      expect(await claim(sam, 2)).toBeNull();
    },
  );

  it("records a pending request with no usage and takes the run from its person", async () => {
    await query("insert into public.fixture_runs (run_id) values ($1)", [RUN]);
    await database.exec("set local session_replication_role = replica");
    await query("update public.sales set fixture_run_id = $1 where id = $2", [
      RUN,
      riley,
    ]);
    await database.exec("set local session_replication_role = origin");

    for (const task of ASSISTANT_TASKS) await claim(riley, DAILY_LIMIT, task);
    await claim(sam);

    expect(await rowsOf(riley)).toEqual(
      ASSISTANT_TASKS.map((task) =>
        expect.objectContaining({
          task,
          outcome: "pending",
          finished_at: null,
          input_tokens: 0,
          output_tokens: 0,
          attempts: 0,
          fixture_run_id: RUN,
        }),
      ),
    );
    expect(await rowsOf(sam)).toEqual([
      expect.objectContaining({ fixture_run_id: null }),
    ]);
  });

  it("has no column for a prompt or an answer", async () => {
    const columns = await query(
      `select column_name, data_type from information_schema.columns
       where table_schema = 'crm_private' and table_name = 'assistant_requests'
       order by ordinal_position`,
    );

    expect(
      columns.map(({ column_name, data_type }) => [column_name, data_type]),
    ).toEqual([
      ["id", "bigint"],
      ["sales_id", "bigint"],
      ["task", "text"],
      ["requested_at", "timestamp with time zone"],
      ["finished_at", "timestamp with time zone"],
      ["outcome", "text"],
      ["input_tokens", "integer"],
      ["output_tokens", "integer"],
      ["attempts", "integer"],
      ["fixture_run_id", "text"],
    ]);
  });

  it.each(["anon", "authenticated", "service_role"])(
    "API roles cannot read, write or claim: %s",
    async (role) => {
      await claim(riley);
      await database.exec("grant usage on schema crm_private to public");
      await database.exec(`set local role ${role}`);

      const errors = [
        await attempt("select id from crm_private.assistant_requests"),
        await attempt(
          "insert into crm_private.assistant_requests (sales_id, task) values ($1, 'email_draft')",
          [riley],
        ),
        await attempt(
          "update crm_private.assistant_requests set outcome = 'ok'",
        ),
        await attempt("delete from crm_private.assistant_requests"),
        await attempt("truncate crm_private.assistant_requests"),
        await attempt(CLAIM, [riley, "email_draft", DAILY_LIMIT]),
      ];
      await database.exec("reset role");

      for (const error of errors)
        expect(error).toMatchObject({ code: "42501" });
      expect(await rowsOf(riley)).toHaveLength(1);
    },
  );

  it.each([
    ["an unknown task", "free_chat", DAILY_LIMIT, "assistant_invalid_task"],
    ["a missing task", null, DAILY_LIMIT, "assistant_invalid_task"],
    ["a limit of zero", "email_draft", 0, "assistant_invalid_limit"],
    ["a missing limit", "email_draft", null, "assistant_invalid_limit"],
  ])("refuses %s", async (_case, task, limit, hint) => {
    expect(await attempt(CLAIM, [riley, task, limit])).toMatchObject({
      code: "22023",
      hint,
    });
  });

  it("refuses a person who does not exist", async () => {
    expect(
      await attempt(CLAIM, [-1, "email_draft", DAILY_LIMIT]),
    ).toMatchObject({ code: "P0002", hint: "assistant_sales_not_found" });
  });

  it.each([
    ["task", "task = 'Dear Dr. Example'"],
    ["outcome", "outcome = 'Dear Dr. Example', finished_at = now()"],
    ["input_tokens", "input_tokens = -1"],
    ["output_tokens", "output_tokens = -1"],
    ["attempts", "attempts = -1"],
    ["finished_at", "outcome = 'ok'"],
    ["finished_at", "finished_at = now()"],
    [
      "finished_at",
      "outcome = 'ok', finished_at = requested_at - interval '1 second'",
    ],
  ])("rejects a bad %s: %s", async (column, change) => {
    await claim(riley);

    expect(
      await attempt(`update crm_private.assistant_requests set ${change}`),
    ).toMatchObject({
      code: "23514",
      constraint: `assistant_requests_${column}_check`,
    });
  });
});

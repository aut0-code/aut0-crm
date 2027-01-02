// @vitest-environment node
import { expect, it } from "vitest";
import { applyMigrations, createTestDatabase } from "../mcp/testDatabase.ts";

const MIGRATION = "20270102030100";
const ACCOUNT = "a".repeat(32);
const CANCELLED = "1".repeat(32);
const UNDATED_CLOSURE = "2".repeat(32);
const LATER_VERSION = "3".repeat(32);

it("sets is_cancelled only for copies whose status is cancelled", async () => {
  const database = await createTestDatabase({ until: MIGRATION });
  try {
    await database.exec(`
      insert into public.crm_calendar_copies
        (meeting_key, account_key, status, version, private_version, undated_closures)
      values
        ('${CANCELLED}', '${ACCOUNT}', 'cancelled', 2, null, '{}'),
        ('${UNDATED_CLOSURE}', '${ACCOUNT}', 'private', 2, 2, '{cancelled}'),
        ('${LATER_VERSION}', '${ACCOUNT}', 'private', 2, 1, '{}');`);

    await applyMigrations(database, { from: MIGRATION });

    const { rows } = await database.query(
      "select meeting_key, is_cancelled from public.crm_calendar_copies order by meeting_key",
    );
    expect(rows).toEqual([
      { meeting_key: CANCELLED, is_cancelled: true },
      { meeting_key: UNDATED_CLOSURE, is_cancelled: false },
      { meeting_key: LATER_VERSION, is_cancelled: false },
    ]);
  } finally {
    await database.close();
  }
}, 120_000);

import type { PGlite } from "@electric-sql/pglite";
import { createTestDatabase } from "./testDatabase.ts";

let database: PGlite;

beforeAll(async () => {
  database = await createTestDatabase();
}, 120_000);

afterAll(() => database?.close());

// The first migration turns body checks off, and `discard all` turns them back on
// for a suite that applies more migrations after a transaction.
it("has every table and column that the SQL functions read", async () => {
  await database.exec("set check_function_bodies = on");
  const { rows } = await database.query<{ name: string; definition: string }>(`
    select function.oid::regprocedure::text as name, pg_get_functiondef(function.oid) as definition
    from pg_proc as function
    join pg_language as language on language.oid = function.prolang
    where language.lanname = 'sql'
      and function.pronamespace in ('public'::regnamespace, 'crm_private'::regnamespace)
      and not exists (
        select from pg_depend
        where classid = 'pg_proc'::regclass and objid = function.oid and deptype = 'e'
      )`);

  const failures: string[] = [];
  for (const { name, definition } of rows) {
    await database
      .exec(definition)
      .catch((error: Error) => failures.push(`${name}: ${error.message}`));
  }

  expect(rows).not.toEqual([]);
  expect(failures).toEqual([]);
});

import type { PGlite } from "@electric-sql/pglite";
import { createTestDatabase } from "../mcp/testDatabase.ts";
import { recordCopy, type CopyStatus } from "./calendarCopies.ts";

const MEETING = "a".repeat(32);
const OTHER_MEETING = "b".repeat(32);
const SALES = "1".repeat(32);
const FOUNDER = "2".repeat(32);

let database: PGlite;

const query = (text: string, params: unknown[]) => database.query(text, params);

const record = (
  account: string,
  status: CopyStatus,
  version: number | null,
  meeting = MEETING,
) => recordCopy({ meeting, account }, { status, version }, query);

const storedCopies = async () => {
  const { rows } = await database.query(
    `select account_key as account, status, version::int as version,
       undated_closures as "undatedClosures"
     from public.crm_calendar_copies where meeting_key = $1 order by account_key`,
    [MEETING],
  );
  return rows;
};

const copy = (
  account: string,
  status: CopyStatus,
  version: number,
  undatedClosures: CopyStatus[] = [],
) => ({ account, status, version, undatedClosures });

beforeAll(async () => {
  database = await createTestDatabase();
}, 120_000);

afterAll(() => database?.close());

beforeEach(() => database.exec("delete from public.crm_calendar_copies"));

describe("crm_calendar_copies", () => {
  it("enables row level security without any policy", async () => {
    const { rows } = await database.query(
      `select c.relrowsecurity as "hasRls",
         (select count(*)::int from pg_policy p where p.polrelid = c.oid) as policies
       from pg_class c where c.oid = 'public.crm_calendar_copies'::regclass`,
    );

    expect(rows).toEqual([{ hasRls: true, policies: 0 }]);
  });

  it.each(["anon", "authenticated", "service_role"])(
    "grants %s no privilege",
    async (role) => {
      const { rows } = await database.query(
        `select privilege from unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE',
           'TRUNCATE', 'REFERENCES', 'TRIGGER']) as privilege
         where has_table_privilege($1, 'public.crm_calendar_copies', privilege)`,
        [role],
      );

      expect(rows).toEqual([]);
    },
  );

  it.each([
    ["an unhashed meeting key", "meeting_key", { meeting: "synthetic-event" }],
    ["an unhashed account key", "account_key", { account: "a@example.test" }],
    ["an unknown status", "status", { status: "confirmed" }],
    ["a negative version", "version", { version: -1 }],
    ["an undated open copy", "undated_closures", { undated: ["open"] }],
  ])("rejects %s", async (_label, column, overrides) => {
    const row = {
      meeting: MEETING,
      account: SALES,
      status: "open",
      version: 1000,
      undated: [] as string[],
      ...overrides,
    };

    const insert = query(
      `insert into public.crm_calendar_copies
         (meeting_key, account_key, status, version, undated_closures)
       values ($1, $2, $3, $4, $5::text[])`,
      [row.meeting, row.account, row.status, row.version, row.undated],
    );

    await expect(insert).rejects.toThrow(`crm_calendar_copies_${column}_check`);
  });
});

describe("recordCopy", () => {
  it("shows a newer private copy to an older copy of another account", async () => {
    await record(SALES, "private", 2000);

    const recorded = await record(FOUNDER, "open", 1000);

    expect(recorded?.copies).toEqual([
      copy(SALES, "private", 2000),
      copy(FOUNDER, "open", 1000),
    ]);
  });

  it("returns only every account's latest copy and whether the version is new", async () => {
    await record(FOUNDER, "open", 1000);
    await record(SALES, "private", 2000);

    const recorded = await record(SALES, "open", 3000);

    expect(recorded).toStrictEqual({
      copies: [copy(FOUNDER, "open", 1000), copy(SALES, "open", 3000)],
      isNewVersion: true,
    });
  });

  it("leaves out the copies of other meetings", async () => {
    await record(SALES, "private", 2000, OTHER_MEETING);

    const recorded = await record(SALES, "open", 1000);

    expect(recorded?.copies).toEqual([copy(SALES, "open", 1000)]);
  });

  it.each(["private", "open"] as const)(
    "keeps a single account's %s version when it is unchanged or older",
    async (status) => {
      const first = await record(SALES, status, 2000);
      const unchanged = await record(SALES, status, 2000);
      const older = await record(SALES, "open", 1000);

      expect(first?.isNewVersion).toBe(true);
      expect(unchanged).toEqual({
        copies: [copy(SALES, status, 2000)],
        isNewVersion: false,
      });
      expect(older).toBeNull();
      expect(await storedCopies()).toEqual([copy(SALES, status, 2000)]);
    },
  );

  it.each([
    ["private", "open"],
    ["private", "deferred"],
    ["cancelled", "open"],
    ["cancelled", "deferred"],
  ] as const)(
    "does not reopen a %s copy with an equally old %s one",
    async (closed, reopened) => {
      await record(SALES, closed, 2000);

      expect(await record(SALES, reopened, 2000)).toBeNull();
      expect(await storedCopies()).toEqual([copy(SALES, closed, 2000)]);
    },
  );

  it.each(["cancelled", "private"] as const)(
    "closes an open copy with an equally old %s one",
    async (status) => {
      await record(SALES, "open", 2000);

      const recorded = await record(SALES, status, 2000);

      expect(recorded).toEqual({
        copies: [copy(SALES, status, 2000)],
        isNewVersion: false,
      });
    },
  );

  it("keeps a restore when its older dated cancellation is replayed", async () => {
    await record(SALES, "cancelled", 1000);
    await record(SALES, "open", 2000);

    expect(await record(SALES, "cancelled", 1000)).toBeNull();
    expect(await storedCopies()).toEqual([copy(SALES, "open", 2000)]);
  });

  it.each(["cancelled", "private"] as const)(
    "keeps a restore when its undated %s closure is repeated",
    async (status) => {
      await record(SALES, "open", 1000);
      const closed = await record(SALES, status, null);
      const restored = await record(SALES, "open", 2000);

      expect(closed?.copies).toEqual([copy(SALES, status, 1000, [status])]);
      expect(restored?.isNewVersion).toBe(true);
      expect(await record(SALES, status, null)).toBeNull();
      expect(await storedCopies()).toEqual([
        copy(SALES, "open", 2000, [status]),
      ]);
    },
  );

  it("stores an undated closure of an unseen meeting with an unknown version", async () => {
    await record(SALES, "cancelled", null);

    expect(await storedCopies()).toEqual([
      copy(SALES, "cancelled", 0, ["cancelled"]),
    ]);
  });

  it.each([
    ["a dated", 2000, copy(SALES, "private", 2000)],
    ["an undated", null, copy(SALES, "private", 1000, ["cancelled"])],
  ])(
    "keeps a private copy private after %s cancellation",
    async (_label, version, expected) => {
      await record(SALES, "private", 1000);

      const recorded = await record(SALES, "cancelled", version);

      expect(recorded?.copies).toEqual([expected]);
      expect(await storedCopies()).toEqual([expected]);
    },
  );

  it("leaves another account's open copy alone when one account cancels", async () => {
    await record(SALES, "open", 1000);
    await record(FOUNDER, "open", 1000);

    const recorded = await record(SALES, "cancelled", 2000);

    const expected = [
      copy(SALES, "cancelled", 2000),
      copy(FOUNDER, "open", 1000),
    ];
    expect(recorded?.copies).toHaveLength(2);
    expect(recorded?.copies).toEqual(expect.arrayContaining(expected));
    expect(await storedCopies()).toEqual(expected);
  });
});

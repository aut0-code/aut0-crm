import type { PGliteInterface } from "@electric-sql/pglite";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { createTestDatabase } from "../../supabase/functions/mcp/testDatabase.ts";

const MEMBER = "00000000-0000-4000-8000-000000000150";

const WINNER = -1;
const LOSER = -2;
const OTHER_SCOPE = -3;
const WINNER_FIRM = -11;
const LOSER_FIRM = -12;

const FIXTURES = `
  insert into auth.users (id, email, is_sso_user) values ('${MEMBER}', 'member@example.invalid', true);
  insert into public.fixture_runs (run_id) values ('other-run');
  insert into public.companies (id, name) values
    (${WINNER_FIRM}, 'Synthetic Winner Firm'), (${LOSER_FIRM}, 'Synthetic Loser Firm');
  insert into public.contacts (id, first_name, last_name, company_id, fixture_run_id) values
    (${WINNER}, 'Test', 'Winner', ${WINNER_FIRM}, null),
    (${LOSER}, 'Test', 'Loser', ${LOSER_FIRM}, null),
    (${OTHER_SCOPE}, 'Test', 'Other Scope', null, 'other-run');
  insert into public.contact_sources (source, source_id, contact_id) values
    ('workbook', 'RESEARCHED', ${WINNER}), ('workbook', 'BARE', ${WINNER});
  insert into public.contact_research_snapshots (contact_source_id, snapshot_key, captured_at)
  select id, 'export-1', '2026-01-01Z' from public.contact_sources where source_id = 'RESEARCHED';
`;

let template: PGliteInterface;
let database: PGliteInterface;

beforeAll(async () => {
  template = await createTestDatabase();
  await template.exec(FIXTURES);
}, 60_000);

afterAll(() => template.close());

beforeEach(async () => {
  database = await template.clone();
}, 30_000);

afterEach(() => database.close());

const rowsOf = async (sql: string) => (await database.query(sql)).rows;

type ApiRole = "authenticated" | "service_role";

const runAs = async (role: ApiRole, sql: string) => {
  const claims = JSON.stringify({ sub: MEMBER, role });
  await database.exec(
    `set role ${role}; set request.jwt.claims = '${claims}';`,
  );
  try {
    return await rowsOf(sql);
  } finally {
    await database.exec("reset role; reset request.jwt.claims;");
  }
};

const sources = () =>
  rowsOf(`
    select origin.source_id, origin.contact_id::int, origin.fixture_run_id, count(snapshot.id)::int as snapshots
    from public.contact_sources origin
    left join public.contact_research_snapshots snapshot on snapshot.contact_source_id = origin.id
    group by origin.id order by origin.source_id
  `);

const BARE = {
  source_id: "BARE",
  contact_id: WINNER,
  fixture_run_id: null,
  snapshots: 0,
};
const RESEARCHED = { ...BARE, source_id: "RESEARCHED", snapshots: 1 };

describe.each<ApiRole>(["authenticated", "service_role"])(
  "deleting a contact source as %s",
  (role) => {
    it("refuses a source that has research and keeps the research", async () => {
      const deletion = runAs(
        role,
        "delete from public.contact_sources where source_id = 'RESEARCHED'",
      );

      await expect(deletion).rejects.toMatchObject({
        code: "42501",
        message: "Cannot delete a source that has research",
      });
      expect(await sources()).toEqual([BARE, RESEARCHED]);
    });

    it("deletes a source that has no research", async () => {
      await runAs(
        role,
        "delete from public.contact_sources where source_id = 'BARE'",
      );

      expect(await sources()).toEqual([RESEARCHED]);
    });

    it("removes the sources and research of a deleted contact", async () => {
      await runAs(role, `delete from public.contacts where id = ${WINNER}`);

      expect(await sources()).toEqual([]);
      expect(
        await rowsOf("select id from public.contact_research_snapshots"),
      ).toEqual([]);
    });
  },
);

describe("firm links in contact research", () => {
  const firmLinks = () =>
    runAs(
      "authenticated",
      `select firm_links from public.contact_research where contact_id = ${WINNER}`,
    );

  it("include a firm linked only as the primary company", async () => {
    expect(await firmLinks()).toEqual([
      { firm_links: [{ company_id: WINNER_FIRM, role: null }] },
    ]);
  });

  it("include the firms of both contacts after a merge", async () => {
    await runAs(
      "authenticated",
      `select public.merge_contacts(${LOSER}, ${WINNER})`,
    );

    expect(await firmLinks()).toEqual([
      {
        firm_links: [
          { company_id: LOSER_FIRM, role: "contact" },
          { company_id: WINNER_FIRM, role: null },
        ],
      },
    ]);
  });

  it("list a primary company that is also a membership once, with its role", async () => {
    await runAs(
      "authenticated",
      `insert into public.contact_company_memberships (contact_id, company_id, role)
       values (${WINNER}, ${WINNER_FIRM}, 'client')`,
    );

    expect(await firmLinks()).toEqual([
      { firm_links: [{ company_id: WINNER_FIRM, role: "client" }] },
    ]);
  });

  it("are empty for a contact without a firm", async () => {
    await database.exec(
      `update public.contacts set company_id = null where id = ${WINNER}`,
    );

    expect(await firmLinks()).toEqual([{ firm_links: [] }]);
  });
});

describe("moving a contact source", () => {
  const moveTo = (contactId: number) =>
    runAs(
      "service_role",
      `update public.contact_sources set contact_id = ${contactId} where source_id = 'RESEARCHED'`,
    );

  it("refuses a contact in another fixture scope and keeps the research readable", async () => {
    const move = moveTo(OTHER_SCOPE);

    await expect(move).rejects.toMatchObject({
      code: "42501",
      message: "Cannot change fixture_run_id",
    });
    expect(await sources()).toEqual([BARE, RESEARCHED]);
    expect(
      await runAs(
        "authenticated",
        "select snapshot_key from public.contact_research_snapshots",
      ),
    ).toEqual([{ snapshot_key: "export-1" }]);
  });

  it("moves the source and its research within the same scope", async () => {
    await moveTo(LOSER);

    expect(await sources()).toEqual([
      BARE,
      { ...RESEARCHED, contact_id: LOSER },
    ]);
  });
});

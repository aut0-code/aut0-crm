import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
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
import { type Approval, applyImport, digestExports } from "./apply.ts";
import fixture from "./fixtures/synthetic.json" with { type: "json" };
import { type Connection, previewImport } from "./preview.ts";

type Role = "service_role" | "authenticated" | "anon";
type Workbook = { master: string[][]; working: string[][] };

const SCOPE = { source: "workbook", fixtureRunId: null };
const EXPECTED = { prospects: 6, working: 4, suppressed: 2, missingNpi: 2 };
const IMPORT_TABLES = [
  "public.companies",
  "public.contact_channels",
  "public.contact_company_memberships",
  "public.contact_identifiers",
  "public.contact_research_snapshots",
  "public.contact_restrictions",
  "public.contact_sources",
  "public.contacts",
  "public.crm_activity_events",
  "public.crm_audit_events",
  "public.crm_import_batch_rows",
  "public.crm_import_batches",
  "public.rcm_practice_links",
];

const editMaster = (
  { master, working }: Workbook,
  sourceId: string,
  cells: Record<string, string>,
): Workbook => ({
  master: master.map((row) =>
    row[0] === sourceId
      ? row.map((cell, index) => cells[master[0][index]] ?? cell)
      : row,
  ),
  working,
});

const SYNTHETIC: Workbook = {
  master: fixture.master,
  working: fixture.working,
};
const SUPPRESSED_IDS = ["SYN-0002", "SYN-0003"];
const SUPPRESSED = SUPPRESSED_IDS.reduce(
  (workbook, id) => editMaster(workbook, id, { "Do Not Contact": "Yes" }),
  SYNTHETIC,
);

const DUPLICATE_PRACTICES = `
  insert into public.companies (id, name, city, state_abbr, zipcode, logo) values
    (901, 'Fixture Solo Practice', 'Sampleton', 'NY', '00102', '{}'),
    (902, 'Fixture Solo Practice', 'Sampleton', 'NY', '00102', '{}')`;

let template: PGliteInterface;
let database: PGliteInterface;
let dir: string;

beforeAll(async () => {
  template = await createTestDatabase();
}, 60_000);

afterAll(() => template.close());

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "apply-import-test-"));
  database = await template.clone();
}, 30_000);

afterEach(async () => {
  rmSync(dir, { recursive: true });
  await database.close();
});

const writeWorkbook = (workbook: Workbook) => {
  const write = (sheet: keyof Workbook) => {
    const file = path.join(dir, `${sheet}.csv`);
    writeFileSync(
      file,
      workbook[sheet].map((cells) => cells.join(",")).join("\n"),
    );
    return file;
  };
  return { master: write("master"), working: write("working") };
};

const asRole = async <T>(role: Role, work: () => Promise<T>) => {
  await database.exec(`set role ${role}`);
  try {
    return await work();
  } finally {
    await database.exec("reset role");
  }
};

const previewWorkbook = (paths: ReturnType<typeof writeWorkbook>) =>
  previewImport({
    paths,
    expected: EXPECTED,
    connection: database,
    scope: SCOPE,
  });

const review = async (workbook: Workbook): Promise<Approval> => {
  const paths = writeWorkbook(workbook);
  const { decisionDigest } = await previewWorkbook(paths);
  return {
    inputDigest: digestExports(paths),
    decisionDigest,
    approvedBy: "operator-1",
  };
};

const apply = async (
  workbook: Workbook,
  {
    approval,
    connection = database,
    role = "service_role",
  }: {
    approval?: Approval;
    connection?: Connection;
    role?: Role;
  } = {},
) => {
  const reviewed = approval ?? (await review(workbook));
  const paths = writeWorkbook(workbook);
  return asRole(role, () =>
    applyImport({
      paths,
      expected: EXPECTED,
      approval: reviewed,
      connection,
      scope: SCOPE,
    }),
  );
};

const queryAll = async (sql: string) =>
  (await database.query<Record<string, unknown>>(sql)).rows;

const readTables = async () => {
  const tables = await queryAll(`
    select format('%I.%I', schemaname, tablename) as name
    from pg_tables
    where schemaname not in ('pg_catalog', 'information_schema')
    order by 1`);
  const contents: Record<string, unknown> = {};
  for (const { name } of tables) {
    const [{ digest }] = await queryAll(
      `select md5(coalesce(string_agg(item::text, '|' order by item::text), '')) as digest from ${name} item`,
    );
    contents[String(name)] = digest;
  }
  return contents;
};

const listChanges = (
  before: Record<string, unknown>,
  after: Record<string, unknown>,
) => Object.keys(after).filter((name) => before[name] !== after[name]);

const readCensus = async () => {
  const [counts] = await queryAll(`
    select
      (select count(*)::int from public.contacts) as contacts,
      (select count(*)::int from public.companies) as companies,
      (select count(*)::int from public.contact_sources) as sources,
      (select count(*)::int from public.contact_identifiers where type = 'npi') as npis,
      (select count(*)::int from public.contact_company_memberships) as affiliations,
      (select count(*)::int from public.rcm_practice_links) as rcm_links,
      (select count(*)::int from public.contact_channels where contact_id is not null) as direct_channels,
      (select count(*)::int from public.contact_channels where company_id is not null) as shared_channels,
      (select count(*)::int from public.contact_research_snapshots) as snapshots`);
  return {
    counts,
    titles: await queryAll(`
      select origin.source_id, contact.title
      from public.contacts contact
      join public.contact_sources origin on origin.contact_id = contact.id order by 1`),
    research: await queryAll(`
      select source_id, in_working_cohort as working, scores, relationship_flags as flags
      from public.contact_research order by source_id`),
    touches: await queryAll(`
      select origin.source_id, event.channel, event.direction, event.summary, event.deal_id,
        (event.occurred_at at time zone 'UTC')::date::text as day
      from public.crm_activity_events event
      join public.contact_sources origin using (contact_id)
      where event.source = 'workbook_import' order by 1`),
    restrictions: await queryAll(`
      select source, reason_code, count(*)::int as contacts
      from public.contact_restrictions group by 1, 2 order by 1, 2`),
    denials: await queryAll(`
      select origin.source_id, channel.scope, channel.kind, channel.denial
      from public.contact_outreach_eligibility channel
      join public.contact_sources origin using (contact_id)
      where not channel.is_eligible order by 1, 2, 3`),
  };
};

const SUPPRESSED_CENSUS = {
  counts: {
    contacts: 4,
    companies: 3,
    sources: 4,
    npis: 3,
    affiliations: 3,
    rcm_links: 1,
    direct_channels: 3,
    shared_channels: 2,
    snapshots: 4,
  },
  titles: [
    { source_id: "SYN-0001", title: "Surgery" },
    { source_id: "SYN-0002", title: "Surgery" },
    { source_id: "SYN-0003", title: "Anesthesia" },
    { source_id: "SYN-0005", title: null },
  ],
  research: [
    ["SYN-0001", true, { research: 87 }, true],
    ["SYN-0002", true, { research: 82, working_priority: 1 }, false],
    ["SYN-0003", false, { research: 74 }, null],
    ["SYN-0005", false, {}, null],
  ].map(([source_id, working, scores, known]) => ({
    source_id,
    working,
    scores,
    flags: { known },
  })),
  touches: [
    {
      source_id: "SYN-0001",
      channel: "email",
      direction: "outbound",
      summary: "Replied",
      deal_id: null,
      day: "2026-01-15",
    },
  ],
  restrictions: [{ source: "import", reason_code: "source_flag", contacts: 2 }],
  denials: [
    ["SYN-0001", "shared", "email", "channel_restricted"],
    ["SYN-0001", "shared", "phone", "channel_restricted"],
    ["SYN-0002", "shared", "email", "channel_restricted"],
    ["SYN-0002", "shared", "phone", "channel_restricted"],
    ["SYN-0003", "direct", "email", "contact_restricted"],
  ].map(([source_id, scope, kind, denial]) => ({
    source_id,
    scope,
    kind,
    denial,
  })),
};

describe("applying a reviewed preview", () => {
  it("stores the accepted rows once however often it is applied", async () => {
    const { decisionDigest: _, ...report } = await previewWorkbook(
      writeWorkbook(SUPPRESSED),
    );
    const approval = await review(SUPPRESSED);

    const first = await apply(SUPPRESSED, { approval });
    const firstCensus = await readCensus();
    const firstTables = await readTables();
    const second = await apply(SUPPRESSED, { approval });

    expect(first).toMatchObject({ replayed: false, quarantined: [], report });
    expect(firstCensus).toEqual(SUPPRESSED_CENSUS);
    expect(second).toEqual({ ...first, replayed: true });
    expect(await readCensus()).toEqual(SUPPRESSED_CENSUS);
    expect(await readTables()).toEqual(firstTables);
  });

  it("makes each rcm_key account an RCM company and each practice a provider", async () => {
    await apply(SYNTHETIC);

    expect(
      await queryAll(
        "select name, company_type from public.companies order by name",
      ),
    ).toEqual([
      { name: "Fixture RCM Partners", company_type: "rcm" },
      { name: "Fixture Solo Practice", company_type: "provider" },
      { name: "Fixture Surgical Group", company_type: "provider" },
    ]);
  });

  it("traces the batch to its approval, digest, counts and rows", async () => {
    const { batchId } = await apply(SUPPRESSED);

    const [batch] = await queryAll(
      "select id::text, input_digest, approved_by, counts from public.crm_import_batches",
    );
    expect(batch).toEqual({
      id: batchId,
      input_digest: digestExports(writeWorkbook(SUPPRESSED)),
      approved_by: "operator-1",
      counts: expect.objectContaining({
        master_accepted: 4,
        master_rejected: 4,
        working_accepted: 2,
        working_rejected: 3,
        rejected_shared_npi: 2,
        rejected_duplicate_row: 2,
      }),
    });
    expect(
      await queryAll(
        "select sheet, outcome, array_agg(source_id order by source_id) as ids from public.crm_import_batch_rows group by 1, 2 order by 1",
      ),
    ).toEqual([
      {
        sheet: "master",
        outcome: "created",
        ids: ["SYN-0001", "SYN-0002", "SYN-0003", "SYN-0005"],
      },
      { sheet: "working", outcome: "created", ids: ["SYN-0001", "SYN-0002"] },
    ]);
  });

  it.each([
    ["one of its rows", SYNTHETIC, 2],
    ["its only row", { ...SYNTHETIC, master: SYNTHETIC.master.slice(0, 2) }, 1],
  ])(
    "replays after a CRM edit makes %s ambiguous",
    async (_, workbook, count) => {
      const approval = await review(workbook);
      const { batchId } = await apply(workbook, { approval });
      await database.exec(`
        insert into public.companies (name, city, state_abbr, zipcode, logo)
        select name, city, state_abbr, zipcode, '{}' from public.companies
        where name in ('Fixture Solo Practice', 'Fixture Surgical Group')`);
      const before = await readTables();

      const replay = await apply(workbook, { approval });

      expect(replay).toMatchObject({ batchId, replayed: true });
      expect(
        replay.report.rejectedByReason.ambiguous_practice,
      ).toBeGreaterThanOrEqual(count);
      expect(await readTables()).toEqual(before);
    },
  );

  it("names the rows the database quarantined, also in a replay", async () => {
    const approval = await review(SYNTHETIC);
    const connection: Connection = {
      query: async (sql, params) => {
        if (sql.includes("apply_import_batch")) {
          await database.exec(`
            insert into public.contacts (id, first_name, last_name, avatar) values (901, 'Known', 'Contact', '{}');
            insert into public.contact_identifiers (contact_id, type, value) values (901, 'npi', '0000000101')`);
        }
        return database.query(sql, params);
      },
    };

    const first = await apply(SYNTHETIC, { approval, connection });
    const replay = await apply(SYNTHETIC, { approval });

    expect(first).toMatchObject({
      replayed: false,
      quarantined: ["SYN-0001"],
    });
    expect(replay).toMatchObject({
      replayed: true,
      quarantined: ["SYN-0001"],
    });
  });

  it("replays without adding a row that became eligible after the import", async () => {
    await database.exec(DUPLICATE_PRACTICES);
    const approval = await review(SUPPRESSED);
    const { batchId } = await apply(SUPPRESSED, { approval });
    await database.exec(
      "update public.companies set name = 'Renamed Practice' where id = 902",
    );
    const before = await readTables();

    const replay = await apply(SUPPRESSED, { approval });

    expect(replay).toMatchObject({ batchId, replayed: true });
    expect(replay.report.cohorts.suppressed.acceptedIds).toEqual(
      SUPPRESSED_IDS,
    );
    expect(await readTables()).toEqual(before);
    expect((await readCensus()).titles).not.toContainEqual(
      expect.objectContaining({ source_id: "SYN-0003" }),
    );
  });

  it.each([
    ["Phone", "call"],
    ["SMS", "text"],
    ["Meeting", "meeting"],
    ["Carrier pigeon", "note"],
    ["", "note"],
  ])("stores a %j touch without an outcome as %s", async (cell, channel) => {
    const workbook = editMaster(SYNTHETIC, "SYN-0001", {
      "Last Outreach Channel": cell,
      "Last Outreach Outcome": "",
    });

    await apply(workbook);

    const { touches } = await readCensus();
    expect(touches).toMatchObject([{ channel, summary: "Imported outreach" }]);
  });
});

describe("refusing an import that was not approved", () => {
  const countQueries = () => {
    const statements: string[] = [];
    const connection: Connection = {
      query: (sql, params) => {
        statements.push(sql);
        return database.query(sql, params);
      },
    };
    return { statements, connection };
  };

  it("refuses exports edited after their approval without querying the database", async () => {
    const approval = await review(SYNTHETIC);
    const edited = editMaster(SYNTHETIC, "SYN-0001", { "Last Name": "Aspen" });
    const before = await readTables();
    const { statements, connection } = countQueries();

    const refused = apply(edited, { approval, connection });

    await expect(refused).rejects.toMatchObject({
      code: "input_digest_mismatch",
    });
    expect(statements).toEqual([]);
    expect(await readTables()).toEqual(before);
  });

  it.each([
    ["duplicates a reviewed practice", DUPLICATE_PRACTICES],
    [
      "gives a reviewed NPI to another contact",
      `insert into public.contacts (id, first_name, last_name, avatar) values (901, 'Known', 'Contact', '{}');
       insert into public.contact_identifiers (contact_id, type, value) values (901, 'npi', '0000000102')`,
    ],
  ])(
    "changes nothing when a CRM edit after the review %s",
    async (_, crmEdit) => {
      const approval = await review(SUPPRESSED);
      await database.exec(crmEdit);
      const before = await readTables();

      const refused = apply(SUPPRESSED, { approval });

      await expect(refused).rejects.toMatchObject({
        code: "decisions_changed",
      });
      expect(await readTables()).toEqual(before);
      expect(await apply(SUPPRESSED)).toMatchObject({ replayed: false });
    },
  );

  it("applies after a CRM edit that changes no reviewed decision", async () => {
    const approval = await review(SUPPRESSED);
    await database.exec(`
      insert into public.companies (name, city, state_abbr, zipcode, logo) values
        ('Fixture Solo Practice', 'Elsewhere', 'NY', '00199', '{}')`);

    await apply(SUPPRESSED, { approval });

    const { restrictions } = await readCensus();
    expect(restrictions).toEqual(SUPPRESSED_CENSUS.restrictions);
  });

  it("refuses another approved workbook in a scope that was already imported", async () => {
    await apply(SYNTHETIC);
    const before = await readTables();

    const refused = apply(
      editMaster(SYNTHETIC, "SYN-0001", { "Last Name": "Aspen" }),
    );

    await expect(refused).rejects.toMatchObject({
      code: "crm_import_digest_mismatch",
    });
    expect(await readTables()).toEqual(before);
  });

  it("digests which sheet a row is in", () => {
    const paths = writeWorkbook(SYNTHETIC);
    const swapped = { master: paths.working, working: paths.master };

    expect(digestExports(swapped)).not.toBe(digestExports(paths));
  });

  it.each([
    ["an input digest that is not SHA-256", { inputDigest: "reviewed" }],
    ["a missing decision digest", { decisionDigest: undefined }],
    ["a blank approver", { approvedBy: "" }],
    ["an approver with spaces", { approvedBy: "some one" }],
  ])("refuses %s before any query", async (_, invalid) => {
    const approval = { ...(await review(SYNTHETIC)), ...invalid } as Approval;
    const { statements, connection } = countQueries();

    const refused = apply(SYNTHETIC, { approval, connection });

    await expect(refused).rejects.toMatchObject({ code: "invalid_approval" });
    expect(statements).toEqual([]);
  });
});

describe("rolling back a failed import", () => {
  const failOn = (fragment: string): Connection => ({
    query: (sql, params) =>
      sql.includes(fragment)
        ? Promise.reject(new Error("Injected failure"))
        : database.query(sql, params),
  });

  it.each([
    ["after the batch was written", "crm_import_batch_rows"],
    ["at commit", "commit"],
  ])("changes nothing when it fails %s", async (_, fragment) => {
    const before = await readTables();

    const failed = apply(SUPPRESSED, { connection: failOn(fragment) });

    await expect(failed).rejects.toThrow("Injected failure");
    expect(await readTables()).toEqual(before);
    expect(await apply(SUPPRESSED)).toMatchObject({ replayed: false });
    expect(await readCensus()).toEqual(SUPPRESSED_CENSUS);
  });

  it("changes nothing when the database refuses the last prospect and hides its values", async () => {
    const before = await readTables();
    const refusedOutcome = editMaster(SYNTHETIC, "SYN-0005", {
      "Last Outreach Date": "2026-01-20",
      "Last Outreach Outcome": "MRN 000",
    });

    const error = await apply(refusedOutcome).catch((reason) => reason);

    expect(error).toMatchObject({ code: "crm_import_invalid", position: 4 });
    expect(
      JSON.stringify([error, error.message, error.stack, error.cause]),
    ).not.toMatch(/MRN|Synthetic|Alder/);
    expect(await readTables()).toEqual(before);
  });

  it.each(["authenticated", "anon"] as const)(
    "changes nothing for the %s role",
    async (role) => {
      const before = await readTables();

      const refused = apply(SYNTHETIC, { role });

      await expect(refused).rejects.toMatchObject({ code: "42501" });
      expect(await readTables()).toEqual(before);
    },
  );

  it("refuses a workbook without an accepted row", async () => {
    const before = await readTables();

    const refused = apply({
      master: SYNTHETIC.master.slice(0, 1),
      working: SYNTHETIC.working.slice(0, 1),
    });

    await expect(refused).rejects.toMatchObject({ code: "no_accepted_rows" });
    expect(await readTables()).toEqual(before);
  });

  it("refuses a connection with an open transaction and keeps its pending work", async () => {
    const approval = await review(SYNTHETIC);
    await database.exec("begin");
    await database.exec(
      "insert into public.tags (name, color) values ('Pending', 'red')",
    );

    await expect(apply(SYNTHETIC, { approval })).rejects.toThrow(
      "open transaction",
    );
    await database.exec("commit");

    expect(await queryAll("select name from public.tags")).toEqual([
      { name: "Pending" },
    ]);
    expect(await queryAll("select id from public.contacts")).toEqual([]);
  });
});

describe("preserving what the CRM already holds", () => {
  it("keeps the edits and newer restriction of a contact it matches", async () => {
    await database.exec(`
      insert into public.contacts (id, first_name, last_name, title, email_jsonb, avatar) values
        (901, 'Edited', 'Name', 'Edited title', '[{"email": "edited@example.invalid", "type": "Work"}]', '{}');
      insert into public.contact_sources (source, source_id, contact_id) values ('workbook', 'SYN-0001', 901);
      insert into public.contact_research_edits (contact_id, sales_profile, in_working_cohort, relationship_flags) values
        (901, 'Edited profile', false, '{"known": false}');
      insert into public.contact_restrictions (contact_id, source, reason_code) values (901, 'manual', 'requested');`);
    const readEdits = () =>
      queryAll(`
        select to_jsonb(contact) as contact, to_jsonb(edit) as edit, to_jsonb(restriction) as restriction
        from public.contacts contact
        join public.contact_research_edits edit on edit.contact_id = contact.id
        join public.contact_restrictions restriction on restriction.contact_id = contact.id
        where contact.id = 901`);
    const before = await readEdits();

    await apply(SYNTHETIC);

    expect(before).toHaveLength(1);
    expect(await readEdits()).toEqual(before);
    expect(
      await queryAll(`
        select sales_profile, in_working_cohort, relationship_flags, scores
        from public.contact_research where contact_id = 901`),
    ).toEqual([
      {
        sales_profile: "Edited profile",
        in_working_cohort: false,
        relationship_flags: { known: false },
        scores: { research: 87 },
      },
    ]);
    expect(
      await queryAll(`
        select distinct is_eligible from public.contact_outreach_eligibility where contact_id = 901`),
    ).toEqual([{ is_eligible: false }]);
    expect(
      await queryAll(
        "select outcome from public.crm_import_batch_rows where source_id = 'SYN-0001' and sheet = 'master'",
      ),
    ).toEqual([{ outcome: "matched" }]);
  });

  it("opens no deal, task or outreach draft for a historical touch", async () => {
    const before = await readTables();

    await apply(SUPPRESSED);

    expect(before).toHaveProperty(["public.deals"]);
    expect(before).toHaveProperty(["public.tasks"]);
    expect(before).toHaveProperty(["public.crm_outreach_drafts"]);
    expect(listChanges(before, await readTables())).toEqual(IMPORT_TABLES);
  });
});

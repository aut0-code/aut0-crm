import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PGliteInterface } from "@electric-sql/pglite";
import Papa from "papaparse";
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
import { applyImport, digestExports } from "./apply.ts";
import { previewImport } from "./preview.ts";
import { convertProviderExports } from "./providerExports.ts";

const FIXTURES = path.join(import.meta.dirname, "fixtures/provider-exports");
const SCOPE = { source: "workbook", fixtureRunId: null };
const EXPECTED = { prospects: 6, working: 4, suppressed: 2, missingNpi: 1 };

// The CRM already links SYN-P04 to the practice of SYN-P03.
const LINKED_MEMBER = `
  with practice as (
    insert into public.companies (name, city, state_abbr)
    values ('Fixture Surgical Group', 'Testville', 'MA') returning id
  ), member as (
    insert into public.contacts (first_name, last_name, company_id)
    select 'Synthetic', 'Dogwood', id from practice returning id, company_id
  ), identifier as (
    insert into public.contact_identifiers (contact_id, type, value)
    select id, 'npi', '0000000204' from member
  )
  insert into public.contact_company_memberships (contact_id, company_id, role)
  select id, company_id, 'provider' from member`;

let template: PGliteInterface;
let database: PGliteInterface;
let root: string;

beforeAll(async () => {
  template = await createTestDatabase();
  await template.exec(LINKED_MEMBER);
}, 60_000);

afterAll(() => template.close());

beforeEach(async () => {
  root = mkdtempSync(path.join(tmpdir(), "held-suppression-"));
  database = await template.clone();
}, 30_000);

afterEach(async () => {
  rmSync(root, { recursive: true });
  await database.close();
});

const convertWithSuppressed = (cells: Record<string, string>) => {
  const inputDir = path.join(root, "in");
  const outputDir = path.join(root, "out");
  cpSync(FIXTURES, inputDir, { recursive: true });
  const file = path.join(inputDir, "prospects.csv");
  const { data } = Papa.parse<Record<string, string>>(
    readFileSync(file, "utf8").trim(),
    { header: true },
  );
  const changes: Record<string, Record<string, string>> = {
    "SYN-P04": cells,
    // A Yes that the import accepts, so that there is always something to apply.
    "SYN-P05": { do_not_contact: "Yes" },
  };
  const rows = data.map((row) => ({ ...row, ...changes[row.prospect_id] }));
  writeFileSync(file, Papa.unparse(rows));
  const { resolved } = convertProviderExports({ inputDir, outputDir });
  const paths = {
    master: path.join(outputDir, "master.csv"),
    working: path.join(outputDir, "working.csv"),
  };
  return { accepted: resolved.accepted, paths };
};

const apply = async (paths: { master: string; working: string }) => {
  const input = {
    paths,
    expected: EXPECTED,
    connection: database,
    scope: SCOPE,
  };
  const { decisionDigest } = await previewImport(input);
  await database.exec("set role service_role");
  try {
    await applyImport({
      ...input,
      approval: {
        inputDigest: digestExports(paths),
        decisionDigest,
        approvedBy: "operator-1",
      },
    });
  } finally {
    await database.exec("reset role");
  }
};

const readColleagueChannels = async () => {
  const { rows } = await database.query(`
    select count(*)::int as stored, count(*) filter (where is_eligible)::int as eligible
    from public.contact_outreach_eligibility
    join public.contact_sources using (contact_id)
    where source_id = 'SYN-P03' and scope = 'shared'`);
  return rows[0];
};

const countMemberRestrictions = async () => {
  const { rows } = await database.query<{ count: number }>(`
    select count(*)::int as count
    from public.contact_restrictions
    join public.contact_identifiers using (contact_id)
    where type = 'npi' and value = '0000000204'`);
  return rows[0].count;
};

const WITHOUT_CHANNELS = { phone: "", email: "" };

describe("a Do Not Contact of a person whom the CRM links to a colleague's practice", () => {
  it.each<[string, Record<string, string>]>([
    [
      "no practice and an unreviewed state",
      { group_name: "", state: "Massachusetts" },
    ],
    [
      "no practice and an unreviewed city in another state",
      { group_name: "", city: "Testville 2", state: "NH" },
    ],
    [
      "an unreviewed city in another state",
      { city: "Testville 2", state: "NH" },
    ],
    [
      "an unreviewed state and another city",
      { city: "Elsewhere", state: "Massachusetts" },
    ],
    ["its practice and an unreviewed state", { state: "Massachusetts" }],
  ])(
    "leaves the colleague no eligible channel when its row is held with %s",
    async (_, cells) => {
      const { accepted, paths } = convertWithSuppressed({
        ...WITHOUT_CHANNELS,
        ...cells,
      });

      await apply(paths);

      expect(await readColleagueChannels()).toEqual({ stored: 0, eligible: 0 });
      expect(accepted).toEqual(["SYN-P05"]);
    },
  );

  it.each<[string, Record<string, string>]>([
    ["unchanged", {}],
    ["in a valid other state", { ...WITHOUT_CHANNELS, state: "NH" }],
    ["without a practice", { ...WITHOUT_CHANNELS, group_name: "" }],
  ])("closes the colleague's channels when its row is %s", async (_, cells) => {
    const { accepted, paths } = convertWithSuppressed(cells);

    await apply(paths);

    expect(accepted).toEqual(expect.arrayContaining(["SYN-P03", "SYN-P04"]));
    expect(await countMemberRestrictions()).toBe(1);
    expect(await readColleagueChannels()).toEqual({ stored: 2, eligible: 0 });
  });
});

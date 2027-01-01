import {
  appendFileSync,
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

const PRACTICE = `
  insert into public.companies (name, city, state_abbr)
  values ('Fixture Surgical Group', 'Testville', 'MA')`;

const linkMember = (lastName: string, npi: string) => `
  with member as (
    insert into public.contacts (first_name, last_name, company_id)
    select 'Synthetic', '${lastName}', id from public.companies
    where name = 'Fixture Surgical Group'
    returning id, company_id
  ), identifier as (
    insert into public.contact_identifiers (contact_id, type, value)
    select id, 'npi', '${npi}' from member
  )
  insert into public.contact_company_memberships (contact_id, company_id, role)
  select id, company_id, 'provider' from member`;

const SUPPRESSED_MEMBER = linkMember("Dogwood", "0000000204");

// SYN-P03 as an earlier import of the fixtures stores it.
const COLLEAGUE = `
  ${linkMember("Cedar", "0000000203")};
  insert into public.contact_sources (source, source_id, contact_id)
  select 'workbook', 'SYN-P03', contact_id from public.contact_identifiers
  where value = '0000000203';
  insert into public.contact_channels (company_id, kind, value)
  select id, kind, value from public.companies,
    (values ('phone', '5550103'), ('email', 'group@example.com')) as channel(kind, value)
  where name = 'Fixture Surgical Group'`;

let template: PGliteInterface;
let database: PGliteInterface;
let root: string;

beforeAll(async () => {
  template = await createTestDatabase();
  await template.exec(PRACTICE);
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

// A Yes that the import accepts, so that there is always something to apply.
const OTHER_YES = { "SYN-P05": { do_not_contact: "Yes" } };

const convertWithSuppressed = (
  cells: Record<string, string>,
  {
    others = OTHER_YES,
    firm,
  }: { others?: Record<string, Record<string, string>>; firm?: string } = {},
) => {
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
    ...others,
  };
  const rows = data.map((row) => ({ ...row, ...changes[row.prospect_id] }));
  writeFileSync(file, Papa.unparse(rows));
  if (firm) {
    const links = path.join(inputDir, "prospect_firm_links.csv");
    appendFileSync(links, `SYN-P04,${firm},RCM\n`);
  }
  const { resolved, held } = convertProviderExports({ inputDir, outputDir });
  const paths = {
    master: path.join(outputDir, "master.csv"),
    working: path.join(outputDir, "working.csv"),
  };
  return { accepted: resolved.accepted, held, paths };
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
const UNREVIEWED_NAME = "Synthetic Alder Birch";
const ROW_OF_P04 = 5;

const readRowOfP04 = ({ master }: { master: string }) =>
  Papa.parse<Record<string, string>>(readFileSync(master, "utf8"), {
    header: true,
  }).data.find((row) => row["Prospect ID"] === "SYN-P04");

describe("a Do Not Contact that is held for its text", () => {
  const UNREVIEWED_PLACES: [string, Record<string, string>][] = [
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
  ];

  it.each(UNREVIEWED_PLACES)(
    "closes the channels that its CRM practice already has, with %s",
    async (_, cells) => {
      await database.exec(SUPPRESSED_MEMBER);
      await database.exec(COLLEAGUE);
      const { accepted, held, paths } = convertWithSuppressed({
        ...WITHOUT_CHANNELS,
        ...cells,
      });

      await apply(paths);

      expect(await countMemberRestrictions()).toBe(1);
      expect(await readColleagueChannels()).toEqual({ stored: 2, eligible: 0 });
      expect(accepted).toEqual(["SYN-P04", "SYN-P05"]);
      expect(held).toContainEqual({
        file: "prospects",
        row: ROW_OF_P04,
        codes: ["unreviewed_text"],
      });
    },
  );

  it.each(UNREVIEWED_PLACES)(
    "gives a colleague who is new to the CRM no channel, with %s",
    async (_, cells) => {
      await database.exec(SUPPRESSED_MEMBER);
      const { paths } = convertWithSuppressed({
        ...WITHOUT_CHANNELS,
        ...cells,
      });

      await apply(paths);

      expect(await countMemberRestrictions()).toBe(1);
      expect(await readColleagueChannels()).toEqual({ stored: 0, eligible: 0 });
    },
  );

  it("is written without its practice, place, score and specialty", () => {
    const { paths } = convertWithSuppressed({
      ...WITHOUT_CHANNELS,
      city: "Testville 2",
    });

    const populated = Object.entries(readRowOfP04(paths) ?? {}).filter(
      ([, value]) => value !== "",
    );
    expect(Object.fromEntries(populated)).toEqual({
      "Prospect ID": "SYN-P04",
      "First Name": "Synthetic",
      "Last Name": "Dogwood",
      NPI: "0000000204",
      "Do Not Contact": "Yes",
    });
  });

  it("closes the channels of a reviewed practice that the CRM does not link it to, if only its firm is unreviewed", async () => {
    await database.exec(COLLEAGUE);
    const { paths } = convertWithSuppressed({}, { firm: UNREVIEWED_NAME });

    await apply(paths);

    expect(await countMemberRestrictions()).toBe(1);
    expect(await readColleagueChannels()).toEqual({ stored: 2, eligible: 0 });
    expect(readFileSync(paths.master, "utf8")).not.toContain(UNREVIEWED_NAME);
  });

  it("does not cost the import another Yes whose firm has the name of a waiting practice", async () => {
    await database.exec(SUPPRESSED_MEMBER);
    await database.exec(COLLEAGUE);
    const { accepted } = convertWithSuppressed(
      { ...WITHOUT_CHANNELS, state: "Massachusetts" },
      {
        others: {
          ...OTHER_YES,
          "SYN-P02": { facility_name: "Fixture RCM Partners" },
          "SYN-P08": { do_not_contact: "Yes" },
        },
      },
    );

    expect(accepted).toEqual(["SYN-P04", "SYN-P05", "SYN-P08"]);
  });

  it.each<[string, Record<string, string>, { others?: object }]>([
    [
      "its practice name is unreviewed",
      { ...WITHOUT_CHANNELS, group_name: UNREVIEWED_NAME },
      {},
    ],
    [
      "its place is unreviewed and it has a phone",
      { phone: "555-0199", email: "", state: "Massachusetts" },
      {},
    ],
    [
      "the import accepts no other Yes",
      { ...WITHOUT_CHANNELS, group_name: "", state: "Massachusetts" },
      { others: {} },
    ],
  ])("stops the import if %s", async (_, cells, options) => {
    await database.exec(COLLEAGUE);
    const { accepted, paths } = convertWithSuppressed(
      cells,
      options as Parameters<typeof convertWithSuppressed>[1],
    );

    await expect(apply(paths)).rejects.toMatchObject({
      code: "no_accepted_rows",
    });

    expect(accepted).toEqual([]);
  });
});

describe("a Do Not Contact that the import accepts", () => {
  it.each<[string, Record<string, string>]>([
    ["unchanged", {}],
    ["in a valid other state", { ...WITHOUT_CHANNELS, state: "NH" }],
    ["without a practice", { ...WITHOUT_CHANNELS, group_name: "" }],
  ])("closes the colleague's channels when its row is %s", async (_, cells) => {
    await database.exec(SUPPRESSED_MEMBER);
    const { accepted, paths } = convertWithSuppressed(cells);

    await apply(paths);

    expect(accepted).toEqual(expect.arrayContaining(["SYN-P03", "SYN-P04"]));
    expect(await countMemberRestrictions()).toBe(1);
    expect(await readColleagueChannels()).toEqual({ stored: 2, eligible: 0 });
  });
});

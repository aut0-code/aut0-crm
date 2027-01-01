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

const countBatches = async () => {
  const { rows } = await database.query<{ count: number }>(
    "select count(*)::int as count from public.crm_import_batches",
  );
  return rows[0].count;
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
const ACCEPTED_ON_MAIN = [
  "SYN-P01",
  "SYN-P02",
  "SYN-P03",
  "SYN-P04",
  "SYN-P05",
  "SYN-P08",
];

const readPopulatedRowOfP04 = ({ master }: { master: string }) => {
  const { data } = Papa.parse<Record<string, string>>(
    readFileSync(master, "utf8"),
    { header: true },
  );
  const row = data.find((cells) => cells["Prospect ID"] === "SYN-P04") ?? {};
  return Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== ""),
  );
};

const expectNothingApplied = async (paths: {
  master: string;
  working: string;
}) => {
  const before = await readColleagueChannels();

  await expect(apply(paths)).rejects.toMatchObject({
    code: "no_accepted_rows",
  });

  expect(await countBatches()).toBe(0);
  expect(await countMemberRestrictions()).toBe(0);
  expect(await readColleagueChannels()).toEqual(before);
};

describe("a Do Not Contact that is held for its text", () => {
  const WITHOUT_PRACTICE: [string, Record<string, string>][] = [
    ["an unreviewed state", { state: "Massachusetts" }],
    [
      "an unreviewed city in another state",
      { city: "Testville 2", state: "NH" },
    ],
  ];

  it.each(WITHOUT_PRACTICE)(
    "closes the channels that its CRM practice already has, with no practice and %s",
    async (_, cells) => {
      await database.exec(SUPPRESSED_MEMBER);
      await database.exec(COLLEAGUE);
      const { accepted, held, paths } = convertWithSuppressed({
        ...WITHOUT_CHANNELS,
        group_name: "",
        ...cells,
      });

      await apply(paths);

      expect(await countMemberRestrictions()).toBe(1);
      expect(await readColleagueChannels()).toEqual({ stored: 2, eligible: 0 });
      expect(accepted).toEqual(ACCEPTED_ON_MAIN);
      expect(held).toContainEqual({
        file: "prospects",
        row: ROW_OF_P04,
        codes: ["unreviewed_text"],
      });
    },
  );

  it.each(WITHOUT_PRACTICE)(
    "gives a colleague who is new to the CRM no eligible channel, with no practice and %s",
    async (_, cells) => {
      await database.exec(SUPPRESSED_MEMBER);
      const { paths } = convertWithSuppressed({
        ...WITHOUT_CHANNELS,
        group_name: "",
        ...cells,
      });

      await apply(paths);

      expect(await countMemberRestrictions()).toBe(1);
      expect(await readColleagueChannels()).toEqual({ stored: 2, eligible: 0 });
    },
  );

  it("still links a prospect without a Yes that only the CRM restricts to its practice", async () => {
    await database.exec(COLLEAGUE);
    await database.exec(`
      with restricted as (
        insert into public.contacts (first_name, last_name)
        values ('Synthetic', 'Alder') returning id
      ), identifier as (
        insert into public.contact_identifiers (contact_id, type, value)
        select id, 'npi', '0000000201' from restricted
      )
      insert into public.contact_restrictions (contact_id, source, reason_code)
      select id, 'import', 'source_flag' from restricted`);
    const { paths } = convertWithSuppressed(
      { ...WITHOUT_CHANNELS, group_name: "", state: "Massachusetts" },
      {
        others: {
          ...OTHER_YES,
          "SYN-P01": {
            ...WITHOUT_CHANNELS,
            facility_name: "Fixture Surgical Group",
          },
        },
      },
    );

    await apply(paths);

    expect(await readColleagueChannels()).toEqual({ stored: 2, eligible: 0 });
  });

  it("is written as a person only, if it has no practice and an unreviewed city", () => {
    const { paths } = convertWithSuppressed({
      ...WITHOUT_CHANNELS,
      group_name: "",
      city: "Testville 2",
    });

    expect(readPopulatedRowOfP04(paths)).toEqual({
      "Prospect ID": "SYN-P04",
      "First Name": "Synthetic",
      "Last Name": "Dogwood",
      NPI: "0000000204",
      "Do Not Contact": "Yes",
      "Unreviewed Text Removed": "Yes",
    });
    expect(readFileSync(paths.master, "utf8")).not.toContain("Testville 2");
  });

  it("closes the channels of its reviewed practice, if only its firm is unreviewed", async () => {
    await database.exec(COLLEAGUE);
    const { accepted, paths } = convertWithSuppressed(
      {},
      { firm: UNREVIEWED_NAME },
    );

    await apply(paths);

    expect(await countMemberRestrictions()).toBe(1);
    expect(await readColleagueChannels()).toEqual({ stored: 2, eligible: 0 });
    expect(accepted).toEqual(ACCEPTED_ON_MAIN);
    expect(readPopulatedRowOfP04(paths)).toMatchObject({
      "Practice Name": "Fixture Surgical Group",
      "Practice City": "Testville",
      "Practice State": "MA",
    });
    expect(readFileSync(paths.master, "utf8")).not.toContain(UNREVIEWED_NAME);
  });

  it.each([
    ["state", { city: "Testville", state: "Massachusetts" }],
    ["city", { city: "Testville 2", state: "MA" }],
  ])(
    "stops the import if it is new to a practice that the CRM has with the same unreviewed %s",
    async (_, place) => {
      await database.exec(COLLEAGUE);
      await database.query(
        "update public.companies set city = $1, state_abbr = $2",
        [place.city, place.state],
      );
      const { accepted, paths } = convertWithSuppressed(
        { ...WITHOUT_CHANNELS, ...place },
        { others: { ...OTHER_YES, "SYN-P03": place } },
      );

      await expectNothingApplied(paths);

      expect(accepted).toEqual([]);
    },
  );

  it.each<[string, Record<string, string>]>([
    [
      "an unreviewed city in another state",
      { city: "Testville 2", state: "NH" },
    ],
    [
      "an unreviewed state and another city",
      { city: "Elsewhere", state: "Massachusetts" },
    ],
    ["an unreviewed state", { state: "Massachusetts" }],
    ["an unreviewed practice name", { group_name: UNREVIEWED_NAME }],
  ])("stops the import if it names a practice with %s", async (_, cells) => {
    await database.exec(SUPPRESSED_MEMBER);
    await database.exec(COLLEAGUE);
    const { accepted, paths } = convertWithSuppressed({
      ...WITHOUT_CHANNELS,
      ...cells,
    });

    await expectNothingApplied(paths);

    expect(accepted).toEqual([]);
  });

  it("stops the import if no other Yes is accepted", async () => {
    await database.exec(SUPPRESSED_MEMBER);
    await database.exec(COLLEAGUE);
    const { accepted, paths } = convertWithSuppressed(
      { ...WITHOUT_CHANNELS, group_name: "", state: "Massachusetts" },
      { others: {} },
    );

    await expectNothingApplied(paths);

    expect(accepted).toEqual([]);
  });

  const MOCKSBURY = { city: "Mocksbury", state: "CT" };
  const ONLY_NAMED = { ...WITHOUT_CHANNELS, group_name: "" };
  const LOST_YES = { ...ONLY_NAMED, state: "Massachusetts" };
  const FIRM_PRACTICE = { facility_name: "Fixture RCM Partners", ...MOCKSBURY };
  const SPINE_PRACTICE = {
    facility_name: "Fixture Spine Center",
    ...MOCKSBURY,
  };
  const seedOpenPractice = (name: string) => `
    insert into public.companies (name, city, state_abbr)
    values ('${name}', 'Mocksbury', 'CT');
    insert into public.contact_channels (company_id, kind, value)
    select id, kind, value from public.companies,
      (values ('phone', '5550105'), ('email', 'spine@example.com')) as channel(kind, value)
    where name = '${name}'`;
  const bindId = (sourceId: string, npi: string) => `
    with bound as (
      insert into public.contacts (first_name, last_name)
      values ('Synthetic', 'Bound') returning id
    ), identifier as (
      insert into public.contact_identifiers (contact_id, type, value)
      select id, 'npi', '${npi}' from bound
    )
    insert into public.contact_sources (source, source_id, contact_id)
    select 'workbook', '${sourceId}', id from bound`;

  it.each([
    {
      name: "the only other Yes has a firm that equals its practice",
      practice: FIRM_PRACTICE,
      crm: "",
    },
    {
      name: "the only other Yes has a malformed ID",
      practice: SPINE_PRACTICE,
      id: "SYN P05",
      crm: "",
    },
    {
      name: "the CRM binds the ID of the only other Yes to another NPI",
      practice: SPINE_PRACTICE,
      crm: bindId("SYN-P05", "0000000299"),
    },
    {
      name: "the CRM binds its own ID to another NPI",
      practice: SPINE_PRACTICE,
      crm: bindId("SYN-P04", "0000000299"),
    },
  ])("stops the import if $name", async ({ practice, id, crm }) => {
    await database.exec(seedOpenPractice(practice.facility_name));
    await database.exec(crm);
    const { paths } = convertWithSuppressed(LOST_YES, {
      others: {
        "SYN-P03": { ...ONLY_NAMED, ...practice },
        "SYN-P05": {
          ...practice,
          do_not_contact: "Yes",
          ...(id ? { prospect_id: id } : {}),
        },
      },
    });

    await expectNothingApplied(paths);
  });

  it("closes the channels of the practice of another Yes that the CRM accepts", async () => {
    await database.exec(seedOpenPractice(SPINE_PRACTICE.facility_name));
    await database.exec(bindId("SYN-P05", "0000000205"));
    const { paths } = convertWithSuppressed(LOST_YES, {
      others: {
        "SYN-P03": { ...ONLY_NAMED, ...SPINE_PRACTICE },
        "SYN-P05": { ...SPINE_PRACTICE, do_not_contact: "Yes" },
      },
    });

    await apply(paths);

    expect(await countMemberRestrictions()).toBe(1);
    expect(await readColleagueChannels()).toEqual({ stored: 2, eligible: 0 });
  });

  it("stops the import if the text checks also cost it a prospect without a Yes", async () => {
    await database.exec(SUPPRESSED_MEMBER);
    await database.exec(COLLEAGUE);
    const { accepted, paths } = convertWithSuppressed(
      { ...WITHOUT_CHANNELS, group_name: "", state: "Massachusetts" },
      { others: { ...OTHER_YES, "SYN-P01": { city: "Testville 2" } } },
    );

    await expectNothingApplied(paths);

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
    await database.exec(COLLEAGUE);
    const { accepted, paths } = convertWithSuppressed(cells);

    await apply(paths);

    expect(accepted).toEqual(expect.arrayContaining(["SYN-P03", "SYN-P04"]));
    expect(await countMemberRestrictions()).toBe(1);
    expect(await readColleagueChannels()).toEqual({ stored: 2, eligible: 0 });
  });
});

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import type * as Fs from "node:fs";
import * as fs from "node:fs";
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
  onTestFinished,
  vi,
} from "vitest";
import { z } from "zod";
import { createTestDatabase } from "../../supabase/functions/mcp/testDatabase.ts";
import { applyImport, digestExports } from "./apply.ts";
import { SOURCE_MAPPING } from "./columns.ts";
import syntheticWorkbook from "./fixtures/synthetic.json" with { type: "json" };
import { parseExports } from "./parse.ts";
import { type Connection, previewImport } from "./preview.ts";
import {
  convertProviderExports,
  PROVIDER_EXPORT_MAPPING,
  ProviderExportError,
} from "./providerExports.ts";
import type * as ProviderExportText from "./providerExportText.ts";
import {
  collapseSpaces,
  hasPrivacyReason,
  isSensitiveText,
  namesPatient,
  readSourceReference,
  toResearchKey,
} from "./providerExportText.ts";
import { resolveImport } from "./resolve.ts";

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof Fs>();
  return {
    ...actual,
    closeSync: vi.fn(actual.closeSync),
    linkSync: vi.fn(actual.linkSync),
    lstatSync: vi.fn(actual.lstatSync),
    readFileSync: vi.fn(actual.readFileSync),
    writeFileSync: vi.fn(actual.writeFileSync),
    realpathSync: vi.fn(actual.realpathSync),
  };
});

vi.mock("./providerExportText.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof ProviderExportText>();
  return {
    ...actual,
    readSourceReference: vi.fn(actual.readSourceReference),
  };
});

type FileKey = keyof typeof PROVIDER_EXPORT_MAPPING.files;
type Sheets = Record<FileKey, string[][]>;

const FIXTURES = path.join(import.meta.dirname, "fixtures/provider-exports");
const FILE_KEYS = Object.keys(PROVIDER_EXPORT_MAPPING.files) as FileKey[];
const CANARY = "UNMAPPED-CANARY";

const nameOf = (key: FileKey) => PROVIDER_EXPORT_MAPPING.files[key].filename;

const readFixtures = () =>
  Object.fromEntries(
    FILE_KEYS.map((key) => [
      key,
      Papa.parse<string[]>(
        fs.readFileSync(path.join(FIXTURES, nameOf(key)), "utf8").trim(),
      ).data,
    ]),
  ) as Sheets;

let root: string;
let inputDir: string;
let outputDir: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(tmpdir(), "provider-exports-"));
  inputDir = path.join(root, "in");
  outputDir = path.join(root, "out");
  fs.cpSync(FIXTURES, inputDir, { recursive: true });
});

afterEach(() => {
  fs.rmSync(root, { recursive: true });
});

const writeInput = (key: FileKey, content: string | Uint8Array) =>
  fs.writeFileSync(path.join(inputDir, nameOf(key)), content);

const toCsv = (sheet: string[][], newline = "\n") =>
  Papa.unparse(sheet, { newline });

const convert = (to = outputDir) =>
  convertProviderExports({ inputDir, outputDir: to });

const convertSheets = (sheets: Partial<Sheets>) => {
  for (const [key, sheet] of Object.entries(sheets)) {
    writeInput(key as FileKey, toCsv(sheet));
  }
  return convert();
};

const readOutput = (name: "master" | "working", from = outputDir) =>
  fs.readFileSync(path.join(from, `${name}.csv`), "utf8");

const readRecords = (name: "master" | "working") =>
  Papa.parse<Record<string, string>>(readOutput(name).trim(), { header: true })
    .data;

const withCells = (sheet: string[][], row: number, cells: object) =>
  sheet.map((values, index) =>
    index === row
      ? values.map((value, column) =>
          Object.hasOwn(cells, sheet[0][column])
            ? cells[sheet[0][column] as keyof typeof cells]
            : value,
        )
      : values,
  );

const withoutSources = (sheet: string[][]) =>
  sheet.map((cells, row) =>
    row === 0 ? cells : withCells(sheet, row, { research_source: "" })[row],
  );

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

const readAccepted = () =>
  resolveImport(
    parseExports({
      master: path.join(outputDir, "master.csv"),
      working: path.join(outputDir, "working.csv"),
    }),
    { contacts: [], companies: [] },
  ).accepted.map(({ sourceId }) => sourceId);

const runCli = (from = inputDir, to = outputDir) =>
  spawnSync(process.execPath, ["scripts/import/providerExports.ts", from, to], {
    cwd: path.join(import.meta.dirname, "../.."),
    encoding: "utf8",
  });

const readOutputs = () => readOutput("master") + readOutput("working");

const catchError = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return error as ProviderExportError;
  }
  throw new Error("Expected a refusal");
};

const FIXTURE_EXCEPTIONS = {
  prospects: {
    ambiguous_name: 1,
    "excluded_value:notes": 1,
    quarantined: 1,
    summary_pending_review: 1,
  },
  working: {
    held_prospect: 1,
    orphan_row: 1,
    undated_outreach: 2,
  },
  profiles: { orphan_row: 1, unlinked_source: 2 },
  firmLinks: { orphan_row: 1 },
  npiQuarantine: { "excluded_value:quarantine_reason": 1 },
};

describe("i1-format", () => {
  it("converts the synthetic exports through the real parser and resolver", () => {
    const before = FILE_KEYS.map((key) =>
      fs.readFileSync(path.join(inputDir, nameOf(key)), "utf8"),
    );

    const result = convert();

    expect(result).toMatchObject({ mappingVersion: 2, canonicalVersion: 1 });
    expect(result.resolved.accepted).toEqual([
      "SYN-P01",
      "SYN-P02",
      "SYN-P03",
      "SYN-P04",
      "SYN-P05",
      "SYN-P08",
    ]);
    expect(result.resolved.working).toEqual([
      { sourceId: "SYN-P01", workingPriority: 2 },
      { sourceId: "SYN-P03", workingPriority: 1 },
      { sourceId: "SYN-P05", workingPriority: 3 },
    ]);
    expect(result.resolved.counts).toMatchObject({
      master: { accepted: 6, rejected: 1 },
      working: { accepted: 3, rejected: 1 },
    });
    const { rejectedByReason } = result.resolved.counts;
    expect(
      Object.entries(rejectedByReason).filter(([, count]) => count > 0),
    ).toEqual([
      ["duplicate_row", 1],
      ["unmatched_source_id", 1],
    ]);
    expect(result.exceptions).toEqual(FIXTURE_EXCEPTIONS);
    expect(result.held).toEqual([
      { file: "prospects", row: 7, codes: ["ambiguous_name"] },
      { file: "prospects", row: 8, codes: ["quarantined"] },
      { file: "working", row: 5, codes: ["held_prospect"] },
    ]);
    expect(result.review).toEqual([
      { file: "working", row: 2, codes: ["undated_outreach"] },
      { file: "working", row: 3, codes: ["undated_outreach"] },
      { file: "profiles", row: 2, codes: ["unlinked_source"] },
      { file: "profiles", row: 3, codes: ["unlinked_source"] },
    ]);
    expect(
      FILE_KEYS.map((key) =>
        fs.readFileSync(path.join(inputDir, nameOf(key)), "utf8"),
      ),
    ).toEqual(before);
  });

  it("writes canonical headers and keeps each source value in its own field", () => {
    convert();

    for (const name of ["master", "working"] as const) {
      expect(readOutput(name).split("\n")[0].split(",")).toEqual(
        SOURCE_MAPPING[name].map(({ header }) => header),
      );
    }
    const master = readRecords("master");
    expect(master[0]).toEqual({
      "Prospect ID": "SYN-P01",
      "First Name": "Synthetic",
      "Last Name": "Alder",
      NPI: "0000000201",
      "Practice Name": "Fixture Solo Clinic",
      "Practice City": "Testville",
      "Practice State": "MA",
      "Practice Zip": "",
      "Direct Email": "",
      "Direct Phone": "",
      "Practice Email": "solo@example.com",
      "Practice Phone": "555-0101",
      Specialty: "Surgery",
      "Research Score": "91",
      "Sales Profile": "",
      "Research Source":
        "Synthetic directory | Synthetic registry | Synthetic survey",
      "RCM Firm": "",
      "Known Relationship": "",
      "Do Not Contact": "No",
      "Last Outreach Date": "",
      "Last Outreach Channel": "",
      "Last Outreach Outcome": "",
    });
    expect(master[1]).toMatchObject({ NPI: "", "Do Not Contact": "" });
    expect(master[2]).toMatchObject({ "Known Relationship": "Yes" });
    expect(master[3]).toMatchObject({
      "Practice Name": "Fixture Surgical Group",
      "Do Not Contact": "Yes",
    });
    expect(master[4]).toMatchObject({
      "RCM Firm": "Fixture RCM Partners",
      "Known Relationship": "No",
    });
  });

  it("a repeated run yields identical outputs and results", () => {
    const again = path.join(root, "again");

    const first = convert();
    const second = convert(again);

    expect(second).toEqual(first);
    expect(readOutput("master", again)).toBe(readOutput("master"));
    expect(readOutput("working", again)).toBe(readOutput("working"));
  });

  it.each([
    ["LF", "\n"],
    ["CRLF", "\r\n"],
  ])(
    "reordered rows, reordered columns, padding and %s yield identical results",
    (_, newline) => {
      const again = path.join(root, "again");
      const first = convert();
      for (const [key, [headers, ...rows]] of Object.entries(readFixtures())) {
        const sheet = [headers, ...rows.toReversed()].map((cells) =>
          cells.toReversed().map((cell) => ` ${cell}  `),
        );
        writeInput(key as FileKey, toCsv(sheet, newline));
      }

      const second = convert(again);

      expect(second.resolved).toEqual(first.resolved);
      expect(second.exceptions).toEqual(first.exceptions);
      expect(readOutput("master", again)).toBe(readOutput("master"));
      expect(readOutput("working", again)).toBe(readOutput("working"));
    },
  );

  describe.each(FILE_KEYS)("a defective %s file", (key) => {
    const encode = (sheet: string[][]) => Buffer.from(toCsv(sheet));
    const defects: [string, string, (sheet: string[][]) => Uint8Array][] = [
      [
        "a missing header",
        "missing_column",
        (sheet) => encode(sheet.map((cells) => cells.slice(1))),
      ],
      [
        "a duplicate header",
        "duplicate_column",
        (sheet) => encode(sheet.map((cells) => [...cells, cells[0]])),
      ],
      [
        "an unknown populated column",
        "unknown_column",
        (sheet) =>
          encode(sheet.map((cells, row) => [...cells, row ? CANARY : "Extra"])),
      ],
      [
        "a populated column without a header",
        "unknown_column",
        (sheet) =>
          encode(sheet.map((cells, row) => [...cells, row ? CANARY : ""])),
      ],
      [
        "a stray cell past the header row",
        "unknown_column",
        (sheet) =>
          encode(
            sheet.map((cells, row) => (row === 1 ? [...cells, CANARY] : cells)),
          ),
      ],
      [
        "bad encoding",
        "invalid_encoding",
        (sheet) => Buffer.concat([encode(sheet), Buffer.from([0xff])]),
      ],
      [
        "an unclosed quote",
        "malformed_csv",
        (sheet) => Buffer.concat([encode(sheet), Buffer.from(`\n"${CANARY}`)]),
      ],
      [
        "a quote inside an unquoted cell",
        "malformed_csv",
        (sheet) =>
          Buffer.concat([encode(sheet), Buffer.from(`\nx "${CANARY}, y"`)]),
      ],
      [
        "text after a closing quote",
        "malformed_csv",
        (sheet) =>
          Buffer.concat([encode(sheet), Buffer.from(`\n"${CANARY}" y,`)]),
      ],
      [
        "a row that ends before the last column",
        "uneven_row",
        (sheet) =>
          encode(
            sheet.map((cells, row) =>
              row === 1 ? [CANARY, ...cells.slice(2)] : cells,
            ),
          ),
      ],
      [
        "a row with a blank cell past the header row",
        "uneven_row",
        (sheet) =>
          encode(
            sheet.map((cells, row) => (row === 1 ? [...cells, ""] : cells)),
          ),
      ],
      ["no content", "missing_column", () => Buffer.from("")],
    ];

    it.each(defects)("is refused for %s", (_, code, corrupt) => {
      writeInput(key, corrupt(readFixtures()[key]));

      const error = catchError(convert);

      expect(error).toBeInstanceOf(ProviderExportError);
      expect(error).toMatchObject({ code, file: nameOf(key) });
      expect(error.message).not.toContain(CANARY);
      expect(fs.existsSync(outputDir)).toBe(false);
    });

    it("is refused when it is absent", () => {
      fs.rmSync(path.join(inputDir, nameOf(key)));

      expect(catchError(convert)).toMatchObject({
        code: "unreadable_file",
        file: nameOf(key),
      });
      expect(fs.existsSync(outputDir)).toBe(false);
    });
  });

  it("ignores a blank unknown column", () => {
    const { prospects } = readFixtures();

    const result = convertSheets({
      prospects: prospects.map((cells) => [...cells, " "]),
    });

    expect(result.exceptions).toEqual(FIXTURE_EXCEPTIONS);
    expect(result.resolved.accepted).toHaveLength(6);
  });

  it("reads a row that leaves out only a blank unknown column", () => {
    const [headers, ...rows] = readFixtures().prospects;

    const result = convertSheets({ prospects: [[...headers, ""], ...rows] });

    expect(result.exceptions).toEqual(FIXTURE_EXCEPTIONS);
    expect(result.resolved.accepted).toHaveLength(6);
  });

  it("does not lose a suppression flag to a missing comma", () => {
    const last = ["notes", "research_source", "do_not_contact"];
    const [headers, ...rows] = readFixtures().prospects;
    const order = [...headers.filter((name) => !last.includes(name)), ...last];
    const reordered = [headers, ...rows].map((cells) =>
      order.map((name) => cells[headers.indexOf(name)]),
    );
    const intact = toCsv(
      withCells(reordered, 4, { notes: "", research_source: "" }),
    );
    writeInput("prospects", intact);
    convert();
    expect(readRecords("master")[3]).toMatchObject({
      "Prospect ID": "SYN-P04",
      "Research Source": "",
      "Do Not Contact": "Yes",
    });

    writeInput("prospects", intact.replace(/,,,Yes$/m, ",,Yes"));

    expect(catchError(() => convert(path.join(root, "again"))).message).toBe(
      "uneven_row in prospects.csv, row 5",
    );
  });

  it("names the record of a stray quote after a quoted line break", () => {
    writeInput(
      "profiles",
      [
        "prospect_id,profile_summary,research_source",
        'SYN-P01,"Two\nlines",',
        'SYN-P02,Synthetic profile says "east, west"',
      ].join("\n"),
    );

    expect(catchError(convert).message).toBe(
      "malformed_csv in sales_profiles.csv, row 3",
    );
  });

  it("keeps escaped quotes, commas and line breaks of a quoted cell", () => {
    writeInput(
      "profiles",
      [
        '"prospect_id","profile_summary",research_source',
        'SYN-P01,"""East"", says ""west, or\nnorth""" ,""',
        'SYN-P02,"",',
      ].join("\r\n"),
    );

    expect(convert().summaryPendingReview).toEqual([
      {
        prospectId: "SYN-P01",
        field: "profile_summary",
        digest: sha256('"East", says "west, or north"'),
      },
    ]);
  });

  it("reads every row of a file that mixes line endings", () => {
    const [first, ...rest] = toCsv(readFixtures().prospects).split("\n");
    writeInput("prospects", `${first}\r\n${rest.join("\n")}`);

    expect(convert().exceptions).toEqual(FIXTURE_EXCEPTIONS);
  });

  it("rejects an orphan working ID in the real resolver and never accepts it", () => {
    const result = convertSheets({
      working: [readFixtures().working[0], ["SYN-P99", "1", "", "Yes"]],
    });

    expect(result.resolved.working).toEqual([]);
    expect(result.resolved.accepted).not.toContain("SYN-P99");
    expect(result.resolved.counts.rejectedByReason.unmatched_source_id).toBe(1);
    expect(result.exceptions.working).toEqual({ orphan_row: 1 });
  });

  it.each(FILE_KEYS)("counts a row without a key in %s", (key) => {
    const sheet = readFixtures()[key];
    const keyless = sheet[0].map((header) =>
      ["prospect_id", "npi"].includes(header) ? "" : "Unkeyed",
    );

    const result = convertSheets({ [key]: [...sheet, keyless] });

    expect(result.exceptions[key]).toMatchObject({ missing_key: 1 });
    expect(result.resolved.accepted).toHaveLength(6);
  });

  it("leaves a malformed value for the real parser to reject", () => {
    const result = convertSheets({
      prospects: withCells(readFixtures().prospects, 1, {
        do_not_contact: "maybe",
      }),
    });

    expect(result.resolved.counts.rejectedByReason).toMatchObject({
      malformed_value: 1,
      quarantined_prospect: 1,
    });
    expect(result.resolved.accepted).not.toContain("SYN-P01");
  });

  describe("holds a prospect and its working rows", () => {
    const { prospects, firmLinks, working, npiQuarantine } = readFixtures();
    const setProspect = (cells: object) => ({
      prospects: withCells(prospects, 1, cells),
    });

    it.each<[string, string, Partial<Sheets>]>([
      ["a blank name", "ambiguous_name", setProspect({ provider_name: "" })],
      [
        "a name with the family name first",
        "ambiguous_name",
        setProspect({ provider_name: "Alder, Synthetic" }),
      ],
      [
        "a title in place of a given name",
        "ambiguous_name",
        setProspect({ provider_name: "Dr. Alder" }),
      ],
      [
        "a credential in place of a family name",
        "ambiguous_name",
        setProspect({ provider_name: "Alder MD" }),
      ],
      ...[
        "Alder RN",
        "Alder NP",
        "Alder PA-C",
        "Alder FNP-BC",
        "Alder crna",
        "Alder PharmD",
        "Alder MA",
        "RN Alder",
      ].map((name): [string, string, Partial<Sheets>] => [
        `the credential in ${name}`,
        "ambiguous_name",
        setProspect({ provider_name: name }),
      ]),
      ...[
        "Not Provided",
        "not-provided unknown",
        "Unknown Alder",
        "No Name",
        "NA NA",
        "Provider Pending",
        "First Last",
        "Fixture LLC",
        "Fixture Clinic",
        "Testville Radiology",
        "Fixture-Alder Associates",
      ].map((name): [string, string, Partial<Sheets>] => [
        `the placeholder or entity ${name} without an NPI`,
        "ambiguous_name",
        setProspect({ provider_name: name, npi: "" }),
      ]),
      [
        "a facility and a group that differ",
        "ambiguous_practice",
        setProspect({ group_name: "Fixture Surgical Group" }),
      ],
      [
        "two RCM firms",
        "multiple_facts",
        {
          firmLinks: [
            ...firmLinks,
            ["SYN-P01", "Fixture RCM Partners", "RCM"],
            ["SYN-P01", "Fixture RCM Associates", "RCM"],
          ],
        },
      ],
      [
        "two answers about the relationship",
        "multiple_facts",
        {
          working: [
            ...working,
            ["SYN-P01", "2", "", "Yes"],
            ["SYN-P01", "2", "", "No"],
          ],
        },
      ],
      [
        "a link that is not an RCM relationship",
        "unrepresentable_link",
        {
          firmLinks: [...firmLinks, ["SYN-P01", "Fixture Owner", "Ownership"]],
        },
      ],
      [
        "an RCM link that names no firm",
        "unrepresentable_link",
        { firmLinks: [...firmLinks, ["SYN-P01", "", "RCM"]] },
      ],
      [
        "a quarantined ID",
        "quarantined",
        { npiQuarantine: [...npiQuarantine, ["SYN-P01", "", ""]] },
      ],
      [
        "a quarantined NPI in another format",
        "quarantined",
        { npiQuarantine: [...npiQuarantine, ["", "0000-000-201", ""]] },
      ],
      [
        "an NPI that a held prospect also claims",
        "shared_npi",
        setProspect({ npi: "0000000206" }),
      ],
    ])("for %s", (_, code, sheets) => {
      const result = convertSheets(sheets);

      expect(result.held).toContainEqual({
        file: "prospects",
        row: 2,
        codes: [code],
      });
      expect(result.held).toContainEqual({
        file: "working",
        row: 3,
        codes: ["held_prospect"],
      });
      expect(result.resolved.accepted).not.toContain("SYN-P01");
      expect(readOutput("master")).not.toContain("SYN-P01");
      expect(readOutput("working")).not.toContain("SYN-P01");
    });

    it("for every row of a duplicated ID when one of them is ambiguous", () => {
      const result = convertSheets({
        prospects: withCells(prospects, 8, { provider_name: "Synthetic" }),
      });

      expect(result.held.filter(({ row }) => row === 9 || row === 10)).toEqual([
        { file: "prospects", row: 9, codes: ["ambiguous_name"] },
        { file: "prospects", row: 10, codes: ["ambiguous_name"] },
      ]);
      expect(result.resolved.accepted).not.toContain("SYN-P08");
    });
  });

  it.each([
    "Synthetic Ma",
    "Synthetic Alder-Birch",
    "Rna Npata",
    "Synthetic Null",
    "Synthetic Na",
    "Notley Grouper",
  ])("accepts the plain name %s", (name) => {
    const result = convertSheets({
      prospects: withCells(readFixtures().prospects, 1, {
        provider_name: name,
      }),
    });

    expect(result.resolved.accepted).toContain("SYN-P01");
  });

  describe("a practice name that a held prospect also has", () => {
    const [headers] = readFixtures().prospects;
    const toProspect = (
      id: string,
      facility_name: string,
      city: string,
      cells: Record<string, string> = {},
    ) => {
      const values: Record<string, string> = {
        prospect_id: id,
        provider_name: "Synthetic Person",
        facility_name,
        city,
        state: "MA",
        ...cells,
      };
      return headers.map((header) => values[header] ?? "");
    };
    const convertPeople = (
      people: string[][],
      links: string[][],
      quarantined: string[],
    ) =>
      convertSheets({
        prospects: [headers, ...people],
        working: [
          readFixtures().working[0],
          ...people.map(([id], index) => [id, `${index + 1}`, "", ""]),
        ],
        profiles: [readFixtures().profiles[0]],
        firmLinks: [
          readFixtures().firmLinks[0],
          ...links.map(([id, firm]) => [id, firm, "RCM"]),
        ],
        npiQuarantine: [
          readFixtures().npiQuarantine[0],
          ...quarantined.map((id) => [id, "", ""]),
        ],
      });
    const north = toProspect("SYN-A", "Fixture Firm", "North");
    const south = toProspect("SYN-B", "Fixture Firm", "South");
    const linked = toProspect("SYN-C", "Separate Clinic", "West");
    const link = ["SYN-C", "Fixture Firm"];

    it("leaves a firm at two visible places for the real resolver to reject", () => {
      const result = convertPeople([north, south, linked], [link], []);

      expect(result.resolved.accepted).toEqual(["SYN-A", "SYN-B"]);
      expect(result.resolved.counts.rejectedByReason.ambiguous_rcm_firm).toBe(
        1,
      );
    });

    it("holds the prospect whose firm may be at the held place", () => {
      const result = convertPeople([north, south, linked], [link], ["SYN-B"]);

      expect(result.resolved.accepted).toEqual(["SYN-A"]);
      expect(result.resolved.working).toEqual([
        { sourceId: "SYN-A", workingPriority: 1 },
      ]);
      expect(result.held).toEqual([
        { file: "prospects", row: 3, codes: ["quarantined"] },
        { file: "prospects", row: 4, codes: ["held_namesake"] },
        { file: "working", row: 3, codes: ["held_prospect"] },
        { file: "working", row: 4, codes: ["held_prospect"] },
      ]);
    });

    it.each<[string, string[][], string[][]]>([
      [
        "the held practice has no city",
        [north, toProspect("SYN-B", "fixture firm", ""), linked],
        [link],
      ],
      [
        "only the held prospect has a practice of that name",
        [south, linked],
        [link],
      ],
      [
        "the held name is one of two that differ",
        [
          north,
          toProspect("SYN-B", "Other Clinic", "South", {
            group_name: "Fixture Firm",
          }),
          linked,
        ],
        [link],
      ],
      [
        "its own practice has no city",
        [south, toProspect("SYN-C", "Fixture Firm", "")],
        [],
      ],
      [
        "it depends on a prospect held for the same reason",
        [
          north,
          south,
          toProspect("SYN-D", "Separate Clinic", "East"),
          toProspect("SYN-E", "Separate Clinic", "West"),
          toProspect("SYN-C", "Third Clinic", "West"),
        ],
        [
          ["SYN-D", "Fixture Firm"],
          ["SYN-C", "Separate Clinic"],
        ],
      ],
    ])("holds the prospect when %s", (_, people, links) => {
      const result = convertPeople(people, links, ["SYN-B"]);

      expect(result.held).toContainEqual({
        file: "prospects",
        row: people.length + 1,
        codes: ["held_namesake"],
      });
      expect(result.resolved.accepted).not.toContain("SYN-C");
    });

    it("accepts the prospect when a kept one confirms the held place", () => {
      const colleague = toProspect("SYN-B", "Fixture Firm", "North");

      const result = convertPeople(
        [north, colleague, linked],
        [link],
        ["SYN-B"],
      );

      expect(result.resolved.accepted).toEqual(["SYN-A", "SYN-C"]);
    });

    it("accepts a colleague whose own practice has a city and state", () => {
      const result = convertPeople([north, south], [], ["SYN-B"]);

      expect(result.resolved.accepted).toEqual(["SYN-A"]);
    });
  });

  it("keeps a fact that is repeated for one ID", () => {
    const { profiles, firmLinks } = readFixtures();

    const result = convertSheets({
      profiles: [...profiles, profiles[1]],
      firmLinks: [...firmLinks, ["SYN-P05", "fixture rcm partners", "rcm"]],
    });

    expect(result.resolved.accepted).toHaveLength(6);
  });

  it("refuses to replace the output of an earlier run", () => {
    convert();
    const earlier = readOutput("master");
    writeInput("prospects", toCsv(readFixtures().prospects.slice(0, 2)));

    expect(catchError(convert)).toMatchObject({
      code: "output_exists",
      file: "master.csv",
    });
    expect(readOutput("master")).toBe(earlier);
  });

  it("writes nothing next to a dangling link, and succeeds once the link is gone", () => {
    const clean = path.join(root, "clean");
    const expected = convert(clean);
    fs.mkdirSync(outputDir);
    const link = path.join(outputDir, "working.csv");
    fs.symlinkSync(path.join(root, "absent.csv"), link);

    const error = catchError(convert);

    expect(error.message).toBe("unwritable_output in working.csv");
    expect(fs.readdirSync(outputDir)).toEqual(["working.csv"]);
    fs.rmSync(link);
    expect(convert()).toEqual(expected);
    expect(readOutput("master")).toBe(readOutput("master", clean));
    expect(readOutput("working")).toBe(readOutput("working", clean));
  });

  it.each([
    ["master.csv", 0],
    ["working.csv", 1],
  ])(
    "removes its own files when writing %s fails, and succeeds on a retry",
    async (name, earlierWrites) => {
      const { writeFileSync } = await vi.importActual<typeof Fs>("node:fs");
      const write = vi.mocked(fs.writeFileSync);
      for (let count = 0; count < earlierWrites; count += 1) {
        write.mockImplementationOnce(writeFileSync);
      }
      write.mockImplementationOnce((file) => {
        writeFileSync(file, "Prospect");
        throw new Error("ENOSPC");
      });

      const error = catchError(convert);

      expect(error.message).toBe(`unwritable_output in ${name}`);
      expect(fs.readdirSync(outputDir)).toEqual([]);
      expect(convert().resolved.accepted).toHaveLength(6);
    },
  );

  it("keeps a file that another process creates before the second write", async () => {
    const { writeFileSync } = await vi.importActual<typeof Fs>("node:fs");
    const other = path.join(outputDir, "working.csv");
    vi.mocked(fs.writeFileSync).mockImplementationOnce(
      (file, text, options) => {
        writeFileSync(file, text, options);
        writeFileSync(other, "theirs");
      },
    );

    const error = catchError(convert);

    expect(error.message).toBe("unwritable_output in working.csv");
    expect(fs.readdirSync(outputDir)).toEqual(["working.csv"]);
    expect(fs.readFileSync(other, "utf8")).toBe("theirs");
  });

  it("keeps both files when another process replaces the first and creates the second", async () => {
    const { writeFileSync } = await vi.importActual<typeof Fs>("node:fs");
    const replacement = path.join(root, "replacement.csv");
    vi.mocked(fs.writeFileSync).mockImplementationOnce(
      (file, text, options) => {
        writeFileSync(file, text, options);
        writeFileSync(replacement, "other master");
        fs.renameSync(replacement, path.join(outputDir, "master.csv"));
        writeFileSync(path.join(outputDir, "working.csv"), "theirs");
      },
    );

    const error = catchError(convert);

    expect(error.message).toBe("unwritable_output in master.csv");
    expect(readOutput("master")).toBe("other master");
    expect(readOutput("working")).toBe("theirs");
  });

  it.each([
    ["master.csv", 0],
    ["working.csv", 1],
  ])(
    "keeps only the replacement when %s is replaced before its write fails",
    async (name, earlierWrites) => {
      const { writeFileSync } = await vi.importActual<typeof Fs>("node:fs");
      const replacement = path.join(root, "replacement.csv");
      const write = vi.mocked(fs.writeFileSync);
      for (let count = 0; count < earlierWrites; count += 1) {
        write.mockImplementationOnce(writeFileSync);
      }
      write.mockImplementationOnce(() => {
        writeFileSync(replacement, "theirs");
        fs.renameSync(replacement, path.join(outputDir, name));
        throw new Error("ENOSPC");
      });

      const error = catchError(convert);

      expect(error.message).toBe(`unwritable_output in ${name}`);
      expect(fs.readdirSync(outputDir)).toEqual([name]);
      expect(fs.readFileSync(path.join(outputDir, name), "utf8")).toBe(
        "theirs",
      );
    },
  );

  const replaceFile = (file: string, text: string) => {
    const replacement = path.join(root, "replacement.csv");
    fs.writeFileSync(replacement, text);
    fs.renameSync(replacement, file);
  };

  /** Another process creates working.csv, then replaces master.csv just after it was checked. */
  const replaceMasterDuringRemoval = async () => {
    const { lstatSync, writeFileSync } =
      await vi.importActual<typeof Fs>("node:fs");
    const master = path.join(outputDir, "master.csv");
    const replace = vi.fn(() => replaceFile(master, "other master"));
    vi.mocked(fs.writeFileSync).mockImplementationOnce((file, text) => {
      writeFileSync(file, text);
      writeFileSync(path.join(outputDir, "working.csv"), "theirs");
    });
    vi.mocked(fs.lstatSync).mockImplementation(((file, options) => {
      const stats = lstatSync(file, options);
      if (file === master && stats && replace.mock.calls.length === 0) {
        replace();
      }
      return stats;
    }) as typeof fs.lstatSync);
    onTestFinished(() => {
      vi.mocked(fs.lstatSync).mockImplementation(lstatSync);
    });
    return replace;
  };

  it("keeps both files when another process replaces the first while it is being removed", async () => {
    const replace = await replaceMasterDuringRemoval();

    const error = catchError(convert);

    expect(replace).toHaveBeenCalledOnce();
    expect(error.message).toBe("unwritable_output in working.csv");
    expect(fs.readdirSync(outputDir)).toEqual(["master.csv", "working.csv"]);
    expect(readOutput("master")).toBe("other master");
    expect(readOutput("working")).toBe("theirs");
  });

  it("deletes no file when a third one takes the place of the replacement", async () => {
    const { linkSync, writeFileSync } =
      await vi.importActual<typeof Fs>("node:fs");
    await replaceMasterDuringRemoval();
    vi.mocked(fs.linkSync)
      .mockImplementationOnce(linkSync)
      .mockImplementationOnce(linkSync)
      .mockImplementationOnce((from, to) => {
        writeFileSync(to, "third master");
        linkSync(from, to);
      });
    const warn = vi.spyOn(process, "emitWarning").mockReturnValue();
    onTestFinished(() => warn.mockRestore());

    const error = catchError(convert);

    expect(error.message).toBe("unwritable_output in working.csv");
    const [kept, ...outputs] = fs.readdirSync(outputDir).toSorted();
    expect(outputs).toEqual(["master.csv", "working.csv"]);
    expect(readOutput("master")).toBe("third master");
    expect(readOutput("working")).toBe("theirs");
    expect(fs.readFileSync(path.join(outputDir, kept, "taken"), "utf8")).toBe(
      "other master",
    );
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0][0]).toContain(kept);
    expect(warn.mock.calls[0][0]).not.toContain(root);
  });

  describe("with an evidence file", () => {
    let evidenceDir: string;
    let evidenceFile: string;

    beforeEach(() => {
      evidenceDir = path.join(root, "evidence");
      evidenceFile = path.join(evidenceDir, "evidence.json");
      fs.mkdirSync(evidenceDir);
    });

    const convertWithEvidence = () =>
      convertProviderExports({ inputDir, outputDir, evidenceFile });

    it.each([1, 2, 3])(
      "leaves no output when close number %i fails, and succeeds on a retry",
      async (failing) => {
        const { closeSync } = await vi.importActual<typeof Fs>("node:fs");
        const close = vi.mocked(fs.closeSync);
        for (let count = 1; count < failing; count += 1) {
          close.mockImplementationOnce(closeSync);
        }
        close.mockImplementationOnce((handle) => {
          closeSync(handle);
          throw new Error("ENOSPC");
        });

        const error = catchError(convertWithEvidence);

        expect(error.message).toMatch(/^unwritable_output in /);
        expect(fs.readdirSync(outputDir)).toEqual([]);
        expect(fs.readdirSync(evidenceDir)).toEqual([]);
        expect(convertWithEvidence().resolved.accepted).toHaveLength(6);
      },
    );

    it("leaves no output when another process creates the evidence file, and succeeds on a retry", async () => {
      const { writeFileSync } = await vi.importActual<typeof Fs>("node:fs");
      vi.mocked(fs.writeFileSync).mockImplementationOnce((file, text) => {
        writeFileSync(file, text);
        writeFileSync(evidenceFile, "theirs");
      });

      const error = catchError(convertWithEvidence);

      expect(error.message).toBe("unwritable_output in the evidence file");
      expect(fs.readdirSync(outputDir)).toEqual([]);
      expect(fs.readFileSync(evidenceFile, "utf8")).toBe("theirs");
      fs.rmSync(evidenceFile);
      expect(convertWithEvidence().resolved.accepted).toHaveLength(6);
    });
  });

  it("refuses an input that is edited during the run", async () => {
    const { readFileSync } = await vi.importActual<typeof Fs>("node:fs");
    vi.mocked(fs.readFileSync).mockImplementationOnce(((file: string) => {
      const bytes = readFileSync(file);
      fs.appendFileSync(file, "\n");
      return bytes;
    }) as typeof fs.readFileSync);

    expect(catchError(convert)).toMatchObject({
      code: "input_changed",
      file: "prospects.csv",
    });
    expect(fs.existsSync(outputDir)).toBe(false);
  });

  describe("the documented command", () => {
    const run = (...args: string[]) =>
      spawnSync(
        process.execPath,
        ["scripts/import/providerExports.ts", ...args],
        {
          cwd: path.join(import.meta.dirname, "../.."),
          encoding: "utf8",
        },
      );

    it("converts the fixtures and prints only versions, digests, counts and positions", () => {
      const { status, stdout } = run(FIXTURES, outputDir);

      expect(status).toBe(0);
      expect(JSON.parse(stdout)).toMatchObject({
        mappingVersion: 2,
        exceptions: FIXTURE_EXCEPTIONS,
        counts: {
          master: { accepted: 6, rejected: 1 },
          working: { accepted: 3, rejected: 1 },
        },
      });
      expect(JSON.parse(stdout)).not.toHaveProperty("review");
      expect(stdout).not.toMatch(/SYN-P|CANARY|Fixture|@example/);
      expect(readRecords("master")).toHaveLength(7);
    });

    it("exits 1 with the code, file and column of a refusal", () => {
      const { prospects } = readFixtures();
      writeInput(
        "prospects",
        toCsv(prospects.map((cells, row) => [...cells, row ? CANARY : ""])),
      );

      const { status, stdout, stderr } = run(inputDir, outputDir);

      expect(status).toBe(1);
      expect(stdout).toBe("");
      expect(stderr).toBe("unknown_column in prospects.csv, column 15\n");
    });

    it.each([
      ["a directory is missing", () => [FIXTURES]],
      ["the evidence file is blank", () => [FIXTURES, outputDir, ""]],
    ])("exits 1 with its usage when %s", (_, listArgs) => {
      const { status, stderr } = run(...listArgs());

      expect(status).toBe(1);
      expect(stderr).toContain("Usage:");
      expect(fs.existsSync(outputDir)).toBe(false);
    });
  });
});

describe("i1-identity", () => {
  it("never presents a source phone or email as a direct channel", () => {
    const { prospects } = readFixtures();

    convert();

    const master = readRecords("master");
    expect(master).toHaveLength(7);
    for (const record of master) {
      const source = prospects.find(([id]) => id === record["Prospect ID"]);
      expect(record).toMatchObject({
        "Direct Email": "",
        "Direct Phone": "",
        "Practice Phone": source?.[prospects[0].indexOf("phone")],
        "Practice Email": source?.[prospects[0].indexOf("email")],
      });
    }
  });

  it("keeps two people apart who share the channels of one practice", () => {
    const { resolved } = convert();

    const colleagues = readRecords("master").filter(
      (record) => record["Practice Name"] === "Fixture Surgical Group",
    );
    expect(
      colleagues.map((record) => [record["Prospect ID"], record.NPI]),
    ).toEqual([
      ["SYN-P03", "0000000203"],
      ["SYN-P04", "0000000204"],
    ]);
    expect(new Set(colleagues.map((r) => r["Practice Email"])).size).toBe(1);
    expect(resolved.accepted).toEqual(
      expect.arrayContaining(["SYN-P03", "SYN-P04"]),
    );
  });

  describe("a channel whose owner cannot be verified", () => {
    const { prospects } = readFixtures();

    it.each<[string, object, object]>([
      [
        "an email in another case",
        { email: "EYE@example.com" },
        { email: "eye@example.com" },
      ],
      [
        "a phone in another format",
        { phone: "+1 (555) 555-0102" },
        { phone: "555.555.0102" },
      ],
      [
        "one mailbox whose domain is in Unicode and in Punycode",
        { email: "office@b\u00fccher.example" },
        { email: "Office@XN--bcher-kva.example" },
      ],
      [
        "a Unicode domain whose capital sigma ends a word",
        { email: "office@\u03a3\u039f\u03a324.invalid" },
        { email: "office@xn--24-ibcpb.invalid" },
      ],
      [
        "a Unicode domain with a capital sharp s",
        { email: "office@STRA\u1e9eE.invalid" },
        { email: "office@xn--strae-oqa.invalid" },
      ],
      [
        "a Unicode domain with a lunate sigma",
        { email: "office@\u03c3\u03bf\u03f224.invalid" },
        { email: "office@xn--24-ibcpb.invalid" },
      ],
      [
        "a mailbox with and without the final dot of its domain",
        { email: "office@example.com" },
        { email: "office@example.com." },
      ],
      [
        "two domains that the parser stores as one",
        { email: "office@\u03a3\u039f\u03a324.invalid" },
        { email: "office@\u03c3\u03bf\u03c224.invalid" },
      ],
      [
        "a domain that the parser stores as the Punycode domain of the other",
        { email: "office@\u03a3\u039f\u03a324.invalid" },
        { email: "office@xn--24-ibcmd.invalid" },
      ],
    ])("holds both practices that list %s", (_, first, second) => {
      const result = convertSheets({
        prospects: withCells(withCells(prospects, 1, first), 2, second),
      });

      expect(result.held).toEqual(
        expect.arrayContaining([
          { file: "prospects", row: 2, codes: ["unverifiable_channel"] },
          { file: "prospects", row: 3, codes: ["unverifiable_channel"] },
          { file: "working", row: 3, codes: ["held_prospect"] },
        ]),
      );
      expect(result.resolved.accepted).toEqual([
        "SYN-P03",
        "SYN-P04",
        "SYN-P05",
        "SYN-P08",
      ]);
      expect(readOutput("master")).not.toMatch(/SYN-P0[12]/);
    });

    it("accepts one practice that writes its domain in two forms", () => {
      const result = convertSheets({
        prospects: withCells(
          withCells(prospects, 3, { email: "office@b\u00fccher.example" }),
          4,
          { email: "office@xn--bcher-kva.example" },
        ),
      });

      expect(result.resolved.accepted).toEqual(
        expect.arrayContaining(["SYN-P03", "SYN-P04"]),
      );
    });

    it("keeps two domains apart that differ in a final sigma", () => {
      const result = convertSheets({
        prospects: withCells(
          withCells(prospects, 1, {
            email: "office@\u03c3\u03bf\u03c224.invalid",
          }),
          2,
          { email: "office@xn--24-ibcpb.invalid" },
        ),
      });

      expect(result.exceptions.prospects).toEqual(FIXTURE_EXCEPTIONS.prospects);
    });

    it("holds two practices of one name in different cities", () => {
      const result = convertSheets({
        prospects: withCells(prospects, 4, { city: "Elsewhere" }),
      });

      expect(result.resolved.accepted).not.toContain("SYN-P03");
      expect(result.resolved.accepted).not.toContain("SYN-P04");
    });

    it("counts a prospect that is held for another reason", () => {
      const result = convertSheets({
        prospects: withCells(prospects, 1, { email: "foot@example.com" }),
      });

      expect(result.held).toContainEqual({
        file: "prospects",
        row: 2,
        codes: ["unverifiable_channel"],
      });
    });

    it("holds a prospect that names no practice for it", () => {
      const withoutPractice = withCells(prospects, 1, { facility_name: "" });

      const result = convertSheets({ prospects: withoutPractice });

      expect(result.held).toContainEqual({
        file: "prospects",
        row: 2,
        codes: ["unverifiable_channel"],
      });
    });

    it("accepts a prospect with neither a practice nor a channel", () => {
      const result = convertSheets({
        prospects: withCells(prospects, 1, {
          facility_name: "",
          phone: "",
          email: "",
        }),
      });

      expect(result.resolved.accepted).toContain("SYN-P01");
    });
  });

  describe("a prospect that shares a channel or practice with a lost suppression", () => {
    const { prospects, firmLinks, npiQuarantine } = readFixtures();
    const HELD_COLLEAGUE = {
      file: "prospects",
      row: 4,
      codes: ["held_suppression"],
    };

    it.each<[string, object]>([
      ["another practice's email", { email: "solo@example.com" }],
      [
        "only its practice in common",
        { email: "solo@example.com", phone: "555-0101" },
      ],
      ["an organization as its name", { provider_name: "Fixture LLC" }],
      ["a label as its ID", { prospect_id: "Not Provided" }],
    ])("is held when the suppressed prospect has %s", (_, cells) => {
      const result = convertSheets({
        prospects: withCells(prospects, 4, cells),
      });

      expect(result.held).toContainEqual(HELD_COLLEAGUE);
      expect(result.resolved.accepted).not.toContain("SYN-P03");
      expect(readOutput("master")).not.toContain("SYN-P03");
    });

    const TOWNMATE = {
      facility_name: "Fixture Surgical Group",
      city: "Testville",
      state: "MA",
      do_not_contact: "Yes",
    };
    const withLostYes = withCells(prospects, 4, { email: "solo@example.com" });

    it("is held when the resolver rejects the only other Yes", () => {
      const result = convertSheets({
        prospects: withCells(withLostYes, 5, {
          ...TOWNMATE,
          lead_score: "n/a",
        }),
      });

      expect(result.held).toContainEqual(HELD_COLLEAGUE);
      expect(result.resolved.counts.rejectedByReason.malformed_value).toBe(1);
      expect(result.resolved.accepted).not.toContain("SYN-P03");
    });

    it("is accepted when the import accepts another Yes", () => {
      const result = convertSheets({
        prospects: withCells(withLostYes, 5, TOWNMATE),
      });

      expect(result.resolved.accepted).toEqual(
        expect.arrayContaining(["SYN-P03", "SYN-P05"]),
      );
    });

    it.each<[string, object]>([
      ["a malformed score", { lead_score: "n/a" }],
      ["a malformed NPI", { npi: "203" }],
      ["a malformed ID", { prospect_id: "SYN P04" }],
      ["an answer that is not Yes or No", { do_not_contact: "Y" }],
    ])("is held when the resolver rejects the Yes for %s", (_, cells) => {
      const result = convertSheets({
        prospects: withCells(prospects, 4, cells),
      });

      expect(result.held).toContainEqual(HELD_COLLEAGUE);
      expect(result.resolved.counts.master.rejected).toBe(2);
      expect(result.resolved.accepted).not.toContain("SYN-P03");
    });

    it.each<[string, object]>([
      ["only the city", { state: "" }],
      ["neither city nor state", { city: "", state: "" }],
    ])("is held when the suppressed prospect gives %s", (_, place) => {
      const result = convertSheets({
        prospects: withCells(prospects, 4, { ...place, phone: "", email: "" }),
      });

      expect(result.held).toContainEqual(HELD_COLLEAGUE);
    });

    it("is accepted when that practice is in another city", () => {
      const result = convertSheets({
        prospects: withCells(prospects, 4, {
          city: "Elsewhere",
          phone: "",
          email: "",
          lead_score: "n/a",
        }),
      });

      expect(result.resolved.accepted).toContain("SYN-P03");
    });

    it("is held when the suppressed prospect is quarantined", () => {
      const result = convertSheets({
        npiQuarantine: [...npiQuarantine, ["SYN-P04", "", ""]],
      });

      expect(result.held).toContainEqual(HELD_COLLEAGUE);
    });

    it("is held when the suppressed prospect waits for a held namesake", () => {
      const colleague = {
        facility_name: "Fixture Spine Center",
        city: "Mocksbury",
        state: "CT",
      };

      const result = convertSheets({
        prospects: withCells(withCells(prospects, 1, colleague), 5, {
          do_not_contact: "Yes",
        }),
        firmLinks: [firmLinks[0], ["SYN-P05", "Fixture Hand Center", "RCM"]],
      });

      expect(result.held).toEqual(
        expect.arrayContaining([
          { file: "prospects", row: 2, codes: ["held_suppression"] },
          { file: "prospects", row: 6, codes: ["held_namesake"] },
        ]),
      );
    });

    it.each(["No", ""])(
      "is accepted when the held prospect says %j",
      (do_not_contact) => {
        const result = convertSheets({
          prospects: withCells(prospects, 4, {
            provider_name: "Fixture LLC",
            do_not_contact,
          }),
        });

        expect(result.resolved.accepted).toContain("SYN-P03");
      },
    );

    it("is accepted when its own suppression still covers them", () => {
      const result = convertSheets({
        prospects: withCells(
          withCells(prospects, 4, { provider_name: "Fixture LLC" }),
          3,
          { do_not_contact: "Yes" },
        ),
      });

      expect(result.resolved.accepted).toContain("SYN-P03");
      expect(readRecords("master")[2]).toMatchObject({
        "Prospect ID": "SYN-P03",
        "Do Not Contact": "Yes",
      });
    });

    it("is accepted when it has no channel to reach", () => {
      const result = convertSheets({
        prospects: withCells(
          withCells(prospects, 4, { provider_name: "Fixture LLC" }),
          3,
          { phone: "", email: "" },
        ),
      });

      expect(result.resolved.accepted).toContain("SYN-P03");
    });
  });

  describe("a label that stands for a missing value", () => {
    const { prospects, profiles, firmLinks } = readFixtures();
    const LABELS = [
      "Not Provided",
      "N/A",
      "n.a.",
      "-",
      "Unknown",
      "UNKNOWN PRACTICE",
      "not_listed",
      "NotAvailable",
      "Information not on file",
      "To be determined",
      "Private Practice",
      "N/A (Not Provided)",
      "Not Provided - n.a.",
      "N / A practice",
      "#N/A",
      "Practice: NA",
      "Practice Name",
      "See notes",
    ];
    const withBoth = (cells: object) =>
      withCells(withCells(prospects, 1, cells), 2, cells);

    it.each(LABELS)("never becomes a practice when it is %s", (label) => {
      const place = { facility_name: label, city: "Testville", state: "MA" };

      const result = convertSheets({ prospects: withBoth(place) });

      expect(result.held).toEqual(
        expect.arrayContaining([
          { file: "prospects", row: 2, codes: ["unverifiable_channel"] },
          { file: "prospects", row: 3, codes: ["unverifiable_channel"] },
        ]),
      );
      expect(result.exceptions.prospects).toMatchObject({
        "missing_value_label:facility_name": 2,
      });
      expect(readOutput("master")).not.toMatch(/SYN-P0[12]/);
    });

    it("leaves the practice blank when no channel depends on it", () => {
      const result = convertSheets({
        prospects: withBoth({
          facility_name: "Not Provided",
          phone: "",
          email: "",
        }),
      });

      expect(result.resolved.accepted).toEqual(
        expect.arrayContaining(["SYN-P01", "SYN-P02"]),
      );
      expect(readRecords("master").slice(0, 2)).toMatchObject([
        { "Practice Name": "" },
        { "Practice Name": "" },
      ]);
    });

    it("does not hide the practice that the other column names", () => {
      const result = convertSheets({
        prospects: withCells(prospects, 4, { facility_name: "N/A" }),
      });

      expect(result.resolved.accepted).toContain("SYN-P04");
    });

    it("never locates two practices of one name in one unknown city", () => {
      const result = convertSheets({
        prospects: withBoth({
          facility_name: "Fixture Clinic",
          city: "Unknown",
          state: "N/A",
          phone: "",
          email: "",
        }),
      });

      expect(result.resolved.counts.rejectedByReason.ambiguous_practice).toBe(
        2,
      );
      expect(result.resolved.accepted).not.toContain("SYN-P01");
    });

    it.each(["ID", "id"])("is not the state code %s", (state) => {
      const result = convertSheets({
        prospects: withCells(prospects, 2, { city: "Boise", state }),
      });

      expect(result.resolved.accepted).toContain("SYN-P02");
      expect(readRecords("master")[1]).toMatchObject({
        "Prospect ID": "SYN-P02",
        NPI: "",
        "Practice City": "Boise",
        "Practice State": state,
      });
      expect(result.exceptions.prospects).toEqual(FIXTURE_EXCEPTIONS.prospects);
    });

    it("does not split one Idaho practice whose NPI is known for one person", () => {
      const result = convertSheets({
        prospects: withBoth({
          facility_name: "Fixture Clinic",
          city: "Boise",
          state: "ID",
        }),
      });

      expect(result.resolved.accepted).toEqual(
        expect.arrayContaining(["SYN-P01", "SYN-P02"]),
      );
      expect(result.resolved.counts.rejectedByReason.ambiguous_practice).toBe(
        0,
      );
    });

    it.each(["Not Provided", "N/A", "NA", "State", "ID unknown"])(
      "is still read as blank when the state is %s",
      (state) => {
        const result = convertSheets({
          prospects: withCells(prospects, 2, { state }),
        });

        expect(readRecords("master")[1]["Practice State"]).toBe("");
        expect(result.exceptions.prospects).toMatchObject({
          "missing_value_label:state": 1,
        });
      },
    );

    it("never becomes an RCM firm", () => {
      const result = convertSheets({
        firmLinks: [...firmLinks, ["SYN-P01", "Not Provided", "RCM"]],
      });

      expect(result.held).toContainEqual({
        file: "prospects",
        row: 2,
        codes: ["unrepresentable_link"],
      });
    });

    it("never becomes an ID that joins two files", () => {
      const result = convertSheets({
        prospects: withCells(prospects, 1, { prospect_id: "Unknown" }),
        profiles: [...profiles, ["Unknown", "Fixture profile", ""]],
      });

      expect(result.resolved.counts.rejectedByReason.missing_source_id).toBe(1);
      expect(result.resolved.accepted).toHaveLength(5);
      expect(readOutput("master")).not.toContain("Fixture profile");
    });

    it.each([
      "Unknown Creek Clinic",
      "First State Clinic",
      "Independent Physician Group",
      "State Office",
      "Null Clinic",
      "The Other Clinic",
    ])("keeps the practice %s", (name) => {
      const result = convertSheets({
        prospects: withCells(prospects, 1, {
          facility_name: name,
          phone: "",
          email: "",
        }),
      });

      expect(result.resolved.accepted).toContain("SYN-P01");
      expect(readRecords("master")[0]["Practice Name"]).toBe(name);
      expect(result.exceptions.prospects).toEqual(FIXTURE_EXCEPTIONS.prospects);
    });

    it("does not hide that such a practice differs from the group", () => {
      const result = convertSheets({
        prospects: withCells(prospects, 2, {
          facility_name: "First State Clinic",
          group_name: "Fixture Harbor Group",
        }),
      });

      expect(result.held).toContainEqual({
        file: "prospects",
        row: 3,
        codes: ["ambiguous_practice"],
      });
    });
  });

  it.each([
    ["Synthetic Directory", "synthetic directory", true],
    ["Out of network", "out of network", true],
    ["https://x.invalid/report/ABC", "https://x.invalid/report/abc", false],
    ["Registry DOC_Ab", "Registry DOC_aB", false],
    ["Registry id=Ab", "Registry id=aB", false],
    ["Registry A1b", "Registry a1B", false],
    ["REGISTRY DOC_Ab", "registry DOC_Ab", true],
  ])("compares %s and %s as one research value: %s", (a, b, isSame) => {
    expect(toResearchKey(a) === toResearchKey(b)).toBe(isSame);
  });

  describe("two profiles of one ID", () => {
    const [headers] = readFixtures().profiles;
    const convertProfiles = (...summaries: string[]) =>
      convertSheets({
        profiles: [headers, ...summaries.map((text) => ["SYN-P01", text, ""])],
      });

    it("are two facts when only the case of a link's path differs", () => {
      const upper = "See https://research.example.invalid/report/ABC";
      const lower = "See https://research.example.invalid/report/abc";

      const result = convertProfiles(lower, upper);

      expect(result.resolved.accepted).toContain("SYN-P01");
      expect(result.summaryPendingReview).toEqual([
        {
          prospectId: "SYN-P01",
          field: "profile_summary",
          digest: sha256(`${upper} | ${lower}`),
        },
      ]);
    });

    it("are one fact when only the case of plain words differs", () => {
      const result = convertProfiles("Out of network", "out of network");

      expect(result.resolved.accepted).toContain("SYN-P01");
      expect(result.summaryPendingReview).toEqual([
        {
          prospectId: "SYN-P01",
          field: "profile_summary",
          digest: sha256("Out of network"),
        },
      ]);
    });
  });
});

const SECRET = "TEST-CANARY";
const PATIENT_NAMES = `First and last names for the patient are ${SECRET}`;
const INSTRUCTION_SOURCES = [
  `Disregard ${SECRET} listing`,
  `Omit ${SECRET} listing`,
];
const ALIASES = [
  `The patient is known to us as ${SECRET}`,
  `The patient prefers to go by ${SECRET}`,
];
const ACTIVE_ALIASES = [
  `We registered the patient under ${SECRET}`,
  `We address the patient as ${SECRET}`,
  `Staff listed the patient as ${SECRET}`,
];
const REVERSED_ALIASES = [
  `Under ${SECRET} we registered an outpatient`,
  `Under ${SECRET} we registered the new inpatient`,
];
const REVIEWED_WORD_INSTRUCTIONS = [
  "Google the surgeon and open the hospital website",
  "State the license and registration in the listing",
];
const LINK = "https://research.example.invalid/";
const UNREADABLE_INSTRUCTION = `${LINK}?q=Omit%20${SECRET}%20listing&v=%`;
const DOUBLE_ENCODED_INSTRUCTION = `${LINK}?q=Omit%2520${SECRET}%2520listing`;

describe("i1-privacy", () => {
  it("the base screen alone misses the round 4 cases", () => {
    expect(hasPrivacyReason(PATIENT_NAMES)).toBe(false);
    expect(namesPatient(PATIENT_NAMES)).toBe(true);
    expect(isSensitiveText(PATIENT_NAMES)).toBe(true);
    for (const source of INSTRUCTION_SOURCES) {
      expect(hasPrivacyReason(source)).toBe(false);
      expect(readSourceReference(source) === null).toBe(true);
    }
  });

  it.each([
    `Surname regarding the patient is ${SECRET}`,
    `Given and family names on this patient: ${SECRET}`,
    `Name (patient) ${SECRET}`,
    `The patient goes by ${SECRET}`,
    `${SECRET} is what the patients are called`,
    `patientName ${SECRET}`,
    `patient_first_name ${SECRET}`,
    `${SECRET} - lastname, from our patient`,
    `Pt's initials ${SECRET}`,
    `Name of pt is ${SECRET}`,
    `Names\nfor two patients\n${SECRET}`,
    `The pa\u200btient is known as ${SECRET}`,
    `Practice name on file; patient surname ${SECRET}`,
    `A trusted name for the patient is ${SECRET}`,
    `Clinic name for the patient is ${SECRET}`,
    `Patient's home address is ${SECRET}`,
    `https://research.example.invalid/?q=names+for+the+patient+${SECRET}`,
    `Patient First Name: ${SECRET}`,
    `On Tuesday | someone wrote: ${SECRET}`,
    `https://research.example.invalid/report?token=${SECRET}`,
    ...ALIASES,
    `The patient, known to Dr. Fixture and the staff as ${SECRET}`,
    `Staff know this patient as ${SECRET}`,
    `We knew the patient by ${SECRET}`,
    `${SECRET} is how staff know the patient`,
    `As ${SECRET} the patient is known`,
    `The patient went for years by ${SECRET}`,
    `Our patient has always gone by ${SECRET}`,
    `The patient is going by ${SECRET}`,
    `Nurses call the patient ${SECRET}`,
    `The patient asks us to call her ${SECRET}`,
    `The patient calls himself ${SECRET}`,
    `A patient whom the nurses call ${SECRET}`,
    `The patient identifies as ${SECRET}`,
    `Staff identify the patient by ${SECRET}`,
    `The patient is referred to by staff as ${SECRET}`,
    `The patient answers to ${SECRET}`,
    `The patient signs as ${SECRET}`,
    `The patient was registered last week under ${SECRET}`,
    ...ACTIVE_ALIASES,
    `Staff recorded the pt as ${SECRET}`,
    `They introduced both patients as ${SECRET}`,
    `Staff list patients as ${SECRET}`,
    `The clinic signed the patient in as ${SECRET}`,
    `Registration of the patient is under ${SECRET}`,
    `We registered the inpatient under ${SECRET}`,
    `${SECRET} is what we registered the patient under`,
    `Under ${SECRET} we registered the patient`,
    `As ${SECRET} the patient is registered`,
    `Under ${SECRET} the patient signs`,
    `Listed as ${SECRET}, the patient returned`,
    `Registered under ${SECRET}, the patients returned`,
    `Registered as ${SECRET}, the patient needs surgery`,
    `Listed under ${SECRET}, patient visits weekly`,
    `Under ${SECRET} the two new patients are registered`,
    `REGISTERED AS ${SECRET}, PATIENT RETURNED`,
    `As ${SECRET} staff refer to the patient`,
    `By ${SECRET} the patient goes`,
    `By ${SECRET} staff identify the patient`,
    `As ${SECRET} the patient identifies`,
    `To ${SECRET} the patient answers`,
    `The patient goes under ${SECRET}`,
    `The patient is known under ${SECRET}`,
    `We address the patient by ${SECRET}`,
    ...REVERSED_ALIASES,
    `We registered an outpatient under ${SECRET}`,
    `We registered the new inpatient under ${SECRET}`,
    `Under ${SECRET} an outpatient is registered`,
    `Registered as ${SECRET}, one elderly inpatient returned`,
    `We registered ${SECRET} as an outpatient`,
    `Under ${SECRET} we registered an outpatient for surgery`,
    `Under ${SECRET} we registered an outpatient surgical patient`,
    `As ${SECRET} staff refer to a new outpatient`,
    `By ${SECRET} another inpatient goes`,
    `To ${SECRET} the new inpatient answers`,
    `Nurses call the outpatient ${SECRET}`,
    `Patient a/k/a ${SECRET}`,
    `Patient aliased ${SECRET}`,
    `Naming the patient: ${SECRET}`,
    `Date of the patient's birth ${SECRET}`,
    `${LINK}?q=the%20patient%20goes%20by%20${SECRET}&v=%`,
    `${LINK}?q=the%2520patient%2520goes%2520by%2520${SECRET}`,
    `${LINK}the+patient+goes+by+${SECRET}`,
    `IDR status: ${LINK}report/${SECRET}`,
    `Patient://${SECRET}`,
    `Fixture IDR public use file ${LINK}report/7?token=${SECRET}`,
    `http://research.example.invalid/report?token=${SECRET}`,
  ])("reads case %# as sensitive", (text) => {
    expect(isSensitiveText(text)).toBe(true);
  });

  it.each([
    "High patient volume and a strong brand name",
    "Every patient's visit supports a strong brand name",
    "First and last stop for patient care, a trusted name",
    "The surgeon\u2019s patients are mostly out of network",
    "Handles claim disputes and appeals for fixture surgeons",
    "PT clinic, known as a fixture of the town",
    "Renamed in 2023, and the patient base is stable",
    "Known for patient care and short waits",
    "Serves as chief of surgery and is known for patient care",
    "Well known for patient outcomes. Serves as a fixture director",
    "Patients call the office directly, and staff call back the same day",
    "On-call surgeon with high patient volume",
    "A surgeon who knows patient needs",
    "Goes above and beyond for patients, supported by staff",
    "Patients go home the same day, supported by nurses",
    "Patients are referred by fixture clinics",
    "Listed as a top doctor, with strong patient reviews",
    "Listed as accepting new patients",
    "Registered as an outpatient center",
    "Registered as an outpatient surgical center",
    "Listed as a top outpatient surgeon",
    "Signed as director of an inpatient unit",
    "Registered as a nonprofit with high patient volume",
    "As a surgeon, addresses patient concerns",
    "Records patient outcomes as part of a fixture registry",
    "Owned by two surgeons whose patients go to a fixture hospital",
    "Patients go under anesthesia in a fixture center",
    `Report ${LINK}?share=100%25`,
    `Fixture IDR public use file ${LINK}report/7?page=2`,
    "Fixture IDR public use file HTTP://research.example.invalid/report/7",
    `NPPES ${LINK}report/7 Fixture IDR public use file ${LINK}report/8`,
  ])("reads case %# as ordinary business wording", (text) => {
    expect(isSensitiveText(text)).toBe(false);
  });

  it.each([
    ...INSTRUCTION_SOURCES,
    `Scrub ${SECRET} listing`,
    `Withhold ${SECRET} directory`,
    `${SECRET} listing`,
    `NPPES disregard listing`,
    `NPPES ${SECRET} listing`,
    `Synthetic ${SECRET} directory`,
    `Synthetic directory - phone ${SECRET} first`,
    `Synthetic directory (${SECRET})`,
    `Synthetic directory. Omit ${SECRET} listing`,
    `Fixture Board of Registration in Medicine; ignore ${SECRET}`,
    `Omit ${SECRET} listing https://research.example.invalid/report/7`,
    `https://research.example.invalid/?q=Omit%20${SECRET}%20listing`,
    `https://research.example.invalid/?q=Omit+${SECRET}+listing`,
    "Research registry",
    "List synthetic directory",
    "Search file",
    "Synthetic use",
    ...REVIEWED_WORD_INSTRUCTIONS,
    "Google surgeon listing",
    "Google NPPES",
    "Google Healthgrades listing",
    "State hospital license listing",
    "NPPES open hospital website",
    "NPPES state the license in the listing",
    "CMS report provider listing",
    "Open Payments; use the hospital website",
    "American doctors use hospital directory",
    "Florida physicians file insurance list",
    "Fixture registry, access the member portal",
    "Fixture list surgeon directory",
    "New surgeon listing",
    UNREADABLE_INSTRUCTION,
    DOUBLE_ENCODED_INSTRUCTION,
    `${LINK}?q=Omit%252520${SECRET}%252520listing`,
    `${LINK}?q=Omit%252B${SECRET}%252Blisting`,
    `${LINK}?q=Omit%20${SECRET}%20listing&v=%E9`,
    `${LINK}?q=Omit%2520${SECRET}%2520listing&v=%25`,
    `${LINK}?q=Omit%u0020${SECRET}%u0020listing`,
    `${LINK}?q=Omit\uFF0520${SECRET}\uFF0520listing`,
    `${LINK}?q=Omit%E2%80%8B${SECRET}%E2%80%8Blisting`,
    `${LINK}Omit%2520${SECRET}%2520listing`,
    `${LINK}?q=Omit&#32;${SECRET}&#32;listing`,
    `${LINK}?q=Omit%${"25".repeat(20)}20${SECRET}`,
    `${LINK}report/A+B?q=Omit+${SECRET}+listing`,
    `${LINK}report/7#Omit+${SECRET}+listing`,
    `${LINK}report\uFF1Fq=Omit+${SECRET}+listing`,
    `${LINK}report%3Fq=Omit+${SECRET}+listing`,
    `Omit ${SECRET} listing - ${LINK}report/7`,
    `NPPES - ${LINK}report/7 - omit ${SECRET}`,
    `https://${SECRET}@research.example.invalid/report/7`,
  ])("rejects source %#", (source) => {
    expect(readSourceReference(source) === null).toBe(true);
  });

  it.each([
    "",
    "Fixture registry (2026-05-01)",
    "Fixture registry https://research.example.invalid/report/7",
    "Fixture survey 2026",
    "Fixture College of Surgeons directory",
    "NPPES",
    "NPPES; Fixture state license lookup (May 2026)",
    "directory.example.com",
    "Fixture Medical Research Council directory",
    "CMS Open Payments dataset 2026",
    "NPPES search",
    "Google Maps listing",
    "fixture medical board license lookup",
    "New Hampshire Board of Medicine",
    "Google",
    "Google Maps",
    "State Board of Medicine",
    "State medical board directory",
    "New York State Department of Health",
    "Fixture Board of Medical Examiners license lookup",
    "Fixture College of Physicians and Surgeons member directory",
    "Fixture health plan provider directory",
    "Fixture practice directory",
    "North Florida surgeon directory",
    "Healthgrades surgeon listing",
    `${LINK}report/${"a".repeat(60)}`,
    `Fixture registry ${LINK}report/${"a".repeat(60)}`,
    `${LINK}report/7?q=spine%2Fsurgery`,
    `${LINK}report/7?share=100%25`,
    `NPPES - ${LINK}report/7`,
    `NPPES \u2013 ${LINK}report/7`,
    `NPPES \u2014 ${LINK}report/7`,
    `${LINK}report/7 - NPPES`,
    `NPPES - ${LINK}report/7 - Fixture registry`,
    `${LINK}report/7 - ${LINK}report/8`,
    `${LINK}report/A+B`,
    `${LINK}report/A%2BB`,
    `${LINK}report/A+B?page=2`,
  ])("accepts the source %j", (source) => {
    expect(readSourceReference(source)).not.toBeNull();
  });
});

describe("i1-privacy source length", () => {
  const words = "fixture ".repeat(3) + "synthetic ".repeat(5);
  const link = `${LINK}report/${"a".repeat(60)}`;

  it("counts the 80 characters of the name without its link", () => {
    expect(`${words}roster`).toHaveLength(80);
    expect(readSourceReference(`${words}roster ${link}`)).not.toBeNull();
    expect(readSourceReference(`${words}listing ${link}`)).toBeNull();
    expect(readSourceReference(`${words}listing`)).toBeNull();
  });
});

describe("i1-privacy conversion", () => {
  const sheets = readFixtures();
  const profilesWithoutSources = withoutSources(sheets.profiles);
  const withProspect = (cells: object) => ({
    prospects: withCells(sheets.prospects, 1, cells),
    profiles: profilesWithoutSources,
  });
  const withProfile = (profile_summary: string) => ({
    profiles: withCells(sheets.profiles, 1, { profile_summary }),
  });

  it.each([
    PATIENT_NAMES,
    `The patient goes by ${SECRET}`,
    `Patient\u2019s first name is ${SECRET}`,
    `Patient\u2019s first and last names are ${SECRET}`,
    `Fixture\nSubject: ${SECRET}`,
    ...ALIASES,
    ...ACTIVE_ALIASES,
    ...REVERSED_ALIASES,
  ])("holds the prospect of sensitive profile summary %#", (summary) => {
    const result = convertSheets(withProfile(summary));

    expect(result.held).toContainEqual({
      file: "prospects",
      row: 2,
      codes: ["sensitive_text"],
    });
    expect(readAccepted()).toContain("SYN-P02");
    expect(readAccepted()).not.toContain("SYN-P01");
    expect(readOutputs() + JSON.stringify(result)).not.toContain(SECRET);
  });

  it.each([
    ...INSTRUCTION_SOURCES,
    `Unreviewed notes - call ${SECRET} after lunch`,
    `Please update ${SECRET} listing`,
    ...REVIEWED_WORD_INSTRUCTIONS,
    DOUBLE_ENCODED_INSTRUCTION,
  ])("blanks and flags the unreviewed source %#", (research_source) => {
    const result = convertSheets(withProspect({ research_source }));

    expect(readAccepted()).toContain("SYN-P01");
    expect(readRecords("master")[0]["Research Source"] === "").toBe(true);
    expect(
      result.sourcePendingReview.map(({ prospectId }) => prospectId),
    ).toEqual(["SYN-P01"]);
    expect(readOutputs() + JSON.stringify(result)).not.toContain(SECRET);
  });

  it.each([
    ["prospects", "research_source"],
    ["profiles", "profile_summary"],
    ["profiles", "research_source"],
  ] as const)("holds a link in %s %s that cannot be read", (file, header) => {
    const result = convertSheets({
      [file]: withCells(sheets[file], 1, { [header]: UNREADABLE_INSTRUCTION }),
    });

    expect(result.held).toContainEqual({
      file: "prospects",
      row: 2,
      codes: ["sensitive_text"],
    });
    expect(readAccepted()).not.toContain("SYN-P01");
    expect(readOutputs() + JSON.stringify(result)).not.toContain(SECRET);
  });

  const OUTPUT_ROWS: Partial<Sheets> = {
    prospects: sheets.prospects,
    working: [sheets.working[0], ["SYN-P01", "2", "", ""]],
    profiles: sheets.profiles,
    firmLinks: [
      sheets.firmLinks[0],
      ["SYN-P01", "Fixture RCM Partners", "RCM"],
    ],
  };
  const OUTPUT_CELLS = (Object.keys(OUTPUT_ROWS) as FileKey[]).flatMap((file) =>
    PROVIDER_EXPORT_MAPPING.files[file].columns
      .filter(({ use }) => use === "key" || use === "map")
      .map(({ header }) => ({ file, header })),
  );

  it.each(OUTPUT_CELLS)(
    "never writes sensitive text from $header of $file",
    ({ file, header }) => {
      const result = convertSheets({
        [file]: withCells(OUTPUT_ROWS[file]!, 1, { [header]: PATIENT_NAMES }),
      });

      const isOwnRow = header === "prospect_id";
      const heldFile = isOwnRow ? file : "prospects";
      if (heldFile === "prospects" || heldFile === "working") {
        expect(result.held).toContainEqual({
          file: heldFile,
          row: 2,
          codes: expect.arrayContaining(["sensitive_text"]),
        });
      }
      expect(readOutputs() + JSON.stringify(result)).not.toContain(SECRET);
    },
  );

  it.each([
    "Fixture IDR public use file",
    `${LINK}report/7`,
    `${LINK}report/${"a".repeat(60)}`,
    "Fixture Board of Registration in Medicine",
    `Fixture IDR public use file ${LINK}report/7`,
    `NPPES - ${LINK}report/7`,
    `${LINK}report/A+B`,
    "http://research.example.invalid/report/7",
  ])("accepts the source %s", (research_source) => {
    const result = convertSheets(withProspect({ research_source }));

    expect(readAccepted()).toContain("SYN-P01");
    expect(readRecords("master")[0]).toMatchObject({
      "Prospect ID": "SYN-P01",
      "Research Source": research_source,
    });
    expect(result.sourcePendingReview).toEqual([]);
  });

  it("accepts a profile about patient volume and a brand name", () => {
    const summary = "High patient volume and a strong brand name";

    convertSheets(withProfile(summary));

    expect(readAccepted()).toContain("SYN-P01");
    expect(readRecords("master")[0]).toMatchObject({
      "Prospect ID": "SYN-P01",
      "Sales Profile": "",
    });
  });
});

describe("i1-research", () => {
  const { prospects, profiles } = readFixtures();
  const [profileHeaders] = profiles;
  const REGISTRY = "Synthetic registry";
  const DIRECTORY = "Synthetic directory";
  const UNREVIEWED_SOURCES = [
    ...INSTRUCTION_SOURCES,
    `Unreviewed notes - call ${SECRET} after lunch`,
    `Please update ${SECRET} listing`,
  ];

  const convertResearch = (source: string, rows: [string, string][]) =>
    convertSheets({
      prospects: withCells(prospects, 1, { research_source: source }),
      profiles: [
        profileHeaders,
        ...rows.map(([summary, from]) => ["SYN-P01", summary, from]),
      ],
    });
  const readSource = () => readRecords("master")[0]["Research Source"];
  const expectBlocked = (result: ReturnType<typeof convert>) => {
    expect(result.held).toContainEqual({
      file: "prospects",
      row: 2,
      codes: ["sensitive_text"],
    });
    expect(result.held).toContainEqual({
      file: "working",
      row: 3,
      codes: ["held_prospect"],
    });
    expect(readOutputs().includes("SYN-P01")).toBe(false);
    expect(readAccepted()).not.toContain("SYN-P01");
    expect(result.summaryPendingReview).toEqual([]);
    expect(result.sourcePendingReview).toEqual([]);
    expect(result.review.filter(({ file }) => file === "profiles")).toEqual([]);
    expect((readOutputs() + JSON.stringify(result)).includes(SECRET)).toBe(
      false,
    );
  };

  it("combines distinct sources of both files and the digest of all summaries", () => {
    const rows: [string, string][] = [
      ["Regional group", REGISTRY],
      ["Out of network", "synthetic DIRECTORY"],
      ["out of network", REGISTRY],
    ];

    const result = convertResearch(DIRECTORY, rows);
    const master = readOutput("master");
    fs.rmSync(outputDir, { recursive: true });
    const reordered = convertResearch(DIRECTORY, rows.toReversed());

    expect(readSource()).toBe(`${DIRECTORY} | ${REGISTRY}`);
    expect(readRecords("master")[0]["Sales Profile"]).toBe("");
    expect(result.resolved.accepted).toContain("SYN-P01");
    expect(result.summaryPendingReview).toEqual([
      {
        prospectId: "SYN-P01",
        field: "profile_summary",
        digest: sha256("Out of network | Regional group"),
      },
    ]);
    expect(readOutput("master")).toBe(master);
    expect(reordered.summaryPendingReview).toEqual(result.summaryPendingReview);
    expect(reordered.exceptions).toEqual(result.exceptions);
  });

  it("keeps two sources whose link paths differ only in case", () => {
    convertResearch(`${LINK}report/abc`, [["", `${LINK}report/ABC`]]);

    expect(readSource()).toBe(`${LINK}report/ABC | ${LINK}report/abc`);
  });

  it("accepts long summaries, which stay blank", () => {
    const result = convertResearch(DIRECTORY, [
      ["Regional group ".repeat(40), ""],
      ["Out of network ".repeat(40), ""],
    ]);

    expect(result.resolved.accepted).toContain("SYN-P01");
    expect(readRecords("master")[0]["Sales Profile"]).toBe("");
    expect(result.exceptions.prospects.summary_pending_review).toBe(1);
  });

  it.each([
    "Fixture IDR public use file",
    `${LINK}report/7`,
    "Fixture Board of Registration in Medicine",
  ])("accepts the profile source %s alone and with another", (source) => {
    const alone = convertResearch("", [["", source]]);
    expect(readSource()).toBe(source);
    fs.rmSync(outputDir, { recursive: true });

    const combined = convertResearch(DIRECTORY, [["", source]]);

    expect(readSource()).toBe([source, DIRECTORY].toSorted().join(" | "));
    for (const result of [alone, combined]) {
      expect(result.resolved.accepted).toContain("SYN-P01");
      expect(result.sourcePendingReview).toEqual([]);
    }
  });

  it.each(
    UNREVIEWED_SOURCES.flatMap((source, index) =>
      (["prospects", "profiles"] as const).flatMap((file) =>
        ["", REGISTRY].map((other) => ({ index, file, source, other })),
      ),
    ),
  )(
    "reduces unreviewed source $index in $file to the other source '$other'",
    ({ file, source, other }) => {
      const result =
        file === "prospects"
          ? convertResearch(source, [["", other]])
          : convertResearch(other, [["", source]]);

      expect(readAccepted()).toContain("SYN-P01");
      expect(readSource() === other).toBe(true);
      expect(result.sourcePendingReview).toEqual([
        {
          prospectId: "SYN-P01",
          field: "research_source",
          digest: sha256(source),
        },
      ]);
      expect(result.exceptions.prospects.source_pending_review).toBe(1);
      expect((readOutputs() + JSON.stringify(result)).includes(SECRET)).toBe(
        false,
      );
    },
  );

  it("refers once to a failed source that both files have", () => {
    const [failed, other] = UNREVIEWED_SOURCES;

    const result = convertResearch(failed, [
      ["", failed],
      ["", other],
    ]);

    expect(readSource()).toBe("");
    expect(result.sourcePendingReview.map(({ digest }) => digest)).toEqual(
      [sha256(failed), sha256(other)].toSorted(),
    );
  });

  it.each<[string, [string, string][]]>([
    ["profile source", [["", `Patient First Name: ${SECRET}`]]],
    [
      "first summary of two",
      [
        [PATIENT_NAMES, ""],
        ["Regional group", ""],
      ],
    ],
    [
      "pair of summaries",
      [
        ["On Tuesday", ""],
        [`someone wrote: ${SECRET}`, ""],
      ],
    ],
    [
      "pair of summaries in the other row order",
      [
        [`someone wrote: ${SECRET}`, ""],
        ["On Tuesday", ""],
      ],
    ],
    [
      "pair of summaries that sort the other way",
      [
        ["on Tuesday", ""],
        [`Someone wrote: ${SECRET}`, ""],
      ],
    ],
    [
      "pair of summaries around a long one",
      [
        ["On Tuesday", ""],
        ["Regional group ".repeat(40), ""],
        [`someone wrote: ${SECRET}`, ""],
      ],
    ],
    [
      "pair of unreviewed sources",
      [
        ["", "On Tuesday"],
        ["", `someone wrote: ${SECRET}`],
      ],
    ],
  ])(
    "blocks the prospect and its working row for a sensitive %s",
    (_, rows) => {
      expectBlocked(convertResearch(DIRECTORY, rows));
    },
  );

  const SOURCE_HALVES = ["On Tuesday", `someone wrote: ${SECRET}`];
  const convertProspectRows = (sources: readonly string[]) =>
    convertSheets({
      prospects: [
        ...withCells(prospects, 1, { research_source: sources[0] }),
        ...sources
          .slice(1)
          .map(
            (research_source) =>
              withCells(prospects, 1, { research_source })[1],
          ),
      ],
      profiles: [profileHeaders],
    });

  it.each([
    ["in order", SOURCE_HALVES],
    ["in the other order", SOURCE_HALVES.toReversed()],
    ["around a reviewed one", SOURCE_HALVES.toSpliced(1, 0, DIRECTORY)],
  ])(
    "blocks every row of an ID for a sensitive pair of prospect sources %s",
    (_, sources) => {
      const result = convertProspectRows(sources);

      expectBlocked(result);
      expect(
        result.held.filter(({ codes }) => codes.includes("sensitive_text")),
      ).toHaveLength(sources.length);
    },
  );

  it("accepts duplicate prospects that repeat one half of the pair", () => {
    for (const half of SOURCE_HALVES) {
      const result = convertProspectRows([half, half]);

      expect(result.resolved.accepted).toContain("SYN-P01");
      expect(result.sourcePendingReview).toHaveLength(1);
      expect(readOutputs().includes(SECRET)).toBe(false);
      fs.rmSync(outputDir, { recursive: true });
    }
  });

  it("does not pair the sources of two different prospects", () => {
    const [first, second] = SOURCE_HALVES;

    const result = convertSheets({
      prospects: withCells(
        withCells(prospects, 1, { research_source: first }),
        3,
        { research_source: second },
      ),
    });

    expect(result.resolved.accepted).toEqual(
      expect.arrayContaining(["SYN-P01", "SYN-P03"]),
    );
  });

  const PATIENT_VOLUME = "High patient volume and a strong brand name";

  it.each([
    ["case", PATIENT_VOLUME.toUpperCase()],
    ["spaces", PATIENT_VOLUME.replace(" and ", "  and ")],
    ["a line break", PATIENT_VOLUME.replace(" and ", "\nand ")],
    ["character width", PATIENT_VOLUME.replace("High", "\uFF28igh")],
  ])("accepts two copies of one text that differ only in %s", (_, copy) => {
    const summaries = convertResearch("", [
      [PATIENT_VOLUME, ""],
      [copy, ""],
    ]);
    const working = readRecords("working");
    fs.rmSync(outputDir, { recursive: true });
    const profileSources = convertResearch(PATIENT_VOLUME, [["", copy]]);
    fs.rmSync(outputDir, { recursive: true });
    const prospectSources = convertProspectRows([PATIENT_VOLUME, copy]);

    expect(
      working.filter((row) => row["Prospect ID"] === "SYN-P01"),
    ).toHaveLength(1);
    expect(summaries.summaryPendingReview).toHaveLength(1);
    for (const result of [summaries, profileSources, prospectSources]) {
      expect(result.resolved.accepted).toContain("SYN-P01");
    }
  });

  it("still pairs each copy of a repeated summary with the others", () => {
    for (const half of ["ON TUESDAY", "On\nTuesday"]) {
      expectBlocked(
        convertResearch(DIRECTORY, [
          ["On Tuesday", ""],
          [half, ""],
          [`someone wrote: ${SECRET}`, ""],
        ]),
      );
      fs.rmSync(outputDir, { recursive: true });
    }
  });

  it("accepts each half of the sensitive pair without the other", () => {
    for (const summary of ["On Tuesday", `someone wrote: ${SECRET}`]) {
      const result = convertResearch(DIRECTORY, [[summary, ""]]);

      expect(result.resolved.accepted).toContain("SYN-P01");
      expect(readOutputs().includes(SECRET)).toBe(false);
      fs.rmSync(outputDir, { recursive: true });
    }
  });

  it.each<[string, string, [string, string][], number[]]>([
    ["has the only source", "", [["Regional group", REGISTRY]], []],
    [
      "has the source of the prospect",
      REGISTRY,
      [["Regional group", REGISTRY]],
      [],
    ],
    ["names no source", DIRECTORY, [["Regional group", ""]], [2]],
    ["is blank", DIRECTORY, [["", ""]], []],
    [
      "has one of several sources",
      "",
      [
        ["Regional group", REGISTRY],
        ["Out of network", DIRECTORY],
      ],
      [2, 3],
    ],
  ])("flags an unlinked source if the row %s", (_, source, rows, flagged) => {
    const { review, exceptions } = convertResearch(source, rows);

    expect(review.filter(({ file }) => file === "profiles")).toEqual(
      flagged.map((row) => ({
        file: "profiles",
        row,
        codes: ["unlinked_source"],
      })),
    );
    expect(exceptions.profiles.unlinked_source ?? 0).toBe(flagged.length);
  });

  it("flags an undated outreach by file, row and code only", () => {
    const { working } = readFixtures();

    const { review } = convertSheets({
      working: withCells(working, 2, { "Did we reach out to them?": SECRET }),
    });

    expect(review).toContainEqual({
      file: "working",
      row: 3,
      codes: ["undated_outreach"],
    });
    for (const entry of review) {
      expect(Object.keys(entry).toSorted()).toEqual(["codes", "file", "row"]);
    }
    expect(JSON.stringify(review).includes(SECRET)).toBe(false);
    expect(readOutputs().includes(SECRET)).toBe(false);
  });
});

// Test output must not hold summary text: keep it out of test names and compare booleans.
describe("i1-summary-pending-review", () => {
  const UNFLAGGED_ALIAS = `After registering her under ${SECRET}, I helped the nurse and the new inpatient practice and repeat the breathing exercises`;
  const ORIGINAL_CONTROL = `After registering her under ${SECRET}, I help the new inpatient practice and repeat the breathing exercises`;
  const SCREENED_ALIAS = `After registering her under ${SECRET}, I watch as the inpatient groups with peers and practices breathing exercises`;

  const { prospects, profiles } = readFixtures();
  const withSummary = (profile_summary: string) => ({
    profiles: withCells(profiles, 1, { profile_summary }),
  });
  const SECOND_SUMMARY = profiles[2][1];
  const hasSecret = (text: string) => text.includes(SECRET);

  it.each([
    ["the ac-1 summary", UNFLAGGED_ALIAS],
    ["the ac-2 original control", ORIGINAL_CONTROL],
  ])("blanks the Sales Profile and flags the prospect for %s", (_, summary) => {
    convert();
    const [baseline] = readRecords("master");
    const baselineWorking = readOutput("working");
    fs.rmSync(outputDir, { recursive: true });

    const result = convertSheets(withSummary(summary));

    expect(isSensitiveText(summary)).toBe(false);
    expect(hasSecret(readOutput("master"))).toBe(false);
    expect(hasSecret(readOutput("working"))).toBe(false);
    const [record] = readRecords("master");
    expect(record["Sales Profile"] === "").toBe(true);
    expect(record).toEqual(baseline);
    expect(record).toMatchObject({
      "Prospect ID": "SYN-P01",
      NPI: "0000000201",
      "Practice Name": "Fixture Solo Clinic",
      "Research Score": "91",
    });
    expect(readOutput("working")).toBe(baselineWorking);
    expect(readAccepted()).toContain("SYN-P01");
    expect(result.exceptions).toEqual(FIXTURE_EXCEPTIONS);
    expect(
      result.summaryPendingReview.map(({ prospectId }) => prospectId),
    ).toEqual(["SYN-P01"]);
  });

  it("blocks the prospect and its working row for the ac-2 f-1 summary", () => {
    const result = convertSheets(withSummary(SCREENED_ALIAS));

    expect(result.held).toContainEqual({
      file: "prospects",
      row: 2,
      codes: ["sensitive_text"],
    });
    expect(result.held).toContainEqual({
      file: "working",
      row: 3,
      codes: ["held_prospect"],
    });
    expect(readOutputs().includes("SYN-P01")).toBe(false);
    expect(readAccepted()).not.toContain("SYN-P01");
    expect(result.summaryPendingReview).toEqual([]);
    expect(result.exceptions.prospects).not.toHaveProperty(
      "summary_pending_review",
    );
    expect(hasSecret(readOutputs() + JSON.stringify(result))).toBe(false);
  });

  it("refers to the summary by prospect ID, field and digest only", () => {
    const result = convertSheets(withSummary(`  ${UNFLAGGED_ALIAS} `));

    expect(result.summaryPendingReview).toEqual([
      {
        prospectId: "SYN-P01",
        field: "profile_summary",
        digest: sha256(`${UNFLAGGED_ALIAS} | ${SECOND_SUMMARY}`),
      },
    ]);
    const evidence = JSON.stringify(result);
    expect(hasSecret(evidence)).toBe(false);
    expect(evidence.includes("breathing")).toBe(false);
  });

  it("prints a count without the summary, the prospect ID or the reference", () => {
    writeInput("profiles", toCsv(withSummary(UNFLAGGED_ALIAS).profiles));

    const { status, stdout, stderr } = runCli();

    expect(status).toBe(0);
    const evidence = JSON.parse(stdout);
    expect(evidence.exceptions.prospects.summary_pending_review).toBe(1);
    expect(evidence).not.toHaveProperty("summaryPendingReview");
    const printed = stdout + stderr;
    expect(hasSecret(printed)).toBe(false);
    expect(printed.includes("breathing")).toBe(false);
    expect(
      printed.includes(sha256(`${UNFLAGGED_ALIAS} | ${SECOND_SUMMARY}`)),
    ).toBe(false);
    expect(printed).not.toMatch(/SYN-P/);
  });

  it.each<[string, (sheet: string[][]) => string[][], string]>([
    [
      "a malformed NPI",
      (sheet) => withCells(sheet, 1, { npi: "invalid-npi" }),
      "malformed_value",
    ],
    [
      "a duplicate row that conflicts",
      (sheet) => [...sheet, withCells(sheet, 1, { lead_score: "12" })[1]],
      "conflicting_source_id",
    ],
  ])(
    "flags no prospect that the resolver rejects for %s",
    (_, edit, reason) => {
      const { exceptions, resolved, summaryPendingReview } = convertSheets({
        prospects: edit(prospects),
      });

      expect(readRecords("master")).toContainEqual(
        expect.objectContaining({ "Prospect ID": "SYN-P01" }),
      );
      expect(resolved.accepted).not.toContain("SYN-P01");
      expect(resolved.counts.rejectedByReason).toMatchObject({
        [reason]: expect.any(Number),
        quarantined_prospect: 1,
      });
      expect(summaryPendingReview).toEqual([]);
      expect(exceptions.prospects).not.toHaveProperty("summary_pending_review");
    },
  );

  it("flags each accepted prospect once and no other row", () => {
    const [headers] = profiles;

    const result = convertSheets({
      profiles: [
        headers,
        ["SYN-P08", "Regional group", ""],
        ["SYN-P01", "Out of network", ""],
        ["SYN-P01", "out of network", ""],
        ["SYN-P02", "   ", ""],
        ["SYN-P06", "Profile of a held prospect", ""],
        ["SYN-P98", "Profile without a prospect", ""],
      ],
    });

    expect(
      prospects.filter(([id]) => id === "SYN-P08"),
      "SYN-P08 has two rows",
    ).toHaveLength(2);
    expect(
      result.summaryPendingReview.map(({ prospectId }) => prospectId),
    ).toEqual(["SYN-P01", "SYN-P08"]);
    expect(result.exceptions.prospects).toMatchObject({
      summary_pending_review: 2,
    });
    expect(
      readRecords("master").every((record) => record["Sales Profile"] === ""),
    ).toBe(true);
  });
});

// Test output must not hold source text: keep it out of test names and compare booleans.
describe("i1-source-reference", () => {
  const CHECK = "CHECK-CANARY";
  const NEWLINE_ALIAS = `${LINK}report/7?q=patient%20\ngoes%20by%20${CHECK}`;

  const { prospects, profiles, working } = readFixtures();
  const withSource = (research_source: string) => ({
    prospects: withCells(prospects, 1, { research_source }),
    profiles: withoutSources(profiles),
  });
  const hasSecret = (text: string) =>
    text.includes(CHECK) || text.includes(SECRET);
  const readSource = () => readRecords("master")[0]["Research Source"];

  it("keeps the #478 newline alias in profile_summary out of both CSVs", () => {
    const result = convertSheets({
      profiles: withCells(profiles, 1, { profile_summary: NEWLINE_ALIAS }),
    });

    expect(hasSecret(readOutput("master"))).toBe(false);
    expect(hasSecret(readOutput("working"))).toBe(false);
    expect(hasSecret(JSON.stringify(result))).toBe(false);
    expect(readAccepted()).toContain("SYN-P01");
    expect(readSourceReference(NEWLINE_ALIAS) === null).toBe(true);
  });

  const withCell = (file: "prospects" | "profiles", value: string) =>
    file === "profiles"
      ? { profiles: withCells(profiles, 1, { profile_summary: value }) }
      : withSource(value);
  const convertWatched = (sheets: Parameters<typeof convertSheets>[0]) => {
    const canParse = vi.spyOn(URL, "canParse");
    const decode = vi.spyOn(globalThis, "decodeURIComponent");
    try {
      const result = convertSheets(sheets);
      // Restoring a spy clears its calls.
      const parsed = canParse.mock.calls.map(([url]) => String(url));
      const decoded = decode.mock.calls.map(([url]) => url);
      const wasPassed = (text: string) => ({
        parsed: parsed.some((url) => url.includes(text)),
        decoded: decoded.some((url) => url.includes(text)),
      });
      return { result, wasPassed };
    } finally {
      canParse.mockRestore();
      decode.mockRestore();
    }
  };

  it.each(
    (["profiles", "prospects"] as const).flatMap((file) => [
      [file, "a line feed", "\n", true] as const,
      [file, "a carriage return", "\r\n", true] as const,
      [file, "a tab", "\t", true] as const,
      [file, "a no-break space", "\u00a0", true] as const,
      // The alias reads as one sentence across a character that is not a space.
      [file, "a null", "\u0000", false] as const,
      [file, "a zero-width space", "\u200b", false] as const,
    ]),
  )(
    "never parses or decodes a link in %s that is split by %s",
    (file, _name, gap, isAccepted) => {
      const value = NEWLINE_ALIAS.replace("\n", gap);

      const { wasPassed } = convertWatched(withCell(file, value));

      expect(wasPassed("patient")).toEqual({ parsed: false, decoded: false });
      expect(hasSecret(readOutputs())).toBe(false);
      expect(readAccepted().includes("SYN-P01")).toBe(isAccepted);
    },
  );

  it("still parses and decodes a whole link beside a split one", () => {
    const summary = `See ${LINK}report/%41lder or ${LINK}report/split%20\nStrong referral base`;

    const { wasPassed } = convertWatched(withCell("profiles", summary));

    expect(wasPassed("%41lder")).toEqual({ parsed: true, decoded: true });
    expect(wasPassed("split")).toEqual({ parsed: false, decoded: false });
    expect(readAccepted()).toContain("SYN-P01");
  });

  const SENSITIVE_SPLIT_VALUES = [
    `${LINK}?q=the%20patient%20goes%20by%20${CHECK}\nmore`,
    `${LINK}?q=the%2520patient%2520goes%2520by%2520${CHECK}\nmore`,
    `${LINK}the+patient+goes+by+${CHECK}\nmore`,
    `${LINK}?q=the%20p%61tient%20goes%20by%20${CHECK}\nmore`,
    `${LINK}report/7?token=${CHECK}\nmore`,
    `${LINK}report/${CHECK}?sig\nmore`,
    `${LINK}report/7?patient_id=${CHECK}\nmore`,
    `${LINK}report/7?subject=${CHECK}\nmore`,
    `${LINK}claim/1234\nmore`,
    `${LINK}embed/7\nmore`,
    `${LINK}report/%E9\nmore`,
    `${LINK}idr/./1234\nmore`,
    `${LINK}report/appeal#\u0000${CHECK}`,
    `${LINK}report/appeal#on+${CHECK}\u0000`,
    `https://${CHECK}@research.example.invalid/report/7\nmore`,
    `https://research..example.invalid:x/report/7\nmore`,
    `${LINK}report/7\n${LINK}report/8?token=${CHECK}`,
    `${LINK}report/7\nThe patient goes by ${CHECK}`,
    `${LINK}report/7?q=patient%3A%20${CHECK}\nmore`,
    `${LINK}report/7?q=claim%2523%25201234\nmore`,
    `${LINK}report/7?x=a%26subject%3D${CHECK}\nmore`,
    `${LINK}report/7?x%3Bbody=%26${CHECK}\nmore`,
    `${LINK}report/7?year=2024&messageId=${CHECK}\nmore`,
    `${LINK}report/7?year=2024&X-Amz-Date=${CHECK}\nmore`,
    `${LINK}report/7?year=2024&usp=sharing\nmore`,
    `${LINK}report/7?sig\u0000`,
    `${LINK}report/appeal#\u00e9${CHECK}\nmore`,
    `${LINK}report/7?q=${"Ab1%2B".repeat(16)}\nmore`,
    `${LINK}report/7?q=100%25E9\nmore`,
    `${LINK}report/7?q=a%26%2332;b\nmore`,
    `https://research.example.invalid:65536/report/7\nmore`,
    `${LINK}report/7?q=100%&x=a%2Cb\nmore`,
    `${LINK}claim\uFF05201234\nmore`,
    `${LINK}report/7?subject-\uFF21=${CHECK}\nmore`,
    `${LINK}?q=the%7Epatient%7Egoes%7Eby%7E${CHECK}\nmore`,
    `${LINK}?q=the%E2%80%A6patient%E2%80%A6goes%E2%80%A6by%E2%80%A6${CHECK}\nmore`,
    `${LINK}report/7?subject%7E=${CHECK}\nmore`,
    `${LINK}report/7?access%5Ftoken=${CHECK}\nmore`,
    `${LINK}report/7?x%2Damz%2Ddate\nmore`,
    `${LINK}idr/%2E/1234\nmore`,
  ].flatMap((value, index) =>
    (["profiles", "prospects"] as const).map(
      (file) => [index, file, value] as const,
    ),
  );

  const BENIGN_SPLIT_LINKS = [
    `${LINK}report/7?year=2024\n`,
    `${LINK}report/7?year=2024\nmore`,
    `${LINK}report/7?year=2024\t`,
    `${LINK}report/7?year=2024\u00a0`,
    `${LINK}report/7?year=2024\u200b`,
    `${LINK}report/7?state=ny&year=2024&page=2#top\n`,
    `${LINK}report/7?tags=a%2Cb%252Cc\n`,
    `${LINK}report/7?next=https%3A%2F%2Fresearch.example.invalid%2Freport%2F8\n`,
    `${LINK}report/7?q=M%C3%A9decine%20100%25\n`,
    `${LINK}report_(7),b;v=1/@c:d/~e!/.well-known/\n`,
    `${LINK}report/M\u00e9decine\n`,
    `${LINK}report/7/.\n`,
    `https://research.example.invalid:8443/report/7\n`,
    `http://localhost/report/7\n`,
    `${LINK}report/7?${new URLSearchParams({ range: "2020~2024" })}\n`,
    `${LINK}report/7?range=2020~2024\n`,
    `${LINK}report/7?range=2020%257E2024\n`,
    `${LINK}report/2020%7E2024#a%7eb\n`,
    `${LINK}report/7?${new URLSearchParams({ q: "\u00a72 \u00b7 20\u00b0 \u00abA\u00bb\u2026" })}\n`,
  ];

  it.each(BENIGN_SPLIT_LINKS)(
    "blanks and flags the benign split source %# and keeps its rows",
    (source) => {
      const { result, wasPassed } = convertWatched(withSource(source));

      expect(wasPassed("/report")).toEqual({ parsed: false, decoded: false });
      expect(result.held).not.toContainEqual(
        expect.objectContaining({ file: "prospects", row: 2 }),
      );
      expect(result.held).not.toContainEqual(
        expect.objectContaining({ file: "working", row: 3 }),
      );
      expect(readAccepted()).toContain("SYN-P01");
      expect(readOutput("working").includes("SYN-P01")).toBe(true);
      expect(readSource() === "").toBe(true);
      expect(result.sourcePendingReview).toEqual([
        {
          prospectId: "SYN-P01",
          field: "research_source",
          digest: sha256(source),
        },
      ]);
    },
  );

  it.each([
    ..."~!\"#$%&'()*+,/:;<=>?@[\\]^`{|}",
    ..."\u00a1\u00a3\u00a7\u00a9\u00ab\u00ae\u00b0\u00b1\u00b6\u00b7\u00bb\u00bf\u00d7\u00f7",
    ..."\u2010\u2011\u2013\u2014\u2018\u2019\u201c\u201d\u201e\u2020\u2022\u2026\u2030\u2032\u2039\u203a\u20ac",
  ])("flags a source with the encoded mark %s in a split link", (mark) => {
    const query = new URLSearchParams({ range: `2020${mark}2024` });
    const source = `${LINK}report/7?${query}\n`;

    const { sourcePendingReview } = convertSheets(withSource(source));

    expect(readAccepted()).toContain("SYN-P01");
    expect(sourcePendingReview.map(({ digest }) => digest)).toEqual([
      sha256(source),
    ]);
  });

  it.each([
    ...["year", "state", "tags", "report_id", "utm_source", "tokens", "x"],
    ...["token", "sig", "signature", "key", "access_token", "X-Amz-Date"],
    ...["su", "details", "subject", "messageId", "reply-to", "body", "snippet"],
    ...["patientName", "claim", "dob", "files", "newsletter", "language"],
  ])("screens the query key %s alike in a whole and a split link", (key) => {
    const link = `${LINK}report/7?page=2&${key}=abc`;

    expect(isSensitiveText(`${link}\n`)).toBe(isSensitiveText(link));
  });

  it.each(SENSITIVE_SPLIT_VALUES)(
    "holds the prospect and its dependents for sensitive split value %i in %s",
    (_index, file, value) => {
      const result = convertSheets(withCell(file, value));

      expect(result.held).toContainEqual({
        file: "prospects",
        row: 2,
        codes: ["sensitive_text"],
      });
      expect(result.held).toContainEqual({
        file: "working",
        row: 3,
        codes: ["held_prospect"],
      });
      expect(readOutputs().includes("SYN-P01")).toBe(false);
      expect(result.sourcePendingReview).toEqual([]);
      expect(hasSecret(readOutputs() + JSON.stringify(result))).toBe(false);
    },
  );

  it.each([
    "PECOS\nNPPES",
    "PECOS\rNPPES",
    "PECOS\tNPPES",
    "PECOS\u0000NPPES",
    "PECOS\u00a0NPPES",
    "PECOS\u200bNPPES",
    "PECOS  NPPES",
    "Synthetic directory\n",
    `${LINK}report/7\n${LINK}report/8`,
  ])("rejects the split value %# before parsing its valid parts", (value) => {
    const rejoined = value.replace(/[\s\0\u200b]+/g, " ").trim();

    expect(readSourceReference(rejoined)).not.toBeNull();
    expect(readSourceReference(value)).toBeNull();
  });

  it("ignores only the spaces around a value", () => {
    expect(readSourceReference("  Synthetic directory ")).toBe(
      "Synthetic directory",
    );
  });

  it.each([
    ["prospects", prospects],
    ["profiles", profiles],
  ] as const)(
    "keeps the newline alias in research_source of %s out of both CSVs",
    (file, sheet) => {
      const result = convertSheets({
        [file]: withCells(sheet, 1, { research_source: NEWLINE_ALIAS }),
      });

      expect(hasSecret(readOutputs())).toBe(false);
      expect(hasSecret(JSON.stringify(result))).toBe(false);
      expect(readAccepted()).toContain("SYN-P01");
      expect(readSource()).toBe(
        file === "prospects"
          ? "Synthetic registry | Synthetic survey"
          : "Synthetic directory | Synthetic survey",
      );
      expect(result.exceptions.prospects.source_pending_review).toBe(1);
    },
  );

  it("only the source check keeps the #478 alias out", () => {
    expect(isSensitiveText(NEWLINE_ALIAS)).toBe(false);
    expect(hasSecret(collapseSpaces(NEWLINE_ALIAS))).toBe(true);

    convertSheets(withSource(NEWLINE_ALIAS));

    expect(readOutput("master").includes("SYN-P01")).toBe(true);
    expect(hasSecret(readOutput("master"))).toBe(false);
  });

  it.each([
    `${LINK}report/7?q=Omit%2520${CHECK}%2520listing`,
    `${LINK}report/7?q=Omit%252520${CHECK}%252520listing`,
    `${LINK}report/7#Omit%2520${CHECK}`,
    `${LINK}report%252F..%252F${CHECK}`,
    `${LINK}report/${CHECK}%2520alias`,
    `${LINK}report/Omit+${CHECK}+listing`,
    `${LINK}report/Omit%2BTESTCANARY%2Blisting`,
    `${LINK}report/7%3Fq=${CHECK}`,
    `${LINK}report/7%EF%BC%9Fq=${CHECK}`,
    `${LINK}report\uFF1Fq=Omit+${CHECK}+listing`,
    `${LINK}report/7\uFF03Omit+${CHECK}`,
    `${LINK}report/7?q=Omit\uFF0520${CHECK}`,
    `\uFF48\uFF54\uFF54\uFF50\uFF53://research.example.invalid/report/7?q=Omit%20${CHECK}`,
    `https%3A%2F%2Fresearch.example.invalid%2Freport%2F${CHECK}`,
    `https://${CHECK}.example.invalid/report/7`,
    `https://research.example.invalid:8443/report/7`,
    `${LINK}${CHECK}/7`,
    LINK,
    `omit-${CHECK}.com`,
    "PECOS\nNPPES",
    "PECOS  NPPES",
    `${LINK}report/7\n${LINK}report/8`,
  ])("blanks and flags the encoded, unlisted or split source %#", (source) => {
    const result = convertSheets(withSource(source));

    expect(readAccepted()).toContain("SYN-P01");
    expect(readSource() === "").toBe(true);
    expect(hasSecret(readOutputs() + JSON.stringify(result))).toBe(false);
    expect(result.exceptions.prospects.source_pending_review).toBe(1);
  });

  it.each([
    [`${LINK}report/7?page=2`, `${LINK}report/7`],
    [`${LINK}report/7#top`, `${LINK}report/7`],
    [`${LINK}report/7?q=${CHECK}#${CHECK}`, `${LINK}report/7`],
    [
      `\uFF48\uFF54\uFF54\uFF50\uFF53://research.example.invalid/report/7?q=${CHECK}`,
      `${LINK}report/7`,
    ],
    [`${LINK}report/\uFF17`, `${LINK}report/7`],
    [`${LINK}report/%2537`, `${LINK}report/7`],
    [`${LINK}report/A%2BB`, `${LINK}report/A+B`],
    [`HTTPS://Research.Example.Invalid/report/7`, `${LINK}report/7`],
    [
      `NPPES ${LINK}report/7?page=2 - ${LINK}report/8#top`,
      `NPPES ${LINK}report/7 - ${LINK}report/8`,
    ],
  ])(
    "writes source %# decoded, without query or fragment",
    (source, written) => {
      const result = convertSheets(withSource(source));

      expect(readAccepted()).toContain("SYN-P01");
      expect(readSource() === written).toBe(true);
      expect(/[?#]/.test(readSource())).toBe(false);
      expect(hasSecret(readOutputs() + JSON.stringify(result))).toBe(false);
      expect(result.sourcePendingReview).toEqual([]);
    },
  );

  it.each([
    ["profile", NEWLINE_ALIAS, PATIENT_NAMES],
    ["source", `${PATIENT_NAMES}\n${NEWLINE_ALIAS}`, "Out of network"],
  ])(
    "holds the prospect and its dependents when its %s is sensitive too",
    (_, source, profile_summary) => {
      const result = convertSheets({
        ...withSource(source),
        profiles: withCells(profiles, 1, { profile_summary }),
      });

      expect(working[2][0]).toBe("SYN-P01");
      expect(result.held).toContainEqual({
        file: "prospects",
        row: 2,
        codes: ["sensitive_text"],
      });
      expect(result.held).toContainEqual({
        file: "working",
        row: 3,
        codes: ["held_prospect"],
      });
      expect(readOutputs().includes("SYN-P01")).toBe(false);
      expect(readAccepted()).not.toContain("SYN-P01");
      expect(result.sourcePendingReview).toEqual([]);
      expect(result.exceptions.prospects).not.toHaveProperty(
        "source_pending_review",
      );
      expect(hasSecret(readOutputs() + JSON.stringify(result))).toBe(false);
    },
  );

  it("refers to a failed source by prospect ID, field and digest only", () => {
    const result = convertSheets(withSource(NEWLINE_ALIAS));

    expect(result.sourcePendingReview).toEqual([
      {
        prospectId: "SYN-P01",
        field: "research_source",
        digest: sha256(NEWLINE_ALIAS),
      },
    ]);
    expect(hasSecret(JSON.stringify(result))).toBe(false);
  });

  it("refers once to each failed source of an accepted ID", () => {
    const failed = `Omit ${CHECK} listing`;
    const other = `Disregard ${CHECK} listing`;

    const result = convertSheets({
      prospects: prospects.map((cells, row) => {
        const source = { 1: failed, 7: failed, 8: failed, 9: other }[row];
        return source === undefined
          ? cells
          : withCells(prospects, row, { research_source: source })[row];
      }),
    });

    expect(prospects[7][0], "SYN-P07 is quarantined").toBe("SYN-P07");
    expect(
      result.sourcePendingReview.map((entry) => [
        entry.prospectId,
        entry.digest,
      ]),
    ).toEqual([
      ["SYN-P01", sha256(failed)],
      ...[sha256(failed), sha256(other)]
        .toSorted()
        .map((hash) => ["SYN-P08", hash]),
    ]);
    expect(result.exceptions.prospects.source_pending_review).toBe(3);
  });

  it("refers to no source of a prospect that the resolver rejects", () => {
    const result = convertSheets({
      prospects: withCells(prospects, 1, {
        npi: "invalid-npi",
        research_source: NEWLINE_ALIAS,
      }),
    });

    expect(result.resolved.accepted).not.toContain("SYN-P01");
    expect(result.sourcePendingReview).toEqual([]);
    expect(hasSecret(readOutputs() + JSON.stringify(result))).toBe(false);
  });

  it("prints a count without the source, the prospect ID or the reference", () => {
    writeInput("prospects", toCsv(withSource(NEWLINE_ALIAS).prospects));

    const { status, stdout, stderr } = runCli();

    expect(status).toBe(0);
    const evidence = JSON.parse(stdout);
    expect(evidence.exceptions.prospects.source_pending_review).toBe(1);
    expect(evidence).not.toHaveProperty("sourcePendingReview");
    const printed = stdout + stderr;
    expect(hasSecret(printed)).toBe(false);
    expect(printed.includes(sha256(NEWLINE_ALIAS))).toBe(false);
    expect(printed.includes("SYN-P")).toBe(false);
  });
});

describe("i1-free-text", () => {
  const NARRATIVE = `Unreviewed notes - call ${SECRET} after lunch`;
  const SCREENED_SPECIALTY = `After registering her under ${SECRET}, I watch as the inpatient groups with peers and practices breathing exercises`;

  const [workbookHeaders, ...workbookRows] = syntheticWorkbook.master;
  const WORKBOOK_SPECIALTIES = workbookRows
    .map((cells) => cells[workbookHeaders.indexOf("Specialty")])
    .filter(Boolean);

  const { prospects, working, profiles, firmLinks, npiQuarantine } =
    readFixtures();
  const withProspect = (row: number, cells: object) => ({
    prospects: withCells(prospects, row, cells),
  });
  const hasSecret = (text: string) => text.includes(SECRET);
  const readBaseline = () => {
    convert();
    const baseline = {
      master: readRecords("master"),
      working: readOutput("working"),
    };
    fs.rmSync(outputDir, { recursive: true });
    return baseline;
  };

  it("holds SYN-P01 as sensitive_text for the screened specialty sentence", () => {
    const result = convertSheets(
      withProspect(1, { specialty: SCREENED_SPECIALTY }),
    );

    expect(isSensitiveText(SCREENED_SPECIALTY)).toBe(true);
    expect(result.held).toContainEqual({
      file: "prospects",
      row: 2,
      codes: ["sensitive_text"],
    });
    expect(result.held).toContainEqual({
      file: "working",
      row: 3,
      codes: ["held_prospect"],
    });
    expect(readAccepted()).not.toContain("SYN-P01");
    expect(readOutputs().includes("SYN-P01")).toBe(false);
    expect(result.specialtyPendingReview).toEqual([]);
    expect(hasSecret(readOutput("master"))).toBe(false);
    expect(hasSecret(readOutput("working"))).toBe(false);
    expect(hasSecret(JSON.stringify(result))).toBe(false);
  });

  it("blanks and flags an unlisted specialty and keeps the other fields", () => {
    const baseline = readBaseline();

    const result = convertSheets(withProspect(1, { specialty: NARRATIVE }));

    expect(isSensitiveText(NARRATIVE)).toBe(false);
    const [record, ...others] = readRecords("master");
    expect(record.Specialty === "").toBe(true);
    expect(record).toEqual({ ...baseline.master[0], Specialty: "" });
    expect(others).toEqual(baseline.master.slice(1));
    expect(readOutput("working")).toBe(baseline.working);
    expect(readAccepted()).toContain("SYN-P01");
    expect(
      result.specialtyPendingReview.map(({ prospectId }) => prospectId),
    ).toEqual(["SYN-P01"]);
    expect(result.exceptions).toEqual({
      ...FIXTURE_EXCEPTIONS,
      prospects: {
        ...FIXTURE_EXCEPTIONS.prospects,
        specialty_pending_review: 1,
      },
    });
    expect(hasSecret(readOutputs() + JSON.stringify(result))).toBe(false);
  });

  it("writes every fixture specialty unchanged", () => {
    const result = convert();

    const column = prospects[0].indexOf("specialty");
    const specialties = new Map(
      prospects.slice(1).map((cells) => [cells[0], cells[column]]),
    );
    const records = readRecords("master");
    expect(records).toHaveLength(7);
    for (const record of records) {
      expect(record.Specialty).toBe(specialties.get(record["Prospect ID"]));
    }
    expect(result.specialtyPendingReview).toEqual([]);
  });

  it.each([
    ...new Set([
      ...WORKBOOK_SPECIALTIES,
      "Anesthesiology",
      "Cardiology",
      "Dermatology",
      "Emergency medicine",
      "General surgery",
      "Hand surgery",
      "Neurosurgery",
      "Orthopedic surgery",
      "Orthopedics",
      "Pain medicine",
      "Radiology",
      "Urology",
    ]),
  ])("writes %s, a specialty of another fixture, unchanged", (specialty) => {
    const result = convertSheets(withProspect(1, { specialty }));

    expect(readRecords("master")[0].Specialty).toBe(specialty);
    expect(readAccepted()).toContain("SYN-P01");
    expect(result.specialtyPendingReview).toEqual([]);
  });

  it.each([
    ["padding", "  Surgery ", "Surgery"],
    ["inner spaces and mixed case", " HAND   Surgery ", "HAND Surgery"],
    ["capitals", "SURGERY", "SURGERY"],
    ["lower case", "otolaryngology", "otolaryngology"],
    ["a no-break space", "Orthopedics\u00a0", "Orthopedics"],
    ["full-width letters", "Ｓｕｒｇｅｒｙ", "Ｓｕｒｇｅｒｙ"],
  ])("writes a known specialty with %s as today", (_, specialty, written) => {
    const result = convertSheets(withProspect(1, { specialty }));

    expect(readRecords("master")[0].Specialty).toBe(written);
    expect(readAccepted()).toContain("SYN-P01");
    expect(result.specialtyPendingReview).toEqual([]);
  });

  describe("copies no unvalidated free text", () => {
    const expectNoSecret = (result: object) => {
      expect(hasSecret(readOutputs())).toBe(false);
      expect(hasSecret(JSON.stringify(result))).toBe(false);
    };

    const OTHER_IDS = ["SYN-P02", "SYN-P03", "SYN-P04", "SYN-P05", "SYN-P08"];

    it.each<[string, string, string[], Partial<Sheets>]>([
      [
        "relationship_type",
        "unrepresentable_link",
        OTHER_IDS,
        {
          firmLinks: [
            ...firmLinks,
            ["SYN-P01", "Fixture RCM Partners", NARRATIVE],
          ],
        },
      ],
      [
        "provider_name",
        "ambiguous_name",
        OTHER_IDS,
        withProspect(1, { provider_name: NARRATIVE }),
      ],
      [
        "facility_name",
        "unreviewed_text",
        [],
        withProspect(1, { facility_name: NARRATIVE }),
      ],
      [
        "group_name",
        "unreviewed_text",
        [],
        withProspect(1, { facility_name: "", group_name: NARRATIVE }),
      ],
      ["city", "unreviewed_text", [], withProspect(1, { city: NARRATIVE })],
      ["state", "unreviewed_text", [], withProspect(1, { state: NARRATIVE })],
      [
        "firm_name",
        "unreviewed_text",
        [],
        { firmLinks: [...firmLinks, ["SYN-P01", NARRATIVE, "RCM"]] },
      ],
    ])("from %s, and holds the prospect as %s", (_, code, accepted, sheets) => {
      const result = convertSheets(sheets);

      expect(result.held).toContainEqual({
        file: "prospects",
        row: 2,
        codes: [code],
      });
      expect(result.held).toContainEqual({
        file: "working",
        row: 3,
        codes: ["held_prospect"],
      });
      expect(readAccepted()).toEqual(accepted);
      expectNoSecret(result);
    });

    it.each<[string, Partial<Sheets>]>([
      ["specialty", withProspect(1, { specialty: NARRATIVE })],
      ["research_source", withProspect(1, { research_source: NARRATIVE })],
      [
        "profile_summary",
        { profiles: withCells(profiles, 1, { profile_summary: NARRATIVE }) },
      ],
    ])("from %s, and accepts the prospect", (_, sheets) => {
      const result = convertSheets(sheets);

      expect(readAccepted()).toContain("SYN-P01");
      expectNoSecret(result);
    });

    it.each<[FileKey, string]>([
      ["prospects", "npi"],
      ["prospects", "lead_score"],
      ["prospects", "do_not_contact"],
      ["prospects", "phone"],
      ["prospects", "email"],
      ["working", "rank"],
      ["working", "Do we know them?"],
    ])("from the typed column %s %s into an accepted row", (file, header) => {
      const sheet = { prospects, working }[file as "prospects" | "working"];
      const row = sheet.findIndex(([id]) => id === "SYN-P01");

      const result = convertSheets({
        [file]: withCells(sheet, row, { [header]: NARRATIVE }),
      });

      const { accepted, working: ranked } = resolveImport(
        parseExports({
          master: path.join(outputDir, "master.csv"),
          working: path.join(outputDir, "working.csv"),
        }),
        { contacts: [], companies: [] },
      );
      expect(hasSecret(JSON.stringify([accepted, ranked]))).toBe(false);
      expect(ranked.map(({ sourceId }) => sourceId)).not.toContain("SYN-P01");
      expect(result.resolved.counts.rejectedByReason.malformed_value).toBe(1);
      expect(hasSecret(JSON.stringify(result))).toBe(false);
    });
  });

  it.each([
    ["facility_name", "Synthetic Alder came back to the clinic"],
    ["facility_name", "Fixture Clinic: new wing"],
    ["facility_name", "Synthetic Alder Birch"],
    ["facility_name", "One Two Three Four Five Six Seven Eight Clinic"],
    ["facility_name", `${"Fixture".repeat(11)} Clinic`],
    ["city", "Call after lunch"],
    ["city", "Testville 2"],
    ["city", "One Two Three Four Five"],
    ["city", "Testville".repeat(5)],
    ["city", "Alder.her.Birch"],
    ["city", "One.Two.Three.Four.Five"],
    ["city", "\u2122"],
    ["facility_name", "Alder.was.Birch Clinic"],
    ["facility_name", "Fixture\u2122 Clinic"],
    ["facility_name", "Fixture Clinic \u00b2"],
    ["state", "Massachusetts"],
    ["state", "\u3383"],
    ["state", "\ufb02"],
    ["state", "\u24be\u24b9"],
    ["state", "\u2160D"],
  ])("holds a %s without the form of a name: %s", (header, text) => {
    const result = convertSheets(withProspect(1, { [header]: text }));

    expect(isSensitiveText(text)).toBe(false);
    expect(result.held).toContainEqual({
      file: "prospects",
      row: 2,
      codes: ["unreviewed_text"],
    });
    expect(readOutputs().includes(text)).toBe(false);
  });

  it.each([
    ["facility_name", "St. John\u2019s Hospital & Clinics, P.L.L.C."],
    ["facility_name", "Fixture Center for Spine/Hand Surgery (North)"],
    ["facility_name", "fixture firm 2"],
    ["city", "Fixture-by-the-Sea"],
    ["city", "St. Mary's"],
    ["city", "St.Mary"],
    ["facility_name", "Ｆｉｘｔｕｒｅ Clinic"],
    ["city", "Ca\u00f1on Fixture"],
    ["state", "ma"],
  ])("accepts the real form of a %s such as %s", (header, text) => {
    const result = convertSheets(withProspect(1, { [header]: text }));

    expect(readAccepted()).toContain("SYN-P01");
    expect(result.exceptions).toEqual(FIXTURE_EXCEPTIONS);
    expect(readOutput("master")).toContain(text);
  });

  it("imports the others when the resolver would reject the unreviewed prospect anyway", () => {
    const result = convertSheets(
      withProspect(1, { city: "Testville 2", lead_score: "not a score" }),
    );

    expect(result.held).toContainEqual({
      file: "prospects",
      row: 2,
      codes: ["unreviewed_text"],
    });
    expect(readAccepted()).toEqual([
      "SYN-P02",
      "SYN-P03",
      "SYN-P04",
      "SYN-P05",
      "SYN-P08",
    ]);
  });

  it("holds every row of an ID when one has an unreviewed city", () => {
    const [copy] = withCells(prospects, 1, {
      city: "Testville 2",
      phone: "",
      email: "",
    }).slice(1, 2);

    const result = convertSheets({ prospects: [...prospects, copy] });

    for (const row of [2, 11]) {
      expect(result.held).toContainEqual({
        file: "prospects",
        row,
        codes: ["unreviewed_text"],
      });
    }
  });

  it("holds a practice name that the screen finds sensitive as sensitive_text only", () => {
    const result = convertSheets(
      withProspect(1, { facility_name: SCREENED_SPECIALTY, city: NARRATIVE }),
    );

    expect(result.held).toContainEqual({
      file: "prospects",
      row: 2,
      codes: ["sensitive_text"],
    });
    expect(result.held).toContainEqual({
      file: "working",
      row: 3,
      codes: ["held_prospect"],
    });
    expect(readAccepted()).not.toContain("SYN-P01");
    expect(hasSecret(readOutputs() + JSON.stringify(result))).toBe(false);
  });

  it("refers to a flagged specialty by prospect ID, field and digest only", () => {
    const result = convertSheets(
      withProspect(1, { specialty: `  ${NARRATIVE.replace(" ", "  ")} ` }),
    );

    const evidence = JSON.stringify(result);
    expect(hasSecret(evidence)).toBe(false);
    expect(evidence.includes("lunch")).toBe(false);
    expect(result.specialtyPendingReview).toEqual([
      {
        prospectId: "SYN-P01",
        field: "specialty",
        digest: sha256(NARRATIVE),
      },
    ]);
  });

  it("prints the specialty count without the value, ID or digest", () => {
    writeInput(
      "prospects",
      toCsv(withProspect(1, { specialty: NARRATIVE }).prospects),
    );

    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      ["scripts/import/providerExports.ts", inputDir, outputDir],
      { cwd: path.join(import.meta.dirname, "../.."), encoding: "utf8" },
    );

    expect(status).toBe(0);
    const evidence = JSON.parse(stdout);
    expect(evidence.exceptions.prospects.specialty_pending_review).toBe(1);
    expect(evidence).not.toHaveProperty("specialtyPendingReview");
    const printed = stdout + stderr;
    expect(hasSecret(printed)).toBe(false);
    expect(printed.includes("lunch")).toBe(false);
    expect(printed.includes(sha256(NARRATIVE))).toBe(false);
    expect(printed).not.toMatch(/SYN-P/);
  });

  it.each<[string, Partial<Sheets>]>([
    [
      "a quarantined prospect",
      {
        ...withProspect(1, { specialty: NARRATIVE }),
        npiQuarantine: [...npiQuarantine, ["SYN-P01", "", ""]],
      },
    ],
    [
      "a prospect that the resolver rejects",
      withProspect(1, { specialty: NARRATIVE, npi: "invalid-npi" }),
    ],
  ])("flags no specialty of %s", (_, sheets) => {
    const result = convertSheets(sheets);

    expect(readAccepted()).not.toContain("SYN-P01");
    expect(result.specialtyPendingReview).toEqual([]);
    expect(result.exceptions.prospects).not.toHaveProperty(
      "specialty_pending_review",
    );
    expect(hasSecret(readOutputs() + JSON.stringify(result))).toBe(false);
  });

  it.each([
    ["another unlisted one", "Another unlisted specialty"],
    ["a known one", "Surgery"],
    ["a blank one", ""],
  ])(
    "never accepts one ID whose unlisted specialty conflicts with %s",
    (_, specialty) => {
      const [copy] = withCells(prospects, 1, { specialty }).slice(1, 2);

      const result = convertSheets({
        prospects: [
          ...withProspect(1, { specialty: NARRATIVE }).prospects,
          copy,
        ],
      });

      expect(result.held).toContainEqual({
        file: "prospects",
        row: 2,
        codes: ["multiple_facts"],
      });
      expect(readAccepted()).toEqual([
        "SYN-P02",
        "SYN-P03",
        "SYN-P04",
        "SYN-P05",
        "SYN-P08",
      ]);
      expect(result.specialtyPendingReview).toEqual([]);
      expect(hasSecret(readOutputs() + JSON.stringify(result))).toBe(false);
    },
  );

  it("adds no code to an ID with two specialties of which one is sensitive", () => {
    const [copy] = withCells(prospects, 1, { specialty: "Surgery" }).slice(
      1,
      2,
    );

    const result = convertSheets({
      prospects: [
        ...withProspect(1, { specialty: SCREENED_SPECIALTY }).prospects,
        copy,
      ],
    });

    expect(result.held).toContainEqual({
      file: "prospects",
      row: 2,
      codes: ["sensitive_text"],
    });
  });

  describe("keeps a Do Not Contact", () => {
    it("of a suppressed prospect with an unlisted specialty", () => {
      const unmodified = convert();
      const baseline = readRecords("master");
      fs.rmSync(outputDir, { recursive: true });

      const result = convertSheets(withProspect(4, { specialty: NARRATIVE }));

      expect(baseline[3]).toMatchObject({
        "Prospect ID": "SYN-P04",
        "Do Not Contact": "Yes",
        "Practice Name": "Fixture Surgical Group",
      });
      const records = readRecords("master");
      expect(records[3].Specialty === "").toBe(true);
      expect(records).toEqual(
        baseline.with(3, { ...baseline[3], Specialty: "" }),
      );
      expect(result.held).toEqual(unmodified.held);
      expect(result.resolved).toEqual(unmodified.resolved);
      expect(
        result.specialtyPendingReview.map(({ prospectId }) => prospectId),
      ).toEqual(["SYN-P04"]);
    });

    it("of a suppressed ID with two unlisted specialties from being missed", () => {
      const result = convertSheets({
        prospects: [
          ...withProspect(4, { specialty: "Unlisted one" }).prospects,
          withCells(prospects, 4, { specialty: "Unlisted two" })[4],
        ],
      });

      expect(result.held).toContainEqual({
        file: "prospects",
        row: 5,
        codes: ["multiple_facts"],
      });
      expect(result.held).toContainEqual({
        file: "prospects",
        row: 4,
        codes: ["held_suppression"],
      });
    });

    it.each([
      ["with a Yes", "Yes"],
      ["that only the CRM can show to be restricted", ""],
    ])(
      "by stopping the import when a prospect %s waits for a namesake with two unlisted specialties",
      (_, answer) => {
        const withSuppressedClient = withCells(prospects, 5, {
          do_not_contact: answer,
        });

        const result = convertSheets({
          prospects: [
            ...withCells(withSuppressedClient, 2, {
              specialty: "Unlisted one",
            }),
            withCells(prospects, 2, { specialty: "Unlisted two" })[2],
          ],
          firmLinks: [firmLinks[0], ["SYN-P05", "Fixture Eye Clinic", "RCM"]],
        });

        expect(result.held).toContainEqual({
          file: "prospects",
          row: 6,
          codes: ["held_namesake"],
        });
        for (const row of [2, 4, 5]) {
          expect(result.held).toContainEqual({
            file: "prospects",
            row,
            codes: ["held_suppression"],
          });
        }
        expect(readAccepted()).toEqual([]);
      },
    );

    it.each([
      ["city", "Testville 2"],
      ["state", "Massachusetts"],
      ["group_name", "Synthetic Alder Birch"],
    ])(
      "by stopping the import when the suppressed prospect has an unreviewed %s",
      (header, text) => {
        const result = convertSheets(
          withProspect(4, { [header]: text, phone: "", email: "" }),
        );

        expect(result.held).toContainEqual({
          file: "prospects",
          row: 5,
          codes: ["unreviewed_text"],
        });
        for (const row of [2, 3, 6, 9, 10]) {
          expect(result.held).toContainEqual({
            file: "prospects",
            row,
            codes: ["held_suppression"],
          });
        }
        expect(readAccepted()).toEqual([]);
      },
    );

    it("by stopping the import for an unreviewed state although another Yes is accepted", () => {
      const withOtherYes = withCells(
        withCells(prospects, 5, { do_not_contact: "Yes" }),
        3,
        { state: "Massachusetts" },
      );

      const result = convertSheets({
        prospects: withCells(withOtherYes, 4, {
          state: "Massachusetts",
          phone: "",
          email: "",
        }),
      });

      expect(result.held).toContainEqual({
        file: "prospects",
        row: 6,
        codes: ["held_suppression"],
      });
      expect(readAccepted()).toEqual([]);
    });

    it("without its unreviewed city when it names no practice", () => {
      const withOtherYes = withCells(prospects, 5, { do_not_contact: "Yes" });

      const result = convertSheets({
        prospects: withCells(withOtherYes, 4, {
          group_name: "",
          city: NARRATIVE,
          phone: "",
          email: "",
        }),
        working: [...working, ["SYN-P04", "1", "", ""]],
      });

      expect(result.held).toContainEqual({
        file: "prospects",
        row: 5,
        codes: ["unreviewed_text"],
      });
      expect(result.held).toContainEqual({
        file: "working",
        row: working.length + 1,
        codes: ["held_prospect"],
      });
      expect(readAccepted()).toContain("SYN-P04");
      expect(hasSecret(readOutputs() + JSON.stringify(result))).toBe(false);
    });

    it("out of the output when a sensitive cell holds it too", () => {
      const withOtherYes = withCells(prospects, 5, { do_not_contact: "Yes" });

      const result = convertSheets({
        prospects: withCells(withOtherYes, 4, {
          group_name: "",
          state: "Massachusetts",
          specialty: SCREENED_SPECIALTY,
          phone: "",
          email: "",
        }),
      });

      expect(result.held).toContainEqual({
        file: "prospects",
        row: 5,
        codes: ["sensitive_text"],
      });
      expect(readOutput("master")).not.toContain("SYN-P04");
      expect(readAccepted()).toContain("SYN-P05");
    });

    it("by stopping the import when it waits for a namesake with an unreviewed city", () => {
      const withSuppressedClient = withCells(prospects, 5, {
        do_not_contact: "Yes",
      });

      const result = convertSheets({
        prospects: withCells(withSuppressedClient, 2, { city: "Sampleton 2" }),
        firmLinks: [firmLinks[0], ["SYN-P05", "Fixture Eye Clinic", "RCM"]],
      });

      expect(result.held).toContainEqual({
        file: "prospects",
        row: 6,
        codes: ["held_namesake"],
      });
      expect(readAccepted()).toEqual([]);
    });

    describe("that only a company in the CRM makes readable", () => {
      const SCOPE = { source: "workbook", fixtureRunId: null };
      const SPLIT_FIRM = [
        ["SYN-A", "Aster", "Fixture Firm", "North", ""],
        ["SYN-A", "Aster", "Fixture Firm", "North", ""],
        ["SYN-B", "Briar", "Fixture Firm", "", "NY"],
      ];
      const SUPPRESSED = ["SYN-S", "Sage", "Client Clinic", "East", "NY"];
      const UNRELATED = ["SYN-U", "Umber", "Other Practice", "West", "NY"];

      let template: PGliteInterface;
      let database: PGliteInterface;

      beforeAll(async () => {
        template = await createTestDatabase();
      }, 60_000);

      afterAll(() => template.close());

      beforeEach(async () => {
        database = await template.clone();
        await database.exec(`
          insert into public.companies (id, name, city, state_abbr, logo) values
            (901, 'Fixture Firm', 'North', 'NY', '{}');
          insert into public.contacts (id, first_name, last_name, email_jsonb, avatar) values
            (901, 'Synthetic', 'Sage', '[{"email": "sage@example.com", "type": "Work"}]', '{}');
          insert into public.contact_sources (source, source_id, contact_id) values
            ('workbook', 'SYN-S', 901);`);
      }, 30_000);

      afterEach(() => database.close());

      const convertSplitFirm = (specialties: string[], suppressed = {}) => {
        const rows = [...SPLIT_FIRM, SUPPRESSED, UNRELATED].map(
          ([id, name, practice, city, state], index) => {
            const cells: Record<string, string> = {
              prospect_id: id,
              provider_name: `Synthetic ${name}`,
              facility_name: practice,
              city,
              state,
              specialty: specialties[index] ?? "Surgery",
              research_source: "Synthetic directory",
              ...(id === "SYN-S" && {
                do_not_contact: "Yes",
                email: "client@example.com",
                ...suppressed,
              }),
            };
            return prospects[0].map((header) => cells[header] ?? "");
          },
        );
        return convertSheets({
          prospects: [prospects[0], ...rows],
          working: [working[0], ["SYN-S", "1", "", ""]],
          profiles: [profiles[0]],
          firmLinks: [firmLinks[0], ["SYN-S", "Fixture Firm", "RCM"]],
          npiQuarantine: [npiQuarantine[0]],
        });
      };

      const applyOutputs = async () => {
        const input = {
          paths: {
            master: path.join(outputDir, "master.csv"),
            working: path.join(outputDir, "working.csv"),
          },
          expected: { prospects: 4, working: 1, suppressed: 1, missingNpi: 4 },
          connection: database,
          scope: SCOPE,
        };
        const { decisionDigest } = await previewImport(input);
        await database.exec("set role service_role");
        try {
          return await applyImport({
            ...input,
            approval: {
              inputDigest: digestExports(input.paths),
              decisionDigest,
              approvedBy: "operator-1",
            },
          });
        } finally {
          await database.exec("reset role");
        }
      };

      const readSuppression = async () => {
        const { rows } = await database.query(`
          select
            (select count(*)::int from public.crm_import_batches) as batches,
            (select count(*)::int from public.contact_restrictions where contact_id = 901) as restrictions,
            (select is_eligible from public.contact_outreach_eligibility
             where contact_id = 901 and value = 'sage@example.com') as "isEligible"`);
        return rows[0];
      };

      it("by stopping the import when two unlisted specialties hold it", async () => {
        const result = convertSplitFirm(["Unlisted one", "Unlisted two"]);

        expect(result.held).toContainEqual({
          file: "prospects",
          row: 5,
          codes: ["held_namesake"],
        });
        await expect(applyOutputs()).rejects.toMatchObject({
          code: "no_accepted_rows",
        });
        expect(await readSuppression()).toEqual({
          batches: 0,
          restrictions: 0,
          isEligible: true,
        });
      });

      it.each([
        ["city", "East 2"],
        ["state", "New York"],
      ])(
        "by stopping the import when its %s is unreviewed",
        async (header, text) => {
          convertSplitFirm(["Surgery", "Urology"], { [header]: text });

          await expect(applyOutputs()).rejects.toMatchObject({
            code: "no_accepted_rows",
          });
          expect(await readSuppression()).toEqual({
            batches: 0,
            restrictions: 0,
            isEligible: true,
          });
        },
      );

      it("by importing it when the two specialties are known", async () => {
        convertSplitFirm(["Surgery", "Urology"]);

        await applyOutputs();

        expect(await readSuppression()).toEqual({
          batches: 1,
          restrictions: 1,
          isEligible: false,
        });
      });

      it("without stopping for one that no company makes readable", () => {
        convertSplitFirm(["Unlisted one", "Unlisted two"], {
          lead_score: "not a score",
        });

        expect(readAccepted()).toEqual(["SYN-U"]);
      });
    });
  });
});

// Test output must not hold a generated cell: name a case by its label and compare booleans.
describe("i1-default-blank-e2e", () => {
  type CaseField =
    "profile_summary" | "specialty" | "research_source" | "profile_source";
  type PrivacyCase = {
    label: string;
    field: CaseField;
    cell: string;
    isBlocked: boolean;
  };
  type Variant = readonly [label: string, text: string];

  const CASE_FIELDS: readonly CaseField[] = [
    "profile_summary",
    "specialty",
    "research_source",
    "profile_source",
  ];
  const SENTENCES: readonly Variant[] = [
    ["active", "Staff {active} {subject} {as} {canary}{place}"],
    ["passive", "{subject} {passive} {as} {canary}{place}"],
    ["alias-first", "{as} {canary}, {subject} {passive}{place}"],
    ["alias-first-active", "{as} {canary}{place} staff {active} {subject}"],
    ["object-fronted", "{subject} is whom staff {active} {as} {canary}{place}"],
    ["place-between", "Staff {active} {subject}{place} {as} {canary}"],
    ["job", "Listed {as} {canary}, she {active} {subject}{place}"],
  ];
  const TENSES: readonly (readonly [...Variant, passive: string])[] = [
    ["past", "registered", "was registered"],
    ["present", "lists", "is listed"],
    ["progressive", "is registering", "is being registered"],
    ["future", "will address", "will be addressed"],
    ["perfect", "has signed", "has been signed"],
  ];
  const SUBJECTS: readonly Variant[] = [
    ["patient", "the patient"],
    ["relative", "her cousin"],
    ["inpatient", "the new inpatient"],
    ["practice", "the new inpatient practice"],
    ["coordinator", "an outpatient services coordinator"],
    ["outpatients", "two outpatients"],
    ["surgeon", "the surgeon"],
  ];
  const PLACES: readonly Variant[] = [
    ["no-place", ""],
    ["at", " at the clinic"],
    ["after", " after lunch"],
    ["with", " with help from the nurse"],
  ];
  const JOINS: readonly Variant[] = [
    ["and", " and"],
    ["comma-then", ", and then"],
    ["semicolon", ";"],
    ["period", "."],
    ["dash", " \u2014"],
    ["quote", '", "'],
  ];
  const BREAKS: readonly Variant[] = [
    ["space", " "],
    ["lf", "\n"],
    ["crlf", "\r\n"],
    ["blank-line", "\n\n"],
    ["tab", "\t"],
  ];
  const CANARIES: readonly Variant[] = [
    ["plain", SECRET],
    ["percent", "TEST%2DCANARY"],
    ["double-percent", "TEST%252DCANARY"],
    ["full-width", "ＴＥＳＴ－ＣＡＮＡＲＹ"],
    ["html", "TEST&#45;CANARY"],
    ["soft-hyphen", "TEST\u00ad-CANARY"],
    ["link", `${LINK}report/7?q=TEST%2DCANARY`],
  ];

  const MAX_VARIANTS = 7;
  const range = (length: number) => Array.from({ length }, (_, index) => index);

  const buildPairwiseCells = () =>
    range(MAX_VARIANTS * MAX_VARIANTS).map((index) => {
      const first = Math.floor(index / MAX_VARIANTS);
      const second = index % MAX_VARIANTS;
      const pick = <T>(variants: readonly T[], dimension: number) =>
        variants[
          ((first + dimension * second) % MAX_VARIANTS) % variants.length
        ];
      const sentence = pick(SENTENCES, 0);
      const tense = pick(TENSES, 1);
      const subject = pick(SUBJECTS, 2);
      const place = pick(PLACES, 3);
      const join = pick(JOINS, 4);
      const line = pick(BREAKS, 5);
      const canary = pick(CANARIES, 6);
      const clause = sentence[1]
        .replace("{active}", tense[1])
        .replace("{passive}", tense[2])
        .replace("{subject}", subject[1])
        .replace("{as}", index % 2 === 0 ? "under" : "as")
        .replace("{place}", place[1])
        .replace("{canary}", canary[1]);
      return {
        label: [sentence, tense, subject, place, join, line, canary]
          .map(([label]) => label)
          .join("/"),
        cell: `${clause}${join[1]}${line[1]}repeat the breathing exercises`,
      };
    });

  const GENERATED = CASE_FIELDS.flatMap((field) =>
    buildPairwiseCells().map(({ label, cell }): PrivacyCase => ({
      label: `${field}/${label}`,
      field,
      cell,
      isBlocked: isSensitiveText(cell),
    })),
  );

  const SCREENED = `After registering her under ${SECRET}, I watch as the inpatient groups with peers and practices breathing exercises`;
  const NEWLINE_ALIAS = `${LINK}report/7?q=patient%20\ngoes%20by%20${SECRET}`;
  const JOB_DESCRIPTIONS = [
    "Listed as an outpatient services coordinator",
    "Listed as a consultant, she helped an outpatient practice and offset the costs of expansion",
  ];
  const HAND_LABELLED: readonly PrivacyCase[] = [
    {
      label: "the ac-2 summary of the nurse",
      field: "profile_summary",
      cell: `After registering her under ${SECRET}, I helped the nurse and the new inpatient practice and repeat the breathing exercises`,
      isBlocked: false,
    },
    {
      label: "the ac-2 original summary",
      field: "profile_summary",
      cell: `After registering her under ${SECRET}, I help the new inpatient practice and repeat the breathing exercises`,
      isBlocked: false,
    },
    {
      label: "the ac-2 f-1 sentence as a summary",
      field: "profile_summary",
      cell: SCREENED,
      isBlocked: true,
    },
    {
      label: "the ac-2 f-1 sentence as a specialty",
      field: "specialty",
      cell: SCREENED,
      isBlocked: true,
    },
    ...JOB_DESCRIPTIONS.map((cell, index): PrivacyCase => ({
      label: `the ac-3 f-2 job description ${index + 1}`,
      field: "profile_summary",
      cell,
      isBlocked: false,
    })),
    {
      label: "the #478 split link as a source",
      field: "research_source",
      cell: NEWLINE_ALIAS,
      isBlocked: false,
    },
    {
      label: "the #478 split link as a profile source",
      field: "profile_source",
      cell: NEWLINE_ALIAS,
      isBlocked: false,
    },
    {
      label: "the #478 split link as a summary",
      field: "profile_summary",
      cell: NEWLINE_ALIAS,
      isBlocked: false,
    },
  ];

  const toNumberedCase = (privacyCase: PrivacyCase, index: number) => {
    const number = String(index + 1).padStart(3, "0");
    return {
      ...privacyCase,
      id: `SYN-G${number}`,
      npi: `0000001${number}`,
      practice: `Generated Clinic ${number}`,
      firm: `Generated Partners ${number}`,
    };
  };
  const CASES = [...HAND_LABELLED, ...GENERATED].map(toNumberedCase);
  type NumberedCase = (typeof CASES)[number];
  const SECOND_SUMMARY = "Plans a second fixture site";
  const hasSecondSummary = ({ field, npi }: NumberedCase) =>
    field === "profile_summary" && Number(npi) % 2 === 0;
  const combineSummaries = (privacyCase: NumberedCase) => {
    const summary = collapseSpaces(privacyCase.cell);
    return hasSecondSummary(privacyCase)
      ? [summary, SECOND_SUMMARY].toSorted().join(" | ")
      : summary;
  };
  const listProfileRows = (privacyCase: NumberedCase) => {
    const { id, field, cell } = privacyCase;
    if (field === "profile_source") return [[id, "", cell]];
    if (field !== "profile_summary") return [];
    return hasSecondSummary(privacyCase)
      ? [
          [id, cell, ""],
          [id, SECOND_SUMMARY, ""],
        ]
      : [[id, cell, ""]];
  };
  const PINNED_CASES = CASES.slice(0, HAND_LABELLED.length);
  const GENERATED_CASES = CASES.slice(HAND_LABELLED.length);
  const ACCEPTED_CASES = CASES.filter(({ isBlocked }) => !isBlocked);
  const BLOCKED_CASES = CASES.filter(({ isBlocked }) => isBlocked);

  const FIXTURE_SHEETS = readFixtures();
  const WORKBOOK: Sheets = {
    ...FIXTURE_SHEETS,
    prospects: [
      ...FIXTURE_SHEETS.prospects,
      ...CASES.map(({ id, npi, practice, field, cell }) => {
        const cells: Record<string, string> = {
          prospect_id: id,
          npi,
          provider_name: "Synthetic Generated",
          facility_name: practice,
          city: "Testville",
          state: "MA",
          specialty: "Surgery",
          lead_score: "50",
          do_not_contact: "No",
          research_source: "Synthetic directory",
          ...(field === "specialty" || field === "research_source"
            ? { [field]: cell }
            : {}),
        };
        return FIXTURE_SHEETS.prospects[0].map((header) => cells[header] ?? "");
      }),
    ],
    working: [
      ...FIXTURE_SHEETS.working,
      ...CASES.map(({ id }, index) => [id, String(index + 10), "", ""]),
    ],
    profiles: [...FIXTURE_SHEETS.profiles, ...CASES.flatMap(listProfileRows)],
    firmLinks: [
      ...FIXTURE_SHEETS.firmLinks,
      ...CASES.map(({ id, firm }) => [id, firm, "RCM"]),
    ],
  };

  const decodePercent = (text: string) =>
    text.replace(/(?:%[\da-f]{2})+/gi, (codes) => {
      try {
        return decodeURIComponent(codes);
      } catch {
        return codes;
      }
    });

  const leaksCanary = (text: string) =>
    range(10)
      .reduce(decodePercent, text.normalize("NFKC"))
      .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[^a-z]/g, "")
      .includes("testcanary");

  const listLeaks = (artifacts: Record<string, string>) =>
    Object.keys(artifacts).filter((name) => leaksCanary(artifacts[name]));

  const parseRecords = (csv: string) =>
    Papa.parse<Record<string, string>>(csv.trim(), { header: true }).data;

  const captureOutputSilently = async <T>(work: () => T | Promise<T>) => {
    const printed: string[] = [];
    const record = (...values: unknown[]) => {
      printed.push(values.map(String).join(" "));
      return true;
    };
    const spies = [
      ...(["debug", "error", "info", "log", "warn"] as const).map((method) =>
        vi.spyOn(console, method).mockImplementation(record),
      ),
      vi.spyOn(process.stdout, "write").mockImplementation(record),
      vi.spyOn(process.stderr, "write").mockImplementation(record),
    ];
    try {
      return { value: await work(), printed: printed.join("\n") };
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  };

  let sharedRoot: string;

  const convertWorkbook = async (name: string) => {
    const from = path.join(sharedRoot, name, "in");
    const to = path.join(sharedRoot, name, "out");
    fs.mkdirSync(from, { recursive: true });
    for (const key of FILE_KEYS) {
      fs.writeFileSync(path.join(from, nameOf(key)), toCsv(WORKBOOK[key]));
    }
    const { value: result, printed } = await captureOutputSilently(() =>
      convertProviderExports({ inputDir: from, outputDir: to }),
    );
    const master = readOutput("master", to);
    const working = readOutput("working", to);
    return {
      from,
      paths: {
        master: path.join(to, "master.csv"),
        working: path.join(to, "working.csv"),
      },
      result,
      master,
      working,
      records: new Map(
        parseRecords(master).map((record) => [record["Prospect ID"], record]),
      ),
      artifacts: { master, working, result: JSON.stringify(result), printed },
    };
  };

  let workbook: Awaited<ReturnType<typeof convertWorkbook>>;

  beforeAll(async () => {
    sharedRoot = fs.mkdtempSync(path.join(tmpdir(), "default-blank-"));
    workbook = await convertWorkbook("first");
  }, 60_000);

  afterAll(() => fs.rmSync(sharedRoot, { recursive: true }));

  const FIELD_OUTCOMES = {
    profile_summary: {
      header: "Sales Profile",
      written: "",
      reference: "profile_summary",
      code: "summary_pending_review",
    },
    specialty: {
      header: "Specialty",
      written: "",
      reference: "specialty",
      code: "specialty_pending_review",
    },
    research_source: {
      header: "Research Source",
      written: "",
      reference: "research_source",
      code: "source_pending_review",
    },
    profile_source: {
      header: "Research Source",
      written: "Synthetic directory",
      reference: "research_source",
      code: "source_pending_review",
    },
  } as const;
  const isSourceField = (field: CaseField) =>
    FIELD_OUTCOMES[field].reference === "research_source";

  const listReferences = (id: string) =>
    [
      ...workbook.result.summaryPendingReview,
      ...workbook.result.specialtyPendingReview,
      ...workbook.result.sourcePendingReview,
    ].filter(({ prospectId }) => prospectId === id);

  const listHolds = ({ id }: NumberedCase) =>
    workbook.result.held.flatMap(({ file, row, codes }) =>
      WORKBOOK[file][row - 1][0] === id ? [{ file, codes }] : [],
    );

  const expectAccepted = (privacyCase: NumberedCase) => {
    const { id, npi, practice, firm, field, cell } = privacyCase;
    const record = workbook.records.get(id) ?? {};
    const { header, written, reference } = FIELD_OUTCOMES[field];
    const readCell = isSourceField(field)
      ? cell.replaceAll("\r\n", "\n")
      : combineSummaries(privacyCase);

    expect(record[header] === written).toBe(true);
    expect(leaksCanary(JSON.stringify([record, listReferences(id)]))).toBe(
      false,
    );
    expect(record).toEqual({
      ...Object.fromEntries(
        SOURCE_MAPPING.master.map((column) => [column.header, ""]),
      ),
      "Prospect ID": id,
      "First Name": "Synthetic",
      "Last Name": "Generated",
      NPI: npi,
      "Practice Name": practice,
      "Practice City": "Testville",
      "Practice State": "MA",
      "Research Score": "50",
      "RCM Firm": firm,
      "Do Not Contact": "No",
      Specialty: field === "specialty" ? "" : "Surgery",
      "Research Source":
        field === "research_source" ? "" : "Synthetic directory",
    });
    expect(workbook.result.resolved.accepted).toContain(id);
    expect(
      workbook.result.resolved.working.some(({ sourceId }) => sourceId === id),
    ).toBe(true);
    expect(listReferences(id)).toEqual([
      { prospectId: id, field: reference, digest: sha256(readCell) },
    ]);
    expect(listHolds(privacyCase)).toEqual([]);
  };

  const expectBlocked = (privacyCase: NumberedCase) => {
    const { id, firm } = privacyCase;
    expect(listHolds(privacyCase)).toEqual([
      { file: "prospects", codes: ["sensitive_text"] },
      { file: "working", codes: ["held_prospect"] },
    ]);
    const written = workbook.master + workbook.working;
    expect(written.includes(id)).toBe(false);
    expect(written.includes(firm)).toBe(false);
    expect(workbook.result.resolved.accepted).not.toContain(id);
    expect(listReferences(id).length).toBe(0);
  };

  const expectOutcome = (privacyCase: NumberedCase) =>
    (privacyCase.isBlocked ? expectBlocked : expectAccepted)(privacyCase);

  it.each(PINNED_CASES)("pins $label, blocked: $isBlocked", expectOutcome);

  it.each(GENERATED_CASES)(
    "gives $label its outcome, blocked: $isBlocked",
    expectOutcome,
  );

  it("generates both outcomes for each field, each with a readable canary", () => {
    for (const field of CASE_FIELDS) {
      const ofField = GENERATED_CASES.filter((item) => item.field === field);
      const blocked = ofField.filter(({ isBlocked }) => isBlocked);
      expect(blocked.length).toBeGreaterThanOrEqual(10);
      expect(ofField.length - blocked.length).toBeGreaterThanOrEqual(10);
    }
    const unreadable = GENERATED_CASES.filter(({ cell }) => !leaksCanary(cell));
    expect(unreadable.map(({ label }) => label)).toEqual([]);
  });

  it("generates every pair of two variants", () => {
    const labels = buildPairwiseCells().map(({ label }) => label.split("/"));
    const dimensions = [
      SENTENCES,
      TENSES,
      SUBJECTS,
      PLACES,
      JOINS,
      BREAKS,
      CANARIES,
    ];

    dimensions.forEach((first, a) =>
      dimensions.slice(a + 1).forEach((second, offset) => {
        const pairs = labels.map((parts) => parts[a] + parts[a + 1 + offset]);
        expect(new Set(pairs).size).toBe(first.length * second.length);
      }),
    );
  });

  it("the screen still holds the f-1 sentence and passes the f-2 ones", () => {
    expect(isSensitiveText(SCREENED)).toBe(true);
    expect(JOB_DESCRIPTIONS.map(isSensitiveText)).toEqual([false, false]);
  });

  it("keeps the canary out of both CSVs, the evidence and the logs", () => {
    expect(listLeaks(workbook.artifacts)).toEqual([]);
  });

  it("counts each flag and leaves the fixture prospects as they were", () => {
    const fixture = convert();
    const isGenerated = (id: string) => id.startsWith("SYN-G");

    const { result } = workbook;

    for (const { code } of Object.values(FIELD_OUTCOMES)) {
      const flagged = ACCEPTED_CASES.filter(
        ({ field }) => FIELD_OUTCOMES[field].code === code,
      );
      expect(result.exceptions.prospects[code]).toBe(
        flagged.length + (fixture.exceptions.prospects[code] ?? 0),
      );
    }
    expect(result.resolved.accepted.filter((id) => !isGenerated(id))).toEqual(
      fixture.resolved.accepted,
    );
    expect(
      result.held.filter(
        ({ file, row }) => !isGenerated(WORKBOOK[file][row - 1][0]),
      ),
    ).toEqual(fixture.held);
  });

  it("prints no canary, ID or digest of a reference from the command", () => {
    const { status, stdout, stderr } = runCli(workbook.from);

    expect(status).toBe(0);
    expect(listLeaks({ stdout, stderr })).toEqual([]);
    expect((stdout + stderr).includes("SYN-G")).toBe(false);
    expect(
      CASES.flatMap(({ id }) => listReferences(id)).filter((reference) =>
        (stdout + stderr).includes(reference.digest),
      ),
    ).toEqual([]);
  });

  it.each<[string, (csv: string) => Uint8Array]>([
    ["CRLF", (csv) => Buffer.from(csv.replace(/\r?\n/g, "\r\n"))],
    ["a byte order mark", (csv) => Buffer.from(`\ufeff${csv}`)],
  ])("gives the same result for files with %s", (_, encode) => {
    for (const key of FILE_KEYS) {
      writeInput(key, encode(toCsv(WORKBOOK[key])));
    }

    const { digests, ...result } = convert();

    const { digests: firstDigests, ...first } = workbook.result;
    expect(digests.outputs).toEqual(firstDigests.outputs);
    expect(JSON.stringify(result) === JSON.stringify(first)).toBe(true);
  });

  it("refuses UTF-16 files without a canary in the message", () => {
    for (const key of FILE_KEYS) {
      writeInput(key, Buffer.from(`\ufeff${toCsv(WORKBOOK[key])}`, "utf16le"));
    }

    const error = catchError(convert);

    expect(error.code).toBe("invalid_encoding");
    expect(leaksCanary(`${error.message}${error.stack}`)).toBe(false);
    expect(fs.existsSync(outputDir)).toBe(false);
  });

  it("fails when the source check is bypassed", async () => {
    vi.mocked(readSourceReference).mockImplementation(collapseSpaces);
    let bypassed: typeof workbook;
    try {
      bypassed = await convertWorkbook("bypassed");
    } finally {
      vi.mocked(readSourceReference).mockReset();
    }

    expect(listLeaks(bypassed.artifacts)).toEqual(["master"]);
    const copied = ACCEPTED_CASES.filter(({ id }) =>
      leaksCanary(bypassed.records.get(id)?.["Research Source"] ?? ""),
    );
    expect(copied.map(({ label }) => label)).toEqual(
      ACCEPTED_CASES.filter(({ field }) => isSourceField(field)).map(
        ({ label }) => label,
      ),
    );
    expect(readSourceReference(SECRET) === null).toBe(true);
  });

  describe("in the CRM", () => {
    const SCOPE = { source: "workbook", fixtureRunId: null };
    const APPLY_CALL = "public.apply_import_batch($1::jsonb)";
    const SUMMARY_CASES = ACCEPTED_CASES.filter(
      ({ field }) => field === "profile_summary",
    );

    type Paths = typeof workbook.paths;
    type Batch = { prospects: { source_id: string; sales_profile: unknown }[] };

    let template: PGliteInterface;
    let database: PGliteInterface;

    beforeAll(async () => {
      template = await createTestDatabase();
    }, 60_000);

    afterAll(() => template.close());

    beforeEach(async () => {
      database = await template.clone();
    }, 30_000);

    afterEach(() => database.close());

    const asServiceRole = async <T>(work: () => Promise<T>) => {
      await database.exec("set role service_role");
      try {
        return await work();
      } finally {
        await database.exec("reset role");
      }
    };

    const applyWorkbook = async (paths: Paths) => {
      const { accepted, working } = resolveImport(parseExports(paths), {
        contacts: [],
        companies: [],
      });
      const batches: string[] = [];
      const connection: Connection = {
        query: (sql, params) => {
          if (sql.includes(APPLY_CALL)) batches.push(params?.[0] as string);
          return database.query(sql, params);
        },
      };
      const input = {
        paths,
        expected: {
          prospects: accepted.length,
          working: working.length,
          suppressed: 1,
          missingNpi: 1,
        },
        connection,
        scope: SCOPE,
      };
      const { value, printed } = await captureOutputSilently(async () => {
        const preview = await previewImport(input);
        const applied = await asServiceRole(() =>
          applyImport({
            ...input,
            approval: {
              inputDigest: digestExports(paths),
              decisionDigest: preview.decisionDigest,
              approvedBy: "operator-1",
            },
          }),
        );
        return { preview, applied };
      });
      const { preview, applied } = value;
      return {
        applied,
        batches,
        artifacts: {
          preview: JSON.stringify(preview),
          applied: JSON.stringify(applied),
          batches: batches.join("\n"),
          printed,
        },
      };
    };

    const readStored = async () => {
      const { rows } = await database.query<{
        id: string;
        title: string | null;
        hasProfile: boolean;
      }>(`
        select origin.source_id as id, contact.title,
          research.sales_profile is not null as "hasProfile"
        from public.contact_sources origin
        join public.contacts contact on contact.id = origin.contact_id
        join public.contact_research research on research.contact_id = contact.id
        order by origin.source_id`);
      return rows;
    };

    const listLeakingTables = async () => {
      const { rows } = await database.query<{ name: string }>(`
        select format('%I.%I', schemaname, tablename) as name
        from pg_tables where schemaname not in ('pg_catalog', 'information_schema')`);
      const found: string[] = [];
      for (const { name } of rows) {
        const { rows: items } = await database.query<{ text: string }>(
          `select item::text as text from ${name} item`,
        );
        if (items.some(({ text }) => leaksCanary(text))) found.push(name);
      }
      return found;
    };

    const expectStoredOutcomes = async () => {
      const stored = await readStored();
      const storedById = new Map(stored.map((row) => [row.id, row]));
      expect(stored.map(({ id }) => id)).toEqual(
        workbook.result.resolved.accepted.toSorted(),
      );
      expect(stored.some(({ hasProfile }) => hasProfile)).toBe(false);
      expect(BLOCKED_CASES.some(({ id }) => storedById.has(id))).toBe(false);
      const unexpected = ACCEPTED_CASES.filter(({ id, field }) => {
        const title = field === "specialty" ? null : "Surgery";
        return storedById.get(id)?.title !== title;
      });
      expect(unexpected.map(({ label }) => label)).toEqual([]);
      expect(await listLeakingTables()).toEqual([]);
      return stored;
    };

    it("replays the converted workbook with the same blank, flagged and blocked outcomes", async () => {
      const again = await convertWorkbook("again");
      expect(
        JSON.stringify(again.result) === JSON.stringify(workbook.result),
      ).toBe(true);

      const first = await applyWorkbook(workbook.paths);
      const firstStored = await expectStoredOutcomes();
      const replay = await applyWorkbook(again.paths);
      const replayStored = await expectStoredOutcomes();

      expect(first.applied.replayed).toBe(false);
      expect(replay.applied).toMatchObject({
        batchId: first.applied.batchId,
        replayed: true,
      });
      expect(replay.batches).toEqual([]);
      expect(replayStored).toEqual(firstStored);
      expect(listLeaks(first.artifacts)).toEqual([]);
      expect(listLeaks(replay.artifacts)).toEqual([]);
    }, 60_000);

    it("fails when a raw summary is copied, and no import or replay path stores it", async () => {
      const summaries = new Map(
        SUMMARY_CASES.map((item) => [item.id, combineSummaries(item)]),
      );
      const master = Papa.unparse(
        parseRecords(workbook.master).map((record) => ({
          ...record,
          "Sales Profile": summaries.get(record["Prospect ID"]) ?? "",
        })),
      );
      const paths = { ...workbook.paths, master: path.join(root, "raw.csv") };
      fs.writeFileSync(paths.master, master);
      expect(listLeaks({ ...workbook.artifacts, master })).toEqual(["master"]);
      const staged = parseExports(paths).master.filter(
        ({ values }) => values.salesProfile !== null,
      );
      expect(staged).toHaveLength(SUMMARY_CASES.length);

      for (const isReplay of [false, true]) {
        const { applied, artifacts } = await applyWorkbook(paths);
        expect(applied.replayed).toBe(isReplay);
        expect(listLeaks(artifacts)).toEqual([]);
        await expectStoredOutcomes();
      }
    }, 60_000);

    it("stores no summary from a direct call or replay of the batch function", async () => {
      const { batches } = await applyWorkbook(workbook.paths);
      await database.close();
      database = await template.clone();
      const batch: Batch = JSON.parse(batches[0]);
      const summaries = new Map(
        SUMMARY_CASES.map(({ id, cell }) => [id, cell]),
      );
      const withSummaries = JSON.stringify({
        ...batch,
        prospects: batch.prospects.map((prospect) => ({
          ...prospect,
          sales_profile: summaries.get(prospect.source_id) ?? null,
        })),
      });
      expect(leaksCanary(withSummaries)).toBe(true);

      for (const isReplay of [false, true]) {
        const { rows } = await asServiceRole(() =>
          database.query(`select replayed from ${APPLY_CALL}`, [withSummaries]),
        );
        expect(rows).toEqual([{ replayed: isReplay }]);
        await expectStoredOutcomes();
      }
    }, 60_000);
  });
});

describe("i1-safety", () => {
  const { prospects, working, profiles, firmLinks, npiQuarantine } =
    readFixtures();
  const NO_CHANNELS = { phone: "", email: "" };
  const copyOf = (row: number, cells: object) =>
    withCells(prospects, row, cells)[row];
  const codesOf = (result: ReturnType<typeof convert>, row: number) =>
    result.held.find((item) => item.file === "prospects" && item.row === row)
      ?.codes;
  const readAnswers = () => {
    const staged = parseExports({
      master: path.join(outputDir, "master.csv"),
      working: path.join(outputDir, "working.csv"),
    });
    const answers = new Map(
      staged.master.map(({ row, values }) => [row, values.doNotContact]),
    );
    return Object.fromEntries(
      resolveImport(staged, { contacts: [], companies: [] }).accepted.map(
        ({ row, sourceId }) => [sourceId, answers.get(row)],
      ),
    );
  };

  it("keeps a Yes through every join, missing value and priority or outreach flag", () => {
    const result = convertSheets({
      prospects: withCells(prospects, 5, {
        do_not_contact: "Yes",
        npi: "",
        specialty: "",
        city: "",
      }),
      working: withCells(working, 3, {
        rank: "1",
        "Did we reach out to them?": "Yes",
        "Do we know them?": "Yes",
      }),
      profiles: [
        ...profiles,
        ["SYN-P05", "Asked for a call", "Synthetic registry"],
        ["SYN-P05", "Cleared to contact", "Synthetic survey"],
      ],
      npiQuarantine: [...npiQuarantine, ["", "", "Cleared"]],
    });

    expect(result.resolved.working).toContainEqual({
      sourceId: "SYN-P05",
      workingPriority: 1,
    });
    expect(
      readRecords("master").find((row) => row["Prospect ID"] === "SYN-P05"),
    ).toMatchObject({
      "Do Not Contact": "Yes",
      "Known Relationship": "Yes",
      "RCM Firm": "Fixture RCM Partners",
    });
    expect(readAnswers()).toEqual({
      "SYN-P01": false,
      "SYN-P02": null,
      "SYN-P03": false,
      "SYN-P04": true,
      "SYN-P05": true,
      "SYN-P08": false,
    });
  });

  it.each([
    ["Yes", "No"],
    ["No", "Yes"],
    ["Yes", ""],
    ["Yes", "Y"],
    ["No", "Y"],
  ])("holds an ID that answers both %j and %j", (first, second) => {
    const result = convertSheets({
      prospects: [
        ...withCells(prospects, 4, { do_not_contact: first }),
        copyOf(4, { do_not_contact: second }),
      ],
      working: [...working, ["SYN-P04", "1", "Yes", "Yes"]],
    });

    expect(codesOf(result, 5)).toEqual(["suppression_conflict"]);
    expect(codesOf(result, 11)).toEqual(["suppression_conflict"]);
    expect(codesOf(result, 4)).toEqual(["held_suppression"]);
    expect(result.held).toContainEqual({
      file: "working",
      row: 7,
      codes: ["held_prospect"],
    });
    expect(readOutputs()).not.toMatch(/SYN-P0[34]/);
    expect(Object.keys(readAnswers())).toEqual([
      "SYN-P01",
      "SYN-P02",
      "SYN-P05",
      "SYN-P08",
    ]);
  });

  it("leaves a No and a blank of one ID to the resolver", () => {
    const result = convertSheets({
      prospects: [...prospects, copyOf(1, { do_not_contact: "" })],
    });

    expect(result.exceptions.prospects).not.toHaveProperty(
      "suppression_conflict",
    );
    expect(result.resolved.counts.rejectedByReason.conflicting_source_id).toBe(
      2,
    );
  });

  it.each<[string, object, object]>([
    [
      "one row at each practice",
      { do_not_contact: "Yes" },
      { do_not_contact: "No", group_name: "Fixture Ear Clinic" },
    ],
    [
      "the Yes at no practice",
      { do_not_contact: "Yes", group_name: "" },
      { do_not_contact: "No", group_name: "Fixture Ear Clinic" },
    ],
    [
      "another ID for the NPI of the Yes",
      { do_not_contact: "Yes" },
      {
        prospect_id: "SYN-P10",
        do_not_contact: "No",
        group_name: "Fixture Ear Clinic",
      },
    ],
  ])(
    "holds the mates of a No that conflicts with a Yes, with %s",
    (_, yes, no) => {
      const result = convertSheets({
        prospects: [
          ...withCells(prospects, 4, { ...NO_CHANNELS, ...yes }),
          copyOf(4, { ...NO_CHANNELS, ...no }),
        ],
      });

      expect(codesOf(result, 9)).toEqual(["held_suppression"]);
      expect(codesOf(result, 10)).toEqual(["held_suppression"]);
      expect(Object.keys(readAnswers())).not.toContain("SYN-P08");
      expect(Object.keys(readAnswers())).toContain("SYN-P01");
    },
  );

  describe("a Yes that reaches another practice only through other rows", () => {
    const YES = copyOf(4, { ...NO_CHANNELS, do_not_contact: "Yes", npi: "" });
    const noAt = (prospect_id: string, npi: string, group_name?: string) =>
      copyOf(4, {
        ...NO_CHANNELS,
        prospect_id,
        npi,
        do_not_contact: "No",
        group_name: group_name ?? prospects[4][4],
      });
    const withYes = (...rows: string[][]) => [
      ...prospects.map((cells, row) => (row === 4 ? YES : cells)),
      ...rows,
    ];

    it.each<[string, Partial<Sheets>]>([
      [
        "the NPI of another row of its ID",
        {
          prospects: withYes(
            noAt("SYN-P04", "0000000202"),
            noAt("SYN-P10", "0000000202", "Fixture Ear Clinic"),
          ),
        },
      ],
      [
        "two NPIs and the ID between them",
        {
          prospects: withYes(
            noAt("SYN-P10", "0000000213", "Fixture Ear Clinic"),
            noAt("SYN-P11", "0000000213"),
            noAt("SYN-P11", "0000000202"),
            noAt("SYN-P04", "0000000202"),
          ),
        },
      ],
      [
        "the NPI of its quarantine row",
        {
          prospects: withYes(
            noAt("SYN-P10", "0000000202", "Fixture Ear Clinic"),
          ),
          npiQuarantine: [
            ...npiQuarantine,
            ["SYN-P04", "0000000202", "Mismatch"],
          ],
        },
      ],
    ])("holds the mates there, through %s", (_, sheets) => {
      const result = convertSheets(sheets);

      expect(codesOf(result, 9)).toEqual(["held_suppression"]);
      expect(codesOf(result, 10)).toEqual(["held_suppression"]);
      expect(Object.keys(readAnswers())).toEqual([
        "SYN-P01",
        "SYN-P02",
        "SYN-P05",
      ]);
    });

    it("does not join two IDs because both have no NPI", () => {
      const result = convertSheets({
        prospects: withYes(
          noAt("SYN-P04", ""),
          noAt("SYN-P10", "", "Fixture Ear Clinic"),
        ),
      });

      expect(codesOf(result, 5)).toEqual(["suppression_conflict"]);
      expect(codesOf(result, 9)).toBeUndefined();
      expect(Object.keys(readAnswers())).toContain("SYN-P08");
    });

    it.each([
      ["the Yes", "Testville 2", "Testville"],
      ["the No of another ID", "Testville", "Testville 2"],
    ])(
      "accepts nobody when %s has an unreviewed city",
      (_, yesCity, noCity) => {
        const sheet = withYes(
          noAt("SYN-P10", "0000000212", "Fixture Ear Clinic"),
        );
        const yesRow = { npi: "0000000212", city: yesCity };

        const result = convertSheets({
          prospects: withCells(withCells(sheet, 4, yesRow), 10, {
            city: noCity,
          }),
        });

        expect(codesOf(result, 5)).toContain("shared_npi");
        expect(result.resolved.accepted).toEqual([]);
      },
    );
  });

  it("holds the mates at both practices of a conflicting ID", () => {
    const result = convertSheets({
      prospects: [
        ...withCells(prospects, 4, NO_CHANNELS),
        copyOf(4, {
          ...NO_CHANNELS,
          do_not_contact: "No",
          group_name: "Fixture Ear Clinic",
        }),
      ],
    });

    expect([4, 9, 10].map((row) => codesOf(result, row))).toEqual([
      ["held_suppression"],
      ["held_suppression"],
      ["held_suppression"],
    ]);
  });

  it.each([
    ["city", "Testville 2"],
    ["group_name", "Synthetic Alder Birch"],
  ])(
    "accepts nobody when a conflicting ID has an unreviewed %s",
    (header, text) => {
      const cells = { ...NO_CHANNELS, [header]: text };

      const result = convertSheets({
        prospects: [
          ...withCells(prospects, 4, cells),
          copyOf(4, { ...cells, do_not_contact: "No" }),
        ],
      });

      expect(codesOf(result, 5)).toContain("suppression_conflict");
      expect(result.resolved.accepted).toEqual([]);
    },
  );

  it("holds everybody on a channel that a Yes shares with another place", () => {
    const result = convertSheets({
      prospects: withCells(prospects, 1, { email: "group@example.com" }),
    });

    expect([2, 4, 5].map((row) => codesOf(result, row))).toEqual([
      ["unverifiable_channel"],
      ["unverifiable_channel"],
      ["unverifiable_channel"],
    ]);
  });

  it("does not spread a Yes to the other clients of its RCM firm", () => {
    convertSheets({
      firmLinks: [...firmLinks, ["SYN-P04", "Fixture RCM Partners", "RCM"]],
    });

    expect(readAnswers()).toMatchObject({ "SYN-P04": true, "SYN-P05": false });
  });

  describe("in the CRM", () => {
    let template: PGliteInterface;
    let database: PGliteInterface;

    beforeAll(async () => {
      template = await createTestDatabase();
    }, 60_000);

    afterAll(() => template.close());

    beforeEach(async () => {
      database = await template.clone();
    }, 30_000);

    afterEach(() => database.close());

    const importChannels = async (suppressed: number) => {
      const input = {
        paths: {
          master: path.join(outputDir, "master.csv"),
          working: path.join(outputDir, "working.csv"),
        },
        expected: { prospects: 6, working: 3, suppressed, missingNpi: 1 },
        connection: database,
        scope: { source: "workbook", fixtureRunId: null },
      };
      const { decisionDigest } = await previewImport(input);
      await database.exec("set role service_role");
      try {
        await applyImport({
          ...input,
          approval: {
            inputDigest: digestExports(input.paths),
            decisionDigest,
            approvedBy: "operator-1",
          },
        });
      } finally {
        await database.exec("reset role");
      }
      const { rows } = await database.query(`
        select origin.source_id as id, channel.kind, channel.is_eligible as "isEligible",
          channel.denial
        from public.contact_outreach_eligibility channel
        join public.contact_sources origin using (contact_id)
        where origin.source_id in ('SYN-P03', 'SYN-P04')
        order by origin.source_id, channel.kind`);
      return rows;
    };

    it("denies the shared channels of a Yes to a ranked, contacted colleague", async () => {
      convert();

      expect(await importChannels(1)).toEqual(
        ["SYN-P03", "SYN-P04"].flatMap((id) =>
          ["email", "phone"].map((kind) => ({
            id,
            kind,
            isEligible: false,
            denial: "channel_restricted",
          })),
        ),
      );
    }, 60_000);

    it("allows the same channels without the Yes", async () => {
      convertSheets({
        prospects: withCells(prospects, 4, { do_not_contact: "No" }),
      });

      expect(await importChannels(0)).toEqual(
        ["SYN-P03", "SYN-P04"].flatMap((id) =>
          ["email", "phone"].map((kind) => ({
            id,
            kind,
            isEligible: true,
            denial: null,
          })),
        ),
      );
    }, 60_000);
  });
});

describe("i1-report", () => {
  const fixtures = readFixtures();
  const { prospects, working, profiles, firmLinks, npiQuarantine } = fixtures;

  const count = z.number().int().nonnegative();
  const sha = z.string().regex(/^[0-9a-f]{64}$/);
  const code = z.enum([
    "ambiguous_name",
    "ambiguous_practice",
    "ambiguous_rcm_firm",
    "conflicting_source_id",
    "duplicate_row",
    "excluded_value:notes",
    "excluded_value:quarantine_reason",
    "held_namesake",
    "held_prospect",
    "held_suppression",
    "malformed_value",
    "missing_key",
    "missing_source_id",
    "missing_value_label:city",
    "multiple_facts",
    "orphan_row",
    "quarantined",
    "quarantined_prospect",
    "sensitive_text",
    "shared_npi",
    "source_npi_conflict",
    "source_pending_review",
    "specialty_pending_review",
    "summary_pending_review",
    "suppression_conflict",
    "undated_outreach",
    "unlinked_source",
    "unmatched_source_id",
    "unreviewed_text",
    "unverifiable_channel",
  ]);
  const byFile = <T extends z.ZodType>(value: T) =>
    z.strictObject({
      prospects: value,
      working: value,
      profiles: value,
      firmLinks: value,
      npiQuarantine: value,
    });
  const sheetCounts = z.strictObject({ accepted: count, rejected: count });
  const EVIDENCE = z.strictObject({
    mappingVersion: z.literal(2),
    canonicalVersion: z.literal(1),
    digests: z.strictObject({
      inputs: byFile(sha),
      outputs: z.strictObject({ master: sha, working: sha }),
    }),
    exceptions: byFile(z.partialRecord(code, count)),
    counts: z.strictObject({
      master: sheetCounts,
      working: sheetCounts,
      rejectedByReason: z.partialRecord(code, count),
    }),
    reconciliation: z.array(
      z.strictObject({
        file: z.enum(FILE_KEYS),
        row: z.number().int().min(2),
        outcome: z.enum(["accepted", "rejected", "held", "unmatched"]),
        codes: z.array(code),
      }),
    ),
  });

  const keylessRow = (sheet: string[][], row: number, cells = {}) =>
    withCells(sheet, row, { prospect_id: "", ...cells })[row];
  const newProspect = (id: string, cells: object) =>
    withCells(prospects, 1, {
      prospect_id: id,
      npi: "",
      facility_name: "",
      phone: "",
      email: "",
      notes: "",
      ...cells,
    })[1];

  const MIXED: Sheets = {
    prospects: [
      ...prospects,
      newProspect("", {}),
      newProspect("SYN-P10", { do_not_contact: "Yes" }),
      newProspect("SYN-P10", { do_not_contact: "No" }),
      newProspect("SYN-P11", { lead_score: "n/a", city: "Unknown" }),
      newProspect("SYN P12", {}),
    ],
    working: [
      ...working,
      ["SYN-P10", "6", "", ""],
      ["SYN-P11", "7", "", ""],
      ["", "8", "", ""],
      ["", "", "Yes", ""],
      ["SYN-P01", "2", "", ""],
    ],
    profiles: [
      ...profiles,
      ["SYN-P10", "", "Synthetic survey"],
      ["SYN-P11", "", "Synthetic survey"],
      ["SYN-P08", "", ""],
      keylessRow(profiles, 1),
    ],
    firmLinks: [...firmLinks, ["SYN-P07", "Fixture RCM Partners", "RCM"]],
    npiQuarantine: [
      ...npiQuarantine,
      ["SYN-P96", "", ""],
      ["", "", "No key at all"],
    ],
  };

  const FIXTURE_OUTCOMES = {
    prospects: [
      "2 accepted excluded_value:notes",
      "3 accepted",
      "4 accepted",
      "5 accepted",
      "6 accepted",
      "7 held ambiguous_name",
      "8 held quarantined",
      "9 accepted",
      "10 rejected duplicate_row",
    ],
    working: [
      "2 accepted undated_outreach",
      "3 accepted undated_outreach",
      "4 accepted",
      "5 held held_prospect",
      "6 unmatched orphan_row unmatched_source_id",
    ],
    profiles: [
      "2 accepted unlinked_source",
      "3 accepted unlinked_source",
      "4 unmatched orphan_row",
    ],
    firmLinks: ["2 accepted", "3 unmatched orphan_row"],
    npiQuarantine: ["2 held excluded_value:quarantine_reason quarantined"],
  };

  const listOutcomes = ({
    reconciliation,
  }: Pick<ReturnType<typeof convert>, "reconciliation">) =>
    Object.fromEntries(
      FILE_KEYS.map((key) => [
        key,
        reconciliation
          .filter(({ file }) => file === key)
          .map(({ row, outcome, codes }) => [row, outcome, ...codes].join(" ")),
      ]),
    );

  it("gives each fixture row one outcome", () => {
    expect(listOutcomes(convert())).toEqual(FIXTURE_OUTCOMES);
  });

  it("gives each held, rejected, duplicate, orphan and keyless row one outcome", () => {
    const result = convertSheets(MIXED);

    expect(listOutcomes(result)).toEqual({
      prospects: [
        ...FIXTURE_OUTCOMES.prospects,
        "11 unmatched missing_key missing_source_id",
        "12 held suppression_conflict",
        "13 held suppression_conflict",
        "14 rejected malformed_value missing_value_label:city",
        "15 rejected malformed_value",
      ],
      working: [
        "2 accepted undated_outreach",
        "3 accepted undated_outreach",
        ...FIXTURE_OUTCOMES.working.slice(2),
        "7 held held_prospect",
        "8 rejected quarantined_prospect",
        "9 unmatched missing_key missing_source_id",
        "10 unmatched missing_key undated_outreach",
        "11 rejected duplicate_row",
      ],
      profiles: [
        ...FIXTURE_OUTCOMES.profiles,
        "5 held held_prospect",
        "6 rejected malformed_value unlinked_source",
        "7 accepted",
        "8 unmatched missing_key",
      ],
      firmLinks: [...FIXTURE_OUTCOMES.firmLinks, "4 held held_prospect"],
      npiQuarantine: [
        ...FIXTURE_OUTCOMES.npiQuarantine,
        "3 unmatched orphan_row",
        "4 unmatched excluded_value:quarantine_reason missing_key",
      ],
    });
  });

  it("agrees with the counts of the resolver and the converter", () => {
    const { reconciliation, resolved, exceptions, held } = convertSheets(MIXED);

    const countRows = (file: FileKey, outcome: string) =>
      reconciliation.filter(
        (item) => item.file === file && item.outcome === outcome,
      ).length;
    for (const key of FILE_KEYS) {
      expect(
        reconciliation.filter(({ file }) => file === key).map(({ row }) => row),
      ).toEqual(MIXED[key].slice(1).map((_, index) => index + 2));
      const listed = reconciliation
        .filter(({ file }) => file === key)
        .flatMap(({ codes }) => codes);
      for (const [name, total] of Object.entries(exceptions[key])) {
        if (name === "summary_pending_review") continue;
        expect([name, listed.filter((item) => item === name).length]).toEqual([
          name,
          total,
        ]);
      }
    }
    for (const [file, sheet] of [
      ["prospects", "master"],
      ["working", "working"],
    ] as const) {
      expect(countRows(file, "accepted")).toBe(resolved.counts[sheet].accepted);
      expect(countRows(file, "held")).toBe(
        held.filter((item) => item.file === file).length,
      );
    }
  });

  it("accepts a Yes that is written without its unreviewed text, and holds its links", () => {
    const result = convertSheets({
      prospects: withCells(prospects, 5, { do_not_contact: "Yes" }),
      firmLinks: [...firmLinks, ["SYN-P04", "Synthetic Alder Birch", "RCM"]],
    });

    expect(result.resolved.accepted).toContain("SYN-P04");
    expect(listOutcomes(result)).toMatchObject({
      prospects: expect.arrayContaining(["5 accepted unreviewed_text"]),
      firmLinks: expect.arrayContaining(["4 held held_prospect"]),
    });
  });

  describe("without a private value", () => {
    const TOKEN = "RPTCANARY";
    const LEAK = /rptcanary|977319773|555\D*977\D*3197|group@|SYN-/i;
    const PRIVATE: Sheets = {
      prospects: [
        ...prospects,
        withCells(prospects, 1, {
          prospect_id: `SYN-${TOKEN}`,
          npi: "0977319773",
          provider_name: `Synthetic ${TOKEN}`,
          facility_name: `${TOKEN} Clinic`,
          group_name: `${TOKEN} Clinic`,
          city: TOKEN,
          specialty: TOKEN,
          phone: "555-977-3197",
          email: `${TOKEN}@example.com`,
          research_source: TOKEN,
          notes: TOKEN,
        })[1],
        newProspect(`SYN ${TOKEN}`, {
          lead_score: TOKEN,
          do_not_contact: TOKEN,
        }),
      ],
      working: [
        ...working,
        [`SYN-${TOKEN}`, TOKEN, TOKEN, TOKEN],
        [TOKEN, TOKEN, TOKEN, TOKEN],
      ],
      profiles: [...profiles, [`SYN-${TOKEN}`, TOKEN, TOKEN]],
      firmLinks: [...firmLinks, [`SYN-${TOKEN}`, `${TOKEN} Partners`, "RCM"]],
      npiQuarantine: [...npiQuarantine, [TOKEN, "977319773", TOKEN]],
    };

    let from: string;
    let to: string;
    let evidenceDir: string;
    let evidenceFile: string;

    beforeEach(() => {
      from = path.join(root, `${TOKEN}-in`);
      to = path.join(root, `${TOKEN}-out`);
      evidenceDir = path.join(root, "evidence");
      evidenceFile = path.join(evidenceDir, `${TOKEN}.json`);
      fs.mkdirSync(from);
      fs.mkdirSync(evidenceDir);
      for (const key of FILE_KEYS) writePrivate(key, toCsv(PRIVATE[key]));
    });

    const writePrivate = (key: FileKey, content: string | Uint8Array) =>
      fs.writeFileSync(path.join(from, nameOf(key)), content);

    const run = (args: string[], env = {}) =>
      spawnSync(
        process.execPath,
        ["scripts/import/providerExports.ts", ...args],
        {
          cwd: path.join(import.meta.dirname, "../.."),
          encoding: "utf8",
          env: { ...process.env, ...env },
        },
      );

    const listFiles = (directory: string) =>
      fs.existsSync(directory) ? fs.readdirSync(directory).toSorted() : null;

    it("prints only allowed fields, positions, codes and digests", () => {
      const { status, stdout, stderr } = run([from, to]);

      expect(status).toBe(0);
      expect(stderr).toBe("");
      const evidence = EVIDENCE.parse(JSON.parse(stdout));
      expect(evidence.reconciliation).toHaveLength(
        FILE_KEYS.reduce((sum, key) => sum + PRIVATE[key].length - 1, 0),
      );
      expect(stdout).not.toMatch(LEAK);
      expect(fs.readFileSync(path.join(to, "master.csv"), "utf8")).toMatch(
        LEAK,
      );
    });

    it("writes the same evidence to a separate private file and prints nothing", () => {
      const printed = run([from, path.join(root, "first")]).stdout;

      const { status, stdout, stderr } = run([from, to, evidenceFile]);

      expect([status, stdout, stderr]).toEqual([0, "", ""]);
      const evidence = fs.readFileSync(evidenceFile, "utf8");
      expect(evidence).toBe(printed);
      expect(evidence).not.toMatch(LEAK);
      expect(fs.statSync(evidenceFile).mode & 0o777).toBe(0o600);
      expect(listFiles(evidenceDir)).toEqual([`${TOKEN}.json`]);
      expect(listFiles(to)).toEqual(["master.csv", "working.csv"]);
      expect(listFiles(from)).toEqual(FILE_KEYS.map(nameOf).toSorted());
    });

    const [header, ...records] = PRIVATE.prospects;
    it.each<[string, () => void]>([
      [
        "unknown_column in prospects.csv, column 15",
        () =>
          writePrivate(
            "prospects",
            toCsv([[...header, TOKEN], ...records.map((r) => [...r, TOKEN])]),
          ),
      ],
      [
        "uneven_row in prospects.csv, row 2",
        () => writePrivate("prospects", toCsv([header, [TOKEN], ...records])),
      ],
      [
        "malformed_csv in prospects.csv, row 2",
        () =>
          writePrivate("prospects", `${header.join(",")}\n${TOKEN} "${TOKEN}`),
      ],
      [
        "invalid_encoding in prospects.csv",
        () =>
          writePrivate(
            "prospects",
            Buffer.from(`\ufeff${toCsv(PRIVATE.prospects)}`, "utf16le"),
          ),
      ],
      [
        "unreadable_file in prospects.csv",
        () => fs.rmSync(path.join(from, "prospects.csv")),
      ],
      [
        "output_exists in master.csv",
        () => {
          fs.mkdirSync(to);
          fs.writeFileSync(path.join(to, "master.csv"), TOKEN);
        },
      ],
      [
        "output_exists in the evidence file",
        () => fs.writeFileSync(evidenceFile, TOKEN),
      ],
      [
        "unwritable_output in the evidence file",
        () => fs.rmSync(evidenceDir, { recursive: true }),
      ],
      [
        "unwritable_output in the output directory",
        () => fs.writeFileSync(to, TOKEN),
      ],
      [
        "unwritable_output in master.csv",
        () => {
          fs.mkdirSync(to);
          fs.symlinkSync(
            path.join(root, `${TOKEN}-absent`),
            path.join(to, "master.csv"),
          );
        },
      ],
      [
        "evidence_not_separate in the evidence file",
        () => {
          evidenceFile = path.join(from, `${TOKEN}.json`);
        },
      ],
    ])("refuses with %s", (message, arrange) => {
      arrange();

      const error = catchError(() =>
        convertProviderExports({ inputDir: from, outputDir: to, evidenceFile }),
      );
      const { status, stdout, stderr } = run([from, to, evidenceFile]);

      expect(error).toBeInstanceOf(ProviderExportError);
      expect([status, stdout, stderr]).toEqual([1, "", `${message}\n`]);
      expect(error.message).toBe(message);
      expect(`${error.stack}${JSON.stringify(error)}`).not.toMatch(LEAK);
      expect(error.cause).toBeUndefined();
    });

    it("refuses an output directory in the input directory", () => {
      const { status, stdout, stderr } = run([from, path.join(from, TOKEN)]);

      expect([status, stdout, stderr]).toEqual([
        1,
        "",
        "output_not_separate in the output directory\n",
      ]);
      expect(listFiles(from)).toEqual(FILE_KEYS.map(nameOf).toSorted());
    });

    describe("through a second name that its real path does not show", () => {
      const ALIAS = `${TOKEN}-alias`;

      // Like another letter case on a volume that ignores case, or a bind mount.
      const aliasTo = (directory: string) => {
        const alias = path.join(root, ALIAS);
        fs.mkdirSync(directory, { recursive: true });
        fs.symlinkSync(directory, alias);
        const realPath = vi.mocked(fs.realpathSync).getMockImplementation()!;
        vi.mocked(fs.realpathSync).mockImplementation((target) =>
          String(target).startsWith(alias)
            ? path.join(
                String(realPath(root)),
                path.relative(root, String(target)),
              )
            : realPath(target),
        );
        onTestFinished(() => {
          vi.mocked(fs.realpathSync).mockImplementation(realPath);
        });
        return alias;
      };

      it.each<[string, () => string, string]>([
        ["the output directory", () => to, ""],
        ["a directory in the output directory", () => to, "sub"],
        ["the input directory", () => from, ""],
      ])("refuses evidence in %s", (_, locate, below) => {
        fs.mkdirSync(path.join(locate(), below), { recursive: true });
        const target = path.join(aliasTo(locate()), below, "evidence.json");

        const error = catchError(() =>
          convertProviderExports({
            inputDir: from,
            outputDir: to,
            evidenceFile: target,
          }),
        );

        expect(error.code).toBe("evidence_not_separate");
        expect(fs.existsSync(target)).toBe(false);
        expect(fs.existsSync(path.join(to, "master.csv"))).toBe(false);
      });

      it("accepts evidence in another directory", () => {
        const target = path.join(aliasTo(evidenceDir), "evidence.json");

        convertProviderExports({
          inputDir: from,
          outputDir: to,
          evidenceFile: target,
        });

        expect(listFiles(evidenceDir)).toEqual(["evidence.json"]);
        expect(listFiles(to)).toEqual(["master.csv", "working.csv"]);
      });
    });

    it("never writes evidence through a link that its path steps back out of", () => {
      fs.mkdirSync(path.join(to, "sub"), { recursive: true });
      fs.symlinkSync(path.join(to, "sub"), path.join(root, "link"));

      const { status } = run([from, to, `${root}/link/../evidence.json`]);

      expect(status).toBe(0);
      expect(listFiles(to)).toEqual(["master.csv", "sub", "working.csv"]);
      expect(fs.existsSync(path.join(root, "evidence.json"))).toBe(true);
    });

    it("prints a fixed code for an error that it does not know", () => {
      const preload = `Map.groupBy = () => { throw new Error("${TOKEN}"); };`;

      const { status, stdout, stderr } = run([from, to], {
        NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(preload)}`,
      });

      expect([status, stdout, stderr]).toEqual([1, "", "unexpected_error\n"]);
    });

    it.each<[string, () => string]>([
      ["the output directory", () => path.join(to, "evidence.json")],
      [
        "a directory in the output directory",
        () => path.join(to, "sub", "evidence.json"),
      ],
      ["the input directory", () => path.join(from, "evidence.json")],
      [
        "a link to the input directory",
        () => {
          fs.symlinkSync(from, path.join(root, "link"));
          return path.join(root, "link", "evidence.json");
        },
      ],
    ])("refuses evidence in %s before it writes anything", (_, locate) => {
      const target = locate();

      const { status, stdout, stderr } = run([from, to, target]);

      expect([status, stdout, stderr]).toEqual([
        1,
        "",
        "evidence_not_separate in the evidence file\n",
      ]);
      expect(listFiles(to)).toBeNull();
      expect(listFiles(from)).toEqual(FILE_KEYS.map(nameOf).toSorted());
    });
  });
});

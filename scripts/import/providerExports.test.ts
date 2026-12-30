import { spawnSync } from "node:child_process";
import type * as Fs from "node:fs";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Papa from "papaparse";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SOURCE_MAPPING } from "./columns.ts";
import { parseExports } from "./parse.ts";
import {
  convertProviderExports,
  PROVIDER_EXPORT_MAPPING,
  ProviderExportError,
} from "./providerExports.ts";
import {
  hasPrivacyReason,
  isSensitiveText,
  isSourceReference,
  namesPatient,
  toResearchKey,
} from "./providerExportText.ts";
import { resolveImport } from "./resolve.ts";

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof Fs>();
  return { ...actual, readFileSync: vi.fn(actual.readFileSync) };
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

const catchError = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return error as ProviderExportError;
  }
  throw new Error("Expected a refusal");
};

const FIXTURE_EXCEPTIONS = {
  prospects: { ambiguous_name: 1, "excluded_value:notes": 1, quarantined: 1 },
  working: {
    "excluded_value:Did we reach out to them?": 2,
    held_prospect: 1,
    orphan_row: 1,
  },
  profiles: { "excluded_value:research_source": 1, orphan_row: 1 },
  firmLinks: { orphan_row: 1 },
  npiQuarantine: { "excluded_value:quarantine_reason": 1 },
};

describe("i1-format", () => {
  it("converts the synthetic exports through the real parser and resolver", () => {
    const before = FILE_KEYS.map((key) =>
      fs.readFileSync(path.join(inputDir, nameOf(key)), "utf8"),
    );

    const result = convert();

    expect(result).toMatchObject({ mappingVersion: 1, canonicalVersion: 1 });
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
      "Sales Profile": "Independent practice, out of network",
      "Research Source": "Synthetic directory",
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

    convert();

    expect(
      readRecords("master").map((record) => record["Sales Profile"]),
    ).toEqual(['"East", says "west, or north"', "", "", "", "", "", ""]);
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
    const { prospects, profiles, firmLinks, working, npiQuarantine } =
      readFixtures();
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
        "two profiles",
        "multiple_facts",
        { profiles: [...profiles, ["SYN-P01", "Another fixture profile", ""]] },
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

    it("converts the fixtures and prints only versions, digests and counts", () => {
      const { status, stdout } = run(FIXTURES, outputDir);

      expect(status).toBe(0);
      expect(JSON.parse(stdout)).toMatchObject({
        mappingVersion: 1,
        exceptions: FIXTURE_EXCEPTIONS,
        counts: {
          master: { accepted: 6, rejected: 1 },
          working: { accepted: 3, rejected: 1 },
        },
      });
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

    it("exits 1 with its usage when a directory is missing", () => {
      const { status, stderr } = run(FIXTURES);

      expect(status).toBe(1);
      expect(stderr).toContain("Usage:");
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

    it("is held when two rows of the suppressed ID conflict", () => {
      const [, , , , suppressed] = prospects;
      const conflicting = withCells([prospects[0], suppressed], 1, {
        do_not_contact: "No",
      })[1];

      const result = convertSheets({ prospects: [...prospects, conflicting] });

      expect(result.held).toContainEqual(HELD_COLLEAGUE);
      expect(
        result.resolved.counts.rejectedByReason.conflicting_source_id,
      ).toBe(2);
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
      const result = convertProfiles(
        "See https://research.example.invalid/report/ABC",
        "See https://research.example.invalid/report/abc",
      );

      expect(result.held).toContainEqual({
        file: "prospects",
        row: 2,
        codes: ["multiple_facts"],
      });
      expect(readOutput("master")).not.toContain("SYN-P01");
    });

    it("are one fact when only the case of plain words differs", () => {
      const result = convertProfiles("Out of network", "out of network");

      expect(result.resolved.accepted).toContain("SYN-P01");
      expect(readRecords("master")[0]["Sales Profile"]).toBe("Out of network");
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
const ROUND_5_REVERSED = [
  `After registering under ${SECRET}, an outpatient reviews the form`,
  `After being registered under ${SECRET}, the new inpatient reviews the form`,
];
const VERBS_WITHOUT_ARTICLE = [
  `After registering her under ${SECRET}, staff had the inpatient review consent forms`,
  `After registering her under ${SECRET}, staff had an outpatient review consent forms`,
];
const COORDINATED_VERBS = [
  `After registering under ${SECRET}, the inpatient groups and sorts the forms`,
  `After registering under ${SECRET}, the inpatient groups or sorts the forms`,
  `After registering under ${SECRET}, an outpatient groups and sorts the forms`,
];
const PRACTICE_BEFORE_NOUN = [
  `After registering her under ${SECRET}, staff had the inpatient practice moves to improve balance`,
  `After registering her under ${SECRET}, staff had an inpatient practice moves to improve balance`,
];
const I_HELP_REVERSED = [
  `After registering her under ${SECRET}, I help the new inpatient practice and repeat the breathing exercises`,
];
const PLACES_IN_CONTEXT = [
  "Registered as an outpatient surgical center a year ago",
  "Listed as the only outpatient surgeon the practice employs",
  "Listed as a consultant who helped an outpatient practice hire a surgeon",
  "Listed as a consultant who helped an outpatient practice and oversaw the merger",
  "Listed as a consultant who helped an outpatient practice and offset the costs of expansion",
];
const PLACES_AND_JOBS = [
  "surgical center",
  "surgery center",
  "clinic",
  "unit",
  "surgeon",
  "practice",
  "services provider",
];
const PLACE_CONTEXTS = [
  "a year ago",
  "the practice employs",
  "the town relies on",
  "their patients trust",
  "with two surgeons",
];
const BEFORE_BASE_VERB = ["had", "let", "watched", "asked that", "will have"];
const BEFORE_PRACTICED_THING = [
  "had",
  "let",
  "watched",
  "helped",
  "asked that",
  "insisted",
  "gave",
  "assigned",
  "will have",
  "quietly had only",
];
const PRACTICED_THINGS = [
  "moves to improve balance",
  "switches between chairs",
  "serves with a racket",
  "offers of help",
  "sets up to ten times",
  "launch sequences",
  "moves the therapist taught",
];
const OWN_PAST_ACTIONS = [
  "oversaw the merger",
  "undertook the merger",
  "withdrew the offer",
  "successfully oversaw the merger",
  "set the strategy",
  "cut the costs",
  "offset the costs of expansion",
  "reset the schedule",
  "upset the market",
  "forecast the demand",
  "undercut the rivals",
];
const NAMED_JOBS = [
  "a consultant who",
  "consultants who",
  "an advisor who",
  "a firm that",
  "a consultant and",
  "the surgeon who",
  "an attorney who",
  "a CEO who",
  "a practice administrator who",
  "a managing partner who",
  "a consultant in Boston who",
];
const HELPERS_WITH_NO_NAMED_JOB = [
  "I help",
  "I will help",
  "I also help",
  "we help",
  "she helps",
  "staff help",
  "nurses who help",
  "the team will help",
  "to help",
];
const PLACE_LIKE_VERBS = ["practice", "group", "center", "service", "mix"];
const REVERSED_CUES = [
  "After registering under",
  "After being registered under",
  "Listed as",
  "Signed in under",
  "Known under",
  "Identified as",
  "Referred to as",
];
const ONE_PERSON = [
  "an outpatient",
  "the new inpatient",
  "a patient",
  "one elderly inpatient",
  "our pt",
  "each inpatient",
  "a 45-year-old outpatient",
  "the clinic's outpatient",
];
const VERBS_AND_LOOKALIKE_NOUNS = [
  ["reviews", "reviews"],
  ["practices", "practices"],
  ["services", "services"],
  ["cares for", "care"],
  ["concerns", "concerns"],
  ["groups", "groups"],
  ["mixes", "mix"],
  ["focused on", "focused care"],
];
const VERBS_LIKE_PLACES = ["groups", "services", "centers"];
const SECOND_VERBS = [
  "and sorts the forms",
  "or sorts the forms",
  "and sorts forms",
  "and then sorts the forms",
  "and quickly sorts clinic forms",
  "and reviews the forms",
  ", sorts and files the forms",
  ", reviews, and signs the forms",
  "but never signs the forms",
];
const SECOND_NOUNS = [
  "and clinics",
  "or clinics",
  "and their surgeons",
  ", clinics and units",
  "and local surgery centers",
  "and programs that the town trusts",
];
const PRACTICE_ACTIONS = [
  "hire a surgeon",
  "recruit surgeons",
  "open a second office",
  "successfully negotiate payer contracts",
  "specializing in spine care",
  "she founded",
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
      expect(isSourceReference(source)).toBe(false);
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
    ...ROUND_5_REVERSED,
    `An outpatient reviews the form after registering under ${SECRET}`,
    `After registering, an outpatient reviews the form under ${SECRET}`,
    `Registered under ${SECRET}, an outpatient practices daily`,
    `Registered under ${SECRET}, the inpatient focused intently`,
    `Registered under ${SECRET}, an elderly, frail outpatient reviews the form`,
    `Registered under ${SECRET}, an outpatient reviews clinic forms`,
    `Registered under ${SECRET}, outpatient reviews the form`,
    `Registered under ${SECRET}, patient focused on the form`,
    `Registering under ${SECRET}, we had an outpatient review the form`,
    ...VERBS_WITHOUT_ARTICLE,
    ...COORDINATED_VERBS,
    ...PRACTICE_BEFORE_NOUN,
    ...I_HELP_REVERSED,
    `Registered under ${SECRET}, I help the new inpatient practice but skip the exercises`,
    `Registered as a ${SECRET}, our nurse who helped the new inpatient practice and set the timer`,
    `Registered as a minor who will help one inpatient practice and repeat the exercises under ${SECRET}`,
    `Registered under ${SECRET}, staff had an outpatient practice and repeat the program`,
    `Registered under ${SECRET}, staff said that they had an inpatient practice moves to improve balance`,
    `Registered under ${SECRET}, staff had an inpatient practice moves the therapist taught`,
    `Registered under ${SECRET}, staff gave the inpatient unit moves to improve balance`,
    `Registered under ${SECRET}, staff had the inpatient group moves to match the chart`,
    `Registered under ${SECRET}, staff had the inpatient group by color`,
    `Registered under ${SECRET}, staff helped the inpatient center on the mat`,
    `Registered under ${SECRET}, staff had an outpatient practice and set the timer`,
    `Registered under ${SECRET}, the inpatient groups by color and sorts the forms`,
    `Registered under ${SECRET}, an outpatient groups by color`,
    `Registered under ${SECRET}, the inpatient doctors and signs the forms`,
    `Registered under ${SECRET}, the inpatient services and practices and files the forms`,
    `Registered under ${SECRET}, our new outpatient services and cleans the walker`,
    `Registered under ${SECRET}, staff helped the inpatient practice serving meals`,
    `Registered under ${SECRET}, staff helped an outpatient practice serving meals`,
    `Registered under ${SECRET}, an outpatient focused and signed the form`,
    `Registered under ${SECRET}, outpatient groups and sorts the forms`,
    `Registered under ${SECRET} as the inpatient groups and sorts the forms`,
    `Registered under ${SECRET}, staff had the inpatient group and sort the forms`,
    `Registered under ${SECRET}, staff had the inpatient group or sort forms`,
    `Registered under ${SECRET}, staff watched an outpatient group and sort the forms`,
    `Registered under ${SECRET}, staff had an outpatient group, sort and file the forms`,
    `Registered under ${SECRET}, staff had an outpatient practice and repeat the exercise`,
    `Registered under ${SECRET}, staff had an outpatient practice yoga every day`,
    `Registered under ${SECRET}, staff had an outpatient practice using the walker`,
    `Registered under ${SECRET}, staff had an outpatient practice it the next day`,
    `Registered under ${SECRET}, staff watched our inpatient practice breathing exercises`,
    `Registered under ${SECRET}, staff helped a new outpatient practice the exercise`,
    `Registered under ${SECRET}, staff asked that a new inpatient review signed forms`,
    `Registered under ${SECRET}, staff saw an outpatient care for the wound`,
    `Registered under ${SECRET}, staff had an outpatient review and sign forms`,
    `Registered under ${SECRET}, staff gave the inpatient surgical center forms`,
    `Registered under ${SECRET}, staff gave a new inpatient care instructions`,
    `Registered under ${SECRET}, staff gave the inpatient care instructions`,
    `Registered under ${SECRET} as the inpatient reviews consent forms`,
    `Registered under ${SECRET}, a hospital inpatient reviews consent forms`,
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
  ])("reads %j as sensitive", (text) => {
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
    "Registered as an outpatient services center",
    "Registered as an outpatient surgery center",
    "Signed as director of the inpatient unit",
    "Registered as the outpatient surgical center",
    "Registered as a patient focused practice",
    "Listed as a patient-focused doctor",
    "Listed as a top doctor, strong patient reviews",
    "Listed as a surgeon with patient reviews on a fixture site",
    "As a surgeon, addresses patient concerns the same day",
    ...PLACES_IN_CONTEXT,
    "Listed as a consultant who helped an outpatient practice and local schools",
    "Listed as an attorney, helped an outpatient practice and its staff grow",
    "Listed as a consultant hired to help an outpatient practice and train the staff",
    "Listed as a consultant having helped an outpatient practice and beat the budget",
    "Listed as consultants who help an outpatient practice and oversee the merger",
    "Listed as a consultant who will also help an outpatient practice and oversee it",
    "Listed as a consultant who will help the outpatient group and imaging center",
    "Listed as a consultant who noted that the outpatient practice needs a surgeon",
    "Listed as a consultant who noted that an outpatient practice relies on the town",
    "Listed as a consultant who helped an outpatient practice assess the merger",
    "Listed as a surgeon and the outpatient practice hires nurses",
    "Listed as a surgeon who had the outpatient center in Springfield",
    "Listed as a surgeon who grew its outpatient services and oversaw the merger",
    "Registered as an outpatient services and imaging center",
    "Registered as an outpatient services & imaging center a year ago",
    "Listed as a surgeon who covers the inpatient unit and leads the clinic",
    "Listed as a surgeon who funds its outpatient services and supports the town",
    "Listed as a surgeon at the outpatient services and leads the clinic",
    "Registered as a nonprofit, its outpatient services and outcomes are strong",
    "Listed as a consultant who helped the outpatient practice hire a surgeon",
    "Listed as a consultant who helped outpatient practices hire surgeons",
    "Listed as a consultant who helped an outpatient practice's owner",
    "Listed as a consultant who helped an outpatient practice and its staff grow",
    "Listed as a consultant who helped an outpatient practice and opened a clinic",
    "Listed as a consultant who helped the outpatient group and imaging center",
    "Listed as a surgeon that an outpatient practice can trust",
    "Listed as a consultant who helped an outpatient practice relocate offices",
    "Listed as a consultant who helped the outpatient clinic hire a surgeon",
    "Registered as an outpatient services, imaging and surgery center",
    "Listed as a surgeon under an outpatient services contract",
    "Registered as an outpatient practice a year ago",
    "Listed as the only outpatient practice the town has",
    "Registered in 2010, owns an outpatient practice the town trusts",
    "Registered in 2010, has an outpatient practice as a fixture surgeon",
    "Listed as a fixture surgeon who runs the inpatient unit",
    "Listed as one of the top outpatient surgeons",
    "Signed as director of the hospital's outpatient services",
    "Registered as a center offering outpatient services",
    "Registered as an outpatient services provider",
    "Listed as a surgeon with strong patient volume the clinic relies on",
    "Registered as a nonprofit with high patient volume",
    "As a surgeon, addresses patient concerns",
    "Records patient outcomes as part of a fixture registry",
    "Owned by two surgeons whose patients go to a fixture hospital",
    "Patients go under anesthesia in a fixture center",
    `Report ${LINK}?share=100%25`,
    `Fixture IDR public use file ${LINK}report/7?page=2`,
    "Fixture IDR public use file HTTP://research.example.invalid/report/7",
    `NPPES ${LINK}report/7 Fixture IDR public use file ${LINK}report/8`,
  ])("reads %j as ordinary business wording", (text) => {
    expect(isSensitiveText(text)).toBe(false);
  });

  describe.each(VERBS_AND_LOOKALIKE_NOUNS)(
    "the class screen sees the verb %j after one reversed patient",
    (verb, noun) => {
      const listSentences = (action: string) =>
        REVERSED_CUES.flatMap((cue) =>
          ONE_PERSON.flatMap((person) =>
            ["the form", "forms"].map(
              (object) => `${cue} ${SECRET}, ${person} ${action} ${object}`,
            ),
          ),
        );
      const isMissed = (text: string) => !namesPatient(text);

      it("and holds every sentence that the base screen misses", () => {
        const sentences = listSentences(verb);

        expect(sentences.filter(hasPrivacyReason)).toEqual([]);
        expect(sentences.filter(isMissed)).toEqual([]);
      });

      it("and holds the same sentences with a plain verb", () => {
        expect(listSentences("reads").filter(isMissed)).toEqual([]);
      });

      it(`and accepts "patient ${noun}" as business wording`, () => {
        const text = `Listed as a top doctor, with strong patient ${noun}`;

        expect(isSensitiveText(text)).toBe(false);
      });
    },
  );

  it.each(BEFORE_BASE_VERB)(
    "holds one reversed patient whose verb after %j has no article",
    (helper) => {
      const sentences = [...ONE_PERSON, "the inpatient"].flatMap((person) =>
        ["review consent forms", "practice breathing exercises"].map(
          (action) =>
            `Registered under ${SECRET}, staff ${helper} ${person} ${action}`,
        ),
      );

      expect(sentences.filter((text) => !isSensitiveText(text))).toEqual([]);
    },
  );

  it.each(BEFORE_PRACTICED_THING)(
    "holds the reversed inpatient who practices something after %j",
    (verb) => {
      const sentences = PRACTICED_THINGS.map(
        (thing) =>
          `Registered under ${SECRET}, staff ${verb} the inpatient practice ${thing}`,
      );

      expect(sentences.filter((text) => !isSensitiveText(text))).toEqual([]);
    },
  );

  it.each(HELPERS_WITH_NO_NAMED_JOB)(
    "holds one reversed patient whose second verb follows %j",
    (helper) => {
      const sentences = [
        "After registering her under",
        "Listed as",
        "Signed in under",
        "Known under",
      ].flatMap((cue) =>
        ONE_PERSON.slice(0, 5).flatMap((person) =>
          PLACE_LIKE_VERBS.flatMap((verb) =>
            [
              "repeat the breathing exercises",
              "sort the forms",
              "then set the timer",
              "repeat breathing exercises",
              "then rest",
            ].map(
              (second) =>
                `${cue} ${SECRET}, ${helper} ${person} ${verb} and ${second}`,
            ),
          ),
        ),
      );

      expect(sentences.filter((text) => !isSensitiveText(text))).toEqual([]);
    },
  );

  it.each(NAMED_JOBS)(
    "accepts an outpatient place when %j did a second thing",
    (job) => {
      const sentences = ["helped", "watched", "has helped"].flatMap((helped) =>
        ["practice", "group", "center"].flatMap((place) =>
          OWN_PAST_ACTIONS.map(
            (action) =>
              `Listed as ${job} ${helped} an outpatient ${place} and ${action}`,
          ),
        ),
      );

      expect(sentences.filter(isSensitiveText)).toEqual([]);
    },
  );

  it.each(VERBS_LIKE_PLACES)(
    "holds one reversed inpatient when %j is joined to a second verb",
    (verb) => {
      const sentences = ["the inpatient", "this outpatient"].flatMap((person) =>
        SECOND_VERBS.map((rest) =>
          `Registered under ${SECRET}, ${person} ${verb} ${rest}`.replace(
            " ,",
            ",",
          ),
        ),
      );

      expect(sentences.filter((text) => !isSensitiveText(text))).toEqual([]);
    },
  );

  it.each(VERBS_LIKE_PLACES)(
    "accepts outpatient %s joined to a second place or job",
    (noun) => {
      const sentences = [
        "Listed as a surgeon who covers the",
        "Listed as a surgeon with ties to the",
        "Signed as director of the",
      ].flatMap((start) =>
        SECOND_NOUNS.map((rest) =>
          `${start} outpatient ${noun} ${rest}`.replace(" ,", ","),
        ),
      );

      expect(sentences.filter(isSensitiveText)).toEqual([]);
    },
  );

  it("reads a long list of places without hanging", () => {
    const text = `Listed as a surgeon who covers the outpatient services${" and clinic".repeat(60)}`;

    expect(isSensitiveText(text)).toBe(false);
  });

  it.each(["helped", "watched", "will help", "noted that"])(
    "accepts an outpatient practice that acts after %j",
    (helper) => {
      const sentences = PRACTICE_ACTIONS.map(
        (action) =>
          `Listed as a consultant and ${helper} an outpatient practice ${action}`,
      );

      expect(sentences.filter(isSensitiveText)).toEqual([]);
    },
  );

  it.each(PLACES_AND_JOBS)(
    "accepts an outpatient %s in any context",
    (noun) => {
      const sentences = [
        "Registered as an",
        "Listed as the only",
        "Listed as a surgeon at the",
        "Listed as a surgeon who has an",
      ].flatMap((start) =>
        PLACE_CONTEXTS.map((end) => `${start} outpatient ${noun} ${end}`),
      );

      expect(sentences.filter(isSensitiveText)).toEqual([]);
    },
  );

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
    `After registering under ${SECRET}, an outpatient reviews the listing`,
    `After being registered under ${SECRET}, the new inpatient reviews the directory`,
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
  ])("rejects the source %j", (source) => {
    expect(isSourceReference(source)).toBe(false);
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
    expect(isSourceReference(source)).toBe(true);
  });
});

describe("i1-privacy source length", () => {
  const words = "fixture ".repeat(3) + "synthetic ".repeat(5);
  const link = `${LINK}report/${"a".repeat(60)}`;

  it("counts the 80 characters of the name without its link", () => {
    expect(`${words}roster`).toHaveLength(80);
    expect(isSourceReference(`${words}roster ${link}`)).toBe(true);
    expect(isSourceReference(`${words}listing ${link}`)).toBe(false);
    expect(isSourceReference(`${words}listing`)).toBe(false);
  });
});

describe("i1-privacy conversion", () => {
  const sheets = readFixtures();
  const withProspect = (cells: object) => ({
    prospects: withCells(sheets.prospects, 1, cells),
  });
  const withProfile = (profile_summary: string) => ({
    profiles: withCells(sheets.profiles, 1, { profile_summary }),
  });
  const readAccepted = () =>
    resolveImport(
      parseExports({
        master: path.join(outputDir, "master.csv"),
        working: path.join(outputDir, "working.csv"),
      }),
      { contacts: [], companies: [] },
    ).accepted.map(({ sourceId }) => sourceId);
  const readOutputs = () => readOutput("master") + readOutput("working");

  it.each([
    PATIENT_NAMES,
    `The patient goes by ${SECRET}`,
    `Patient\u2019s first name is ${SECRET}`,
    `Patient\u2019s first and last names are ${SECRET}`,
    `Fixture\nSubject: ${SECRET}`,
    ...ALIASES,
    ...ACTIVE_ALIASES,
    ...REVERSED_ALIASES,
    ...ROUND_5_REVERSED,
    ...VERBS_WITHOUT_ARTICLE,
    ...COORDINATED_VERBS,
    ...PRACTICE_BEFORE_NOUN,
    ...I_HELP_REVERSED,
  ])("holds the prospect of the profile summary %j", (summary) => {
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
  ])("holds the prospect of the source %j", (research_source) => {
    const result = convertSheets(withProspect({ research_source }));

    expect(result.held).toContainEqual({
      file: "prospects",
      row: 2,
      codes: ["unreviewed_source"],
    });
    expect(readAccepted()).not.toContain("SYN-P01");
    expect(readOutputs() + JSON.stringify(result)).not.toContain(SECRET);
  });

  it.each([
    ["prospects", "research_source"],
    ["profiles", "profile_summary"],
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

  it.each(
    OUTPUT_CELLS.flatMap((cell) =>
      [
        PATIENT_NAMES,
        ...ROUND_5_REVERSED,
        ...VERBS_WITHOUT_ARTICLE,
        ...COORDINATED_VERBS,
        ...PRACTICE_BEFORE_NOUN,
        ...I_HELP_REVERSED,
      ].map((text) => ({ ...cell, text })),
    ),
  )(
    "never writes sensitive text from $header of $file: $text",
    ({ file, header, text }) => {
      const result = convertSheets({
        [file]: withCells(OUTPUT_ROWS[file]!, 1, { [header]: text }),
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
    "https://research.example.invalid/report/7?page=2",
    `${LINK}report/${"a".repeat(60)}`,
    "Fixture Board of Registration in Medicine",
    `Fixture IDR public use file ${LINK}report/7`,
    `NPPES - ${LINK}report/7`,
    `${LINK}report/A+B`,
    "http://research.example.invalid/report/7",
  ])("accepts the source %s", (research_source) => {
    convertSheets(withProspect({ research_source }));

    expect(readAccepted()).toContain("SYN-P01");
    expect(readRecords("master")[0]).toMatchObject({
      "Prospect ID": "SYN-P01",
      "Research Source": research_source,
    });
  });

  it.each([
    "High patient volume and a strong brand name",
    ...PLACES_IN_CONTEXT,
  ])("accepts the business profile %j", (summary) => {
    convertSheets(withProfile(summary));

    expect(readAccepted()).toContain("SYN-P01");
    expect(readRecords("master")[0]).toMatchObject({
      "Prospect ID": "SYN-P01",
      "Sales Profile": summary,
    });
  });
});

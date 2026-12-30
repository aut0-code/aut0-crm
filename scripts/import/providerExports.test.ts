import { spawnSync } from "node:child_process";
import type * as Fs from "node:fs";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Papa from "papaparse";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SOURCE_MAPPING } from "./columns.ts";
import {
  convertProviderExports,
  PROVIDER_EXPORT_MAPPING,
  ProviderExportError,
} from "./providerExports.ts";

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
  prospects: { ambiguous_name: 1, "excluded_value:notes": 2, quarantined: 1 },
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
      "Sales Profile":
        "Independent practice, out of network | Plans a second fixture site",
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
});

describe("i1-identity", () => {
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
        "a mailbox with and without the final dot of its domain",
        { email: "office@example.com" },
        { email: "office@example.com." },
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

    it("keeps a practice whose name only contains such a word", () => {
      const result = convertSheets({
        prospects: withCells(prospects, 1, {
          facility_name: "Unknown Creek Clinic",
        }),
      });

      expect(result.resolved.accepted).toContain("SYN-P01");
      expect(readRecords("master")[0]["Practice Name"]).toBe(
        "Unknown Creek Clinic",
      );
    });
  });

  it.each([
    ["different NPIs", "0000000202"],
    ["one unknown NPI", ""],
  ])("does not merge two people of one name with %s", (_, npi) => {
    const result = convertSheets({
      prospects: withCells(readFixtures().prospects, 2, {
        provider_name: "Synthetic Alder",
        npi,
      }),
    });

    expect(result.resolved.accepted).toEqual(
      expect.arrayContaining(["SYN-P01", "SYN-P02"]),
    );
    expect(
      readRecords("master")
        .filter((record) => record["Last Name"] === "Alder")
        .map((record) => [record["Prospect ID"], record.NPI]),
    ).toEqual([
      ["SYN-P01", "0000000201"],
      ["SYN-P02", npi],
    ]);
  });

  it("accepts a prospect without an NPI and leaves the NPI blank", () => {
    const result = convert();

    expect(result.resolved.accepted).toContain("SYN-P02");
    expect(
      readRecords("master").find((r) => r["Prospect ID"] === "SYN-P02")?.NPI,
    ).toBe("");
  });

  it("never accepts a prospect without an ID or invents one", () => {
    const result = convertSheets({
      prospects: withCells(readFixtures().prospects, 1, { prospect_id: "" }),
    });

    expect(result.resolved.counts.rejectedByReason.missing_source_id).toBe(1);
    expect(result.resolved.accepted).toHaveLength(5);
    expect(
      readRecords("master").find((record) => record["Last Name"] === "Alder"),
    ).toMatchObject({ "Prospect ID": "" });
  });

  it("leaves one ID with two NPIs for the real resolver to reject", () => {
    const result = convertSheets({
      prospects: withCells(readFixtures().prospects, 9, { npi: "0000000209" }),
    });

    expect(result.resolved.counts.rejectedByReason.conflicting_source_id).toBe(
      2,
    );
    expect(result.resolved.accepted).not.toContain("SYN-P08");
  });

  it("holds both IDs that claim one NPI", () => {
    const result = convertSheets({
      prospects: withCells(readFixtures().prospects, 2, { npi: "0000000201" }),
    });

    expect(result.held).toEqual(
      expect.arrayContaining([
        { file: "prospects", row: 2, codes: ["shared_npi"] },
        { file: "prospects", row: 3, codes: ["shared_npi"] },
      ]),
    );
  });

  it("holds both prospects when a quarantine row names one by ID and one by NPI", () => {
    const { npiQuarantine } = readFixtures();

    const result = convertSheets({
      npiQuarantine: [...npiQuarantine, ["SYN-P01", "0000000205", ""]],
    });

    expect(result.held).toEqual(
      expect.arrayContaining([
        { file: "prospects", row: 2, codes: ["quarantined"] },
        { file: "prospects", row: 6, codes: ["quarantined"] },
      ]),
    );
    expect(readOutput("master")).not.toMatch(/SYN-P0[15]/);
    expect(readOutput("working")).not.toMatch(/SYN-P0[15]/);
  });
});

describe("i1-research", () => {
  const { prospects, profiles, firmLinks, working, npiQuarantine } =
    readFixtures();
  const [workingHeaders] = working;
  const withProfiles = (...rows: string[][]) => ({
    profiles: [profiles[0], ...rows],
  });
  const readMaster = (id: string) =>
    readRecords("master").find((record) => record["Prospect ID"] === id);

  it("carries every research fact of one prospect through the real resolver", () => {
    const result = convertSheets(
      withProfiles(
        ["SYN-P05", "Two fixture surgeons", "Synthetic survey"],
        ["SYN-P05", "Out of network", "Synthetic registry"],
      ),
    );

    expect(result.resolved.accepted).toContain("SYN-P05");
    expect(result.resolved.working).toContainEqual({
      sourceId: "SYN-P05",
      workingPriority: 3,
    });
    expect(readMaster("SYN-P05")).toMatchObject({
      "Research Score": "80",
      "Sales Profile": "Out of network | Two fixture surgeons",
      "Research Source":
        "Synthetic directory | Synthetic registry | Synthetic survey",
      "RCM Firm": "Fixture RCM Partners",
      "Known Relationship": "No",
    });
  });

  it("writes a repeated profile once", () => {
    convertSheets(
      withProfiles(
        ["SYN-P01", "Out of network", "Synthetic directory"],
        ["SYN-P01", "Out of network", "synthetic directory"],
      ),
    );

    expect(readMaster("SYN-P01")).toMatchObject({
      "Sales Profile": "Out of network",
      "Research Source": "Synthetic directory",
    });
  });

  it("keeps sources whose paths differ only in case", () => {
    const urls = ["ABC", "abc"].map(
      (id) => `https://research.example.invalid/report/${id}`,
    );

    const result = convertSheets(
      withProfiles(
        ["SYN-P01", "Out of network", urls[0]],
        ["SYN-P01", "Two fixture surgeons", urls[1]],
      ),
    );

    expect(result.resolved.accepted).toContain("SYN-P01");
    expect(readMaster("SYN-P01")?.["Research Source"]).toBe(
      ["Synthetic directory", ...urls].join(" | "),
    );
  });

  describe("the link between a profile and its source", () => {
    const flag = (row: number) => ({
      file: "profiles",
      row,
      codes: ["unlinked_source"],
    });
    const listFlags = ({ review }: ReturnType<typeof convert>) =>
      review.filter(({ file }) => file === "profiles");

    it.each([
      ["as exported", ["Synthetic registry", "Synthetic survey"]],
      ["swapped", ["Synthetic survey", "Synthetic registry"]],
      ["one of them blank", ["", "Synthetic survey"]],
    ])("is flagged when several sources combine, %s", (_, [first, second]) => {
      const result = convertSheets(
        withProfiles(
          ["SYN-P01", "Out of network", first],
          ["SYN-P01", "Two fixture surgeons", second],
        ),
      );

      expect(listFlags(result)).toEqual([flag(2), flag(3)]);
      expect(result.exceptions.profiles).toEqual({ unlinked_source: 2 });
      expect(result.resolved.accepted).toContain("SYN-P01");
    });

    it("is not flagged when every part of the row has one source", () => {
      const result = convertSheets(
        withProfiles(
          ["SYN-P01", "Out of network", "Synthetic directory"],
          ["SYN-P01", "Two fixture surgeons", "synthetic directory"],
        ),
      );

      expect(listFlags(result)).toEqual([]);
    });
  });

  it("holds combined profiles over 500 characters and never cuts them", () => {
    const toProfiles = (...lengths: number[]) =>
      withProfiles(
        ...lengths.map((length, index) => [
          "SYN-P01",
          "ab"[index].repeat(length),
          "",
        ]),
      ).profiles;
    const accepted = convertSheets({ profiles: toProfiles(248, 249) });
    expect(accepted.resolved.accepted).toContain("SYN-P01");
    expect(readMaster("SYN-P01")?.["Sales Profile"]).toHaveLength(500);

    writeInput("profiles", toCsv(toProfiles(248, 250)));
    const held = convert(path.join(root, "again"));

    expect(held.held).toContainEqual({
      file: "prospects",
      row: 2,
      codes: ["profile_too_long"],
    });
    expect(held.resolved.accepted).not.toContain("SYN-P01");
  });

  it("leaves two scores of one ID for the real resolver to reject", () => {
    const result = convertSheets({
      prospects: withCells(prospects, 9, { lead_score: "70" }),
    });

    expect(result.resolved.counts.rejectedByReason.conflicting_source_id).toBe(
      2,
    );
    expect(result.resolved.accepted).not.toContain("SYN-P08");
  });

  it.each([
    ["blank", [""], ""],
    ["No", ["No"], "No"],
    ["blank and Yes", ["", "Yes"], "Yes"],
  ])("a relationship that is %s stays distinct", (_, answers, expected) => {
    const result = convertSheets({
      working: [
        workingHeaders,
        ...answers.map((answer) => ["SYN-P01", "2", "", answer]),
      ],
    });

    expect(result.resolved.accepted).toContain("SYN-P01");
    expect(readMaster("SYN-P01")?.["Known Relationship"]).toBe(expected);
  });

  it("flags each undated outreach answer and keeps its working row", () => {
    const result = convertSheets({
      ...withProfiles(),
      working: [
        workingHeaders,
        ["SYN-P01", "1", "Yes", ""],
        ["SYN-P02", "2", "No", ""],
        ["SYN-P03", "3", "", ""],
      ],
    });

    expect(result.review).toEqual([
      { file: "working", row: 2, codes: ["undated_outreach"] },
      { file: "working", row: 3, codes: ["undated_outreach"] },
    ]);
    expect(result.exceptions.working).toEqual({ undated_outreach: 2 });
    expect(result.resolved.working).toEqual([
      { sourceId: "SYN-P01", workingPriority: 1 },
      { sourceId: "SYN-P02", workingPriority: 2 },
      { sourceId: "SYN-P03", workingPriority: 3 },
    ]);
    expect(readMaster("SYN-P01")).toMatchObject({
      "Last Outreach Date": "",
      "Last Outreach Channel": "",
      "Last Outreach Outcome": "",
    });
  });

  describe("sensitive text", () => {
    const SECRET = "SENSITIVE-CANARY";
    const patient = `Patient: ${SECRET}`;

    it.each<[string, Partial<Sheets>]>([
      ["a profile", withProfiles(["SYN-P01", patient, ""])],
      [
        "a claim number in a profile",
        withProfiles(["SYN-P01", `${SECRET} claim 12345678`, ""]),
      ],
      [
        "a mail header on a later line of a profile",
        withProfiles(["SYN-P01", `Fixture\nSubject: ${SECRET}`, ""]),
      ],
      ["a profile source", withProfiles(["SYN-P01", "", patient])],
      [
        "a labelled patient field in a profile",
        withProfiles(["SYN-P01", `Patient First Name: ${SECRET}`, ""]),
      ],
      [
        "a patient field without a colon in a profile",
        withProfiles(["SYN-P01", `Patient first name ${SECRET}`, ""]),
      ],
      ...[
        "Patient\u2019s first name is",
        "Patient's first name is",
        "Patients first name is",
        "Patients\u2019 names are",
        "Patient\u2018s full legal name is",
        "Patient\u2019s name is",
        "Patient\u2019s chart is",
        "The name of the patient is",
        "A patient named",
        "Patient\u2019s first and last names are",
        "Patient's first or last name is",
        "Patients first and last names are",
        "Patient first & last name",
        "Patient's first/last name is",
        "Patient's first, middle, and last names are",
        "Patient's given as well as family name is",
        "Patient's and guardian's names are",
        "A patient whose first and last names are",
        "The first and last names of both patients are",
        "Patient's initials are",
        "Patient's home address is",
      ].map((field): [string, Partial<Sheets>] => [
        `the wording "${field}" of a profile`,
        withProfiles(["SYN-P01", `${field} ${SECRET}`, ""]),
      ]),
      [
        "a full-width colon in a profile",
        withProfiles(["SYN-P01", `Patient\uff1a ${SECRET}`, ""]),
      ],
      [
        "text that two harmless profiles form together",
        withProfiles(
          ["SYN-P01", "On Tuesday", ""],
          ["SYN-P01", `someone wrote: ${SECRET}`, ""],
        ),
      ],
      ...[
        "?patient_first_name=",
        "?q=Patient%20First%20Name%3A%20",
        "?q=Patient%E2%80%99s%20first%20name%20is%20",
        "?q=Patient%E2%80%99s+first+and+last+names+are+",
        "?token=",
      ].map((query): [string, Partial<Sheets>] => [
        `the link ${query} of a profile source`,
        withProfiles([
          "SYN-P01",
          "",
          `https://research.example.invalid/report${query}${SECRET}`,
        ]),
      ]),
      [
        "an RCM firm",
        { firmLinks: [...firmLinks, ["SYN-P01", patient, "RCM"]] },
      ],
      ...["specialty", "research_source", "facility_name", "city", "phone"].map(
        (header): [string, Partial<Sheets>] => [
          `the prospect's ${header}`,
          { prospects: withCells(prospects, 1, { [header]: patient }) },
        ],
      ),
    ])("in %s holds the prospect", (_, sheets) => {
      const result = convertSheets(sheets);

      expect(result.held).toContainEqual({
        file: "prospects",
        row: 2,
        codes: ["sensitive_text"],
      });
      expect(result.resolved.accepted).not.toContain("SYN-P01");
      expect(
        readOutput("master") + readOutput("working") + JSON.stringify(result),
      ).not.toContain(SECRET);
    });

    it.each([
      ["a labelled value", "unreviewed_source", `First Name: ${SECRET}`],
      ["a patient field", "sensitive_text", `Patient First Name: ${SECRET}`],
      ["a patient", "unreviewed_source", `Patient ${SECRET}`],
      [
        "a passage",
        "unreviewed_source",
        `${"Fixture text ".repeat(7)}${SECRET}`,
      ],
      ...[
        `Unreviewed notes - call ${SECRET} after lunch`,
        `Call ${SECRET} after lunch`,
        `${SECRET} prefers mornings`,
        `Fixture registry - ${SECRET} prefers mornings`,
        `Fixture registry (${SECRET} prefers mornings)`,
        `${SECRET} hung up. Fixture registry`,
        `Spoke with ${SECRET} about the registry`,
        `Unreviewed notes ${SECRET} https://research.example.invalid/report/7`,
        SECRET,
        `Please update ${SECRET} listing`,
        `PLEASE UPDATE ${SECRET} LISTING`,
        `Update ${SECRET} listing`,
        `Updating ${SECRET} listing`,
        `Kindly refresh ${SECRET} directory`,
        `Copied ${SECRET} listing`,
        `NPPES update ${SECRET} listing`,
        `Contact ${SECRET} registry`,
        `Re-verify ${SECRET} listing`,
        `Don\u2019t use ${SECRET} listing`,
        `${SECRET} disputes new listing`,
        `Fixture registry; correct ${SECRET} listing`,
        `Update ${SECRET} Board of Medicine`,
        `Please update ${SECRET} listing https://research.example.invalid/report/7`,
      ].map((text) => [`the short note "${text}"`, "unreviewed_source", text]),
    ])("holds a source that is %s, not a name or link", (_, code, text) => {
      const again = path.join(root, "again");

      const inProfile = convertSheets(withProfiles(["SYN-P01", "", text]));
      writeInput("profiles", toCsv(profiles));
      writeInput(
        "prospects",
        toCsv(withCells(prospects, 1, { research_source: text })),
      );
      const inProspect = convert(again);

      for (const { held, resolved } of [inProfile, inProspect]) {
        expect(held).toContainEqual({
          file: "prospects",
          row: 2,
          codes: [code],
        });
        expect(resolved.accepted).not.toContain("SYN-P01");
      }
      expect(
        readOutput("master") +
          readOutput("master", again) +
          JSON.stringify([inProfile, inProspect]),
      ).not.toContain(SECRET);
    });

    it.each([
      "Fixture registry (2026-05-01)",
      "Fixture IDR public use file",
      "https://research.example.invalid/report/7?page=2",
      "Fixture registry https://research.example.invalid/report/7",
      "Fixture survey 2026",
      "Fixture College of Surgeons directory",
      "Fixture Board of Registration in Medicine",
      "NPPES",
      "NPPES; Fixture state license lookup (May 2026)",
      "directory.example.com",
      "Fixture Medical Research Council directory",
      "CMS Open Payments dataset 2026",
      "NPPES search",
      "fixture medical board license lookup",
    ])("accepts the source %s", (source) => {
      const result = convertSheets(withProfiles(["SYN-P01", "", source]));

      expect(result.resolved.accepted).toContain("SYN-P01");
      expect(readMaster("SYN-P01")?.["Research Source"]).toContain(source);
    });

    it("in a working row without a prospect holds that row", () => {
      const result = convertSheets({
        working: [...working, ["SYN-P98", patient, "", ""]],
      });

      expect(result.held).toContainEqual({
        file: "working",
        row: 7,
        codes: ["sensitive_text"],
      });
      expect(readOutput("working")).not.toContain(SECRET);
    });

    it.each([
      "Handles claim disputes and appeals for fixture surgeons",
      "High patient volume and a strong brand name",
      "Every patient's visit supports a strong brand name",
      "First and last stop for patient care, a trusted name",
      "The surgeon\u2019s patients are mostly out of network",
    ])("does not include the ordinary business wording %s", (text) => {
      const result = convertSheets(withProfiles(["SYN-P01", text, ""]));

      expect(result.resolved.accepted).toContain("SYN-P01");
      expect(readMaster("SYN-P01")?.["Sales Profile"]).toBe(text);
    });
  });

  it("counts left-out text and never writes or returns it", () => {
    const result = convertSheets({
      npiQuarantine: [
        ...npiQuarantine,
        ["SYN-P02", "", "QUARANTINE-CANARY fixture reason"],
      ],
    });

    expect(result.exceptions).toMatchObject({
      prospects: { "excluded_value:notes": 2 },
      npiQuarantine: { "excluded_value:quarantine_reason": 2 },
    });
    expect(
      readOutput("master") + readOutput("working") + JSON.stringify(result),
    ).not.toContain("CANARY");
  });
});

describe("i1-format", () => {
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
        mappingVersion: 2,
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

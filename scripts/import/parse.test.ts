import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fixture from "./fixtures/synthetic.json" with { type: "json" };
import { parseExports } from "./parse.ts";

const [masterHeaders, ...masterRows] = fixture.master;
const [cleanMasterRow] = masterRows;
const workingHeaders = fixture.working[0];

const toCsv = (sheet: string[][]) =>
  sheet
    .map((cells) =>
      cells.map((cell) => `"${cell.replaceAll('"', '""')}"`).join(","),
    )
    .join("\r\n");

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "parse-exports-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true });
});

const writeExports = ({
  master = toCsv(fixture.master),
  working = toCsv(fixture.working),
}: { master?: string | Buffer; working?: string | Buffer } = {}) => {
  const paths = {
    master: path.join(dir, "master.csv"),
    working: path.join(dir, "working.csv"),
  };
  writeFileSync(paths.master, master);
  writeFileSync(paths.working, working);
  return paths;
};

const parse = (files?: Parameters<typeof writeExports>[0]) =>
  parseExports(writeExports(files));

const parseMasterRow = (overrides: Record<string, string>) => {
  const row = masterHeaders.map(
    (header, index) => overrides[header] ?? cleanMasterRow[index],
  );
  const { master, issues } = parse({
    master: toCsv([masterHeaders.slice(0, -1), row.slice(0, -1)]),
    working: toCsv([workingHeaders]),
  });
  return { values: master[0].values, issues };
};

describe("staging rows", () => {
  it("types every field of a complete row", () => {
    const { mappingVersion, master } = parse();

    expect(mappingVersion).toBe(fixture.mappingVersion);
    expect(master[0]).toEqual({
      row: 2,
      values: {
        sourceId: "SYN-0001",
        firstName: "Synthetic",
        lastName: "Alder",
        npi: "0000000101",
        practiceName: "Fixture Surgical Group",
        practiceCity: "Testville",
        practiceState: "MA",
        practiceZip: "00101",
        directEmail: "alder@example.com",
        directPhone: "5550101",
        practiceEmail: "office@example.com",
        practicePhone: "5550100",
        specialty: "Surgery",
        researchScore: 87,
        salesProfile: "Out-of-network group",
        researchSource: "Synthetic directory",
        rcmFirm: "Fixture RCM Partners",
        knownRelationship: true,
        doNotContact: false,
        lastOutreachDate: "2026-01-15",
        lastOutreachChannel: "Email",
        lastOutreachOutcome: "Replied",
      },
    });
  });

  it("keeps blank flags and a blank NPI unknown", () => {
    const { master } = parse();
    const findRow = (row: number) =>
      master.find((staged) => staged.row === row)?.values;

    expect(findRow(4)).toMatchObject({
      npi: null,
      knownRelationship: null,
      doNotContact: null,
    });
    expect(findRow(3)?.doNotContact).toBe(false);
    expect(findRow(5)?.doNotContact).toBe(true);
  });

  it("stages the working rows and the cohort they name", () => {
    const { working, workingIds } = parse();

    expect(working).toEqual([
      { row: 2, values: { sourceId: "SYN-0002", workingPriority: 1 } },
      { row: 3, values: { sourceId: "SYN-0004", workingPriority: 2 } },
      { row: 4, values: { sourceId: "SYN-0001", workingPriority: null } },
      { row: 5, values: { sourceId: "SYN-0002", workingPriority: 1 } },
      { row: 6, values: { sourceId: "SYN-9999", workingPriority: 3 } },
    ]);
    expect(workingIds).toEqual(["SYN-0002", "SYN-0004", "SYN-0001"]);
  });

  it("collapses whitespace in cells and headers", () => {
    const spacedHeaders = masterHeaders.map(
      (header) => ` ${header.replaceAll(" ", "\u00a0 ")}\n`,
    );
    const spacedRows = masterRows.map((cells) =>
      cells.map((cell) => `\t${cell.replaceAll(" ", "\n ")}\u00a0`),
    );

    const result = parse({ master: toCsv([spacedHeaders, ...spacedRows]) });

    expect(result).toEqual(parse());
  });

  it("keeps source row numbers across blank rows and multi-line cells", () => {
    const { master } = parse({
      master: [
        toCsv([masterHeaders]),
        "",
        toCsv([cleanMasterRow.with(14, 'Two\nlines, "quoted"')]),
        toCsv([masterRows[1]]),
        "",
      ].join("\r\n"),
    });

    expect(master.map(({ row }) => row)).toEqual([3, 4]);
    expect(master[0].values.salesProfile).toBe('Two lines, "quoted"');
  });

  it("reads a file that starts with a byte order mark", () => {
    expect(parse({ master: `\ufeff${toCsv(fixture.master)}` })).toEqual(
      parse(),
    );
  });
});

describe("normalized values", () => {
  it.each([
    ["Direct Email", "directEmail", " Alder@Example.COM ", "alder@example.com"],
    ["Direct Phone", "directPhone", "(555) 010-0101", "5550100101"],
    ["Direct Phone", "directPhone", "+1 555.010.0101", "5550100101"],
    ["Direct Phone", "directPhone", "1-555-010-0101", "5550100101"],
    ["Direct Phone", "directPhone", "555\u20130101", "5550101"],
    ["Practice Phone", "practicePhone", "055 501 0010", "0555010010"],
    ["Practice Zip", "practiceZip", "00101-0002", "00101-0002"],
    ["Last Outreach Date", "lastOutreachDate", "1/5/2026", "2026-01-05"],
    ["Last Outreach Date", "lastOutreachDate", "02/29/2024", "2024-02-29"],
    ["Do Not Contact", "doNotContact", "YES", true],
    ["Known Relationship", "knownRelationship", "no", false],
    ["Research Score", "researchScore", "87.5", 87.5],
  ])("reads %s as %s from %j", (header, field, raw, expected) => {
    const { values, issues } = parseMasterRow({ [header]: raw });

    expect(values).toHaveProperty(field, expected);
    expect(issues).toEqual([]);
  });
});

describe("reported issues", () => {
  it("reports each planted duplicate, missing ID and unknown column by position", () => {
    expect(parse().issues).toEqual([
      { code: "unknown_column", sheet: "master", column: 23 },
      { code: "duplicate_value", sheet: "master", row: 7, field: "sourceId" },
      { code: "missing_value", sheet: "master", row: 9, field: "sourceId" },
      { code: "duplicate_value", sheet: "master", row: 8, field: "npi" },
      { code: "duplicate_value", sheet: "working", row: 5, field: "sourceId" },
      { code: "unmatched_working_id", sheet: "working", row: 6 },
    ]);
  });

  it.each([
    ["Prospect ID", "sourceId", "#REF!"],
    ["Prospect ID", "sourceId", "SYN 0001"],
    ["NPI", "npi", "7391"],
    ["NPI", "npi", "1.01E+09"],
    ["Practice Zip", "practiceZip", "7391"],
    ["Direct Email", "directEmail", "alder.example.com"],
    ["Direct Email", "directEmail", "a@example.com;b@example.com"],
    ["Direct Phone", "directPhone", "555-0101 x12"],
    ["Direct Phone", "directPhone", "555-0101 555-0102"],
    ["Practice Phone", "practicePhone", "555-01"],
    ["Do Not Contact", "doNotContact", "Do not call"],
    ["Do Not Contact", "doNotContact", "constructor"],
    ["Research Score", "researchScore", "high"],
    ["Last Outreach Date", "lastOutreachDate", "2026-02-30"],
    ["Last Outreach Date", "lastOutreachDate", "15/01/2026"],
    ["Last Outreach Date", "lastOutreachDate", "1/5/26"],
  ])("rejects a malformed %s (%s) without echoing %j", (header, field, raw) => {
    const result = parseMasterRow({ [header]: raw });

    expect(result.values).toHaveProperty(field, null);
    expect(result.issues).toEqual([
      { code: "malformed_value", sheet: "master", row: 2, field },
    ]);
    expect(JSON.stringify(result)).not.toContain(raw);
  });

  it("reports a repeated malformed ID as malformed only and keeps it out of the cohort", () => {
    const badRow = cleanMasterRow.with(0, "#REF!").with(3, "");

    const { workingIds, issues } = parse({
      master: toCsv([masterHeaders, cleanMasterRow, badRow, badRow]),
      working: toCsv([
        workingHeaders,
        ["#REF!", "1"],
        ["#REF!", "2"],
        ["#N/A", "3"],
      ]),
    });

    const malformedId = { code: "malformed_value", field: "sourceId" };
    expect(workingIds).toEqual([]);
    expect(issues).toEqual([
      { code: "unknown_column", sheet: "master", column: 23 },
      { ...malformedId, sheet: "master", row: 3 },
      { ...malformedId, sheet: "master", row: 4 },
      { ...malformedId, sheet: "working", row: 2 },
      { ...malformedId, sheet: "working", row: 3 },
      { ...malformedId, sheet: "working", row: 4 },
    ]);
  });

  it.each([
    ["master", "Do Not Contact", "doNotContact"],
    ["working", "Prospect ID", "sourceId"],
  ] as const)(
    "stages no %s rows when %s is missing",
    (sheet, header, field) => {
      const index = fixture[sheet][0].indexOf(header);
      const cut = fixture[sheet].map((cells) => cells.toSpliced(index, 1));

      const result = parse({ [sheet]: toCsv(cut) });

      expect(result[sheet]).toEqual([]);
      expect(result.workingIds).toEqual([]);
      expect(result.issues).toContainEqual({
        code: "missing_column",
        sheet,
        field,
      });
    },
  );

  it("stages no rows from a sheet with an unclosed quote", () => {
    const [header, first, second] = fixture.master.map((row) => toCsv([row]));

    const result = parse({
      master: [header, first, `"${second}`].join("\r\n"),
    });

    expect(result.master).toEqual([]);
    expect(result.working).toHaveLength(5);
    expect(result.issues).toEqual([
      { code: "malformed_csv", sheet: "master", row: 3 },
      { code: "duplicate_value", sheet: "working", row: 5, field: "sourceId" },
    ]);
  });

  it("stages no rows from a file that is not UTF-8", () => {
    const latin1 = toCsv(fixture.master).replace("Alder", "Ald\u00e9r");

    const result = parse({ master: Buffer.from(latin1, "latin1") });

    expect(result.master).toEqual([]);
    expect(result.issues).toEqual([
      { code: "invalid_encoding", sheet: "master" },
      { code: "duplicate_value", sheet: "working", row: 5, field: "sourceId" },
    ]);
  });
});

describe("input files", () => {
  it("are byte-identical after parsing", () => {
    const paths = writeExports();
    const readAll = () => [
      readFileSync(paths.master),
      readFileSync(paths.working),
    ];
    const before = readAll();

    parseExports(paths);

    expect(readAll()).toEqual(before);
  });
});

import { describe, expect, it } from "vitest";
import { mapWorkbook, SOURCE_MAPPING } from "./columns.ts";
import fixture from "./fixtures/synthetic.json" with { type: "json" };

const [masterHeaders, ...masterRows] = fixture.master;
const findRow = (row: number) =>
  mapWorkbook(fixture).master.find((mapped) => mapped.row === row);
const withMaster = (master: string[][]) => mapWorkbook({ ...fixture, master });
const listUnmatchedRows = ({ issues }: ReturnType<typeof mapWorkbook>) =>
  issues.flatMap((issue) =>
    issue.code === "unmatched_working_id" ? [issue.row] : [],
  );

describe("source mapping version 1", () => {
  it("maps every business field of a complete row", () => {
    expect(mapWorkbook(fixture).mappingVersion).toBe(fixture.mappingVersion);
    expect(findRow(2)).toEqual({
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
        directPhone: "555-0101",
        practiceEmail: "office@example.com",
        practicePhone: "555-0100",
        specialty: "Surgery",
        researchScore: "87",
        salesProfile: "Out-of-network group",
        researchSource: "Synthetic directory",
        rcmFirm: "Fixture RCM Partners",
        knownRelationship: "Yes",
        doNotContact: "No",
        lastOutreachDate: "2026-01-15",
        lastOutreachChannel: "Email",
        lastOutreachOutcome: "Replied",
      },
    });
  });

  it("describes a column for each business area of the source", () => {
    const columns = [...SOURCE_MAPPING.master, ...SOURCE_MAPPING.working];

    expect(new Set(columns.map(({ area }) => area))).toEqual(
      new Set([
        "identity",
        "name",
        "account",
        "channel",
        "research",
        "relationship",
        "suppression",
        "outreach",
        "priority",
      ]),
    );
    expect(columns.filter(({ description }) => !description.trim())).toEqual(
      [],
    );
  });

  it("maps by header, not by column position", () => {
    const reversed = fixture.master.map((cells) => cells.toReversed());

    expect(withMaster(reversed).master).toEqual(mapWorkbook(fixture).master);
  });

  it("keeps a missing NPI and missing flags distinct from recorded values", () => {
    expect(findRow(4)?.values).toMatchObject({
      sourceId: "SYN-0003",
      npi: null,
      knownRelationship: null,
      doNotContact: null,
    });
    expect(findRow(3)?.values).toMatchObject({
      knownRelationship: "No",
      doNotContact: "No",
    });
    expect(findRow(5)?.values.doNotContact).toBe("Yes");
  });

  it("keeps two doctors at one practice apart and their channels shared", () => {
    const [first, second] = [findRow(2)?.values, findRow(3)?.values];

    expect(first?.sourceId).not.toBe(second?.sourceId);
    expect(second).toMatchObject({
      directEmail: null,
      directPhone: null,
      practiceEmail: first?.practiceEmail,
      practicePhone: first?.practicePhone,
    });
  });
});

describe("reported issues", () => {
  it("reports each planted duplicate, missing ID and unknown column once", () => {
    expect(mapWorkbook(fixture).issues).toEqual([
      { code: "unknown_column", sheet: "master", column: 23 },
      { code: "duplicate_value", sheet: "master", row: 7, field: "sourceId" },
      { code: "missing_value", sheet: "master", row: 9, field: "sourceId" },
      { code: "duplicate_value", sheet: "master", row: 8, field: "npi" },
      { code: "duplicate_value", sheet: "working", row: 5, field: "sourceId" },
      { code: "unmatched_working_id", sheet: "working", row: 6 },
    ]);
  });

  it("drops unknown column values from the whole result", () => {
    expect(JSON.stringify(fixture)).toContain("UNMAPPED-CANARY");
    expect(JSON.stringify(mapWorkbook(fixture))).not.toContain(
      "UNMAPPED-CANARY",
    );
  });

  it("reports cells beyond the header row as an unknown column", () => {
    const [first, ...rest] = masterRows;

    const result = withMaster([
      masterHeaders,
      [...first, "STRAY-CANARY"],
      ...rest,
    ]);

    expect(result.issues).toContainEqual({
      code: "unknown_column",
      sheet: "master",
      column: 24,
    });
    expect(JSON.stringify(result)).not.toContain("STRAY-CANARY");
  });

  it("maps nothing and leaks no record when the header row is absent", () => {
    const result = withMaster(masterRows);

    expect(result.master).toEqual([]);
    expect(result.issues).toContainEqual({
      code: "missing_column",
      sheet: "master",
      field: "sourceId",
    });
    expect(JSON.stringify(result)).not.toContain("Alder");
  });

  it("reports missing columns for an empty sheet", () => {
    const result = withMaster([]);

    expect(result.master).toEqual([]);
    expect(result.issues).toContainEqual({
      code: "missing_column",
      sheet: "master",
      field: "sourceId",
    });
  });

  it("maps nothing when the suppression column is renamed", () => {
    const renamed = masterHeaders.map((header) =>
      header === "Do Not Contact" ? "DNC" : header,
    );

    const result = withMaster([renamed, ...masterRows]);

    expect(result.master).toEqual([]);
    expect(result.issues).toContainEqual({
      code: "missing_column",
      sheet: "master",
      field: "doNotContact",
    });
    expect(result.issues).toContainEqual({
      code: "unknown_column",
      sheet: "master",
      column: masterHeaders.indexOf("Do Not Contact") + 1,
    });
    expect(listUnmatchedRows(result)).toEqual([]);
  });

  it("maps nothing when two columns claim the same field", () => {
    const result = withMaster([
      [...masterHeaders, "Do Not Contact"],
      ...masterRows.map((cells) => [...cells, "Yes"]),
    ]);

    expect(result.master).toEqual([]);
    expect(result.issues).toContainEqual({
      code: "duplicate_column",
      sheet: "master",
      column: 24,
    });
  });

  it("ignores blank rows and keeps source row numbers", () => {
    const blank = masterHeaders.map(() => " ");

    const result = withMaster([masterHeaders, blank, ...masterRows]);

    expect(result.master[0]).toMatchObject({
      row: 3,
      values: { sourceId: "SYN-0001" },
    });
    expect(result.master).toHaveLength(masterRows.length);
  });
});

describe("working membership", () => {
  it("comes from working IDs found in the master, not the stale summary", () => {
    const summaryCount = fixture.summary.find(
      ([metric]) => metric === "Working cohort",
    )?.[1];

    const { workingIds } = mapWorkbook(fixture);

    expect(workingIds).toEqual(["SYN-0002", "SYN-0004", "SYN-0001"]);
    expect(workingIds).not.toHaveLength(Number(summaryCount));
  });

  it.each([
    ["has no rows", []],
    ["has no header row", masterRows],
    [
      "repeats a mapped column",
      fixture.master.map((cells) => [...cells, cells[0]]),
    ],
  ])("is not checked against a master that %s", (_, master) => {
    const result = withMaster(master);

    expect(result.master).toEqual([]);
    expect(result.workingIds).toEqual([]);
    expect(listUnmatchedRows(result)).toEqual([]);
  });

  it("reports every working ID when a valid master lists no prospects", () => {
    expect(listUnmatchedRows(withMaster([masterHeaders]))).toEqual([
      2, 3, 4, 5, 6,
    ]);
  });

  it("does not change when the summary is wrong in a different way", () => {
    const summary = [
      ["Metric", "Count"],
      ["Working cohort", "1"],
    ];
    const withOtherSummary = { ...fixture, summary };

    expect(mapWorkbook(withOtherSummary)).toEqual(mapWorkbook(fixture));
  });

  it("keeps the working priority of each member, including a missing one", () => {
    const priorities = mapWorkbook(fixture).working.map(({ values }) => [
      values.sourceId,
      values.workingPriority,
    ]);

    expect(priorities).toContainEqual(["SYN-0004", "2"]);
    expect(priorities).toContainEqual(["SYN-0001", null]);
  });
});

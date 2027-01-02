import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fixture from "./fixtures/synthetic.json" with { type: "json" };
import { parseExports } from "./parse.ts";
import { type KnownRecords, resolveImport } from "./resolve.ts";

type Cells = Record<string, string>;

const NOTHING_KNOWN: KnownRecords = { contacts: [], companies: [] };
const [masterHeaders, ...masterRows] = fixture.master;
const [workingHeaders, ...workingRows] = fixture.working;

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "resolve-import-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true });
});

const writeSheet = (name: string, sheet: string[][]) => {
  const file = path.join(dir, `${name}.csv`);
  writeFileSync(
    file,
    sheet
      .map((cells) =>
        cells.map((cell) => `"${cell.replaceAll('"', '""')}"`).join(","),
      )
      .join("\r\n"),
  );
  return file;
};

const resolveSheets = (
  master: string[][],
  working: string[][],
  known = NOTHING_KNOWN,
) =>
  resolveImport(
    parseExports({
      master: writeSheet("master", master),
      working: writeSheet("working", working),
    }),
    known,
  );

const toSheet = (headers: string[], rows: Cells[]) => [
  headers,
  ...rows.map((cells) => headers.map((header) => cells[header] ?? "")),
];

const resolveRows = (
  master: Cells[],
  {
    working = [],
    ...known
  }: Partial<KnownRecords> & { working?: Cells[] } = {},
) =>
  resolveSheets(
    toSheet(masterHeaders, master),
    toSheet(workingHeaders, working),
    { ...NOTHING_KNOWN, ...known },
  );

const doctor = (id: string, cells: Cells = {}): Cells => ({
  "Prospect ID": id,
  "Last Name": id,
  ...cells,
});

const at = (name: string, city = "", state = "", zip = ""): Cells => ({
  "Practice Name": name,
  "Practice City": city,
  "Practice State": state,
  "Practice Zip": zip,
});

type Resolution = ReturnType<typeof resolveImport>;

const listReasons = ({ rejected }: Resolution) =>
  rejected.map(({ sourceId, reasons }) => [sourceId, ...reasons]);

const sortById = (reasons: unknown[][]) =>
  reasons.toSorted(([a], [b]) => (String(a ?? "") < String(b ?? "") ? -1 : 1));

const listAccepted = ({ accepted }: Resolution) =>
  accepted.map(({ sourceId }) => sourceId);

const dropRowNumbers = (resolution: Resolution) =>
  JSON.parse(
    JSON.stringify(resolution, (key, value) =>
      key === "row" ? undefined : value,
    ),
  );

describe("synthetic workbook", () => {
  it("decides every row and counts each rejection by reason", () => {
    const { accepted, working, rejected, counts } = resolveSheets(
      fixture.master,
      fixture.working,
    );

    expect(accepted.map(({ row, sourceId }) => [row, sourceId])).toEqual([
      [2, "SYN-0001"],
      [3, "SYN-0002"],
      [4, "SYN-0003"],
      [6, "SYN-0005"],
    ]);
    expect(working).toEqual([
      { row: 4, sourceId: "SYN-0001", workingPriority: null },
      { row: 2, sourceId: "SYN-0002", workingPriority: 1 },
    ]);
    expect(
      rejected.map(({ sheet, row, reasons }) => [sheet, row, ...reasons]),
    ).toEqual([
      ["master", 9, "missing_source_id"],
      ["master", 7, "duplicate_row"],
      ["master", 5, "shared_npi"],
      ["master", 8, "shared_npi"],
      ["working", 5, "duplicate_row"],
      ["working", 3, "quarantined_prospect"],
      ["working", 6, "unmatched_source_id"],
    ]);
    expect(counts).toEqual({
      master: { accepted: 4, rejected: 4 },
      working: { accepted: 2, rejected: 3 },
      rejectedByReason: {
        missing_source_id: 1,
        malformed_value: 0,
        duplicate_row: 2,
        conflicting_source_id: 0,
        shared_npi: 2,
        source_npi_conflict: 0,
        ambiguous_practice: 0,
        ambiguous_rcm_firm: 0,
        unmatched_source_id: 1,
        quarantined_prospect: 1,
      },
    });
  });

  it("makes the same decisions when both sheets are reordered", () => {
    const known: KnownRecords = {
      contacts: [
        { id: 11, sourceIds: ["SYN-0001"], npis: [] },
        { id: 12, sourceIds: [], npis: ["0000000102"] },
      ],
      companies: [
        { id: 21, name: "fixture rcm partners", city: "", state: "", zip: "" },
      ],
    };
    const messyRows = [
      ...masterRows,
      masterRows[0].with(0, "SYN-0010").with(3, "").with(18, "Maybe"),
      masterRows[0].with(0, "SYN-0010").with(3, "").with(18, ""),
      masterRows[0].with(0, "SYN-0011").with(3, ""),
      masterRows[0].with(0, "SYN-0011").with(3, "").with(18, "Yes"),
      masterRows[0]
        .with(0, "SYN-0012")
        .with(3, "")
        .with(4, "FIXTURE SURGICAL GROUP"),
    ];
    const resolveOrder = (reorder: (rows: string[][]) => string[][]) =>
      dropRowNumbers(
        resolveSheets(
          [masterHeaders, ...reorder(messyRows)],
          [workingHeaders, ...reorder(workingRows)],
          known,
        ),
      );
    const original = resolveOrder((rows) => rows);

    const reordered = [
      resolveOrder((rows) => rows.toReversed()),
      ...messyRows.map((_, shift) =>
        resolveOrder((rows) => [...rows.slice(shift), ...rows.slice(0, shift)]),
      ),
    ];

    expect(original.counts.master).toEqual({ accepted: 5, rejected: 8 });
    for (const resolution of reordered) expect(resolution).toEqual(original);
  });

  it("keeps names and channels of prospects out of the decisions", () => {
    const output = JSON.stringify(
      resolveSheets(fixture.master, fixture.working),
    );

    expect(output).not.toMatch(/Alder|Birch|Ginkgo|@example|5550|CANARY/);
  });
});

describe("prospect identity", () => {
  it("keeps two doctors apart when they share every channel and the practice", () => {
    const shared = {
      ...at("Fixture Group", "Testville", "MA", "00101"),
      "Last Name": "Twin",
      "Direct Phone": "555-010-0100",
      "Practice Phone": "555-010-0100",
      "Practice Email": "office@example.com",
    };

    const { accepted, accounts } = resolveRows([
      doctor("A", shared),
      doctor("B", shared),
    ]);

    expect(accepted).toMatchObject([
      { sourceId: "A", contactId: null, matchedBy: null },
      { sourceId: "B", contactId: null, matchedBy: null },
    ]);
    expect(accounts).toHaveLength(1);
    expect(accepted.map(({ practice }) => practice)).toEqual([
      accounts[0].key,
      accounts[0].key,
    ]);
  });

  it("matches a known contact by source ID, then by NPI, and otherwise creates one", () => {
    const { accepted } = resolveRows(
      [
        doctor("A", { NPI: "0000000101" }),
        doctor("B", { NPI: "0000000102" }),
        doctor("C", { NPI: "0000000103" }),
        doctor("D"),
      ],
      {
        contacts: [
          { id: 1, sourceIds: ["A"], npis: [] },
          { id: 2, sourceIds: [], npis: ["0000000102"] },
          { id: 4, sourceIds: ["D"], npis: ["0000000104"] },
        ],
      },
    );

    expect(
      accepted.map(({ contactId, matchedBy }) => [contactId, matchedBy]),
    ).toEqual([
      [1, "source_id"],
      [2, "npi"],
      [null, null],
      [4, "source_id"],
    ]);
  });

  it.each<[string, KnownRecords["contacts"]]>([
    [
      "the source ID and the NPI match different contacts",
      [
        { id: 1, sourceIds: ["A"], npis: [] },
        { id: 2, sourceIds: [], npis: ["0000000101"] },
      ],
    ],
    [
      "the matched contact has another NPI",
      [{ id: 1, sourceIds: ["A"], npis: ["0000000999"] }],
    ],
    [
      "the NPI match belongs to another source ID",
      [{ id: 1, sourceIds: ["Z"], npis: ["0000000101"] }],
    ],
    [
      "the NPI matches two contacts",
      [
        { id: 1, sourceIds: [], npis: ["0000000101"] },
        { id: 2, sourceIds: [], npis: ["0000000101"] },
      ],
    ],
  ])("quarantines a row when %s", (_, contacts) => {
    const result = resolveRows([doctor("A", { NPI: "0000000101" })], {
      contacts,
    });

    expect(result.accepted).toEqual([]);
    expect(listReasons(result)).toEqual([["A", "source_npi_conflict"]]);
  });

  it("quarantines two source IDs of one contact when their NPIs differ", () => {
    const result = resolveRows(
      [doctor("A", { NPI: "0000000101" }), doctor("B", { NPI: "0000000102" })],
      { contacts: [{ id: 1, sourceIds: ["A", "B"], npis: [] }] },
    );

    expect(listReasons(result)).toEqual([
      ["A", "source_npi_conflict"],
      ["B", "source_npi_conflict"],
    ]);
  });

  it("quarantines every row of a source ID whose copies differ", () => {
    const result = resolveRows([
      doctor("A", { "Do Not Contact": "Yes" }),
      doctor("A", { "Do Not Contact": "No" }),
      doctor("B"),
    ]);

    expect(listAccepted(result)).toEqual(["B"]);
    expect(listReasons(result)).toEqual([
      ["A", "conflicting_source_id"],
      ["A", "conflicting_source_id"],
    ]);
  });

  it("quarantines a row whose suppression flag cannot be read, and its blank copy", () => {
    const result = resolveRows([
      doctor("A", { "Do Not Contact": "" }),
      doctor("A", { "Do Not Contact": "Do not call" }),
    ]);

    expect(result.accepted).toEqual([]);
    expect(listReasons(result)).toEqual([
      ["A", "malformed_value"],
      ["A", "malformed_value"],
    ]);
  });
});

describe("accounts", () => {
  it("links an RCM firm to the practice it represents, not to a namesake", () => {
    const { accounts, rcmLinks } = resolveRows([
      doctor("A", {
        ...at("Fixture Clinic", "Testville", "MA", "00101"),
        "RCM Firm": "Fixture RCM",
      }),
      doctor("B", at("Fixture Clinic", "Sampleton", "NY", "00102")),
      doctor("C", {
        ...at("Fixture Spine", "Sampleton", "NY", "00102"),
        "RCM Firm": "FIXTURE RCM",
      }),
      doctor("D", at("Fixture RCM", "Testville", "MA", "00101")),
    ]);
    const describeAccount = (key: string) => {
      const account = accounts.find((candidate) => candidate.key === key);
      return `${account?.name}, ${account?.city}`;
    };

    expect(accounts).toHaveLength(4);
    expect(
      rcmLinks.map(({ rcmFirm, practice }) =>
        [rcmFirm, practice].map(describeAccount),
      ),
    ).toEqual([
      ["Fixture RCM, Testville", "Fixture Clinic, Testville"],
      ["Fixture RCM, Testville", "Fixture Spine, Sampleton"],
    ]);
  });

  it("resolves to the same known companies when the import is retried", () => {
    const rows = [
      doctor("A", {
        ...at("Fixture Clinic", "Testville", "MA", "00101-0002"),
        "RCM Firm": "Fixture RCM",
      }),
      doctor("B", at("Fixture Clinic", "testville", "MA")),
      doctor("C", at("Fixture Solo")),
    ];
    const first = resolveRows(rows);
    const companies = first.accounts.map(({ name, city, state, zip }, id) => ({
      id,
      name,
      city,
      state,
      zip,
    }));

    const retry = resolveRows(rows, { companies });

    expect(listAccepted(first)).toEqual(["A", "B", "C"]);
    expect(first.accounts.map(({ companyId }) => companyId)).toEqual([
      null,
      null,
      null,
    ]);
    expect(retry.accounts).toEqual(
      first.accounts.map((account, companyId) => ({ ...account, companyId })),
    );
    expect(retry.rcmLinks).toEqual(first.rcmLinks);
  });

  it.each([
    [
      "no location separates it from two namesakes",
      [
        doctor("A", at("Clinic")),
        doctor("B", at("Clinic", "Testville", "MA", "00101")),
        doctor("C", at("Clinic", "Sampleton", "NY", "00102")),
      ],
      ["A"],
    ],
    [
      "two prospects give only its name",
      [doctor("A", at("Clinic")), doctor("B", at("Clinic"))],
      ["A", "B"],
    ],
    [
      "one ZIP code has two cities",
      [
        doctor("A", at("Clinic", "Testville", "MA", "00101")),
        doctor("B", at("Clinic", "Sampleton", "MA", "00101")),
      ],
      ["A", "B"],
    ],
    [
      "an RCM firm is named without it",
      [doctor("A", { "RCM Firm": "Fixture RCM" })],
      ["A"],
    ],
  ])("quarantines an ambiguous practice when %s", (_, rows, rejectedIds) => {
    expect(listReasons(resolveRows(rows))).toEqual(
      rejectedIds.map((id) => [id, "ambiguous_practice"]),
    );
  });

  it.each([
    [
      "two known companies fit",
      [
        { id: 1, name: "Clinic", city: "Testville", state: "MA", zip: null },
        { id: 2, name: "clinic", city: null, state: null, zip: "00101" },
      ],
    ],
    [
      "the only known company has no location",
      [{ id: 1, name: "Clinic", city: null, state: null, zip: null }],
    ],
  ])("quarantines a practice when %s", (_, companies) => {
    const result = resolveRows(
      [doctor("A", at("Clinic", "Testville", "MA", "00101"))],
      { companies },
    );

    expect(listReasons(result)).toEqual([["A", "ambiguous_practice"]]);
  });

  it("does not bind a practice to a namesake company in another state", () => {
    const { accounts } = resolveRows([doctor("A", at("Clinic", "", "NY"))], {
      companies: [
        { id: 1, name: "Clinic", city: null, state: "MA", zip: null },
      ],
    });

    expect(accounts).toMatchObject([
      { companyId: null, name: "Clinic", state: "NY" },
    ]);
  });

  const testville = (zip = "") => at("Clinic", "Testville", "MA", zip);

  it("does not bind a row without a ZIP to a known company in another city", () => {
    const result = resolveRows(
      [doctor("A", testville("00101")), doctor("B", testville())],
      {
        companies: [
          {
            id: 1,
            name: "Clinic",
            city: "Sampleton",
            state: "NY",
            zip: "00101",
          },
        ],
      },
    );

    expect(result.accounts).toEqual([]);
    expect(listReasons(result)).toEqual([
      ["A", "ambiguous_practice"],
      ["B", "ambiguous_practice"],
    ]);
  });

  it("does not give a row without a ZIP one that two cities dispute", () => {
    const result = resolveRows([
      doctor("A", testville("00101")),
      doctor("B", testville()),
      doctor("D", at("Clinic", "Sampleton", "MA", "00101")),
    ]);

    expect(result.accounts).toEqual([]);
    expect(listReasons(result)).toEqual([
      ["A", "ambiguous_practice"],
      ["B", "ambiguous_practice"],
      ["D", "ambiguous_practice"],
    ]);
  });

  it.each<[string, Cells[], unknown[][]]>([
    [
      "has no source ID",
      [doctor("", testville("99999"))],
      [[null, "missing_source_id"]],
    ],
    [
      "has an unreadable value",
      [doctor("BAD", { ...testville("99999"), "Do Not Contact": "Maybe" })],
      [["BAD", "malformed_value"]],
    ],
    [
      "contradicts its own copy",
      [
        doctor("BAD", testville("99999")),
        doctor("BAD", { ...testville("99999"), "Do Not Contact": "Yes" }),
      ],
      [
        ["BAD", "conflicting_source_id"],
        ["BAD", "conflicting_source_id"],
      ],
    ],
    [
      "shares its NPI",
      [
        doctor("BAD-1", { ...testville("99999"), NPI: "0000000101" }),
        doctor("BAD-2", { NPI: "0000000101" }),
      ],
      [
        ["BAD-1", "shared_npi"],
        ["BAD-2", "shared_npi"],
      ],
    ],
    [
      "has an unclear RCM firm",
      [doctor("BAD", { ...testville("99999"), "RCM Firm": "Clinic" })],
      [["BAD", "ambiguous_rcm_firm"]],
    ],
  ])(
    "does not take a ZIP from a rejected row that %s",
    (_, rejectedRows, rejectedReasons) => {
      const result = resolveRows([
        doctor("GOOD", testville()),
        ...rejectedRows,
      ]);

      expect(result.accounts).toEqual([]);
      expect(listReasons(result)).toEqual(
        sortById([...rejectedReasons, ["GOOD", "ambiguous_practice"]]),
      );
    },
  );

  it("does not take the office of an RCM firm from a rejected row", () => {
    const result = resolveRows([
      doctor("GOOD", {
        ...at("Fixture Spine", "Testville", "MA", "00101"),
        "RCM Firm": "Fixture RCM",
      }),
      doctor("BAD", {
        ...at("Fixture RCM", "Bogus", "ZZ", "99999"),
        "Do Not Contact": "Maybe",
      }),
    ]);

    expect(result.accounts).toEqual([]);
    expect(listReasons(result)).toEqual([
      ["BAD", "malformed_value"],
      ["GOOD", "ambiguous_rcm_firm"],
    ]);
  });

  it("does not take a location from a row rejected only because its own source was", () => {
    const result = resolveRows([
      doctor("A", at("Fixture Spine", "Sampleton", "NY")),
      doctor("B", {
        ...at("Fixture Spine", "Sampleton", "NY", "00102"),
        "RCM Firm": "Fixture RCM",
      }),
      doctor("C", {
        ...at("Fixture RCM", "Bogus", "ZZ", "99999"),
        "Do Not Contact": "Maybe",
      }),
    ]);

    expect(result.accounts).toEqual([]);
    expect(listReasons(result)).toEqual([
      ["A", "ambiguous_practice"],
      ["B", "ambiguous_rcm_firm"],
      ["C", "malformed_value"],
    ]);
  });

  it("lets a rejected row dispute a practice without choosing a namesake for it", () => {
    const result = resolveRows([
      doctor("GOOD-1", testville()),
      doctor("GOOD-2", testville("00101")),
      doctor("BAD", { ...testville("00102"), "Do Not Contact": "Maybe" }),
    ]);

    expect(listAccepted(result)).toEqual(["GOOD-2"]);
    expect(result.accounts).toMatchObject([{ zip: "00101" }]);
    expect(listReasons(result)).toEqual([
      ["BAD", "malformed_value"],
      ["GOOD-1", "ambiguous_practice"],
    ]);
  });

  it("describes a practice by its accepted row, not by a rejected namesake", () => {
    const result = resolveRows([
      doctor("GOOD", at("Clinic", "testville", "MA", "00101")),
      doctor("BAD", {
        ...at("CLINIC", "TESTVILLE", "MA", "00101-9999"),
        "Do Not Contact": "Maybe",
      }),
    ]);

    expect(result.accounts).toMatchObject([
      { name: "Clinic", city: "testville", zip: "00101" },
    ]);
  });

  it("accepts an RCM firm that a rejected row names without a location", () => {
    const result = resolveRows([
      doctor("GOOD", { ...testville("00101"), "RCM Firm": "Fixture RCM" }),
      doctor("BAD", { ...at("Fixture RCM"), "Do Not Contact": "Maybe" }),
    ]);

    expect(listAccepted(result)).toEqual(["GOOD"]);
    expect(result.rcmLinks).toHaveLength(1);
  });

  it("quarantines a row whose RCM firm has two offices or is the practice itself", () => {
    const result = resolveRows([
      doctor("A", {
        ...at("Clinic", "Testville", "MA", "00101"),
        "RCM Firm": "Fixture RCM",
      }),
      doctor("B", at("Fixture RCM", "Testville", "MA", "00101")),
      doctor("C", at("Fixture RCM", "Sampleton", "NY", "00102")),
      doctor("D", {
        ...at("Own Billing", "Testville", "MA", "00101"),
        "RCM Firm": "Own Billing",
      }),
    ]);

    expect(listReasons(result)).toEqual([
      ["A", "ambiguous_rcm_firm"],
      ["D", "ambiguous_rcm_firm"],
    ]);
    expect(result.rcmLinks).toEqual([]);
  });
});

describe("unusable sheets", () => {
  it("fails with safe codes instead of deciding from part of the workbook", () => {
    const unsuppressed = fixture.master.map((cells) => cells.toSpliced(18, 1));

    expect(() => resolveSheets(unsuppressed, fixture.working)).toThrow(
      "Cannot resolve an incomplete export: master missing_column",
    );
    expect(() => resolveSheets(fixture.master, [["Working Priority"]])).toThrow(
      "Cannot resolve an incomplete export: working missing_column",
    );
  });
});

describe("working rows", () => {
  it("quarantines unreadable and contradictory priorities without rejecting the prospect", () => {
    const result = resolveRows([doctor("A"), doctor("B")], {
      working: [
        { "Prospect ID": "A", "Working Priority": "1" },
        { "Prospect ID": "A", "Working Priority": "2" },
        { "Prospect ID": "B", "Working Priority": "soon" },
      ],
    });

    expect(listAccepted(result)).toEqual(["A", "B"]);
    expect(result.working).toEqual([]);
    expect(listReasons(result)).toEqual([
      ["A", "conflicting_source_id"],
      ["A", "conflicting_source_id"],
      ["B", "malformed_value"],
    ]);
  });
});

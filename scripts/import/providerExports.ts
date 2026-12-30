import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import Papa from "papaparse";
import { type Sheet, SOURCE_MAPPING } from "./columns.ts";
import { parseExports } from "./parse.ts";
import {
  collapseSpaces,
  isMissingValueLabel,
  isSensitiveText,
  isSourceReference,
  isStateCode,
  normalize,
  splitName,
  toMailboxKey,
  toResearchKey,
} from "./providerExportText.ts";
import { resolveImport } from "./resolve.ts";

type SheetName = "master" | "working";
type CanonicalHeader = (typeof SOURCE_MAPPING)[SheetName][number]["header"];

type ReviewCode = "undated_outreach" | "unlinked_source";

type SourceColumn =
  | { header: string; use: "key" | "map"; to: readonly CanonicalHeader[] }
  | { header: string; use: "review"; code: ReviewCode; why: string }
  | { header: string; use: "check" | "exclude"; why: string };

const map = (header: string, ...to: CanonicalHeader[]): SourceColumn => ({
  header,
  use: "map",
  to,
});
const exclude = (header: string, why: string): SourceColumn => ({
  header,
  use: "exclude",
  why,
});
const review = (
  header: string,
  code: ReviewCode,
  why: string,
): SourceColumn => ({ header, use: "review", code, why });
const PROSPECT_KEY: SourceColumn = {
  header: "prospect_id",
  use: "key",
  to: ["Prospect ID"],
};

export const PROVIDER_EXPORT_MAPPING = {
  version: 2,
  canonicalVersion: SOURCE_MAPPING.version,
  files: {
    prospects: {
      filename: "prospects.csv",
      columns: [
        PROSPECT_KEY,
        map("npi", "NPI"),
        map("provider_name", "First Name", "Last Name"),
        map("facility_name", "Practice Name"),
        map("group_name", "Practice Name"),
        map("city", "Practice City"),
        map("state", "Practice State"),
        map("specialty", "Specialty"),
        map("lead_score", "Research Score"),
        map("do_not_contact", "Do Not Contact"),
        map("phone", "Practice Phone"),
        map("email", "Practice Email"),
        map("research_source", "Research Source"),
        exclude("notes", "Unreviewed text can hold case details."),
      ],
    },
    working: {
      filename: "working_list.csv",
      columns: [
        PROSPECT_KEY,
        map("rank", "Working Priority"),
        review(
          "Did we reach out to them?",
          "undated_outreach",
          "Has no date, channel or outcome.",
        ),
        map("Do we know them?", "Known Relationship"),
      ],
    },
    profiles: {
      filename: "sales_profiles.csv",
      columns: [
        PROSPECT_KEY,
        map("profile_summary", "Sales Profile"),
        map("research_source", "Research Source"),
      ],
    },
    firmLinks: {
      filename: "prospect_firm_links.csv",
      columns: [
        PROSPECT_KEY,
        map("firm_name", "RCM Firm"),
        { header: "relationship_type", use: "check", why: "Must be RCM." },
      ],
    },
    npiQuarantine: {
      filename: "npi_quarantine.csv",
      columns: [
        PROSPECT_KEY,
        { header: "npi", use: "key", to: ["NPI"] },
        exclude("quarantine_reason", "Free text about an identity problem."),
      ],
    },
  },
} as const satisfies {
  version: number;
  canonicalVersion: number;
  files: Record<string, { filename: string; columns: readonly SourceColumn[] }>;
};

const COMBINED_HEADERS: readonly CanonicalHeader[] = [
  "Sales Profile",
  "Research Source",
];
const COMBINED_SEPARATOR = " | ";
const MAX_DATABASE_PROFILE_LENGTH = 500;
// A label such as "Unknown" in these would name one practice, firm or ID for all.
const LABELLED_HEADERS: readonly string[] = [
  "prospect_id",
  "provider_name",
  "facility_name",
  "group_name",
  "city",
  "state",
  "firm_name",
];

type FileKey = keyof typeof PROVIDER_EXPORT_MAPPING.files;

const FILE_KEYS = Object.keys(PROVIDER_EXPORT_MAPPING.files) as FileKey[];

const columnsOf = (file: FileKey): readonly SourceColumn[] =>
  PROVIDER_EXPORT_MAPPING.files[file].columns;

const mapFiles = <T>(toValue: (file: FileKey) => T) =>
  Object.fromEntries(FILE_KEYS.map((file) => [file, toValue(file)])) as Record<
    FileKey,
    T
  >;

type ErrorCode =
  | "unreadable_file"
  | "invalid_encoding"
  | "malformed_csv"
  | "uneven_row"
  | "missing_column"
  | "duplicate_column"
  | "unknown_column"
  | "input_changed"
  | "output_exists";

/** A refusal that names a file and position, and never a cell value. */
export class ProviderExportError extends Error {
  code: ErrorCode;
  file: string;

  constructor(code: ErrorCode, file: string, position?: string) {
    super(`${code} in ${file}${position ? `, ${position}` : ""}`);
    this.name = "ProviderExportError";
    this.code = code;
    this.file = file;
  }
}

type HoldCode =
  | "ambiguous_name"
  | "ambiguous_practice"
  | "multiple_facts"
  | "unrepresentable_link"
  | "quarantined"
  | "shared_npi"
  | "profile_too_long"
  | "sensitive_text"
  | "unreviewed_source"
  | "unverifiable_channel"
  | "held_namesake"
  | "held_prospect";

type SourceRow = {
  file: FileKey;
  row: number;
  id: string | null;
  cells: Record<string, string>;
  missingLabels: string[];
  isSensitive: boolean;
};

type Fact = { to: CanonicalHeader; value: string };
type RowEvent = { file: FileKey; code: string };
type Flagged<Code> = { file: FileKey; row: number; codes: Code[] };
type Held = Flagged<HoldCode>;
type Review = Flagged<ReviewCode>;

const digest = (content: string | Uint8Array) =>
  createHash("sha256").update(content).digest("hex");

const readInput = (inputDir: string, file: FileKey) => {
  const { filename } = PROVIDER_EXPORT_MAPPING.files[file];
  try {
    return readFileSync(path.join(inputDir, filename));
  } catch {
    throw new ProviderExportError("unreadable_file", filename);
  }
};

const decodeUtf8 = (bytes: Uint8Array, filename: string) => {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new ProviderExportError("invalid_encoding", filename);
  }
};

const assertColumns = (file: FileKey, sheet: Sheet) => {
  const { filename } = PROVIDER_EXPORT_MAPPING.files[file];
  const declared = columnsOf(file).map(({ header }) => header);
  const headers = sheet[0] ?? [];
  const width = Math.max(0, ...sheet.map((cells) => cells.length));

  for (let index = 0; index < width; index += 1) {
    const position = `column ${index + 1}`;
    const isDeclared = declared.includes(headers[index]);
    if (isDeclared && headers.indexOf(headers[index]) !== index) {
      throw new ProviderExportError("duplicate_column", filename, position);
    }
    if (!isDeclared && sheet.some((cells) => cells[index])) {
      throw new ProviderExportError("unknown_column", filename, position);
    }
  }
  const missing = declared.find((header) => !headers.includes(header));
  if (missing !== undefined) {
    throw new ProviderExportError("missing_column", filename, missing);
  }
};

/** A comma too few or too many moves the values after it into other columns. */
const assertEvenRows = (file: FileKey, sheet: Sheet) => {
  const [headers] = sheet;
  const lastDeclared = Math.max(
    ...columnsOf(file).map(({ header }) => headers.indexOf(header)),
  );
  const uneven = sheet.findIndex(
    (cells) =>
      cells.some(Boolean) &&
      (cells.length <= lastDeclared || cells.length > headers.length),
  );
  if (uneven !== -1) {
    const { filename } = PROVIDER_EXPORT_MAPPING.files[file];
    throw new ProviderExportError("uneven_row", filename, `row ${uneven + 1}`);
  }
};

const QUOTED_CELL = /(?<=^|[,\n])"[^"]*"(?:"[^"]*")*(?=[^\S\n]*(?:[,\n]|$))/g;

/** Papa Parse reports no error for a quote inside an unquoted cell. */
const findStrayQuoteRow = (text: string) => {
  const unquoted = text.replace(QUOTED_CELL, "");
  const index = unquoted.indexOf('"');
  return index === -1 ? null : unquoted.slice(0, index).split("\n").length;
};

const readRows = (file: FileKey, bytes: Uint8Array): SourceRow[] => {
  const { filename } = PROVIDER_EXPORT_MAPPING.files[file];
  // Papa Parse guesses one newline per file and would join rows if they mix.
  const text = decodeUtf8(bytes, filename).replace(/\r\n?/g, "\n");
  const { data, errors } = Papa.parse<string[]>(text, {
    delimiter: ",",
    newline: "\n",
  });
  const malformedRow =
    errors.length > 0 ? (errors[0].row ?? 0) + 1 : findStrayQuoteRow(text);
  if (malformedRow !== null) {
    const position = `row ${malformedRow}`;
    throw new ProviderExportError("malformed_csv", filename, position);
  }
  const sheet = data.map((cells) => cells.map(collapseSpaces));
  assertColumns(file, sheet);
  assertEvenRows(file, sheet);

  const [headers] = sheet;
  const outputIndexes = columnsOf(file)
    .filter((column) => "to" in column)
    .map(({ header }) => headers.indexOf(header));
  return sheet.flatMap((values, index) => {
    if (index === 0 || values.every((value) => !value)) return [];
    const read = (header: string) => values[headers.indexOf(header)];
    const missingLabels = LABELLED_HEADERS.filter(
      (header) =>
        headers.includes(header) &&
        isMissingValueLabel(read(header)) &&
        !(header === "state" && isStateCode(read(header))),
    );
    const cells = Object.fromEntries(
      columnsOf(file).map(({ header }) => [
        header,
        missingLabels.includes(header) ? "" : read(header),
      ]),
    );
    return [
      {
        file,
        row: index + 1,
        id: cells.prospect_id || null,
        cells,
        missingLabels,
        isSensitive: outputIndexes.some((column) =>
          isSensitiveText(data[index][column]),
        ),
      },
    ];
  });
};

const compareText = (a: string, b: string) => {
  if (a === b) return 0;
  return a < b ? -1 : 1;
};

const listDistinct = (
  values: readonly string[],
  toKey: (value: string) => string,
) => {
  const sorted = values.toSorted(compareText);
  const keys = sorted.map(toKey);
  return sorted.filter((_, index) => keys.indexOf(keys[index]) === index);
};

const listFacts = ({ file, cells }: SourceRow): Fact[] =>
  columnsOf(file).flatMap((column) => {
    const value = cells[column.header];
    if (!("to" in column) || !value) return [];
    const values = column.to.length === 1 ? [value] : (splitName(value) ?? []);
    return values.map((text, index) => ({ to: column.to[index], value: text }));
  });

const toNpi = (text: string) => text.replace(/\D/g, "") || null;

const isRepresentableLink = ({ cells }: SourceRow) =>
  normalize(cells.relationship_type) === "rcm" && cells.firm_name !== "";

const readValues = (facts: readonly Fact[], header: CanonicalHeader) =>
  listDistinct(
    facts.filter(({ to }) => to === header).map(({ value }) => value),
    COMBINED_HEADERS.includes(header) ? toResearchKey : normalize,
  );

const readCombined = (facts: readonly Fact[], header: CanonicalHeader) =>
  readValues(facts, header).join(COMBINED_SEPARATOR);

const readOutput = (facts: readonly Fact[], header: CanonicalHeader) =>
  COMBINED_HEADERS.includes(header)
    ? readCombined(facts, header)
    : (readValues(facts, header)[0] ?? "");

type Carrier = { source: SourceRow; related: SourceRow[]; facts: Fact[] };
type Prospect = Carrier & { codes: Set<HoldCode> };

const findOwnCodes = (
  { cells }: SourceRow,
  facts: readonly Fact[],
  links: readonly SourceRow[],
): HoldCode[] => {
  const repeated = SOURCE_MAPPING.master
    .map(({ header }) => header)
    .filter(
      (header) =>
        !COMBINED_HEADERS.includes(header) &&
        readValues(facts, header).length > 1,
    );
  const isTooLong =
    readCombined(facts, "Sales Profile").length > MAX_DATABASE_PROFILE_LENGTH;
  return [
    ...(splitName(cells.provider_name) ? [] : ["ambiguous_name" as const]),
    ...repeated.map((header) =>
      header === "Practice Name" ? "ambiguous_practice" : "multiple_facts",
    ),
    ...(links.every(isRepresentableLink)
      ? []
      : ["unrepresentable_link" as const]),
    ...(isTooLong ? ["profile_too_long" as const] : []),
  ];
};

/** Two harmless values can form sensitive text once they are combined. */
const findTextCodes = ({ source, related, facts }: Carrier): HoldCode[] => {
  const rows = [source, ...related];
  const isSensitive =
    rows.some((row) => row.isSensitive) ||
    COMBINED_HEADERS.some((header) =>
      isSensitiveText(readCombined(facts, header)),
    );
  if (isSensitive) return ["sensitive_text"];
  const isReviewed = rows.every(({ cells }) =>
    isSourceReference(cells.research_source ?? ""),
  );
  return isReviewed ? [] : ["unreviewed_source"];
};

const ownerOf = ({ id, row }: SourceRow) => id ?? row;

/** A hold on one row of an ID holds every row of it. */
const shareCodes = (prospects: readonly Prospect[]): Prospect[] => {
  const byOwner = Map.groupBy(prospects, ({ source }) => ownerOf(source));
  return prospects.map((prospect) => {
    const copies = byOwner.get(ownerOf(prospect.source)) ?? [];
    return {
      ...prospect,
      codes: new Set(copies.flatMap(({ codes }) => [...codes])),
    };
  });
};

const hasLocation = ({ cells }: SourceRow) =>
  cells.city !== "" && cells.state !== "";

const listNames = (facts: readonly Fact[], header: CanonicalHeader) =>
  readValues(facts, header).map(normalize);

const listPlaces = ({ source, facts }: Prospect) =>
  listNames(facts, "Practice Name").map((name) => ({
    name,
    key: hasLocation(source)
      ? JSON.stringify([
          name,
          normalize(source.cells.city),
          normalize(source.cells.state),
        ])
      : null,
  }));

/**
 * The resolver finds a firm, or a practice without a location, by name among the
 * prospects it sees. A held one could be at another place, so its namesakes wait.
 */
const holdNamesakes = (prospects: readonly Prospect[]): Prospect[] => {
  const isKept = ({ codes }: Prospect) => codes.size === 0;
  const keptKeys = new Set(
    prospects
      .filter(isKept)
      .flatMap(listPlaces)
      .map(({ key }) => key),
  );
  const unsettled = new Set(
    prospects
      .filter((prospect) => !isKept(prospect))
      .flatMap(listPlaces)
      .filter(({ key }) => key === null || !keptKeys.has(key))
      .map(({ name }) => name),
  );
  const isNamesake = ({ source, facts }: Prospect) =>
    [
      ...listNames(facts, "RCM Firm"),
      ...(hasLocation(source) ? [] : listNames(facts, "Practice Name")),
    ].some((name) => unsettled.has(name));

  const next = prospects.map((prospect) =>
    isKept(prospect) && isNamesake(prospect)
      ? { ...prospect, codes: new Set<HoldCode>(["held_namesake"]) }
      : prospect,
  );
  const isSettled = next.every(
    (prospect, index) => prospect === prospects[index],
  );
  return isSettled ? next : holdNamesakes(shareCodes(next));
};

const toPhone = (text: string) =>
  text.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");

const listChannels = ({ cells }: SourceRow) =>
  [
    { kind: "phone", value: toPhone(cells.phone) },
    { kind: "email", value: toMailboxKey(cells.email) },
  ]
    .filter(({ value }) => value !== "")
    .map((channel) => JSON.stringify(channel));

const readPlace = ({ source: { cells }, facts }: Carrier) => {
  const names = listNames(facts, "Practice Name");
  return names.length === 0
    ? null
    : JSON.stringify([names, normalize(cells.city), normalize(cells.state)]);
};

const findUnverifiableChannels = (carriers: readonly Carrier[]) => {
  const uses = carriers.flatMap((carrier) =>
    listChannels(carrier.source).map((channel) => ({
      channel,
      place: readPlace(carrier),
    })),
  );
  const isUnverifiable = (places: readonly (string | null)[]) =>
    places.includes(null) || new Set(places).size > 1;
  return new Set(
    [...Map.groupBy(uses, ({ channel }) => channel)]
      .filter(([, group]) => isUnverifiable(group.map(({ place }) => place)))
      .map(([channel]) => channel),
  );
};

const readProspects = (rows: Record<FileKey, SourceRow[]>): Prospect[] => {
  const { prospects, working, profiles, firmLinks, npiQuarantine } = rows;
  const byId = Map.groupBy(
    [...working, ...profiles, ...firmLinks],
    ({ id }) => id,
  );
  const byNpi = Map.groupBy(prospects, ({ cells }) => toNpi(cells.npi));
  const quarantinedIds = new Set(npiQuarantine.map(({ id }) => id));
  const quarantinedNpis = new Set(
    npiQuarantine.map(({ cells }) => toNpi(cells.npi)),
  );

  const carriers = prospects.map((source): Carrier => {
    const related = source.id === null ? [] : (byId.get(source.id) ?? []);
    return {
      source,
      related,
      facts: [source, ...related].flatMap(listFacts),
    };
  });
  const unverifiable = findUnverifiableChannels(carriers);

  const decided = carriers.map((carrier): Prospect => {
    const { source, related, facts } = carrier;
    const { id, cells } = source;
    const links = related.filter(({ file }) => file === "firmLinks");
    const npi = toNpi(cells.npi);
    const isQuarantined =
      (id !== null && quarantinedIds.has(id)) ||
      (npi !== null && quarantinedNpis.has(npi));
    // The resolver has this rule too, but it never sees a held prospect.
    const isShared =
      npi !== null && new Set((byNpi.get(npi) ?? []).map(ownerOf)).size > 1;
    const hasUnverifiable = listChannels(source).some((channel) =>
      unverifiable.has(channel),
    );
    const codes = new Set<HoldCode>([
      ...findOwnCodes(source, facts, links),
      ...(isQuarantined ? ["quarantined" as const] : []),
      ...(isShared ? ["shared_npi" as const] : []),
      ...findTextCodes(carrier),
      ...(hasUnverifiable ? ["unverifiable_channel" as const] : []),
    ]);
    return { ...carrier, codes };
  });

  return holdNamesakes(shareCodes(decided));
};

const toCanonicalCsv = (
  sheet: SheetName,
  records: readonly (readonly Fact[])[],
) => {
  const headers = SOURCE_MAPPING[sheet].map(({ header }) => header);
  const rows = records
    .map((facts) => headers.map((header) => readOutput(facts, header)))
    .toSorted((a, b) => compareText(JSON.stringify(a), JSON.stringify(b)));
  return `${Papa.unparse([headers, ...rows], { newline: "\n" })}\n`;
};

const findRowEvents = (rows: Record<FileKey, SourceRow[]>): RowEvent[] => {
  const ids = new Set(rows.prospects.map(({ id }) => id));
  const npis = new Set(rows.prospects.map(({ cells }) => toNpi(cells.npi)));

  return FILE_KEYS.flatMap((file) =>
    rows[file].flatMap(({ id, cells, missingLabels }) => {
      const npi = file === "npiQuarantine" ? toNpi(cells.npi) : null;
      const isKeyless = id === null && npi === null;
      const isMatched =
        (id !== null && ids.has(id)) || (npi !== null && npis.has(npi));
      const excluded = columnsOf(file).filter(
        ({ use, header }) => use === "exclude" && cells[header],
      );
      return [
        ...(isKeyless ? [{ file, code: "missing_key" }] : []),
        ...(isKeyless || isMatched ? [] : [{ file, code: "orphan_row" }]),
        ...excluded.map(({ header }) => ({
          file,
          code: `excluded_value:${header}`,
        })),
        ...missingLabels.map((header) => ({
          file,
          code: `missing_value_label:${header}`,
        })),
      ];
    }),
  );
};

/** The output lists the sources of an ID together, so it cannot say whose each is. */
const findUnlinkedProfiles = (prospects: readonly Prospect[]) =>
  new Set(
    prospects.flatMap(({ related, facts }) => {
      const combined = toResearchKey(readCombined(facts, "Research Source"));
      return related.filter(
        ({ file, cells }) =>
          file === "profiles" &&
          (cells.profile_summary || cells.research_source) &&
          toResearchKey(cells.research_source) !== combined,
      );
    }),
  );

const listReviews = (
  rows: Record<FileKey, SourceRow[]>,
  prospects: readonly Prospect[],
): Review[] => {
  const unlinked = findUnlinkedProfiles(prospects);
  return FILE_KEYS.flatMap((file) =>
    rows[file].flatMap((source) => {
      const { row, cells } = source;
      const codes: ReviewCode[] = [
        ...columnsOf(file).flatMap((column) =>
          column.use === "review" && cells[column.header] ? [column.code] : [],
        ),
        ...(unlinked.has(source) ? ["unlinked_source" as const] : []),
      ];
      return codes.length > 0 ? [{ file, row, codes }] : [];
    }),
  );
};

const countEvents = (events: readonly RowEvent[]) =>
  mapFiles((file): Record<string, number> => {
    const codes = events
      .filter((event) => event.file === file)
      .map(({ code }) => code)
      .toSorted(compareText);
    return Object.fromEntries(
      [...Map.groupBy(codes, (code) => code)].map(([code, { length }]) => [
        code,
        length,
      ]),
    );
  });

const convertRows = (rows: Record<FileKey, SourceRow[]>) => {
  const prospects = readProspects(rows);
  const heldProspects = prospects.filter(({ codes }) => codes.size > 0);
  const heldIds = new Set(heldProspects.map(({ source }) => source.id));
  const isHeld = ({ id }: SourceRow) => id !== null && heldIds.has(id);
  const isWithheld = (row: SourceRow) => isHeld(row) || row.isSensitive;
  const held: Held[] = [
    ...heldProspects.map(({ source: { file, row }, codes }) => ({
      file,
      row,
      codes: [...codes].toSorted(compareText),
    })),
    ...rows.working.filter(isWithheld).map((source): Held => ({
      file: source.file,
      row: source.row,
      codes: [isHeld(source) ? "held_prospect" : "sensitive_text"],
    })),
  ];
  const review = listReviews(rows, prospects);

  return {
    held,
    review,
    exceptions: countEvents([
      ...findRowEvents(rows),
      ...[...held, ...review].flatMap(({ file, codes }) =>
        codes.map((code) => ({ file, code })),
      ),
    ]),
    outputs: {
      master: toCanonicalCsv(
        "master",
        prospects
          .filter(({ codes }) => codes.size === 0)
          .map(({ facts }) => facts),
      ),
      working: toCanonicalCsv(
        "working",
        rows.working.filter((row) => !isWithheld(row)).map(listFacts),
      ),
    },
  };
};

const resolveOutputs = (paths: Record<SheetName, string>) => {
  const { accepted, working, counts } = resolveImport(parseExports(paths), {
    contacts: [],
    companies: [],
  });
  return {
    accepted: accepted.map(({ sourceId }) => sourceId),
    working: working.map(({ sourceId, workingPriority }) => ({
      sourceId,
      workingPriority,
    })),
    counts,
  };
};

/**
 * Converts the five provider exports in `inputDir` into the `master.csv` and
 * `working.csv` of the import, then parses and resolves them. It uses no database.
 */
export const convertProviderExports = ({
  inputDir,
  outputDir,
}: {
  inputDir: string;
  outputDir: string;
}) => {
  const paths = {
    master: path.join(outputDir, "master.csv"),
    working: path.join(outputDir, "working.csv"),
  };
  for (const output of Object.values(paths)) {
    if (existsSync(output)) {
      throw new ProviderExportError("output_exists", path.basename(output));
    }
  }

  const inputs = mapFiles((file) => readInput(inputDir, file));
  const inputDigests = mapFiles((file) => digest(inputs[file]));
  const { outputs, exceptions, held, review } = convertRows(
    mapFiles((file) => readRows(file, inputs[file])),
  );
  for (const file of FILE_KEYS) {
    if (digest(readInput(inputDir, file)) !== inputDigests[file]) {
      const { filename } = PROVIDER_EXPORT_MAPPING.files[file];
      throw new ProviderExportError("input_changed", filename);
    }
  }

  mkdirSync(outputDir, { recursive: true });
  const privateNewFile = { flag: "wx", mode: 0o600 };
  writeFileSync(paths.master, outputs.master, privateNewFile);
  writeFileSync(paths.working, outputs.working, privateNewFile);

  return {
    mappingVersion: PROVIDER_EXPORT_MAPPING.version,
    canonicalVersion: PROVIDER_EXPORT_MAPPING.canonicalVersion,
    digests: {
      inputs: inputDigests,
      outputs: {
        master: digest(outputs.master),
        working: digest(outputs.working),
      },
    },
    exceptions,
    held,
    review,
    resolved: resolveOutputs(paths),
  };
};

const runCommand = ([inputDir, outputDir]: readonly string[]) => {
  if (!inputDir || !outputDir) {
    throw new Error(
      "Usage: node scripts/import/providerExports.ts <inputDir> <outputDir>",
    );
  }
  const {
    held: _held,
    review: _review,
    resolved,
    ...evidence
  } = convertProviderExports({
    inputDir,
    outputDir,
  });
  return { ...evidence, counts: resolved.counts };
};

if (import.meta.main) {
  try {
    const evidence = runCommand(process.argv.slice(2));
    process.stdout.write(`${JSON.stringify(evidence, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n`);
    process.exitCode = 1;
  }
}

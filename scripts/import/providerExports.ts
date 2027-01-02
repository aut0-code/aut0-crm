import { createHash } from "node:crypto";
import {
  type BigIntStats,
  closeSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import Papa from "papaparse";
import { type Sheet, SOURCE_MAPPING, TEXT_REMOVED_HEADER } from "./columns.ts";
import { parseEmail, parseExportBytes, parseExports } from "./parse.ts";
import {
  collapseSpaces,
  isKnownSpecialty,
  isMissingValueLabel,
  isOrganizationName,
  isPlaceName,
  isPlainStateCode,
  isSensitiveText,
  isStateCode,
  normalize,
  readSourceReference,
  splitName,
  toMailboxKey,
  toResearchKey,
} from "./providerExportText.ts";
import { type Reason, resolveImport } from "./resolve.ts";

type SheetName = "master" | "working";
type CanonicalHeader =
  | (typeof SOURCE_MAPPING)[SheetName][number]["header"]
  | typeof TEXT_REMOVED_HEADER;

type ReviewCode = "undated_outreach" | "unlinked_source";

type SourceColumn =
  | { header: string; use: "key" | "map"; to: readonly CanonicalHeader[] }
  | { header: string; use: "check" | "exclude"; why: string }
  | { header: string; use: "review"; code: ReviewCode; why: string };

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

const COMBINED_HEADERS: readonly CanonicalHeader[] = [
  "Sales Profile",
  "Research Source",
];
const COMBINED_SEPARATOR = " | ";

const BLANK_UNLESS: Partial<
  Record<CanonicalHeader, (value: string) => boolean>
> = {
  "Sales Profile": () => false,
  Specialty: isKnownSpecialty,
};

const isWritable = (header: CanonicalHeader, value: string) =>
  BLANK_UNLESS[header]?.(value) ?? true;

/** Other holds compare these values, so blanking one could lose a Do Not Contact. */
const HOLD_UNLESS: Record<string, (value: string) => boolean> = {
  facility_name: isOrganizationName,
  group_name: isOrganizationName,
  firm_name: isOrganizationName,
  city: isPlaceName,
  state: isPlainStateCode,
};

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
  | "output_exists"
  | "output_not_separate"
  | "evidence_not_separate"
  | "unwritable_output";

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
  | "suppression_conflict"
  | "sensitive_text"
  | "unreviewed_text"
  | "unverifiable_channel"
  | "held_namesake"
  | "held_suppression"
  | "held_prospect";

type Fact = { to: CanonicalHeader; value: string };

type SourceRow = {
  file: FileKey;
  row: number;
  id: string | null;
  cells: Record<string, string>;
  missingLabels: string[];
  isSensitive: boolean;
  rawResearch: Fact[];
  failedSourceDigest: string | null;
};

type CodeCount = { file: FileKey; code: string };
type RowEvent = CodeCount & { row: number };
type Flagged<Code> = { file: FileKey; row: number; codes: Code[] };
type Held = Flagged<HoldCode>;
type Review = Flagged<ReviewCode>;

type PendingReview<Field extends string> = {
  prospectId: string;
  field: Field;
  digest: string;
};

type SourcePendingReview = PendingReview<"research_source">;

const EMPTY_CRM = { contacts: [], companies: [] };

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

/** Takes the raw cell, because joined lines can look like a valid source. */
const checkSource = (raw: string) => {
  const source = readSourceReference(raw);
  return {
    research_source: source ?? "",
    failedSourceDigest: source === null ? digest(raw) : null,
  };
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
  const combinedColumns = columnsOf(file).flatMap((column) =>
    "to" in column && COMBINED_HEADERS.includes(column.to[0])
      ? [{ to: column.to[0], index: headers.indexOf(column.header) }]
      : [],
  );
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
    const { failedSourceDigest, ...checkedCells } =
      file === "prospects" || file === "profiles"
        ? checkSource(data[index][headers.indexOf("research_source")])
        : { failedSourceDigest: null };
    const id = cells.prospect_id || null;
    const isSensitive = outputIndexes.some((column) =>
      isSensitiveText(data[index][column]),
    );
    return [
      {
        file,
        row: index + 1,
        id,
        cells: { ...cells, ...checkedCells },
        missingLabels,
        isSensitive,
        rawResearch: combinedColumns
          .map(({ to, index: column }) => ({
            to,
            value: data[index][column].replace(/^ +| +$/g, ""),
          }))
          .filter(({ value }) => value.trim() !== ""),
        failedSourceDigest,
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

const readCellValue = (facts: readonly Fact[], header: CanonicalHeader) =>
  COMBINED_HEADERS.includes(header)
    ? readCombined(facts, header)
    : (readValues(facts, header)[0] ?? "");

type Carrier = { source: SourceRow; related: SourceRow[]; facts: Fact[] };
type Prospect = Carrier & {
  codes: Set<HoldCode>;
  /** A Yes counts for every row that an ID or NPI joins to it. */
  isSuppressed: boolean;
  /** The joined rows disagree about that Yes. */
  isDisputed: boolean;
  isSuppressionOnly?: true;
};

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
  return [
    ...(splitName(cells.provider_name) ? [] : ["ambiguous_name" as const]),
    ...repeated.map((header) =>
      header === "Practice Name" ? "ambiguous_practice" : "multiple_facts",
    ),
    ...(links.every(isRepresentableLink)
      ? []
      : ["unrepresentable_link" as const]),
  ];
};

const toRawResearchKey = (raw: string) => toResearchKey(collapseSpaces(raw));

/** Two spellings of one value are never a pair, but each one pairs with the others. */
const listOrderedPairs = (values: readonly string[]) =>
  values.flatMap((first) =>
    values
      .filter((second) => toRawResearchKey(second) !== toRawResearchKey(first))
      .map((second) => [first, second]),
  );

/** Reads raw cells, because a split link must never be joined and decoded. */
const isSensitiveTogether = (
  rows: readonly SourceRow[],
  header: CanonicalHeader,
) => {
  const values = listDistinct(
    rows
      .flatMap(({ rawResearch }) => rawResearch)
      .filter(({ to }) => to === header)
      .map(({ value }) => value),
    (value) => value,
  );
  const distinct = listDistinct(values, toRawResearchKey);
  return (
    distinct.length > 1 &&
    [distinct, ...listOrderedPairs(values)].some((parts) =>
      isSensitiveText(parts.join(COMBINED_SEPARATOR)),
    )
  );
};

const findTextCodes = (rows: readonly SourceRow[]): HoldCode[] =>
  rows.some(({ isSensitive }) => isSensitive) ||
  COMBINED_HEADERS.some((header) => isSensitiveTogether(rows, header))
    ? ["sensitive_text"]
    : [];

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

const toPracticeKey = (name: string, { cells }: SourceRow) =>
  JSON.stringify([name, normalize(cells.city), normalize(cells.state)]);

const listPlaces = ({ source, facts }: Prospect) =>
  listNames(facts, "Practice Name").map((name) => ({
    name,
    key: hasLocation(source) ? toPracticeKey(name, source) : null,
  }));

const isKept = ({ codes }: Prospect) => codes.size === 0;

/**
 * The resolver finds a firm, or a practice without a location, by name among the
 * prospects it sees. A held one could be at another place, so its namesakes wait.
 */
const createNamesakeCheck = (prospects: readonly Prospect[]) => {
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
  return ({ source, facts }: Prospect) =>
    [
      ...listNames(facts, "RCM Firm"),
      ...(hasLocation(source) ? [] : listNames(facts, "Practice Name")),
    ].some((name) => unsettled.has(name));
};

/**
 * The resolver's result in an empty CRM. It reads the unreviewed values too, because
 * the rows of one ID can differ only in those.
 */
const resolveInEmptyCrm = (prospects: readonly Prospect[]) => {
  const staged = parseExportBytes({
    master: Buffer.from(
      toCanonicalCsv(
        "master",
        prospects.map(({ facts }) => facts),
      ).csv,
    ),
    working: Buffer.from(toCanonicalCsv("working", []).csv),
  });
  return resolveImport(staged, EMPTY_CRM);
};

/** The practice of each ID that the resolver accepts in an empty CRM. */
const resolvePractices = (prospects: readonly Prospect[]) => {
  const { accepted } = resolveInEmptyCrm(prospects);
  return new Map(
    accepted.map(({ sourceId, practice }) => [sourceId, practice]),
  );
};

const readAnswer = ({ cells }: SourceRow) => normalize(cells.do_not_contact);

/** The parser reads only Yes and No, so any other answer could be a Yes. */
const mayBeYes = (source: SourceRow) =>
  !["", "no"].includes(readAnswer(source));

const hasSuppressionConflict = (copies: readonly SourceRow[]) =>
  copies.some(mayBeYes) && new Set(copies.map(readAnswer)).size > 1;

const listIdentities = ({ file, row, id, cells }: SourceRow) => {
  const npi = toNpi(cells.npi);
  return [
    JSON.stringify(id === null ? { file, row } : { id }),
    ...(npi === null ? [] : [JSON.stringify({ npi })]),
  ];
};

/** The rows that share an ID or NPI with each row, directly or through other rows. */
const groupJoinedRows = (rows: readonly SourceRow[]) => {
  const byIdentity = Map.groupBy(
    rows.flatMap((source) =>
      listIdentities(source).map((identity) => ({ identity, source })),
    ),
    ({ identity }) => identity,
  );
  const groups = new Map<SourceRow, Set<SourceRow>>();
  for (const row of rows) {
    if (groups.has(row)) continue;
    const group = new Set([row]);
    // The loop also visits the rows that it adds.
    for (const member of group) {
      groups.set(member, group);
      for (const identity of listIdentities(member)) {
        byIdentity.get(identity)?.forEach(({ source }) => group.add(source));
      }
    }
  }
  return groups;
};

const differs = (a: string, b: string) =>
  a !== "" && b !== "" && normalize(a) !== normalize(b);

const isElsewhere = ({ cells: a }: SourceRow, { cells: b }: SourceRow) =>
  differs(a.city, b.city) || differs(a.state, b.state);

/**
 * Do Not Contact closes every channel of the practice, but the import reads it only
 * from the prospects that the resolver accepts. A lost one may be meant for any
 * practice of its name that is not clearly elsewhere.
 */
const createSuppressionCheck = (prospects: readonly Prospect[]) => {
  const practices = resolvePractices(prospects.filter(isKept));
  const findPractice = ({ source: { id } }: Prospect) =>
    id === null ? undefined : practices.get(id);
  const suppressed = prospects.filter(({ isSuppressed }) => isSuppressed);
  const closed = new Set(suppressed.map(findPractice).filter(Boolean));
  const lost = Map.groupBy(
    suppressed
      .filter(({ source: { id } }) => id === null || !practices.has(id))
      .flatMap(({ source, facts }) =>
        listNames(facts, "Practice Name").map((name) => ({ name, source })),
      ),
    ({ name }) => name,
  );
  return (prospect: Prospect) =>
    !prospect.isSuppressed &&
    listChannels(prospect.source).length > 0 &&
    !closed.has(findPractice(prospect)) &&
    listNames(prospect.facts, "Practice Name").some((name) =>
      lost
        .get(name)
        ?.some(
          ({ source }) =>
            ownerOf(source) !== ownerOf(prospect.source) &&
            !isElsewhere(prospect.source, source),
        ),
    );
};

/** Each hold can take away what another prospect depends on, so this repeats. */
const holdDependents = (prospects: readonly Prospect[]): Prospect[] => {
  const isNamesake = createNamesakeCheck(prospects);
  const hasLostSuppression = createSuppressionCheck(prospects);

  const next = prospects.map((prospect) => {
    if (!isKept(prospect)) return prospect;
    const codes = new Set<HoldCode>([
      ...(isNamesake(prospect) ? ["held_namesake" as const] : []),
      ...(hasLostSuppression(prospect) ? ["held_suppression" as const] : []),
    ]);
    return codes.size > 0 ? { ...prospect, codes } : prospect;
  });
  const isSettled = next.every(
    (prospect, index) => prospect === prospects[index],
  );
  return isSettled ? next : holdDependents(shareCodes(next));
};

/** Blanking could make these rows equal, and the resolver would then accept one. */
const hidesSpecialtyConflict = (copies: readonly Prospect[]) => {
  const values = new Set(copies.map(({ source }) => source.cells.specialty));
  return (
    values.size > 1 &&
    [...values].some((value) => value && !isWritable("Specialty", value))
  );
};

/** An ID with only these can still be accepted, a firm by its company in the CRM. */
const ACCEPTABLE_REASONS: readonly Reason[] = [
  "duplicate_row",
  "ambiguous_rcm_firm",
];

/** Whether the resolver accepts an ID in an empty CRM or could in another. */
const createReadableCheck = (prospects: readonly Prospect[]) => {
  const kept = prospects.filter(isKept);
  const unreadable = new Set(
    resolveInEmptyCrm(kept)
      .rejected.filter(({ reasons }) =>
        reasons.some((reason) => !ACCEPTABLE_REASONS.includes(reason)),
      )
      .map(({ sourceId }) => sourceId),
  );
  const readable = new Set(
    kept.map(({ source }) => source.id).filter((id) => !unreadable.has(id)),
  );
  return ({ source: { id } }: Prospect) => id !== null && readable.has(id);
};

const hasUnreviewedText = ({ cells }: SourceRow) =>
  Object.entries(HOLD_UNLESS).some(
    ([header, isReviewed]) => cells[header] && !isReviewed(cells[header]),
  );

const hidesDisputedYes = ({ source, isDisputed }: Prospect) =>
  isDisputed && hasUnreviewedText(source);

const findValidationCodes = (
  { source, related, codes }: Prospect,
  copies: readonly Prospect[],
): HoldCode[] => {
  if (codes.has("sensitive_text")) return [];
  const links = related.filter(
    (row) => row.file === "firmLinks" && isRepresentableLink(row),
  );
  return [
    ...(hidesSpecialtyConflict(copies) ? ["multiple_facts" as const] : []),
    ...([source, ...links].some(hasUnreviewedText)
      ? ["unreviewed_text" as const]
      : []),
  ];
};

const PERSON_HEADERS: readonly CanonicalHeader[] = [
  "Prospect ID",
  "First Name",
  "Last Name",
  "NPI",
  "Do Not Contact",
];
const PRACTICE_HEADERS: readonly CanonicalHeader[] = [
  "Practice Name",
  "Practice City",
  "Practice State",
  "Practice Phone",
  "Practice Email",
];

/**
 * None if the practice has an unreviewed name or place: the CRM can have it under that
 * text, and only the link to it closes its channels.
 */
const findSuppressionFacts = ({
  source: { cells },
  facts,
}: Prospect): Fact[] | null => {
  const isReviewed = (header: string) =>
    !cells[header] || HOLD_UNLESS[header](cells[header]);
  const pick = (headers: readonly CanonicalHeader[]) =>
    facts.filter(({ to }) => headers.includes(to));

  if (listNames(facts, "Practice Name").length === 0) {
    return pick(PERSON_HEADERS);
  }
  return ["facility_name", "group_name", "city", "state"].every(isReviewed)
    ? pick([...PERSON_HEADERS, ...PRACTICE_HEADERS])
    : null;
};

const toSuppressionOnly = (prospect: Prospect): Prospect => {
  const isHeldForText =
    prospect.codes.size === 1 && prospect.codes.has("unreviewed_text");
  const facts =
    isHeldForText && mayBeYes(prospect.source)
      ? findSuppressionFacts(prospect)
      : null;
  return facts
    ? {
        ...prospect,
        facts: [...facts, { to: TEXT_REMOVED_HEADER, value: "Yes" }],
        codes: new Set(),
        isSuppressionOnly: true,
      }
    : prospect;
};

/**
 * A validation hold removes a prospect and also holds its namesakes. Its channels can
 * be the ones that a Yes closes, and the CRM can restrict a contact that the export
 * does not. So if the import could read one of them, everybody is held, unless each of
 * them is a Yes that the resolver accepts without its unreviewed text. Everybody is
 * also held if a row with a disputed Yes has an unreviewed practice or place, because
 * nobody can be matched to it.
 */
const holdUnvalidated = (settled: readonly Prospect[]): Prospect[] => {
  const byOwner = Map.groupBy(settled, ({ source }) => ownerOf(source));
  const validated = shareCodes(
    settled.map((prospect) => {
      const copies = byOwner.get(ownerOf(prospect.source)) ?? [];
      const codes = findValidationCodes(prospect, copies);
      return { ...prospect, codes: new Set([...prospect.codes, ...codes]) };
    }),
  );
  const isExpected = createReadableCheck(settled);
  const next = holdDependents(
    validated.map((prospect) =>
      isExpected(prospect) ? toSuppressionOnly(prospect) : prospect,
    ),
  );
  const isReadable = createReadableCheck(next);
  const isComplete = settled.every(
    (prospect) => !isExpected(prospect) || isReadable(prospect),
  );
  if (isComplete && !settled.some(hidesDisputedYes)) return next;
  return holdDependents(validated).map((prospect) =>
    isKept(prospect)
      ? { ...prospect, codes: new Set(["held_suppression" as const]) }
      : prospect,
  );
};

const toPhone = (text: string) =>
  text.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");

const listChannels = ({ cells }: SourceRow) =>
  [
    { kind: "phone", value: toPhone(cells.phone) },
    { kind: "email", value: toMailboxKey(cells.email) },
    // The parser's lower case can turn one domain into another.
    { kind: "email", value: toMailboxKey(parseEmail(cells.email) ?? "") },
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
  const byOwner = Map.groupBy(prospects, ownerOf);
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
  const joinedRows = groupJoinedRows([...prospects, ...npiQuarantine]);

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
    const copies = byOwner.get(ownerOf(source)) ?? [];
    const codes = new Set<HoldCode>([
      ...findOwnCodes(source, facts, links),
      ...(isQuarantined ? ["quarantined" as const] : []),
      ...(isShared ? ["shared_npi" as const] : []),
      ...(hasSuppressionConflict(copies)
        ? ["suppression_conflict" as const]
        : []),
      ...findTextCodes([...copies, ...related]),
      ...(hasUnverifiable ? ["unverifiable_channel" as const] : []),
    ]);
    const answers = [...(joinedRows.get(source) ?? [])].filter(
      ({ file }) => file === "prospects",
    );
    return {
      ...carrier,
      codes,
      isSuppressed: answers.some(mayBeYes),
      isDisputed: hasSuppressionConflict(answers),
    };
  });

  return holdUnvalidated(holdDependents(shareCodes(decided)));
};

const toCanonicalCsv = (
  sheet: SheetName,
  records: readonly (readonly Fact[])[],
) => {
  const isTextRemoved = records.some((facts) =>
    facts.some(({ to }) => to === TEXT_REMOVED_HEADER),
  );
  const headers = [
    ...SOURCE_MAPPING[sheet].map(({ header }) => header),
    ...(isTextRemoved ? [TEXT_REMOVED_HEADER] : []),
  ];
  const rows = records
    .map((facts, index) => ({
      index,
      cells: headers.map((header) => readCellValue(facts, header)),
    }))
    .toSorted((a, b) =>
      compareText(JSON.stringify(a.cells), JSON.stringify(b.cells)),
    );
  const table = [headers, ...rows.map(({ cells }) => cells)];
  return {
    csv: `${Papa.unparse(table, { newline: "\n" })}\n`,
    recordIndexes: rows.map(({ index }) => index),
  };
};

const findRowEvents = (rows: Record<FileKey, SourceRow[]>): RowEvent[] => {
  const ids = new Set(rows.prospects.map(({ id }) => id));
  const npis = new Set(rows.prospects.map(({ cells }) => toNpi(cells.npi)));

  return FILE_KEYS.flatMap((file) =>
    rows[file].flatMap(({ row, id, cells, missingLabels }) => {
      const npi = file === "npiQuarantine" ? toNpi(cells.npi) : null;
      const isKeyless = id === null && npi === null;
      const isMatched =
        (id !== null && ids.has(id)) || (npi !== null && npis.has(npi));
      const excluded = columnsOf(file).filter(
        ({ use, header }) => use === "exclude" && cells[header],
      );
      const codes = [
        ...(isKeyless ? ["missing_key"] : []),
        ...(isKeyless || isMatched ? [] : ["orphan_row"]),
        ...excluded.map(({ header }) => `excluded_value:${header}`),
        ...missingLabels.map((header) => `missing_value_label:${header}`),
      ];
      return codes.map((code) => ({ file, row, code }));
    }),
  );
};

const countEvents = (events: readonly CodeCount[]) =>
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

const listPendingReview = <Field extends string>(
  kept: readonly Prospect[],
  header: CanonicalHeader,
  field: Field,
): PendingReview<Field>[] => {
  const digests = new Map(
    kept.flatMap(({ source: { id }, facts }) => {
      const value = readCellValue(facts, header);
      return id !== null && value && !isWritable(header, value)
        ? [[id, digest(value)] as const]
        : [];
    }),
  );
  return [...digests]
    .toSorted(([a], [b]) => compareText(a, b))
    .map(([prospectId, valueDigest]) => ({
      prospectId,
      field,
      digest: valueDigest,
    }));
};

const listSources = (kept: readonly Prospect[]): SourcePendingReview[] => {
  const references = new Map(
    kept.flatMap(({ source, related }) =>
      [source, ...related].flatMap(({ id, failedSourceDigest }) => {
        if (id === null || failedSourceDigest === null) return [];
        const reference: SourcePendingReview = {
          prospectId: id,
          field: "research_source",
          digest: failedSourceDigest,
        };
        return [[JSON.stringify(reference), reference] as const];
      }),
    ),
  );
  return [...references]
    .toSorted(([a], [b]) => compareText(a, b))
    .map(([, reference]) => reference);
};

const findUnlinkedProfiles = (kept: readonly Prospect[]) =>
  new Set(
    kept.flatMap(({ related, facts }) => {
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
  kept: readonly Prospect[],
): Review[] => {
  const unlinked = findUnlinkedProfiles(kept);
  return FILE_KEYS.flatMap((file) =>
    rows[file].flatMap((source) => {
      const codes = [
        ...columnsOf(file).flatMap((column) =>
          column.use === "review" && source.cells[column.header]
            ? [column.code]
            : [],
        ),
        ...(unlinked.has(source) ? ["unlinked_source" as const] : []),
      ];
      return codes.length > 0 ? [{ file, row: source.row, codes }] : [];
    }),
  );
};

type Resolved = ReturnType<typeof resolveImport>;
type Written = Record<SheetName, readonly SourceRow[]>;
type Outcome = "accepted" | "rejected" | "held" | "unmatched";
type Reconciled = Flagged<string> & { outcome: Outcome };

const readReasonsBySource = (
  { accepted, working, rejected }: Resolved,
  written: Written,
) => {
  const findSource = (sheet: SheetName, row: number) => written[sheet][row - 2];
  return new Map<SourceRow, readonly Reason[]>([
    ...accepted.map(({ row }) => [findSource("master", row), []] as const),
    ...working.map(({ row }) => [findSource("working", row), []] as const),
    ...rejected.map(
      ({ sheet, row, reasons }) => [findSource(sheet, row), reasons] as const,
    ),
  ]);
};

const reconcileRows = (
  rows: Record<FileKey, SourceRow[]>,
  { held, events }: { held: readonly Held[]; events: readonly RowEvent[] },
  results: ReadonlyMap<SourceRow, readonly Reason[]>,
): Reconciled[] => {
  const toKey = ({ file, row }: { file: FileKey; row: number }) =>
    `${file}:${row}`;
  const eventsByRow = Map.groupBy(events, toKey);
  const heldRows = new Set(held.map(toKey));
  const prospectsById = Map.groupBy(rows.prospects, ({ id }) => id);

  const decide = (
    source: SourceRow,
    codes: readonly string[],
  ): { outcome: Outcome; reasons: readonly string[] } => {
    const result = results.get(source);
    if (!result && heldRows.has(toKey(source))) {
      return { outcome: "held", reasons: [] };
    }
    if (codes.includes("missing_key") || codes.includes("orphan_row")) {
      return { outcome: "unmatched", reasons: result ?? [] };
    }
    if (source.file === "npiQuarantine") {
      return { outcome: "held", reasons: ["quarantined"] };
    }
    const copies = prospectsById.get(source.id) ?? [];
    if (!result && copies.some((copy) => heldRows.has(toKey(copy)))) {
      return { outcome: "held", reasons: ["held_prospect"] };
    }
    const found = result
      ? [result]
      : copies.flatMap((copy) => [results.get(copy) ?? []]);
    return found.some((reasons) => reasons.length === 0)
      ? { outcome: "accepted", reasons: [] }
      : { outcome: "rejected", reasons: found.flat() };
  };

  return FILE_KEYS.flatMap((file) =>
    rows[file].map((source) => {
      const own = (eventsByRow.get(toKey(source)) ?? []).map(
        ({ code }) => code,
      );
      const { outcome, reasons } = decide(source, own);
      const codes = [...new Set([...own, ...reasons])].toSorted(compareText);
      return { file, row: source.row, outcome, codes };
    }),
  );
};

const convertRows = (rows: Record<FileKey, SourceRow[]>) => {
  const prospects = readProspects(rows);
  const writtenProspects = prospects.filter(isKept);
  const keptProspects = writtenProspects.filter(
    ({ isSuppressionOnly }) => !isSuppressionOnly,
  );
  const heldProspects = prospects.flatMap((prospect): Prospect[] => {
    if (prospect.isSuppressionOnly) {
      return [{ ...prospect, codes: new Set(["unreviewed_text"]) }];
    }
    return isKept(prospect) ? [] : [prospect];
  });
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

  const reviews = listReviews(rows, keptProspects);
  const writtenWorking = rows.working.filter((row) => !isWithheld(row));
  const master = toCanonicalCsv(
    "master",
    writtenProspects.map(({ facts }) =>
      facts.filter(({ to, value }) => isWritable(to, value)),
    ),
  );
  const working = toCanonicalCsv("working", writtenWorking.map(listFacts));
  const written: Written = {
    master: master.recordIndexes.map((index) => writtenProspects[index].source),
    working: working.recordIndexes.map((index) => writtenWorking[index]),
  };

  return {
    held,
    reviews,
    written,
    summaries: listPendingReview(
      keptProspects,
      "Sales Profile",
      "profile_summary",
    ),
    specialties: listPendingReview(keptProspects, "Specialty", "specialty"),
    sources: listSources(keptProspects),
    events: [
      ...findRowEvents(rows),
      ...[...held, ...reviews].flatMap(({ file, row, codes }) =>
        codes.map((code) => ({ file, row, code })),
      ),
    ],
    outputs: { master: master.csv, working: working.csv },
  };
};

const summarizeResolved = ({ accepted, working, counts }: Resolved) => ({
  accepted: accepted.map(({ sourceId }) => sourceId),
  working: working.map(({ sourceId, workingPriority }) => ({
    sourceId,
    workingPriority,
  })),
  counts,
});

const toRealPath = (target: string): string => {
  const absolute = path.resolve(target);
  const parent = path.dirname(absolute);
  if (existsSync(absolute) || parent === absolute) {
    return realpathSync(absolute);
  }
  return path.join(toRealPath(parent), path.basename(absolute));
};

const listAncestors = (target: string): string[] => {
  const parent = path.dirname(target);
  return parent === target ? [target] : [target, ...listAncestors(parent)];
};

/**
 * One directory can have two real paths, such as in another letter case on a volume that
 * ignores case, or through a bind mount. Only its device and inode show that.
 */
const isSameDirectory = (a: string, b: string) => {
  if (a === b) return true;
  if (!existsSync(a) || !existsSync(b)) return false;
  const [first, second] = [a, b].map((directory) =>
    statSync(directory, { bigint: true }),
  );
  return first.dev === second.dev && first.ino === second.ino;
};

const isInside = (target: string, directory: string) => {
  const realDirectory = toRealPath(directory);
  return listAncestors(toRealPath(target)).some((ancestor) =>
    isSameDirectory(ancestor, realDirectory),
  );
};

// An error names these instead of their paths, which are private.
const OUTPUT_DIRECTORY = "the output directory";
const EVIDENCE_FILE = "the evidence file";

type Locations = { inputDir: string; outputDir: string; evidenceFile?: string };

const assertNewEvidence = (
  evidenceFile: string,
  { inputDir, outputDir }: Locations,
) => {
  const evidenceDir = path.dirname(path.resolve(evidenceFile));
  if (isInside(evidenceDir, inputDir) || isInside(evidenceDir, outputDir)) {
    throw new ProviderExportError("evidence_not_separate", EVIDENCE_FILE);
  }
  if (!existsSync(evidenceDir)) {
    throw new ProviderExportError("unwritable_output", EVIDENCE_FILE);
  }
  if (existsSync(path.resolve(evidenceFile))) {
    throw new ProviderExportError("output_exists", EVIDENCE_FILE);
  }
};

/** The system's own message has the private path. */
const writeOutput = (name: string, write: () => void) => {
  try {
    write();
  } catch (error) {
    if (error instanceof ProviderExportError) throw error;
    throw new ProviderExportError("unwritable_output", name);
  }
};

const isSameFile = (file: string, { dev, ino }: BigIntStats) => {
  const current = lstatSync(file, { bigint: true, throwIfNoEntry: false });
  return current?.dev === dev && current.ino === ino;
};

/**
 * Writes a new `file`, then runs `next`. If either fails, it removes the file, unless another one took its place.
 * The file stays open during `next`, so that no replacement can get its inode number.
 */
const writeNewFile = (file: string, text: string, next?: () => void) => {
  const handle = openSync(file, "wx", 0o600);
  const created = fstatSync(handle, { bigint: true });
  try {
    try {
      writeFileSync(handle, text);
      next?.();
    } finally {
      closeSync(handle);
    }
  } catch (error) {
    if (isSameFile(file, created)) rmSync(file, { force: true });
    throw error;
  }
};

const writePrivateFile = (
  name: string,
  file: string,
  content: string,
  next?: () => void,
) => writeOutput(name, () => writeNewFile(path.resolve(file), content, next));

type EvidenceSource = {
  mappingVersion: number;
  canonicalVersion: number;
  digests: {
    inputs: Record<FileKey, string>;
    outputs: Record<SheetName, string>;
  };
  exceptions: Record<FileKey, Record<string, number>>;
  reconciliation: readonly Reconciled[];
  resolved: Pick<Resolved, "counts">;
};

/** Names each field, so that a new private one stays out of the evidence. */
const toEvidence = (result: EvidenceSource) => {
  const evidence = {
    mappingVersion: result.mappingVersion,
    canonicalVersion: result.canonicalVersion,
    digests: result.digests,
    exceptions: result.exceptions,
    counts: result.resolved.counts,
    reconciliation: result.reconciliation,
  };
  return `${JSON.stringify(evidence, null, 2)}\n`;
};

/**
 * Converts the five provider exports in `inputDir` into the `master.csv` and
 * `working.csv` of the import, then parses and resolves them. It uses no database.
 * The result is private. Only `evidenceFile` gets a part without private values.
 */
export const convertProviderExports = ({
  inputDir,
  outputDir,
  evidenceFile,
}: Locations) => {
  const paths = {
    master: path.join(outputDir, "master.csv"),
    working: path.join(outputDir, "working.csv"),
  };
  if (evidenceFile !== undefined) {
    assertNewEvidence(evidenceFile, { inputDir, outputDir });
  }
  for (const output of Object.values(paths)) {
    if (existsSync(output)) {
      throw new ProviderExportError("output_exists", path.basename(output));
    }
  }

  const inputs = mapFiles((file) => readInput(inputDir, file));
  const inputDigests = mapFiles((file) => digest(inputs[file]));
  const rows = mapFiles((file) => readRows(file, inputs[file]));
  const converted = convertRows(rows);
  const { outputs, held, reviews } = converted;
  for (const file of FILE_KEYS) {
    if (digest(readInput(inputDir, file)) !== inputDigests[file]) {
      const { filename } = PROVIDER_EXPORT_MAPPING.files[file];
      throw new ProviderExportError("input_changed", filename);
    }
  }

  writeOutput(OUTPUT_DIRECTORY, () =>
    mkdirSync(path.resolve(outputDir), { recursive: true }),
  );
  writePrivateFile("master.csv", paths.master, outputs.master, () =>
    writePrivateFile("working.csv", paths.working, outputs.working),
  );

  const resolvedImport = resolveImport(parseExports(paths), EMPTY_CRM);
  const resolved = summarizeResolved(resolvedImport);
  const isAccepted = ({ prospectId }: PendingReview<string>) =>
    resolved.accepted.includes(prospectId);
  const summaryPendingReview = converted.summaries.filter(isAccepted);
  const specialtyPendingReview = converted.specialties.filter(isAccepted);
  const sourcePendingReview = converted.sources.filter(isAccepted);

  const result = {
    mappingVersion: PROVIDER_EXPORT_MAPPING.version,
    canonicalVersion: PROVIDER_EXPORT_MAPPING.canonicalVersion,
    digests: {
      inputs: inputDigests,
      outputs: {
        master: digest(outputs.master),
        working: digest(outputs.working),
      },
    },
    exceptions: countEvents([
      ...converted.events,
      ...summaryPendingReview.map((): CodeCount => ({
        file: "prospects",
        code: "summary_pending_review",
      })),
      ...specialtyPendingReview.map((): CodeCount => ({
        file: "prospects",
        code: "specialty_pending_review",
      })),
      ...sourcePendingReview.map((): CodeCount => ({
        file: "prospects",
        code: "source_pending_review",
      })),
    ]),
    reconciliation: reconcileRows(
      rows,
      converted,
      readReasonsBySource(resolvedImport, converted.written),
    ),
    held,
    review: reviews,
    summaryPendingReview,
    specialtyPendingReview,
    sourcePendingReview,
    resolved,
  };
  if (evidenceFile !== undefined) {
    writePrivateFile(EVIDENCE_FILE, evidenceFile, toEvidence(result));
  }
  return result;
};

class UsageError extends Error {}

const runCommand = ([inputDir, outputDir, evidenceFile]: readonly string[]) => {
  if (!inputDir || !outputDir || evidenceFile === "") {
    throw new UsageError(
      "Usage: node scripts/import/providerExports.ts <inputDir> <outputDir> [<evidenceFile>]",
    );
  }
  if (isInside(outputDir, inputDir)) {
    throw new ProviderExportError("output_not_separate", OUTPUT_DIRECTORY);
  }
  const result = convertProviderExports({
    inputDir,
    outputDir,
    evidenceFile,
  });
  if (evidenceFile === undefined) process.stdout.write(toEvidence(result));
};

if (import.meta.main) {
  try {
    runCommand(process.argv.slice(2));
  } catch (error) {
    const isSafe =
      error instanceof ProviderExportError || error instanceof UsageError;
    process.stderr.write(`${isSafe ? error.message : "unexpected_error"}\n`);
    process.exitCode = 1;
  }
}

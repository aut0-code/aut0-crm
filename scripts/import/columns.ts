type Area =
  | "identity"
  | "name"
  | "account"
  | "channel"
  | "research"
  | "relationship"
  | "suppression"
  | "outreach"
  | "priority";

type Column = {
  field: string;
  header: string;
  area: Area;
  description: string;
  required?: true;
  unique?: true;
};

const SOURCE_ID = {
  field: "sourceId",
  header: "Prospect ID",
  area: "identity",
  description: "Stable source ID. The only key that links the two sheets.",
  required: true,
  unique: true,
} as const satisfies Column;

export const SOURCE_MAPPING = {
  version: 1,
  master: [
    SOURCE_ID,
    {
      field: "firstName",
      header: "First Name",
      area: "name",
      description: "Given name of the provider.",
    },
    {
      field: "lastName",
      header: "Last Name",
      area: "name",
      description: "Family name of the provider.",
    },
    {
      field: "npi",
      header: "NPI",
      area: "identity",
      description: "Optional 10-digit provider number. Blank means unknown.",
      unique: true,
    },
    {
      field: "practiceName",
      header: "Practice Name",
      area: "account",
      description:
        "Practice or provider group. Several prospects may share it.",
    },
    {
      field: "practiceCity",
      header: "Practice City",
      area: "account",
      description: "City of the practice.",
    },
    {
      field: "practiceState",
      header: "Practice State",
      area: "account",
      description: "Two-letter state of the practice.",
    },
    {
      field: "practiceZip",
      header: "Practice Zip",
      area: "account",
      description: "ZIP code of the practice, as text to keep leading zeros.",
    },
    {
      field: "directEmail",
      header: "Direct Email",
      area: "channel",
      description: "Email address that reaches this provider alone.",
    },
    {
      field: "directPhone",
      header: "Direct Phone",
      area: "channel",
      description: "Phone number that reaches this provider alone.",
    },
    {
      field: "practiceEmail",
      header: "Practice Email",
      area: "channel",
      description: "Shared practice address. Never identifies a provider.",
    },
    {
      field: "practicePhone",
      header: "Practice Phone",
      area: "channel",
      description: "Shared practice number. Never identifies a provider.",
    },
    {
      field: "specialty",
      header: "Specialty",
      area: "research",
      description: "Clinical specialty of the provider.",
    },
    {
      field: "researchScore",
      header: "Research Score",
      area: "research",
      description: "Fit score from the business research.",
    },
    {
      field: "salesProfile",
      header: "Sales Profile",
      area: "research",
      description: "Aggregated business profile, without case details.",
    },
    {
      field: "researchSource",
      header: "Research Source",
      area: "research",
      description: "Provenance of the research on this row.",
    },
    {
      field: "rcmFirm",
      header: "RCM Firm",
      area: "relationship",
      description: "RCM firm that represents the practice.",
    },
    {
      field: "knownRelationship",
      header: "Known Relationship",
      area: "relationship",
      description: "Yes or No. Blank means unknown, not No.",
    },
    {
      field: "doNotContact",
      header: "Do Not Contact",
      area: "suppression",
      description: "Yes or No. Blank means unknown, not No.",
    },
    {
      field: "lastOutreachDate",
      header: "Last Outreach Date",
      area: "outreach",
      description: "Date of the latest historical touch.",
    },
    {
      field: "lastOutreachChannel",
      header: "Last Outreach Channel",
      area: "outreach",
      description: "Channel of the latest historical touch.",
    },
    {
      field: "lastOutreachOutcome",
      header: "Last Outreach Outcome",
      area: "outreach",
      description: "Short outcome of the latest touch, never message content.",
    },
  ],
  working: [
    SOURCE_ID,
    {
      field: "workingPriority",
      header: "Working Priority",
      area: "priority",
      description: "Rank in the working cohort. Blank means not ranked.",
    },
  ],
} as const satisfies {
  version: number;
  master: readonly Column[];
  working: readonly Column[];
};

/**
 * An optional column of the master sheet. Any value in it marks a Do Not Contact that
 * was written without its unreviewed text.
 */
export const TEXT_REMOVED_HEADER = "Unreviewed Text Removed" as const;

type SheetName = "master" | "working";
type Field<S extends SheetName> = (typeof SOURCE_MAPPING)[S][number]["field"];

export type Sheet = readonly (readonly string[])[];

export type MappedRow<S extends SheetName> = {
  row: number;
  values: Record<Field<S>, string | null>;
};

export type Issue =
  | {
      code: "unknown_column" | "duplicate_column";
      sheet: SheetName;
      column: number;
    }
  | { code: "missing_column"; sheet: SheetName; field: string }
  | {
      code: "missing_value" | "duplicate_value";
      sheet: SheetName;
      row: number;
      field: string;
    }
  | {
      code: "unreviewed_text_removed";
      sheet: "master";
      row: number;
      field: "unreviewedTextRemoved";
    }
  | { code: "unmatched_working_id"; sheet: "working"; row: number };

const readCell = (cells: readonly string[], index: number) =>
  cells[index]?.trim() || null;

const findColumnIssues = (
  name: SheetName,
  columns: readonly Column[],
  sheet: Sheet,
): Issue[] => {
  const width = Math.max(0, ...sheet.map((cells) => cells.length));
  const headers = Array.from({ length: width }, (_, index) =>
    readCell(sheet[0], index),
  );
  const known = new Set([
    ...columns.map(({ header }) => header),
    ...(name === "master" ? [TEXT_REMOVED_HEADER] : []),
  ]);

  const extra = headers.flatMap((header, index): Issue[] => {
    const column = index + 1;
    if (header !== null && known.has(header)) {
      return headers.indexOf(header) === index
        ? []
        : [{ code: "duplicate_column", sheet: name, column }];
    }
    return sheet.some((cells) => readCell(cells, index) !== null)
      ? [{ code: "unknown_column", sheet: name, column }]
      : [];
  });
  const missing = columns
    .filter(({ header }) => !headers.includes(header))
    .map(({ field }): Issue => ({
      code: "missing_column",
      sheet: name,
      field,
    }));
  return [...extra, ...missing];
};

const findValueIssues = <S extends SheetName>(
  name: S,
  columns: readonly Column[],
  rows: readonly MappedRow<S>[],
): Issue[] =>
  columns.flatMap(({ field, required, unique }) => {
    const seen = new Set<string>();
    return rows.flatMap(({ row, values }): Issue[] => {
      const value = values[field as Field<S>];
      if (value === null) {
        return required
          ? [{ code: "missing_value", sheet: name, row, field }]
          : [];
      }
      if (unique && seen.has(value)) {
        return [{ code: "duplicate_value", sheet: name, row, field }];
      }
      seen.add(value);
      return [];
    });
  });

const mapSheet = <S extends SheetName>(
  name: S,
  sheet: Sheet,
): { rows: MappedRow<S>[]; issues: Issue[]; isRejected: boolean } => {
  const columns: readonly Column[] = SOURCE_MAPPING[name];
  const columnIssues = findColumnIssues(name, columns, sheet);
  if (columnIssues.some(({ code }) => code !== "unknown_column")) {
    return { rows: [], issues: columnIssues, isRejected: true };
  }

  const headers = sheet[0].map((header) => header.trim());
  const rows = sheet.flatMap((cells, index): MappedRow<S>[] => {
    const isBlank = cells.every((cell) => !cell.trim());
    if (index === 0 || isBlank) return [];
    const values = Object.fromEntries(
      columns.map(({ field, header }) => [
        field,
        readCell(cells, headers.indexOf(header)),
      ]),
    ) as MappedRow<S>["values"];
    return [{ row: index + 1, values }];
  });
  return {
    rows,
    issues: [...columnIssues, ...findValueIssues(name, columns, rows)],
    isRejected: false,
  };
};

const findTextRemovedIssues = (
  sheet: Sheet,
  rows: readonly MappedRow<"master">[],
): Issue[] => {
  const column = (sheet[0] ?? []).findIndex(
    (header) => header.trim() === TEXT_REMOVED_HEADER,
  );
  return rows
    .filter(({ row }) => readCell(sheet[row - 1], column) !== null)
    .map(({ row }) => ({
      code: "unreviewed_text_removed",
      sheet: "master",
      row,
      field: "unreviewedTextRemoved",
    }));
};

const listSourceIds = (
  rows: readonly { values: { sourceId: string | null } }[],
) => rows.flatMap(({ values }) => values.sourceId ?? []);

export const mapWorkbook = (workbook: Record<SheetName, Sheet>) => {
  const master = mapSheet("master", workbook.master);
  const working = mapSheet("working", workbook.working);

  const masterIds = new Set(listSourceIds(master.rows));
  const workingIds = new Set(
    listSourceIds(working.rows).filter((id) => masterIds.has(id)),
  );
  // A rejected master has no known IDs, so no working ID can be called unmatched.
  const checkableRows = master.isRejected ? [] : working.rows;
  const unmatched = checkableRows
    .filter(
      ({ values: { sourceId } }) =>
        sourceId !== null && !masterIds.has(sourceId),
    )
    .map(({ row }): Issue => ({
      code: "unmatched_working_id",
      sheet: "working",
      row,
    }));

  return {
    mappingVersion: SOURCE_MAPPING.version,
    master: master.rows,
    working: working.rows,
    workingIds: [...workingIds],
    issues: [
      ...master.issues,
      ...findTextRemovedIssues(workbook.master, master.rows),
      ...working.issues,
      ...unmatched,
    ],
  };
};

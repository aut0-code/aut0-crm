import { readFileSync } from "node:fs";
import Papa from "papaparse";
import {
  type Issue,
  type MappedRow,
  mapWorkbook,
  type Sheet,
} from "./columns.ts";

type SheetName = Issue["sheet"];

const matching = (pattern: RegExp) => (text: string) =>
  pattern.test(text) ? text : null;

export const parseEmail = (text: string) =>
  matching(/^[^\s@,;:<>]+@[^\s@,;:<>]+\.[^\s@,;:<>.]+$/)(text.toLowerCase());

const parsePhone = (text: string) => {
  const digits = text.replace(/[\s().\p{Pd}]/gu, "");
  const match = /^(?:(?:\+?1)?(\d{10})|(\d{7}))$/.exec(digits);
  return match?.[1] ?? match?.[2] ?? null;
};

const parseNumber = (text: string) =>
  /^\d+(\.\d+)?$/.test(text) ? Number(text) : null;

const parseFlag = (text: string) => {
  const flag = text.toLowerCase();
  if (flag === "yes") return true;
  return flag === "no" ? false : null;
};

const parseDate = (text: string) => {
  const iso = text.replace(
    /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/,
    (_, month: string, day: string, year: string) =>
      `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`,
  );
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const date = new Date(iso);
  const isRealDate =
    !Number.isNaN(date.getTime()) && date.toISOString().startsWith(iso);
  return isRealDate ? iso : null;
};

const FIELD_PARSERS = {
  sourceId: matching(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/),
  npi: matching(/^\d{10}$/),
  practiceZip: matching(/^\d{5}(-\d{4})?$/),
  directEmail: parseEmail,
  directPhone: parsePhone,
  practiceEmail: parseEmail,
  practicePhone: parsePhone,
  researchScore: parseNumber,
  knownRelationship: parseFlag,
  doNotContact: parseFlag,
  lastOutreachDate: parseDate,
  workingPriority: parseNumber,
};

type FieldParsers = typeof FIELD_PARSERS;

/** A null value is unknown: the cell was blank, or a `malformed_value` issue names it. */
export type StagedRow<S extends SheetName> = {
  row: number;
  values: {
    [F in keyof MappedRow<S>["values"]]: F extends keyof FieldParsers
      ? ReturnType<FieldParsers[F]>
      : string | null;
  };
};

type FileIssue =
  | { code: "invalid_encoding"; sheet: SheetName }
  | { code: "malformed_csv"; sheet: SheetName; row: number };

type MalformedValue = {
  code: "malformed_value";
  sheet: SheetName;
  row: number;
  field: string;
};

export type StagingIssue = Issue | FileIssue | MalformedValue;

const decodeUtf8 = (bytes: Uint8Array) => {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
};

const readSheet = (
  name: SheetName,
  bytes: Uint8Array,
): { sheet: Sheet; issues: FileIssue[] } => {
  const text = decodeUtf8(bytes);
  if (text === null) {
    return { sheet: [], issues: [{ code: "invalid_encoding", sheet: name }] };
  }
  const { data, errors } = Papa.parse<string[]>(text, { delimiter: "," });
  if (errors.length > 0) {
    const row = (errors[0].row ?? 0) + 1;
    return { sheet: [], issues: [{ code: "malformed_csv", sheet: name, row }] };
  }
  const sheet = data.map((cells) =>
    cells.map((cell) => cell.replace(/\s+/g, " ").trim()),
  );
  return { sheet, issues: [] };
};

const parseField = (field: string, text: string | null) => {
  if (text === null || !Object.hasOwn(FIELD_PARSERS, field)) return text;
  return FIELD_PARSERS[field as keyof FieldParsers](text);
};

const stageRows = <S extends SheetName>(
  sheet: S,
  mappedRows: readonly MappedRow<S>[],
) => {
  const rows = mappedRows.map(({ row, values }) => ({
    row,
    values: Object.fromEntries(
      Object.entries<string | null>(values).map(([field, text]) => [
        field,
        parseField(field, text),
      ]),
    ) as StagedRow<S>["values"],
  }));
  const malformed = mappedRows.flatMap(({ row, values }) =>
    Object.entries<string | null>(values)
      .filter(
        ([field, text]) => text !== null && parseField(field, text) === null,
      )
      .map(([field]): MalformedValue => ({
        code: "malformed_value",
        sheet,
        row,
        field,
      })),
  );
  return { rows, malformed };
};

const isSameCell = (issue: Issue, { sheet, row, field }: MalformedValue) => {
  if (!("row" in issue) || issue.sheet !== sheet || issue.row !== row) {
    return false;
  }
  return field === ("field" in issue ? issue.field : "sourceId");
};

export const parseExportBytes = (bytes: Record<SheetName, Uint8Array>) => {
  const files = {
    master: readSheet("master", bytes.master),
    working: readSheet("working", bytes.working),
  };
  const mapped = mapWorkbook({
    master: files.master.sheet,
    working: files.working.sheet,
  });
  const master = stageRows("master", mapped.master);
  const working = stageRows("working", mapped.working);
  const malformed = [...master.malformed, ...working.malformed];

  return {
    mappingVersion: mapped.mappingVersion,
    master: master.rows,
    working: working.rows,
    workingIds: mapped.workingIds.filter(
      (id) => FIELD_PARSERS.sourceId(id) !== null,
    ),
    issues: [
      ...files.master.issues,
      ...files.working.issues,
      ...mapped.issues.filter(
        (issue) =>
          files[issue.sheet].issues.length === 0 &&
          !malformed.some((cell) => isSameCell(issue, cell)),
      ),
      ...malformed,
    ] satisfies StagingIssue[],
  };
};

/** Reads one UTF-8 CSV export for each sheet and never writes to them. */
export const parseExports = (paths: Record<SheetName, string>) =>
  parseExportBytes({
    master: readFileSync(paths.master),
    working: readFileSync(paths.working),
  });

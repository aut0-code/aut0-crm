import type { parseExports, StagedRow, StagingIssue } from "./parse.ts";

type StagedImport = ReturnType<typeof parseExports>;
type SheetName = "master" | "working";
type Prospect = StagedRow<"master">["values"];

/** Contacts and companies already in the CRM. `sourceIds` holds only the IDs bound to this workbook. */
export type KnownRecords = {
  contacts: readonly {
    id: number;
    sourceIds: readonly string[];
    npis: readonly string[];
  }[];
  companies: readonly ({ id: number } & Place)[];
};

type Place = {
  name: string;
  city: string | null;
  state: string | null;
  zip: string | null;
};

export type Account = Place & { key: string; companyId: number | null };

const REASONS = [
  "missing_source_id",
  "malformed_value",
  "duplicate_row",
  "conflicting_source_id",
  "shared_npi",
  "source_npi_conflict",
  "ambiguous_practice",
  "ambiguous_rcm_firm",
  "unmatched_source_id",
  "quarantined_prospect",
] as const;

export type Reason = (typeof REASONS)[number];

export type Rejection = {
  sheet: SheetName;
  row: number;
  sourceId: string | null;
  reasons: Reason[];
};

const compareText = (a: string, b: string) => {
  if (a === b) return 0;
  return a < b ? -1 : 1;
};

const sortByText = <T>(items: readonly T[], toText: (item: T) => string) =>
  items.toSorted((a, b) => compareText(toText(a), toText(b)));

const sortUnique = <T>(items: readonly T[], toText: (item: T) => string) =>
  sortByText(items, toText).filter(
    (item, index, sorted) =>
      index === 0 || toText(sorted[index - 1]) !== toText(item),
  );

const groupBy = <T, K>(items: readonly T[], toKey: (item: T) => K) => {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    const key = toKey(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
};

const assertComplete = (issues: readonly StagingIssue[]) => {
  const blocking = issues.filter(({ code }) =>
    [
      "invalid_encoding",
      "malformed_csv",
      "missing_column",
      "duplicate_column",
    ].includes(code),
  );
  if (blocking.length === 0) return;
  const codes = new Set(blocking.map(({ sheet, code }) => `${sheet} ${code}`));
  throw new Error(
    `Cannot resolve an incomplete export: ${[...codes].join(", ")}`,
  );
};

const normalize = (text: string | null) =>
  text?.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase() || null;

const locate = ({ city, state, zip }: Place) => ({
  city: normalize(city),
  state: normalize(state),
  zip: normalize(zip)?.slice(0, 5) ?? null,
});

const toKey = (place: Place) => {
  const { city, state, zip } = locate(place);
  return JSON.stringify([normalize(place.name), city, state, zip]);
};

const hasLocation = (place: Place) => {
  const { city, state, zip } = locate(place);
  return zip !== null || (city !== null && state !== null);
};

const isNameOnly = (place: Place) =>
  Object.values(locate(place)).every((field) => field === null);

const differs = (a: string | null, b: string | null) =>
  a !== null && b !== null && a !== b;

const isElsewhere = (a: Place, b: Place) => {
  const [from, to] = [locate(a), locate(b)];
  if (from.zip !== null && to.zip !== null) return from.zip !== to.zip;
  return differs(from.city, to.city) || differs(from.state, to.state);
};

const isLessPrecise = (a: Place, b: Place) => {
  const [less, more] = [locate(a), locate(b)];
  const fields = ["city", "state", "zip"] as const;
  return (
    toKey(a) !== toKey(b) &&
    fields.every((field) => less[field] === null || less[field] === more[field])
  );
};

const readPractice = (values: Prospect): Place | null =>
  values.practiceName === null
    ? null
    : {
        name: values.practiceName,
        city: values.practiceCity,
        state: values.practiceState,
        zip: values.practiceZip,
      };

type Candidate = { place: Place; canSupply: boolean };

const createAccountFinder = (
  rows: StagedImport["master"],
  { companies }: KnownRecords,
  rejectedRows: ReadonlySet<number>,
) => {
  const practices = groupBy(
    rows.flatMap(({ row, values }) => {
      const place = readPractice(values);
      if (!place) return [];
      const canSupply = !rejectedRows.has(row) || isNameOnly(place);
      return [{ owner: values.sourceId ?? row, place, canSupply }];
    }),
    ({ place }) => normalize(place.name),
  );
  const known = groupBy(companies, ({ name }) => normalize(name));

  const listAccounts = (name: string): Candidate[] => {
    const places: Candidate[] = [
      ...(practices.get(normalize(name)) ?? []),
      ...(known.get(normalize(name)) ?? []).map((place) => ({
        place,
        canSupply: true,
      })),
    ];
    const located = places.filter(({ place }) => hasLocation(place));
    const candidates = located.length > 0 ? located : places;
    const precise = candidates.filter(
      ({ place }) =>
        !candidates.some((other) => isLessPrecise(place, other.place)),
    );
    return sortUnique(
      sortByText(precise, ({ place, canSupply }) =>
        JSON.stringify([canSupply ? 0 : 1, place]),
      ),
      ({ place }) => toKey(place),
    );
  };

  const bindCompany = (place: Place): Account | null => {
    const matches = (known.get(normalize(place.name)) ?? []).filter(
      (company) => !isElsewhere(place, company),
    );
    const isUnclear =
      matches.length > 1 ||
      matches.some((company) => hasLocation(company) !== hasLocation(place));
    if (isUnclear) return null;
    const { name, city, state, zip } = place;
    const companyId = matches[0]?.id ?? null;
    return { key: toKey(place), companyId, name, city, state, zip };
  };

  const findPractice = (practice: Place) => {
    const accounts = listAccounts(practice.name);
    const namesakes = practices.get(normalize(practice.name)) ?? [];
    const isKnownByNameOnly =
      !hasLocation(practice) &&
      (accounts.some(({ place }) => hasLocation(place)) ||
        new Set(namesakes.map(({ owner }) => owner)).size > 1);
    const listFitting = (target: Place) =>
      accounts.filter(({ place }) => !isElsewhere(target, place));
    const [match, ...others] = listFitting(practice);
    if (!match || others.length > 0 || isKnownByNameOnly) return null;
    const isDisputed = listFitting(match.place).length > 1;
    const isOwnPlace = toKey(match.place) === toKey(practice);
    return isDisputed || !(match.canSupply || isOwnPlace)
      ? null
      : bindCompany(match.place);
  };

  const findFirm = (name: string) => {
    const [account, ...others] = listAccounts(name);
    if (others.length > 0 || account?.canSupply === false) return null;
    return bindCompany(
      account?.place ?? { name, city: null, state: null, zip: null },
    );
  };

  return { findPractice, findFirm };
};

type RowDecision = {
  reasons: Reason[];
  contactId: number | null;
  matchedBy: "source_id" | "npi" | null;
  practice: Account | null;
  rcmFirm: Account | null;
};

const createIdentityFinder = (
  rows: StagedImport["master"],
  { contacts }: KnownRecords,
) => {
  const rowsByNpi = groupBy(rows, ({ values }) => values.npi);

  const listNpis = (contact: KnownRecords["contacts"][number]) =>
    new Set([
      ...contact.npis,
      ...rows.flatMap(({ values: { sourceId, npi } }) =>
        npi !== null &&
        sourceId !== null &&
        contact.sourceIds.includes(sourceId)
          ? [npi]
          : [],
      ),
    ]);

  return ({ sourceId, npi }: Prospect) => {
    const claims = npi === null ? [] : (rowsByNpi.get(npi) ?? []);
    const claimants = new Set(
      claims.map(({ row, values }) => values.sourceId ?? row),
    );
    const bySource = contacts.filter(
      (contact) => sourceId !== null && contact.sourceIds.includes(sourceId),
    );
    const byNpi = contacts.filter(
      (contact) => npi !== null && contact.npis.includes(npi),
    );
    const [contact, ...others] = new Set([...bySource, ...byNpi]);
    const isBoundElsewhere =
      bySource.length === 0 && (contact?.sourceIds.length ?? 0) > 0;
    const hasOtherNpi =
      contact !== undefined && npi !== null && listNpis(contact).size > 1;
    const isConflict = others.length > 0 || isBoundElsewhere || hasOtherNpi;
    const matchedBy: RowDecision["matchedBy"] =
      bySource.length > 0 ? "source_id" : "npi";

    return {
      contactId: contact?.id ?? null,
      matchedBy: contact ? matchedBy : null,
      reasons: [
        ...(claimants.size > 1 ? ["shared_npi" as const] : []),
        ...(isConflict ? ["source_npi_conflict" as const] : []),
      ],
    };
  };
};

const createProspectDecider = (
  rows: StagedImport["master"],
  known: KnownRecords,
  rejectedRows: ReadonlySet<number>,
) => {
  const findIdentity = createIdentityFinder(rows, known);
  const { findPractice, findFirm } = createAccountFinder(
    rows,
    known,
    rejectedRows,
  );

  return (values: Prospect): RowDecision => {
    const identity = findIdentity(values);
    const place = readPractice(values);
    const practice = place && findPractice(place);
    const rcmFirm = values.rcmFirm === null ? null : findFirm(values.rcmFirm);
    const needsPractice = place !== null || values.rcmFirm !== null;
    const isFirmUnclear =
      values.rcmFirm !== null &&
      (rcmFirm === null || rcmFirm.key === practice?.key);

    return {
      ...identity,
      practice,
      rcmFirm,
      reasons: [
        ...identity.reasons,
        ...(needsPractice && !practice ? ["ambiguous_practice" as const] : []),
        ...(isFirmUnclear ? ["ambiguous_rcm_firm" as const] : []),
      ],
    };
  };
};

const sortRejections = (rejected: readonly Rejection[]) =>
  sortByText(
    rejected.toSorted((a, b) => a.row - b.row),
    ({ sourceId, reasons }) => JSON.stringify([sourceId ?? "", reasons]),
  );

const decideBySourceId = <V extends { sourceId: string | null }>(
  sheet: SheetName,
  rows: readonly { row: number; values: V }[],
  issues: readonly StagingIssue[],
  findReasons: (values: V) => Reason[],
) => {
  const malformed = issues.flatMap((issue) =>
    issue.code === "malformed_value" && issue.sheet === sheet ? [issue] : [],
  );
  const groups = groupBy(rows, ({ row, values }) => values.sourceId ?? row);

  const decided = [...groups.values()].map((group) => {
    const [first, ...copies] = group.toSorted((a, b) => a.row - b.row);
    const { sourceId } = first.values;
    const cells = malformed.filter((issue) =>
      group.some(({ row }) => row === issue.row),
    );
    const hasBadId = cells.some(({ field }) => field === "sourceId");
    const isMixed =
      new Set(group.map(({ values }) => JSON.stringify(values))).size > 1;
    const found = new Set<Reason>([
      ...(sourceId === null && !hasBadId ? ["missing_source_id" as const] : []),
      ...(cells.length > 0 ? ["malformed_value" as const] : []),
      ...(isMixed ? ["conflicting_source_id" as const] : []),
      ...group.flatMap(({ values }) => findReasons(values)),
    ]);
    const reasons = REASONS.filter((reason) => found.has(reason));
    const reject = (row: number, rowReasons: Reason[]): Rejection => ({
      sheet,
      row,
      sourceId,
      reasons: rowReasons,
    });

    return sourceId === null || reasons.length > 0
      ? { accepted: [], rejected: group.map(({ row }) => reject(row, reasons)) }
      : {
          accepted: [{ row: first.row, sourceId, values: first.values }],
          rejected: copies.map(({ row }) => reject(row, ["duplicate_row"])),
        };
  });

  return {
    accepted: sortByText(
      decided.flatMap(({ accepted }) => accepted),
      ({ sourceId }) => sourceId,
    ),
    rejected: sortRejections(decided.flatMap(({ rejected }) => rejected)),
  };
};

/**
 * A rejected row may dispute a practice but never give its location to an accepted row. Applying
 * that can only reject more rows, so this repeats until no further row is rejected.
 */
const decideMaster = (
  staged: StagedImport,
  known: KnownRecords,
  rejectedRows: ReadonlySet<number> = new Set(),
): {
  decide: (values: Prospect) => RowDecision;
  decided: ReturnType<typeof decideBySourceId<Prospect>>;
} => {
  const decide = createProspectDecider(staged.master, known, rejectedRows);
  const decided = decideBySourceId(
    "master",
    staged.master,
    staged.issues,
    (values) => decide(values).reasons,
  );
  return decided.rejected.length === rejectedRows.size
    ? { decide, decided }
    : decideMaster(
        staged,
        known,
        new Set(decided.rejected.map(({ row }) => row)),
      );
};

/**
 * A Do Not Contact without its unreviewed text may be written only if the CRM accepts
 * it and another one that has all its text. Otherwise the import accepts nobody.
 */
const isMissingSuppression = (
  { master, issues }: StagedImport,
  accepted: readonly { row: number; sourceId: string; values: Prospect }[],
) => {
  const partialRows = new Set(
    issues.flatMap((issue) =>
      issue.code === "unreviewed_text_removed" ? [issue.row] : [],
    ),
  );
  if (partialRows.size === 0) return false;
  const acceptedIds = new Set<string | null>(
    accepted.map(({ sourceId }) => sourceId),
  );
  const areAccepted = master
    .filter(({ row }) => partialRows.has(row))
    .every(({ values }) => acceptedIds.has(values.sourceId));
  const hasOtherYes = accepted.some(
    ({ row, values }) => values.doNotContact === true && !partialRows.has(row),
  );
  return !areAccepted || !hasOtherYes;
};

/**
 * Decides which contact and account each staged row belongs to. It writes nothing.
 * Rejections hold only the sheet, row number, source ID and reason codes.
 */
export const resolveImport = (staged: StagedImport, known: KnownRecords) => {
  assertComplete(staged.issues);
  const { decide, decided } = decideMaster(staged, known);
  const master = isMissingSuppression(staged, decided.accepted)
    ? {
        accepted: [],
        rejected: sortRejections([
          ...decided.rejected,
          ...decided.accepted.map(({ row, sourceId }): Rejection => ({
            sheet: "master",
            row,
            sourceId,
            reasons: ["quarantined_prospect"],
          })),
        ]),
      }
    : decided;
  const prospects = master.accepted.map(({ row, sourceId, values }) => ({
    row,
    sourceId,
    ...decide(values),
  }));

  const stagedIds = new Set(staged.master.map(({ values }) => values.sourceId));
  const acceptedIds = new Set(prospects.map(({ sourceId }) => sourceId));
  const working = decideBySourceId(
    "working",
    staged.working,
    staged.issues,
    ({ sourceId }) => {
      if (sourceId === null || acceptedIds.has(sourceId)) return [];
      return stagedIds.has(sourceId)
        ? ["quarantined_prospect"]
        : ["unmatched_source_id"];
    },
  );

  const accounts = prospects.flatMap(({ practice, rcmFirm }) =>
    [practice, rcmFirm].filter((account) => account !== null),
  );
  const rcmLinks = prospects.flatMap(({ practice, rcmFirm }) =>
    practice && rcmFirm
      ? [{ rcmFirm: rcmFirm.key, practice: practice.key }]
      : [],
  );
  const rejected = [...master.rejected, ...working.rejected];

  return {
    accepted: prospects.map(
      ({ row, sourceId, contactId, matchedBy, practice, rcmFirm }) => ({
        row,
        sourceId,
        contactId,
        matchedBy,
        practice: practice?.key ?? null,
        rcmFirm: rcmFirm?.key ?? null,
      }),
    ),
    accounts: sortUnique(accounts, ({ key }) => key),
    rcmLinks: sortUnique(rcmLinks, (link) => JSON.stringify(link)),
    working: working.accepted.map(({ row, sourceId, values }) => ({
      row,
      sourceId,
      workingPriority: values.workingPriority,
    })),
    rejected,
    counts: {
      master: {
        accepted: master.accepted.length,
        rejected: master.rejected.length,
      },
      working: {
        accepted: working.accepted.length,
        rejected: working.rejected.length,
      },
      rejectedByReason: Object.fromEntries(
        REASONS.map((reason) => [
          reason,
          rejected.filter(({ reasons }) => reasons.includes(reason)).length,
        ]),
      ) as Record<Reason, number>,
    },
  };
};

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const IDENT = String.raw`(?:"[^"]+"|[A-Za-z_][\w$]*)`;
const QUALIFIED = String.raw`(?:${IDENT}\.)?${IDENT}`;

const CREATE_TABLE = new RegExp(
  String.raw`create\s+table\s+(?:if\s+not\s+exists\s+)?(${QUALIFIED})`,
  "gi",
);
const DROP_TABLE = new RegExp(
  String.raw`drop\s+table\s+(?:if\s+exists\s+)?(${QUALIFIED})`,
  "gi",
);
const RENAME_TABLE = new RegExp(
  String.raw`alter\s+table\s+(?:if\s+exists\s+)?(${QUALIFIED})\s+rename\s+to\s+(${IDENT})`,
  "gi",
);
const CREATE_VIEW = new RegExp(
  String.raw`create\s+(?:or\s+replace\s+)?view\s+(${QUALIFIED})`,
  "gi",
);
const DROP_VIEW = new RegExp(
  String.raw`drop\s+view\s+(?:if\s+exists\s+)?(${QUALIFIED})`,
  "gi",
);
const CREATE_FUNCTION = new RegExp(
  String.raw`create\s+(?:or\s+replace\s+)?function\s+(${QUALIFIED})\s*\(`,
  "gi",
);
const FUNCTION_RETURN = new RegExp(
  String.raw`\breturns\s+(?:setof\s+)?(${QUALIFIED})`,
  "i",
);
const DROP_FUNCTION = new RegExp(
  String.raw`drop\s+function\s+(?:if\s+exists\s+)?(${QUALIFIED})`,
  "gi",
);
const CREATE_POLICY = new RegExp(
  String.raw`create\s+policy\s+("[^"]+"|${IDENT})\s+on\s+(${QUALIFIED})`,
  "gi",
);
const DROP_POLICY = new RegExp(
  String.raw`drop\s+policy\s+(?:if\s+exists\s+)?("[^"]+"|${IDENT})\s+on\s+(${QUALIFIED})`,
  "gi",
);

const normalize = (name: string) => {
  const cleaned = name.replaceAll('"', "").toLowerCase();
  return cleaned.includes(".") ? cleaned : `public.${cleaned}`;
};

const policyKey = (name: string, table: string) =>
  `${name.replaceAll('"', "")} on ${normalize(table)}`;

const collect = (sql: string, pattern: RegExp) => {
  const names: string[] = [];
  for (const match of sql.matchAll(pattern)) names.push(match[1]);
  return names;
};

const readSqlDir = (dir: string) =>
  readdirSync(dir)
    .filter((name) => name.endsWith(".sql"))
    .sort()
    .map((name) => ({
      name,
      sql: readFileSync(path.join(dir, name), "utf8"),
    }));

type Live = Map<string, string>;

const applyCreatesAndDrops = (
  live: Live,
  sql: string,
  file: string,
  create: RegExp,
  drop: RegExp,
  keyOf: (match: string) => string,
) => {
  for (const name of collect(sql, drop)) live.delete(keyOf(name));
  for (const name of collect(sql, create)) live.set(keyOf(name), file);
};

export const schemaInventoryProblems = (
  migrationsDir: string,
  schemasDir: string,
): string[] => {
  const tables: Live = new Map();
  const views: Live = new Map();
  const functions: Live = new Map();
  const policies: Live = new Map();

  for (const { name, sql } of readSqlDir(migrationsDir)) {
    applyCreatesAndDrops(
      tables,
      sql,
      name,
      CREATE_TABLE,
      DROP_TABLE,
      normalize,
    );
    applyCreatesAndDrops(views, sql, name, CREATE_VIEW, DROP_VIEW, normalize);
    applyCreatesAndDrops(
      functions,
      sql,
      name,
      CREATE_FUNCTION,
      DROP_FUNCTION,
      normalize,
    );
    for (const match of sql.matchAll(DROP_POLICY)) {
      policies.delete(policyKey(match[1], match[2]));
    }
    for (const match of sql.matchAll(CREATE_POLICY)) {
      policies.set(policyKey(match[1], match[2]), name);
    }
    for (const match of sql.matchAll(RENAME_TABLE)) {
      const from = normalize(match[1]);
      const renamed = match[2].replaceAll('"', "");
      const to = normalize(
        from.includes(".") ? `${from.split(".")[0]}.${renamed}` : renamed,
      );
      if (tables.has(from)) {
        tables.set(to, tables.get(from) ?? name);
        tables.delete(from);
      }
      for (const [key, file] of [...policies.entries()]) {
        const suffix = ` on ${from}`;
        if (!key.endsWith(suffix)) continue;
        policies.delete(key);
        policies.set(`${key.slice(0, -suffix.length)} on ${to}`, file);
      }
    }
  }

  const schemaSql = readSqlDir(schemasDir)
    .map(({ sql }) => sql)
    .join("\n");
  const schemaTables = new Set(collect(schemaSql, CREATE_TABLE).map(normalize));
  const schemaViews = new Set(collect(schemaSql, CREATE_VIEW).map(normalize));
  const schemaFunctions = new Set(
    collect(schemaSql, CREATE_FUNCTION).map(normalize),
  );
  const schemaPolicies = new Set(
    [...schemaSql.matchAll(CREATE_POLICY)].map((match) =>
      policyKey(match[1], match[2]),
    ),
  );

  const problems: string[] = [];
  const missing = (
    kind: string,
    live: Live,
    declared: Set<string>,
    schemaFile: string,
  ) => {
    for (const [name, file] of [...live.entries()].sort()) {
      if (declared.has(name) || name.startsWith("pg_temp.")) continue;
      problems.push(
        `Declare ${kind} ${name} in supabase/schemas/${schemaFile}. Last created in supabase/migrations/${file}.`,
      );
    }
  };

  missing("table", tables, schemaTables, "01_tables.sql");
  missing("view", views, schemaViews, "03_views.sql");
  missing("function", functions, schemaFunctions, "02_functions.sql");
  missing("policy", policies, schemaPolicies, "05_policies.sql");
  problems.push(...viewReturnOrderProblems(schemasDir, schemaViews));
  return problems;
};

const viewReturnOrderProblems = (
  schemasDir: string,
  schemaViews: Set<string>,
): string[] => {
  const createdViews = new Set<string>();
  const problems: string[] = [];

  for (const { sql } of readSqlDir(schemasDir)) {
    const events: {
      index: number;
      kind: "view" | "function";
      name: string;
      returns?: string;
    }[] = [];
    for (const match of sql.matchAll(CREATE_VIEW)) {
      events.push({
        index: match.index ?? 0,
        kind: "view",
        name: normalize(match[1]),
      });
    }
    for (const match of sql.matchAll(CREATE_FUNCTION)) {
      const start = match.index ?? 0;
      const header = sql.slice(start, start + 800);
      const returned = header.match(FUNCTION_RETURN)?.[1];
      events.push({
        index: start,
        kind: "function",
        name: normalize(match[1]),
        returns: returned ? normalize(returned) : undefined,
      });
    }
    events.sort((left, right) => left.index - right.index);
    for (const event of events) {
      if (event.kind === "view") {
        createdViews.add(event.name);
        continue;
      }
      if (
        event.returns &&
        schemaViews.has(event.returns) &&
        !createdViews.has(event.returns)
      ) {
        problems.push(
          `Create view ${event.returns} before function ${event.name}. supabase/schemas files load in filename order, and the function returns that view.`,
        );
      }
    }
  }

  return problems;
};

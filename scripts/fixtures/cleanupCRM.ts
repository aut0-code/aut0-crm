// Previews the cleanup of one named fixture run in a local Supabase stack and
// refuses a run whose rows cannot be told apart from other records. Writes nothing.
//
//   node scripts/fixtures/cleanupCRM.ts <run-id>
//   sh scripts/check-local-crm.sh node scripts/fixtures/cleanupCRM.ts <run-id>
//
// VITE_SUPABASE_URL picks the stack by its API URL (default: lane slot 0). Only a
// loopback URL is accepted.
//
// Prints KEY=value evidence. Exit codes:
//   0  the run can be cleaned up, or is already clear
//   1  the database refused the preview or is unreachable
//   2  bad usage: run id or API URL
//   4  refused: the evidence counts the unsafe rows, stderr names their tables

import { execFileSync } from "node:child_process";
import path from "node:path";
import { type Connection, identitiesOf, localDatabaseUrl } from "./seedCRM.ts";

interface PlannedTable<Name extends string = string> {
  table: Name;
  keySql: string;
  ownedSql: (runId: string) => string;
}

const isMarked = (runId: string) => `fixture_run_id = '${runId}'`;

const marked = <Name extends string>(
  table: Name,
  keySql = "id::text",
): PlannedTable<Name> => ({ table, keySql, ownedSql: isMarked });

const compositeKey = (...columns: string[]) =>
  `jsonb_build_array(${columns.join(", ")})::text`;

const ownedByEveryParent = <Name extends string>(
  table: Name,
  keySql: string,
  parents: Record<string, string>,
): PlannedTable<Name> => ({
  table,
  keySql,
  ownedSql: (runId) => {
    const columns = Object.keys(parents);
    return [
      `num_nonnulls(${columns.join(", ")}) > 0`,
      ...columns.map(
        (column) =>
          `(${column} is null or ${column} in (select id from ${parents[column]} where ${isMarked(runId)}))`,
      ),
    ].join(" and ");
  },
});

const accountRow = <Name extends string>(
  table: Name,
  userColumn: string,
): PlannedTable<Name> => ({
  table,
  keySql: `${userColumn}::text`,
  ownedSql: (runId) =>
    `${userColumn} in (select user_id from public.sales where ${isMarked(runId)})`,
});

/** Every table that cleanup covers, children before their parents. */
export const RUN_TABLES = [
  marked("public.crm_delivery_attempts"),
  marked("public.crm_outreach_approval_decisions"),
  marked("public.crm_outreach_draft_recipients"),
  marked("public.crm_outreach_draft_revisions"),
  marked("public.crm_outreach_drafts"),
  marked(
    "crm_private.gmail_message_copies",
    compositeKey("source_event_id", "copy_key"),
  ),
  marked(
    "crm_private.gmail_held_participants",
    compositeKey("source_event_id", "contact_id", "sales_id"),
  ),
  ownedByEveryParent(
    "public.crm_activity_participants",
    compositeKey("event_id", "contact_id", "sales_id"),
    {
      event_id: "public.crm_activity_events",
      contact_id: "public.contacts",
      sales_id: "public.sales",
    },
  ),
  marked("public.crm_activity_events"),
  marked("public.tasks"),
  marked("public.deal_notes"),
  marked("public.deals"),
  marked("public.contact_notes"),
  ownedByEveryParent("public.contact_research_edits", "contact_id::text", {
    contact_id: "public.contacts",
  }),
  ownedByEveryParent("public.contact_research_snapshots", "id::text", {
    contact_source_id: "public.contact_sources",
  }),
  ownedByEveryParent("public.contact_restrictions", "id::text", {
    contact_id: "public.contacts",
  }),
  ownedByEveryParent("public.contact_channels", "id::text", {
    contact_id: "public.contacts",
    company_id: "public.companies",
  }),
  ownedByEveryParent(
    "public.contact_company_memberships",
    compositeKey("contact_id", "company_id"),
    { contact_id: "public.contacts", company_id: "public.companies" },
  ),
  ownedByEveryParent(
    "public.contact_identifiers",
    compositeKey("contact_id", "type", "value"),
    { contact_id: "public.contacts" },
  ),
  ownedByEveryParent(
    "public.crm_import_batch_rows",
    compositeKey("batch_id", "sheet", "source_id"),
    {
      batch_id: "public.crm_import_batches",
      contact_source_id: "public.contact_sources",
    },
  ),
  marked("public.contact_sources"),
  marked("public.contacts"),
  ownedByEveryParent(
    "public.rcm_practice_links",
    compositeKey("rcm_company_id", "practice_company_id"),
    {
      rcm_company_id: "public.companies",
      practice_company_id: "public.companies",
    },
  ),
  marked("public.companies"),
  marked("public.tags"),
  marked("public.crm_import_batches"),
  marked("public.sales"),
  accountRow("public.user_invitations", "user_id"),
  { ...accountRow("auth.identities", "user_id"), keySql: "id::text" },
  accountRow("auth.users", "id"),
  {
    table: "public.fixture_runs",
    keySql: "run_id",
    ownedSql: (runId: string) => `run_id = '${runId}'`,
  },
] as const satisfies readonly PlannedTable[];

export type RunTable = (typeof RUN_TABLES)[number]["table"];

const REFUSAL_CODES = [
  "missing_marker",
  "uncertain_ownership",
  "cross_run_reference",
] as const;
type RefusalCode = (typeof REFUSAL_CODES)[number];

interface Refusal {
  code: RefusalCode;
  table: string;
  count: number;
}

export interface Preview {
  runId: string;
  status: "present" | "already_clear";
  digest: string;
  counts: Record<RunTable, number>;
  owned: Record<RunTable, string[]>;
  refusals: Refusal[];
}

interface ForeignKey {
  child: string;
  parent: string;
  isCascade: boolean;
  columns: [quotedChild: string, quotedParent: string][];
}

interface Catalog {
  foreignKeys: ForeignKey[];
  markedTables: string[];
}

interface Edge {
  child: string;
  parent: string;
  joinSql: string;
  isCascade: boolean;
}

class UsageError extends Error {}

const DEFAULT_API_URL = "http://127.0.0.1:54341";
const REPOSITORY = path.resolve(import.meta.dirname, "../..");
const RUN_ID = /^(?=.{3,40}$)[a-z0-9]+(-[a-z0-9]+)*$/;
const EXIT_REFUSED = 4;

const APPEND_ONLY_AUDIT_TABLE = "public.crm_audit_events";

// References between planned tables that have no foreign key for the catalog to list.
const UNCONSTRAINED_EDGES: Edge[] = [
  ["public.deals", "any(child.contact_ids)", "public.contacts"],
  ["public.contacts", "any(child.tags)", "public.tags"],
  ["public.tasks", "child.sales_id", "public.sales"],
  ["public.crm_activity_events", "child.actor_sales_id", "public.sales"],
  ["public.crm_outreach_drafts", "child.created_by_sales_id", "public.sales"],
  [
    "public.crm_outreach_draft_revisions",
    "child.actor_sales_id",
    "public.sales",
  ],
  [
    "public.crm_outreach_approval_decisions",
    "child.decider_sales_id",
    "public.sales",
  ],
  [
    "public.crm_outreach_approval_decisions",
    "child.decider_user_id",
    "auth.users",
  ],
  [
    "public.crm_outreach_draft_recipients",
    "child.contact_id",
    "public.contacts",
  ],
  [
    "public.crm_outreach_draft_recipients",
    "child.company_id",
    "public.companies",
  ],
  ["public.crm_outreach_draft_recipients", "child.deal_id", "public.deals"],
  ["public.contact_restrictions", "child.restricted_by", "auth.users"],
].map(([child, reference, parent]) => ({
  child,
  parent,
  joinSql: `parent.id = ${reference}`,
  isCascade: false,
}));

const CATALOG_STATEMENT = `
select jsonb_build_object(
  'foreignKeys', (
    select coalesce(jsonb_agg(jsonb_build_object(
      'child', format('%I.%I', child_schema.nspname, child.relname),
      'parent', format('%I.%I', parent_schema.nspname, parent.relname),
      'isCascade', key.confdeltype = 'c',
      'columns', (
        select jsonb_agg(
          jsonb_build_array(quote_ident(child_column.attname), quote_ident(parent_column.attname))
          order by pair.position
        )
        from unnest(key.conkey, key.confkey) with ordinality as pair(child_number, parent_number, position)
        join pg_catalog.pg_attribute child_column
          on child_column.attrelid = key.conrelid and child_column.attnum = pair.child_number
        join pg_catalog.pg_attribute parent_column
          on parent_column.attrelid = key.confrelid and parent_column.attnum = pair.parent_number
      )
    )), '[]')
    from pg_catalog.pg_constraint key
    join pg_catalog.pg_class child on child.oid = key.conrelid
    join pg_catalog.pg_namespace child_schema on child_schema.oid = child.relnamespace
    join pg_catalog.pg_class parent on parent.oid = key.confrelid
    join pg_catalog.pg_namespace parent_schema on parent_schema.oid = parent.relnamespace
    where key.contype = 'f'
  ),
  'markedTables', (
    select coalesce(jsonb_agg(format('%I.%I', schema.nspname, marked.relname)), '[]')
    from pg_catalog.pg_attribute marker
    join pg_catalog.pg_class marked on marked.oid = marker.attrelid
    join pg_catalog.pg_namespace schema on schema.oid = marked.relnamespace
    where marker.attname = 'fixture_run_id' and not marker.attisdropped and marked.relkind in ('r', 'p')
  )
) as catalog`;

const PLANNED = new Set<string>(RUN_TABLES.map(({ table }) => table));

// Supabase Auth adds tables such as sessions in its own releases.
const isUnplannedAuthTable = ({ child, parent }: ForeignKey) =>
  child.startsWith("auth.") && parent === "auth.users" && !PLANNED.has(child);

const joinSqlOf = ({ columns }: ForeignKey) =>
  columns.map(([from, to]) => `child.${from} = parent.${to}`).join(" and ");

const findDrift = ({ foreignKeys, markedTables }: Catalog): Refusal[] => {
  const unplanned = [
    ...foreignKeys
      .filter((key) => PLANNED.has(key.parent) && !isUnplannedAuthTable(key))
      .map(({ child }) => child),
    ...markedTables.filter((table) => table !== APPEND_ONLY_AUDIT_TABLE),
  ].filter((table) => !PLANNED.has(table));
  return [...new Set(unplanned)].map((table) => ({
    code: "uncertain_ownership",
    table,
    count: unplanned.filter((name) => name === table).length,
  }));
};

const edgesOf = ({ foreignKeys }: Catalog): Edge[] => [
  ...foreignKeys
    .filter(({ child, parent }) => PLANNED.has(child) && PLANNED.has(parent))
    .map((key) => ({ ...key, joinSql: joinSqlOf(key) })),
  ...UNCONSTRAINED_EDGES,
];

const refusalQueries = (runId: string, catalog: Catalog) => {
  const identities = identitiesOf(runId);
  const userIds = identities.map(({ userId }) => `'${userId}'`).join(", ");
  const inRunDomain = `lower(email::text) like '%@${runId}.example.invalid'`;
  const markedTables = catalog.markedTables.filter((table) =>
    PLANNED.has(table),
  );
  const refuse = (code: RefusalCode, table: string, condition: string) =>
    `select '${code}', '${table}', row_ref from "${table}" where ${condition}`;

  const unlabelledAccounts = [
    ["auth.users", "id"],
    ["public.sales", "user_id"],
  ].map(([table, userColumn]) =>
    refuse(
      "missing_marker",
      table,
      `not is_owned and (${userColumn} in (${userIds}) or ${inRunDomain})`,
    ),
  );
  const rowsWithoutRun = markedTables.map((table) =>
    refuse(
      "missing_marker",
      table,
      `is_owned and not exists (select 1 from public.fixture_runs where run_id = '${runId}')`,
    ),
  );
  const foreignMembers = refuse(
    "uncertain_ownership",
    "public.sales",
    `is_owned and (administrator or user_id not in (${userIds}) or not ${inRunDomain})`,
  );
  const sharedFiles = ["public.contact_notes", "public.deal_notes"].map(
    (table) =>
      refuse(
        "uncertain_ownership",
        table,
        "is_owned and cardinality(attachments) > 0",
      ),
  );
  const keptAuthRows = catalog.foreignKeys
    .filter((key) => isUnplannedAuthTable(key) && !key.isCascade)
    .map(
      (key) => `select 'uncertain_ownership', '${key.child}', child.ctid
        from ${key.child} child join "auth.users" parent on ${joinSqlOf(key)}
        where parent.is_owned`,
    );
  const halfOwnedEdges = edgesOf(catalog).map(
    ({ child, parent, joinSql, isCascade }) => {
      const isUnlabelledChild =
        isCascade && markedTables.includes(child)
          ? "parent.is_owned and child.fixture_run_id is null"
          : "false";
      return `select case when ${isUnlabelledChild} then 'missing_marker' else 'cross_run_reference' end, '${child}', child.row_ref
        from "${child}" child join "${parent}" parent on ${joinSql}
        where child.is_owned <> parent.is_owned`;
    },
  );
  return [
    ...unlabelledAccounts,
    ...rowsWithoutRun,
    foreignMembers,
    ...sharedFiles,
    ...keptAuthRows,
    ...halfOwnedEdges,
  ];
};

const previewStatement = (runId: string, catalog: Catalog) => `
with
  ${RUN_TABLES.map(
    ({ table, ownedSql }) =>
      `"${table}" as (select *, ctid as row_ref, (${ownedSql(runId)}) is true as is_owned from ${table})`,
  ).join(",\n  ")},
  owned(position, name, keys) as (
    ${RUN_TABLES.map(
      ({ table, keySql }, position) =>
        `select ${position}, '${table}', coalesce(jsonb_agg(${keySql} order by ${keySql} collate "C"), '[]') from "${table}" where is_owned`,
    ).join("\n    union all ")}
  ),
  refused(code, name, row_ref) as (
    ${refusalQueries(runId, catalog).join("\n    union all ")}
  ),
  refusal as (
    select code, name, count(distinct row_ref) as total from refused group by code, name
  )
select jsonb_build_object(
  'digest', (
    select encode(sha256(convert_to(jsonb_build_array(
      'aut0-cleanup-v1', '${runId}', jsonb_agg(jsonb_build_array(name, keys) order by position)
    )::text, 'UTF8')), 'hex')
    from owned
  ),
  'owned', (select jsonb_object_agg(name, keys) from owned),
  'refusals', (
    select coalesce(jsonb_agg(
      jsonb_build_object('code', code, 'table', name, 'count', total) order by code, name
    ), '[]')
    from refusal
  )
) as preview`;

/** Lists what cleaning up the run would remove, and every reason to refuse it. */
export const previewCleanup = async (
  connection: Connection,
  runId: string,
): Promise<Preview> => {
  if (!RUN_ID.test(runId))
    throw new UsageError(
      "Run id must be 3 to 40 lowercase letters, digits and single hyphens.",
    );
  const [{ catalog }] = (await connection.query(CATALOG_STATEMENT)).rows as [
    { catalog: Catalog },
  ];
  const [{ preview }] = (
    await connection.query(previewStatement(runId, catalog))
  ).rows as [{ preview: Pick<Preview, "digest" | "owned" | "refusals"> }];

  const refusals = [...findDrift(catalog), ...preview.refusals];
  const counts = Object.fromEntries(
    RUN_TABLES.map(({ table }) => [table, preview.owned[table].length]),
  ) as Record<RunTable, number>;
  const isClear =
    !refusals.length && Object.values(counts).every((count) => count === 0);
  return {
    runId,
    status: isClear ? "already_clear" : "present",
    digest: preview.digest,
    counts,
    owned: preview.owned,
    refusals,
  };
};

// The CLI reports a refused statement as JSON on stdout.
const describeCliFailure = (output: unknown) => {
  try {
    return String(JSON.parse(String(output)).error.message);
  } catch {
    return "the Supabase CLI failed";
  }
};

const runSupabaseQuery = (databaseUrl: string, sql: string) => {
  try {
    return execFileSync(
      "npx",
      [
        "--no-install",
        "supabase",
        "db",
        "query",
        "--db-url",
        databaseUrl,
        "--output-format",
        "json",
        sql,
      ],
      {
        cwd: REPOSITORY,
        encoding: "utf8",
        env: {
          ...process.env,
          SUPABASE_NO_UPDATE_NOTIFIER: "1",
          SUPABASE_TELEMETRY_DISABLED: "1",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
  } catch (error) {
    // The original message quotes the whole statement.
    throw new Error(describeCliFailure((error as { stdout?: unknown }).stdout));
  }
};

const connectWithSupabaseCli = (databaseUrl: string): Connection => ({
  query: async (sql) => {
    const result = JSON.parse(runSupabaseQuery(databaseUrl, sql));
    return { rows: Array.isArray(result) ? result : result.rows };
  },
});

const readRevision = () =>
  execFileSync("git", ["describe", "--always", "--dirty", "--exclude=*"], {
    cwd: REPOSITORY,
    encoding: "utf8",
  }).trim();

const readDatabaseUrl = () => {
  try {
    return localDatabaseUrl(process.env.VITE_SUPABASE_URL || DEFAULT_API_URL);
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
};

const print = (evidence: Record<string, unknown>) =>
  process.stdout.write(
    Object.entries(evidence)
      .map(([key, value]) => `cleanup_${key}=${value}\n`)
      .join(""),
  );

const toEvidence = ({ runId, status, digest, counts, refusals }: Preview) => ({
  result: refusals.length ? "REFUSED" : "PREVIEW",
  mode: "preview",
  run_id: runId,
  revision: readRevision(),
  status,
  digest,
  ...Object.fromEntries(
    Object.entries(counts).map(([table, count]) => [
      `count_${table.replace("public.", "").replace(".", "_")}`,
      count,
    ]),
  ),
  ...Object.fromEntries(
    REFUSAL_CODES.map((code) => [
      `refusal_${code}`,
      refusals
        .filter((refusal) => refusal.code === code)
        .reduce((total, { count }) => total + count, 0),
    ]),
  ),
});

export const main = async (
  [runId, ...rest]: string[],
  connect: (databaseUrl: string) => Connection = connectWithSupabaseCli,
): Promise<number> => {
  try {
    if (!runId || rest.length)
      throw new UsageError(
        "Usage: node scripts/fixtures/cleanupCRM.ts <run-id>",
      );
    const preview = await previewCleanup(connect(readDatabaseUrl()), runId);
    print(toEvidence(preview));
    for (const { code, table, count } of preview.refusals)
      console.error(`${code}: ${table} (${count})`);
    return preview.refusals.length ? EXIT_REFUSED : 0;
  } catch (error) {
    print({ result: "FAIL" });
    console.error(error instanceof Error ? error.message : error);
    return error instanceof UsageError ? 2 : 1;
  }
};

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));

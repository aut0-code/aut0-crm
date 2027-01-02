// Previews the cleanup of one named fixture run in a local Supabase stack, or
// clears it, and refuses a run whose rows cannot be told apart from other records.
//
//   node scripts/fixtures/cleanupCRM.ts <run-id>
//   node scripts/fixtures/cleanupCRM.ts <run-id> --confirm <digest>
//   sh scripts/check-local-crm.sh node scripts/fixtures/cleanupCRM.ts <run-id>
//
// The first form writes nothing and prints the digest. The second deletes exactly
// the rows behind that digest in one transaction and reads them back. The
// crm_audit_events rows stay, and the correlation id finds the ones it added.
// Sign the run's accounts out first: a session is refused, because no count covers it.
//
// VITE_SUPABASE_URL picks the stack by its API URL (default: lane slot 0). Only a
// loopback URL is accepted.
//
// Prints KEY=value evidence. Exit codes:
//   0  the run can be cleaned up, was cleared, or is already clear
//   1  the database refused a statement or is unreachable, or rows were left behind
//   2  bad usage: run id, digest or API URL
//   3  refused: the run no longer holds the rows behind the digest
//   4  refused: the evidence counts the unsafe rows, stderr names their tables

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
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
  marked("crm_private.calendar_write_requests"),
  marked(
    "crm_private.calendar_meeting_links",
    compositeKey("fixture_run_id", "meeting_key", "account_id"),
  ),
  marked("public.crm_meeting_guests"),
  marked("public.crm_meetings"),
  marked("public.crm_campaign_messages"),
  marked("public.crm_campaign_people"),
  marked("public.crm_campaign_steps"),
  marked("public.crm_campaign_decisions"),
  marked("public.crm_campaign_preparers"),
  marked("public.crm_campaigns"),
  marked("public.crm_delivery_attempts"),
  marked("public.crm_outreach_approval_decisions"),
  marked("public.crm_outreach_draft_recipients"),
  marked("public.crm_outreach_draft_revisions"),
  marked("public.crm_outreach_drafts"),
  marked(
    "crm_private.gmail_message_copies",
    compositeKey("fixture_run_id", "source_event_id", "copy_key"),
  ),
  marked(
    "crm_private.gmail_held_participants",
    compositeKey("fixture_run_id", "source_event_id", "contact_id", "sales_id"),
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
  marked("crm_private.calendar_held_meetings", "item_id::text"),
  marked(
    "crm_private.calendar_guest_lists",
    compositeKey("fixture_run_id", "meeting_key"),
  ),
  marked("public.crm_match_queue"),
  marked("public.crm_activity_events"),
  marked("public.crm_customer_setup_requests"),
  marked("public.crm_customer_setups"),
  marked("public.crm_customers"),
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
  marked("public.crm_google_accounts", "account_id"),
  marked("crm_private.assistant_requests"),
  marked("public.sales"),
  accountRow("public.user_invitations", "user_id"),
  { ...accountRow("auth.identities", "user_id"), keySql: "id::text" },
  accountRow("auth.users", "id"),
  marked("crm_private.aut0_app_simulator"),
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
  "unexpected_count",
] as const;
type RefusalCode = (typeof REFUSAL_CODES)[number];

interface Refusal {
  code: RefusalCode;
  table: string;
  count: number;
}

const describeRefusal = ({ code, table, count }: Refusal) =>
  `${code}: ${table} (${count})`;

export interface Preview {
  runId: string;
  status: "present" | "already_clear";
  digest: string;
  counts: Record<RunTable, number>;
  owned: Record<RunTable, string[]>;
  refusals: Refusal[];
}

export interface Receipt {
  runId: string;
  status: "cleared" | "already_clear";
  digest: string;
  correlationId: string;
  deleted: Record<RunTable, number>;
  remaining: number;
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

export class CleanupRefused extends Error {
  readonly refusals: Refusal[];

  constructor(refusals: Refusal[]) {
    super(refusals.map(describeRefusal).join("\n"));
    this.refusals = refusals;
  }
}

const DEFAULT_API_URL = "http://127.0.0.1:54341";
const REPOSITORY = path.resolve(import.meta.dirname, "../..");
const RUN_ID = /^(?=.{3,40}$)[a-z0-9]+(-[a-z0-9]+)*$/;
const DIGEST = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const EXIT_UNEXPECTED_COUNT = 3;
const EXIT_REFUSED = 4;

const AUDIT_ACTOR_ID = "fixture-cleanup";
const REFUSED_PREFIX = "cleanup_refused";

const DELETE_BLOCKING_TRIGGERS = {
  "public.crm_campaign_decisions": "reject_campaign_record_mutation",
  "public.crm_campaign_preparers": "reject_campaign_record_mutation",
  "public.crm_delivery_attempts": "reject_delivery_attempt_removal",
  "public.crm_outreach_approval_decisions": "reject_outreach_decision_mutation",
  "public.crm_outreach_draft_recipients": "reject_outreach_recipient_mutation",
  "public.crm_outreach_draft_revisions": "reject_outreach_revision_mutation",
  "public.crm_outreach_drafts": "guard_outreach_draft_head",
};

const APPEND_ONLY_AUDIT_TABLE = "public.crm_audit_events";

// References between planned tables that have no foreign key for the catalog to list.
const UNCONSTRAINED_EDGES: Edge[] = [
  ["public.deals", "any(child.contact_ids)", "public.contacts"],
  ["public.contacts", "any(child.tags)", "public.tags"],
  ["public.tasks", "child.sales_id", "public.sales"],
  ["public.crm_activity_events", "child.actor_sales_id", "public.sales"],
  ["public.crm_match_queue", "child.resolved_contact_id", "public.contacts"],
  ["public.crm_match_queue", "child.resolved_company_id", "public.companies"],
  ["public.crm_match_queue", "child.resolved_by_user_id", "auth.users"],
  ["public.crm_match_queue", "child.resolved_by_sales_id", "public.sales"],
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
  ["public.crm_campaign_decisions", "child.decider_sales_id", "public.sales"],
  ["public.crm_campaign_decisions", "child.decider_user_id", "auth.users"],
  ["public.crm_campaign_preparers", "child.sales_id", "public.sales"],
]
  .map(([child, reference, parent]) => ({
    child,
    parent,
    joinSql: `parent.id = ${reference}`,
    isCascade: false,
  }))
  .concat({
    child: "public.crm_campaigns",
    parent: "public.crm_google_accounts",
    joinSql: "parent.account_id = any(child.sending_account_ids)",
    isCascade: false,
  });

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
    ) order by key.oid), '[]')
    from pg_catalog.pg_constraint key
    join pg_catalog.pg_class child on child.oid = key.conrelid
    join pg_catalog.pg_namespace child_schema on child_schema.oid = child.relnamespace
    join pg_catalog.pg_class parent on parent.oid = key.confrelid
    join pg_catalog.pg_namespace parent_schema on parent_schema.oid = parent.relnamespace
    where key.contype = 'f'
  ),
  'markedTables', (
    select coalesce(jsonb_agg(format('%I.%I', schema.nspname, marked.relname) order by marked.oid), '[]')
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
  const isSeededAccount = (userColumn: string, emailSql: string) =>
    `(${userColumn}::text, lower(${emailSql})) in (${identities
      .map(({ userId, email }) => `('${userId}', '${email}')`)
      .join(", ")})`;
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
  const foreignAccounts = [
    [
      "public.sales",
      `is_owned and (not administrator and ${isSeededAccount("user_id", "email::text")}) is not true`,
    ],
    [
      "auth.users",
      `is_owned and (${isSeededAccount("id", "email::text")}) is not true`,
    ],
    [
      "auth.identities",
      `case when is_owned
        then (provider = 'email' and provider_id = user_id::text and identity_data ->> 'sub' = user_id::text
          and ${isSeededAccount("user_id", "identity_data ->> 'email'")}) is not true
        else provider_id in (${userIds}) or identity_data ->> 'sub' in (${userIds}) end`,
    ],
  ].map(([table, condition]) =>
    refuse("uncertain_ownership", table, condition),
  );
  const sharedFiles = ["public.contact_notes", "public.deal_notes"].map(
    (table) =>
      refuse(
        "uncertain_ownership",
        table,
        "is_owned and cardinality(attachments) > 0",
      ),
  );
  // Deleting the account would delete or detach these rows, and no count or receipt lists them.
  const uncountedAuthRows = catalog.foreignKeys
    .filter(isUnplannedAuthTable)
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
    ...foreignAccounts,
    ...sharedFiles,
    ...uncountedAuthRows,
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

const inspectRun = async (
  connection: Connection,
  runId: string,
): Promise<{ preview: Preview; catalog: Catalog }> => {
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
    catalog,
    preview: {
      runId,
      status: isClear ? "already_clear" : "present",
      digest: preview.digest,
      counts,
      owned: preview.owned,
      refusals,
    },
  };
};

/** Lists what cleaning up the run would remove, and every reason to refuse it. */
export const previewCleanup = async (
  connection: Connection,
  runId: string,
): Promise<Preview> => (await inspectRun(connection, runId)).preview;

const toLiteral = (value: unknown) =>
  `'${JSON.stringify(value).replaceAll("'", "''")}'`;

const hasKeyIn = (keySql: string, keysSql: string) =>
  `${keySql} = any (array(select jsonb_array_elements_text(${keysSql})))`;

const sumOf = (counts: Record<string, number>) =>
  Object.values(counts).reduce((total, count) => total + count, 0);

const refuseSql = (refusalsSql: string) =>
  `raise exception using message = '${REFUSED_PREFIX} ' || (${refusalsSql})::text;`;

const refusalSql = (code: RefusalCode, table: string, countSql: string) =>
  refuseSql(
    `jsonb_build_array(jsonb_build_object('code', '${code}', 'table', '${table}', 'count', ${countSql}))`,
  );

const setTriggers = (state: "disable" | "enable") =>
  Object.entries(DELETE_BLOCKING_TRIGGERS)
    .map(
      ([table, trigger]) => `alter table ${table} ${state} trigger ${trigger};`,
    )
    .join("\n  ");

// Deletes by captured key: once the sales rows are gone, no predicate can tell
// which accounts belonged to the run.
const deleteCapturedSql = ({ table, keySql }: PlannedTable) => {
  const keys = `v_preview -> 'owned' -> '${table}'`;
  const kept = `jsonb_array_length(${keys}) - v_deleted`;
  return `
  delete from ${table} where ${hasKeyIn(keySql, keys)};
  get diagnostics v_deleted = row_count;
  if ${kept} <> 0 then
    ${refusalSql("unexpected_count", table, kept)}
  end if;`;
};

const clearStatement = (
  { runId, digest }: Preview,
  catalog: Catalog,
  correlationId: string,
) => `
do $cleanup$
declare
  v_preview jsonb;
  v_deleted bigint;
begin
  -- Exclusive also blocks the foreign key checks of new rows in tables that are not listed, such as auth.sessions.
  lock table ${RUN_TABLES.map(({ table }) => table).join(", ")} in exclusive mode;

  if (${CATALOG_STATEMENT}) is distinct from ${toLiteral(catalog)}::jsonb then
    ${refusalSql("uncertain_ownership", "database schema", "1")}
  end if;
  v_preview := (${previewStatement(runId, catalog)});
  if v_preview -> 'refusals' is distinct from '[]' then
    ${refuseSql("v_preview -> 'refusals'")}
  end if;
  if v_preview ->> 'digest' is distinct from '${digest}' then
    ${refusalSql(
      "unexpected_count",
      "whole run",
      "(select sum(jsonb_array_length(value)) from jsonb_each(v_preview -> 'owned'))",
    )}
  end if;

  perform set_config('crm.audit_actor_type', 'system', true),
    set_config('crm.audit_actor_id', '${AUDIT_ACTOR_ID}', true),
    set_config('crm.audit_correlation_id', '${correlationId}', true);

  ${setTriggers("disable")}
  update public.crm_outreach_drafts set current_revision_id = null, current_revision_number = 0
  where ${hasKeyIn("id::text", "v_preview -> 'owned' -> 'public.crm_outreach_drafts'")};
  ${RUN_TABLES.map(deleteCapturedSql).join("\n")}

  ${setTriggers("enable")}
end;
$cleanup$`;

const sendClear = async (connection: Connection, statement: string) => {
  try {
    await connection.query(statement);
  } catch (error) {
    const raised = new RegExp(`${REFUSED_PREFIX} (\\[.*\\])`).exec(
      (error as Error).message,
    );
    throw raised ? new CleanupRefused(JSON.parse(raised[1])) : error;
  }
};

const countRemaining = async (
  connection: Connection,
  owned: Preview["owned"],
) => {
  const counts = RUN_TABLES.map(
    ({ table, keySql }) =>
      `(select count(*) from ${table} where ${hasKeyIn(keySql, `${toLiteral(owned[table])}::jsonb`)})`,
  );
  const [{ remaining }] = (
    await connection.query(`select (${counts.join(" + ")})::int as remaining`)
  ).rows as [{ remaining: number }];
  return remaining;
};

/** Deletes exactly the rows behind a preview's digest in one transaction, then reads them back. */
export const clearRun = async (
  connection: Connection,
  runId: string,
  { digest, correlationId }: { digest: string; correlationId: string },
): Promise<Receipt> => {
  if (!DIGEST.test(digest))
    throw new UsageError("The digest must be the 64 hex digits of a preview.");
  if (!UUID.test(correlationId))
    throw new UsageError("The correlation id must be a lowercase uuid.");

  const { preview, catalog } = await inspectRun(connection, runId);
  const receipt = { runId, digest, correlationId, deleted: preview.counts };
  if (preview.status === "already_clear")
    return { ...receipt, status: "already_clear", remaining: 0 };
  if (preview.refusals.length) throw new CleanupRefused(preview.refusals);
  if (preview.digest !== digest)
    throw new CleanupRefused([
      {
        code: "unexpected_count",
        table: "whole run",
        count: sumOf(preview.counts),
      },
    ]);

  await sendClear(connection, clearStatement(preview, catalog, correlationId));

  const remaining = await countRemaining(connection, preview.owned);
  const { status } = await previewCleanup(connection, runId);
  if (remaining || status !== "already_clear")
    throw new Error(`The run is not clear: ${remaining} deleted rows remain.`);
  return { ...receipt, status: "cleared", remaining };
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
    const output = runSupabaseQuery(databaseUrl, sql);
    // A statement without a result set prints its command tag instead of JSON.
    if (!/^\s*[[{]/.test(output)) return { rows: [] };
    const result = JSON.parse(output);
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

const tableEvidence = (prefix: string, counts: Record<string, number>) =>
  Object.fromEntries(
    Object.entries(counts).map(([table, count]) => [
      `${prefix}_${table.replace("public.", "").replace(".", "_")}`,
      count,
    ]),
  );

const refusalEvidence = (refusals: Refusal[]) =>
  Object.fromEntries(
    REFUSAL_CODES.map((code) => [
      `refusal_${code}`,
      refusals
        .filter((refusal) => refusal.code === code)
        .reduce((total, { count }) => total + count, 0),
    ]),
  );

const reportRefusals = (refusals: Refusal[]) => {
  for (const refusal of refusals) console.error(describeRefusal(refusal));
  return refusals.some(({ code }) => code === "unexpected_count")
    ? EXIT_UNEXPECTED_COUNT
    : EXIT_REFUSED;
};

const runPreview = async (connection: Connection, runId: string) => {
  const { status, digest, counts, refusals } = await previewCleanup(
    connection,
    runId,
  );
  print({
    result: refusals.length ? "REFUSED" : "PREVIEW",
    mode: "preview",
    run_id: runId,
    revision: readRevision(),
    status,
    digest,
    ...tableEvidence("count", counts),
    ...refusalEvidence(refusals),
  });
  return refusals.length ? reportRefusals(refusals) : 0;
};

const runClear = async (
  connection: Connection,
  runId: string,
  digest: string,
) => {
  const correlationId = randomUUID();
  const evidence = {
    mode: "apply",
    run_id: runId,
    revision: readRevision(),
    digest,
    correlation_id: correlationId,
  };
  try {
    const { status, deleted, remaining } = await clearRun(connection, runId, {
      digest,
      correlationId,
    });
    print({
      result: "PASS",
      ...evidence,
      status,
      ...tableEvidence("deleted", deleted),
      remaining_total: remaining,
    });
    return 0;
  } catch (error) {
    if (!(error instanceof CleanupRefused)) throw error;
    print({
      result: "REFUSED",
      ...evidence,
      ...refusalEvidence(error.refusals),
    });
    return reportRefusals(error.refusals);
  }
};

export const main = async (
  [runId, flag, digest, ...rest]: string[],
  connect: (databaseUrl: string) => Connection = connectWithSupabaseCli,
): Promise<number> => {
  try {
    const isClear = flag === "--confirm" && digest !== undefined;
    if (!runId || rest.length || (flag !== undefined && !isClear))
      throw new UsageError(
        "Usage: node scripts/fixtures/cleanupCRM.ts <run-id> [--confirm <digest>]",
      );
    const connection = connect(readDatabaseUrl());
    return isClear
      ? await runClear(connection, runId, digest)
      : await runPreview(connection, runId);
  } catch (error) {
    print({ result: "FAIL" });
    console.error(error instanceof Error ? error.message : error);
    return error instanceof UsageError ? 2 : 1;
  }
};

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));

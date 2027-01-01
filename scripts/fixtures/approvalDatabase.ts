// Vitest browser commands that answer the CRM's PostgREST requests from an
// in-process Postgres with the real migrations, grants and RLS policies.

import type { PGlite } from "@electric-sql/pglite";
import { createTestDatabase } from "../../supabase/functions/mcp/testDatabase.ts";

interface Answer {
  status: number;
  body: unknown;
}

const PREPARER = "00000000-0000-4000-8000-000000003821";
const APPROVER = "00000000-0000-4000-8000-000000003822";

const FIXTURES = `
  alter table auth.users
    add column banned_until timestamptz,
    add column deleted_at timestamptz;
  insert into auth.users (id, email, is_sso_user, raw_user_meta_data, raw_app_meta_data) values
    ('${PREPARER}', 'taylor@example.invalid', true,
      '{"first_name":"Taylor","last_name":"Teammate"}', '{}'),
    ('${APPROVER}', 'avery@example.invalid', true,
      '{"first_name":"Avery","last_name":"Approver"}', '{"crm_role":"approver"}');
  insert into public.contacts (id, first_name, last_name) values
    (3821, 'Jordan', 'Prospect'), (3822, 'Morgan', 'Prospect'),
    (3823, 'Casey', 'Prospect'), (3825, 'Devon', 'Prospect'),
    (3824, 'Maximiliana-Alexandrina', 'Featherstonehaugh-Cholmondeley of the Northern Region');
  insert into public.companies (id, name) values (3820, 'Harborview Office');
`;

const RESET = `
  set session_replication_role = replica;
  update public.crm_outreach_drafts set current_revision_id = null, current_revision_number = 0;
  delete from public.crm_delivery_attempts;
  delete from public.crm_outreach_approval_decisions;
  delete from public.crm_outreach_draft_recipients;
  delete from public.crm_outreach_draft_revisions;
  delete from public.crm_outreach_drafts;
  delete from public.contact_restrictions;
  delete from crm_private.contact_merges;
  insert into public.contacts (id, first_name, last_name) values (3826, 'Riley', 'Duplicate')
  on conflict do nothing;
  reset session_replication_role;
`;

// The statuses PostgREST gives these SQLSTATEs. It answers 400 to the others.
const ERROR_STATUS: Record<string, number> = {
  "23505": 409,
  "40001": 500,
  "42501": 403,
  P0002: 500,
};

const EMBED = /(\w+):(\w+)(?:!inner)?\(([\w,]*)\)/g;
const FILTER = /^(not\.)?(eq|gte|in|is)\.(.*)$/;

let opened: Promise<PGlite> | undefined;

const openDatabase = () => {
  opened ??= createTestDatabase().then(async (database) => {
    await database.exec(FIXTURES);
    return database;
  });
  return opened;
};

const orderAndLimit = (params: URLSearchParams, prefix = "") => {
  const order = params.get(`${prefix}order`)?.replace(/\./g, " ");
  const limit = params.get(`${prefix}limit`);
  return `${order ? `order by ${order}` : ""} ${limit ? `limit ${Number(limit)}` : ""}`;
};

const toSelect = (table: string, params: URLSearchParams) => {
  const values: unknown[] = [];
  const select = params.get("select") ?? "*";
  const columns = select.replace(
    EMBED,
    (_, alias, child, childColumns) =>
      `(select coalesce(jsonb_agg(child), '[]') from (
         select ${childColumns} from public.${child}
         where revision_id = parent.id ${orderAndLimit(params, `${alias}.`)}
       ) as child) as ${alias}`,
  );
  const filters = [...params]
    .filter(([name]) => !/^(select|(\w+\.)?(order|limit))$/.test(name))
    .map(([column, filter]) => {
      const [, alias, childColumn] = column.match(/^(\w+)\.(\w+)$/) ?? [];
      if (alias) {
        const child = select.match(new RegExp(`${alias}:(\\w+)!inner`))?.[1];
        if (!child || !filter.startsWith("eq.")) {
          throw new Error(`Unsupported filter ${column}=${filter}`);
        }
        return `exists (
          select 1 from public.${child}
          where revision_id = parent.id and ${childColumn} = $${values.push(filter.slice(3))}
        )`;
      }
      const [, not = "", operator, operand] = filter.match(FILTER) ?? [];
      if (operator === "is" && operand === "null") {
        return `${column} is ${not && "not"} null`;
      }
      if (operator === "eq" && !not) {
        return `${column} = $${values.push(operand)}`;
      }
      if (operator === "gte" && !not) {
        return `${column} >= $${values.push(operand)}`;
      }
      if (operator === "in" && !not) {
        return `${column} = any($${values.push(operand.slice(1, -1).split(","))})`;
      }
      throw new Error(`Unsupported filter ${column}=${filter}`);
    });
  const where = filters.length ? `where ${filters.join(" and ")}` : "";
  return {
    text: `select ${columns} from public.${table} as parent ${where} ${orderAndLimit(params)}`,
    values,
  };
};

const toCall = (name: string, args: Record<string, unknown>) => ({
  text: `select * from public.${name}(${Object.keys(args)
    .map((arg, index) => `${arg} => $${index + 1}`)
    .join(", ")})`,
  values: Object.values(args).map((value) =>
    typeof value === "object" && value ? JSON.stringify(value) : value,
  ),
});

const requestCrm = async (
  _context: unknown,
  userId: string,
  path: string,
  body: string | null,
): Promise<Answer> => {
  const { pathname, searchParams } = new URL(path, "http://crm.invalid");
  const [, rpc, name] = pathname.match(/^\/rest\/v1\/(rpc\/)?(\w+)$/) ?? [];
  if (!name) throw new Error(`Unexpected request ${path}`);
  const { text, values } = rpc
    ? toCall(name, JSON.parse(body ?? "{}"))
    : toSelect(name, searchParams);
  const database = await openDatabase();
  try {
    return await database.transaction(async (transaction) => {
      await transaction.query(
        `select set_config('request.jwt.claims', jsonb_build_object(
           'sub', id, 'role', 'authenticated', 'app_metadata', raw_app_meta_data
         )::text, true) from auth.users where id = $1`,
        [userId],
      );
      await transaction.exec("set local role authenticated");
      const { rows } = await transaction.query(text, values);
      return { status: 200, body: rows };
    });
  } catch (error) {
    const { code, message, hint } = error as Record<string, string | undefined>;
    if (!code) throw error;
    return {
      status: ERROR_STATUS[code] ?? 400,
      body: { code, message, hint: hint ?? null, details: null },
    };
  }
};

/** Reads as the database owner, so no app code or RLS policy shapes the rows. */
const readSavedRows = async (_context: unknown, query: string) =>
  (await (await openDatabase()).query(query)).rows;

const resetApprovals = async () => {
  await (await openDatabase()).exec(RESET);
};

const restrictContact = async (
  _context: unknown,
  contactId: number,
  reasonCode: string,
) => {
  await (
    await openDatabase()
  ).query(
    "insert into public.contact_restrictions (contact_id, source, reason_code) values ($1, 'manual', $2)",
    [contactId, reasonCode],
  );
};

const resetHeldReplies = async (
  _context: unknown,
  replies: { sourceEventId: string; summary: string }[],
) => {
  const database = await openDatabase();
  await database.exec(
    "delete from public.crm_match_queue; delete from public.crm_activity_events; delete from public.deals;",
  );
  for (const { sourceEventId, summary } of replies) {
    await database.query(
      `insert into public.crm_match_queue (source, source_event_id, channel, direction, occurred_at, summary)
       values ('gmail', $1, 'email', 'inbound', now() - interval '1 hour', $2)`,
      [sourceEventId, summary],
    );
  }
};

export const approvalCommands = {
  requestCrm,
  readSavedRows,
  resetApprovals,
  restrictContact,
  resetHeldReplies,
};

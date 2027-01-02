// Vitest browser commands that answer the CRM's PostgREST requests from an
// in-process Postgres with the real migrations, grants and RLS policies.

import type { PGlite } from "@electric-sql/pglite";
import type { BrowserCommandContext } from "vitest/node";
import { createTestDatabase } from "../../supabase/functions/mcp/testDatabase.ts";

interface Answer {
  status: number;
  body: unknown;
}

const PREPARER = "00000000-0000-4000-8000-000000003821";
const APPROVER = "00000000-0000-4000-8000-000000003822";

const FIXTURES = `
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
  delete from public.crm_google_accounts;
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

type Context = Pick<BrowserCommandContext, "testPath">;

// Test files run in parallel, so each one resets and reads its own database.
const databases = new Map<Context["testPath"], Promise<PGlite>>();

const openDatabase = ({ testPath }: Context) => {
  const opened =
    databases.get(testPath) ??
    createTestDatabase().then(async (database) => {
      await database.exec(FIXTURES);
      return database;
    });
  databases.set(testPath, opened);
  return opened;
};

const orderAndLimit = (params: URLSearchParams, prefix = "") => {
  const order = params.get(`${prefix}order`)?.replace(/\./g, " ");
  const limit = params.get(`${prefix}limit`);
  return `${order ? `order by ${order}` : ""} ${limit ? `limit ${Number(limit)}` : ""}`;
};

const toSelect = (table: string, params: URLSearchParams) => {
  const values: unknown[] = [];
  const toCondition = (column: string, filter: string) => {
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
  };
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
      if (column === "or") {
        const conditions = filter
          .slice(1, -1)
          .split(",")
          .map((condition) => {
            const [, name, rest] = condition.match(/^(\w+)\.(.+)$/) ?? [];
            if (!name) throw new Error(`Unsupported filter or=${filter}`);
            return toCondition(name, rest);
          });
        return `(${conditions.join(" or ")})`;
      }
      return toCondition(column, filter);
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

/** As PostgREST does, answers with the bare value of a function that returns a scalar. */
const toAnswerBody = (name: string, rows: Record<string, unknown>[]) => {
  const [row] = rows;
  const isScalar = rows.length === 1 && Object.keys(row).join() === name;
  return isScalar ? row[name] : rows;
};

const requestCrm = async (
  context: Context,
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
  const database = await openDatabase(context);
  try {
    return await database.transaction(async (transaction) => {
      await transaction.query(
        `select set_config('request.jwt.claims', jsonb_build_object(
           'sub', id, 'role', 'authenticated', 'app_metadata', raw_app_meta_data
         )::text, true) from auth.users where id = $1`,
        [userId],
      );
      await transaction.exec("set local role authenticated");
      const { rows } = await transaction.query<Record<string, unknown>>(
        text,
        values,
      );
      return { status: 200, body: rpc ? toAnswerBody(name, rows) : rows };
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
const readSavedRows = async (context: Context, query: string) =>
  (await (await openDatabase(context)).query(query)).rows;

const resetApprovals = async (context: Context) => {
  await (await openDatabase(context)).exec(RESET);
};

const restrictContact = async (
  context: Context,
  contactId: number,
  reasonCode: string,
) => {
  await (
    await openDatabase(context)
  ).query(
    "insert into public.contact_restrictions (contact_id, source, reason_code) values ($1, 'manual', $2)",
    [contactId, reasonCode],
  );
};

const connectGoogleAccount = async (
  context: Context,
  userId: string,
): Promise<string> => {
  const { rows } = await (
    await openDatabase(context)
  ).query<{ account_id: string }>(
    `insert into public.crm_google_accounts
       (account_id, account_email, owner_sales_id, capabilities, status, connected_at)
     select encode(sha256(convert_to(email, 'UTF8')), 'hex'), email, id,
       array['https://www.googleapis.com/auth/gmail.send'], 'connected', now()
     from public.sales where user_id = $1
     returning account_id`,
    [userId],
  );
  return rows[0].account_id;
};

const resetHeldReplies = async (
  context: Context,
  replies: {
    sourceEventId: string;
    summary: string;
    subject?: string;
  }[],
) => {
  const database = await openDatabase(context);
  await database.exec(
    "delete from public.crm_match_queue; delete from public.crm_activity_events; delete from public.deals;",
  );
  for (const { sourceEventId, summary, subject = null } of replies) {
    await database.query(
      `insert into public.crm_match_queue (source, source_event_id, channel, direction, occurred_at, summary, subject)
       values ('gmail', $1, 'email', 'inbound', now() - interval '1 hour', $2, $3)`,
      [sourceEventId, summary, subject],
    );
  }
};

const holdMeeting = async (context: Context, summary: string) => {
  await (
    await openDatabase(context)
  ).query(
    `with item as (
       insert into public.crm_match_queue (source, source_event_id, channel, direction, occurred_at, summary, source_url)
       values ('google_calendar', 'meeting.series.account.version', 'meeting', 'outbound', now() - interval '2 hours', $1,
         'https://calendar.google.com/calendar/event?eid=c3ludGhldGlj')
       returning id
     )
     insert into crm_private.calendar_held_meetings (item_id, meeting_key, account_key, interest, guest_responses, participant_ids)
     select item.id, 'meeting', 'account', 'meeting_accepted', '[]', jsonb_build_array(
       jsonb_build_object('kind', 'contact', 'id', 3821, 'response', 'accepted'),
       jsonb_build_object('kind', 'sale', 'id', sale.id)
     )
     from item cross join public.sales as sale
     where sale.user_id = $2`,
    [summary, PREPARER],
  );
};

const resetCampaignSending = async (context: Context) => {
  await (
    await openDatabase(context)
  ).exec(`
    delete from public.crm_campaign_sending_settings;
    delete from public.crm_campaign_inbox_limits;
    insert into public.crm_google_accounts
      (account_id, account_email, owner_sales_id, capabilities, status, connected_at)
    select encode(sha256(convert_to(email, 'UTF8')), 'hex'), email, id,
      array['https://www.googleapis.com/auth/gmail.send'], 'connected', now()
    from public.sales where user_id = '${PREPARER}'
    on conflict do nothing;
  `);
};

export const approvalCommands = {
  requestCrm,
  readSavedRows,
  resetApprovals,
  restrictContact,
  connectGoogleAccount,
  resetHeldReplies,
  holdMeeting,
  resetCampaignSending,
};

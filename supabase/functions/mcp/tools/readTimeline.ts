import type { McpServer } from "npm:@modelcontextprotocol/server@2.3.1";
import { z } from "npm:zod@^4.3.6";
import { RefusedRequest } from "../crmCommands.ts";
import type { CrmTool } from "../registry.ts";
import type { RlsPostgres, SqlQuery } from "../rlsPostgres.ts";
import { logToolError, toolAnswer, toolError } from "../toolErrors.ts";
import { recordId } from "./findProspects.ts";

export interface TimelineEntry {
  id: number;
  actor_type: "human" | "agent" | "system";
  actor_id: string;
  actor_sales_id: number | null;
  source: string;
  channel: string;
  direction: "inbound" | "outbound";
  occurred_at: string;
  summary: string;
  subject: string | null;
  source_url: string | null;
  provider_id: number | null;
  organization_id: number | null;
  deal_id: number | null;
  outcome: string | null;
}

export interface Timeline {
  entries: TimelineEntry[];
  has_more: boolean;
}

const TIMELINE_SQL = `
  select
    id, actor_type, actor_id, actor_sales_id, source, channel, direction,
    to_char(occurred_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as occurred_at,
    summary, subject, source_url,
    contact_id as provider_id, company_id as organization_id, deal_id, outcome
  from public.crm_activity_events as event
  where ($1::bigint is null or contact_id = $1)
    and ($2::bigint is null or company_id = $2)
    and ($3::bigint is null or deal_id = $3)
    and ($4::bigint is null or (event.occurred_at, id) < (
      select earliest.occurred_at, earliest.id
      from public.crm_activity_events as earliest where earliest.id = $4
    ))
  order by event.occurred_at desc, id desc
  limit $5::int + 1`;

async function assertCursorExists(query: SqlQuery, id: number) {
  const rows = await query(
    "select id from public.crm_activity_events where id = $1",
    [id],
  );
  if (rows.length === 0) {
    throw new RefusedRequest(
      `before_id ${id} was deleted, or you cannot access it. Read again without before_id to restart paging.`,
    );
  }
}

const timelineSchema = z
  .strictObject({
    provider_id: recordId.optional().describe("CRM id of a provider (contact)"),
    organization_id: recordId
      .optional()
      .describe("CRM id of an organization (company)"),
    deal_id: recordId.optional().describe("CRM id of a deal"),
    before_id: recordId
      .optional()
      .describe(
        "id of the first entry of the previous answer, to read the entries before it",
      ),
    limit: z
      .number()
      .int()
      .min(1)
      .max(100)
      .default(50)
      .describe("Maximum number of entries to return"),
  })
  .refine(
    ({ provider_id, organization_id, deal_id }) =>
      [provider_id, organization_id, deal_id].some((id) => id !== undefined),
    "Provide at least one of provider_id, organization_id, deal_id",
  );

export const readTimeline: CrmTool<
  McpServer,
  { postgres: RlsPostgres; userId: string }
> = {
  name: "read_timeline",
  action: "read",
  register(server, { postgres, userId }) {
    server.registerTool(
      "read_timeline",
      {
        title: "Read Timeline",
        description:
          "Read the latest logged activity of a provider, an organization or a deal, oldest entry first. Entries match every id you pass. Each one tells who logged it (actor), where it came from (source), its channel, direction and time, and an email's subject. When has_more is true, earlier entries exist: pass the id of the first entry as before_id. An empty result means that no activity you can access matches.",
        inputSchema: timelineSchema,
        annotations: { readOnlyHint: true },
      },
      async ({ provider_id, organization_id, deal_id, before_id, limit }) => {
        // eslint-disable-next-line no-console
        console.log(`[MCP read_timeline] user=${userId} limit=${limit}`);
        try {
          const latest = await postgres.transaction(
            async (query) => {
              const page = (await query(TIMELINE_SQL, [
                provider_id ?? null,
                organization_id ?? null,
                deal_id ?? null,
                before_id ?? null,
                limit,
              ])) as TimelineEntry[];
              if (before_id !== undefined && page.length === 0) {
                await assertCursorExists(query, before_id);
              }
              return page;
            },
            { readOnly: true },
          );
          const timeline: Timeline = {
            entries: latest.slice(0, limit).reverse(),
            has_more: latest.length > limit,
          };
          return toolAnswer(timeline);
        } catch (error) {
          if (error instanceof RefusedRequest) {
            return toolError(`Error: ${error.message}`);
          }
          logToolError("read_timeline", userId, error);
          return toolError("Error: could not read the timeline. Try again.");
        }
      },
    );
  },
};

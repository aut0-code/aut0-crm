// aut0 CRM MCP server.
//
// Exposes typed CRM tools to AI assistants over the Model Context Protocol. No
// tool takes SQL. Each request passes three checks:
//
// 1. `withSupabase({ auth: "user" })` verifies the token against the project
//    JWKS.
// 2. `respondForMcpClaims` reads the caller's current membership and scopes, and
//    registry.ts registers only the tools those permit.
// 3. rlsPostgres.ts runs every statement as the caller, so RLS applies.

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import {
  createMcpHandler,
  McpServer,
} from "npm:@modelcontextprotocol/server@2.3.1";
import { pipeline } from "npm:@supabase/middleware@1.0.0";
import { withCors } from "npm:@supabase/middleware@1.0.0/cors";
import {
  withOAuthProtectedResource,
  withSupabase,
} from "npm:@supabase/server@1.9.1";
import pg from "npm:pg@8.23.1";
import { z } from "npm:zod@^4.3.6";
import { respondForMcpClaims } from "../_shared/authentication.ts";
import type { Principal } from "../_shared/principal.ts";
import {
  CATALOG_VERSION,
  registerCrmTools,
  SERVER_NAME,
  type CrmTool,
} from "./registry.ts";
import {
  createRlsPostgres,
  openLoginPool,
  type RlsPostgres,
  type SqlPool,
} from "./rlsPostgres.ts";
import { TASK_LIST_HTML, TASK_LIST_UI_URI } from "./taskListUi.ts";

const CRM_BASE_URL = (Deno.env.get("CRM_BASE_URL") ?? "").replace(/\/$/, "");

// pg returns int8 (ids, COUNT(*)) as strings. Return numbers instead, so the
// model can pass ids straight back to the tools that expect integers.
pg.types.setTypeParser(pg.types.builtins.INT8, Number);

async function openPool(): Promise<SqlPool> {
  const connectionString = Deno.env.get("SUPABASE_DB_URL");
  if (!connectionString) {
    throw new Error("SUPABASE_DB_URL is not set");
  }
  // Local Supabase names the database host supabase_db_<project>, which the
  // node:dns resolver used by pg rejects (underscores are not valid in DNS
  // labels). The same container also answers to `db`.
  const adminUrl = new URL(connectionString);
  if (adminUrl.hostname.includes("_")) {
    adminUrl.hostname = "db";
  }
  return openLoginPool(
    adminUrl,
    (url) => new pg.Pool({ connectionString: url.toString(), max: 4 }),
    (url) => new pg.Client({ connectionString: url.toString() }),
  );
}

// One pool per isolate, opened on first use so a database error fails the
// request, not the boot. A failed attempt is dropped: the next request retries.
let pool: Promise<SqlPool> | undefined;
function getPool(): Promise<SqlPool> {
  pool ??= openPool().catch((error) => {
    pool = undefined;
    throw error;
  });
  return pool;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// --- Tools ---

interface ToolContext {
  postgres: RlsPostgres;
  userId: string;
}

type McpTool = CrmTool<McpServer, ToolContext>;

function logToolError(tool: string, userId: string, error: unknown) {
  console.error(`[MCP ${tool}] user=${userId} failed: ${errorMessage(error)}`);
}

function toolError(text: string) {
  return { content: [{ type: "text" as const, text }], isError: true };
}

const taskSchema = z.object({
  id: z
    .number()
    .int()
    .describe("Task id — required for the mark-as-done action"),
  text: z.string().nullable().optional().describe("Task description"),
  type: z
    .string()
    .nullable()
    .optional()
    .describe("Task category/type (rendered as a pill)"),
  due_date: z.string().nullable().optional().describe("ISO date string"),
  done_date: z
    .string()
    .nullable()
    .optional()
    .describe("ISO timestamp if already done; null or omitted for pending"),
  contact_name: z
    .string()
    .nullable()
    .optional()
    .describe("Full name of the linked contact, if any"),
  contact_id: z
    .number()
    .int()
    .nullable()
    .optional()
    .describe(
      "Id of the linked contact — used to render the contact name as a link to the CRM contact page",
    ),
});

const listTasks: McpTool = {
  name: "list_tasks",
  action: "read",
  register(server, { postgres, userId }) {
    server.registerTool(
      "list_tasks",
      {
        title: "List Tasks",
        description:
          "List the CRM tasks the user can access, earliest due date first, with the linked contact's id and name. Returns pending tasks only unless include_done is true.",
        inputSchema: z.object({
          include_done: z
            .boolean()
            .default(false)
            .describe("Also return the tasks already done"),
          limit: z
            .number()
            .int()
            .min(1)
            .max(100)
            .default(50)
            .describe("Maximum number of tasks to return"),
        }),
        annotations: { readOnlyHint: true },
      },
      async ({ include_done, limit }) => {
        // eslint-disable-next-line no-console
        console.log(`[MCP list_tasks] user=${userId} limit=${limit}`);
        try {
          const tasks = await postgres.query(
            `
            SELECT
              t.id,
              t.text,
              t.type,
              t.due_date,
              t.done_date,
              t.contact_id,
              concat_ws(' ', c.first_name, c.last_name) AS contact_name
            FROM tasks t
            LEFT JOIN contacts c ON c.id = t.contact_id
            WHERE $1::boolean OR t.done_date IS NULL
            ORDER BY t.due_date NULLS LAST, t.id
            LIMIT $2::int
          `,
            [include_done, limit],
            { readOnly: true },
          );
          return {
            content: [{ type: "text" as const, text: JSON.stringify(tasks) }],
            structuredContent: { tasks },
          };
        } catch (error) {
          logToolError("list_tasks", userId, error);
          return toolError("Error: could not list tasks.");
        }
      },
    );
  },
};

const displayTaskList: McpTool = {
  name: "display_task_list",
  action: "read",
  register(server, { userId }) {
    server.registerTool(
      "display_task_list",
      {
        title: "Display Task List",
        description: `Render an array of task rows as an interactive UI (MCP App) where the user can mark each task as done.

This tool is presentational: it does not query the database. Fetch the rows with the list_tasks tool, then pass them here. Prefer this over replying with a bulleted list of tasks.

Each task should include at least: id (required, used for the mark-as-done action), text, type, due_date, done_date, and optionally contact_name + contact_id (the UI renders the name as a link to the CRM contact page when contact_id is provided).`,
        inputSchema: z.object({
          tasks: z
            .array(taskSchema)
            .describe("Array of task objects to render"),
        }),
        annotations: { readOnlyHint: true },
        _meta: {
          ui: {
            resourceUri: TASK_LIST_UI_URI,
            visibility: ["model"],
          },
        },
      },
      ({ tasks }) => {
        // eslint-disable-next-line no-console
        console.log(
          `[MCP display_task_list] user=${userId} count=${tasks.length}`,
        );
        // content carries the display text (used by Claude's guest HTML);
        // structuredContent carries the typed data (used by ChatGPT's Apps SDK
        // convention). Supplying both keeps the guest host-agnostic.
        return {
          content: [{ type: "text" as const, text: JSON.stringify(tasks) }],
          structuredContent: { tasks },
        };
      },
    );
  },
};

const completeTask: McpTool = {
  name: "complete_task",
  action: "edit",
  register(server, { postgres, userId }) {
    server.registerTool(
      "complete_task",
      {
        title: "Mark Task Done",
        description:
          "Mark a single task as done by id. Used by the task-list UI when the user clicks a task's checkmark, and also callable directly by the model.",
        inputSchema: z.object({
          id: z
            .number()
            .int()
            .positive()
            .describe("The id of the task to mark as done"),
        }),
        annotations: { idempotentHint: true },
        _meta: {
          ui: {
            visibility: ["model", "app"],
          },
        },
      },
      async ({ id }) => {
        // eslint-disable-next-line no-console
        console.log(`[MCP complete_task] user=${userId} id=${id}`);
        try {
          // RETURNING id distinguishes a successful update from an RLS-blocked
          // or non-existent row (both affect 0 rows without an error).
          const rows = await postgres.query(
            "UPDATE tasks SET done_date = NOW() WHERE id = $1 RETURNING id",
            [id],
          );
          if (rows.length === 0) {
            return toolError(
              `Error: task ${id} not found or permission denied.`,
            );
          }
          return {
            content: [
              { type: "text" as const, text: `Task ${id} marked as done.` },
            ],
          };
        } catch (error) {
          logToolError("complete_task", userId, error);
          return toolError(`Error: could not mark task ${id} as done.`);
        }
      },
    );
  },
};

const TOOLS = [listTasks, displayTaskList, completeTask];

// --- MCP Server Factory ---

function createMcpServer(principal: Principal, postgres: RlsPostgres) {
  const server = new McpServer(
    { name: SERVER_NAME, version: CATALOG_VERSION },
    {
      instructions:
        "Call tools/list to see the tools you may use. Generic SQL is not available.",
    },
  );
  registerCrmTools(server, TOOLS, principal, {
    postgres,
    userId: principal.userId,
  });

  // --- UI resource for the task-list MCP App ---

  // Inject the CRM base URL into the task-list guest HTML
  // so contact names can link back to the CRM
  const taskListHtml = TASK_LIST_HTML.replace(
    /__CRM_BASE_URL__/g,
    CRM_BASE_URL,
  );

  server.registerResource(
    "task-list-ui",
    TASK_LIST_UI_URI,
    {
      title: "Task List UI",
      description: "Interactive list of tasks with mark-as-done buttons.",
      mimeType: "text/html;profile=mcp-app",
    },
    async (uri: URL) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "text/html;profile=mcp-app",
          text: taskListHtml,
        },
      ],
    }),
  );

  return server;
}

// --- Request pipeline ---

// withOAuthProtectedResource serves the RFC 9728 metadata and adds the
// WWW-Authenticate challenge to 401s; withSupabase verifies the user's token
// against the project JWKS; respondForMcpClaims refuses revoked members and
// agents without crm:read; createRlsPostgres runs every query in a
// transaction scoped to the caller's claims and role (so RLS applies), with a
// pinned search_path, a statement timeout, and read-only mode for reads.
Deno.serve(
  pipeline(
    [
      // Browser-based MCP clients must read the WWW-Authenticate challenge
      // to start OAuth discovery, and it is not a CORS-safelisted header.
      withCors({
        exposedHeaders: [
          "WWW-Authenticate",
          "Mcp-Session-Id",
          "x-supabase-server-error",
        ],
      }),
      withOAuthProtectedResource(),
      withSupabase({ auth: "user" }),
    ],
    (req, { jwtClaims }) =>
      respondForMcpClaims(jwtClaims, "read", async (principal) => {
        let postgres: RlsPostgres;
        try {
          postgres = createRlsPostgres(await getPool(), jwtClaims ?? {});
        } catch (error) {
          console.error(
            `[MCP] cannot open database access: ${errorMessage(error)}`,
          );
          return new Response("Internal Server Error", { status: 500 });
        }
        // A fresh server per request: Edge Functions are stateless
        const handler = createMcpHandler(() =>
          createMcpServer(principal, postgres),
        );
        return handler.fetch(req);
      }),
  ),
);

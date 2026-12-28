// Runs the committed MCP Edge Function in this process, on a throwaway Postgres
// with the real migrations. The function's own code is loaded unchanged. This
// module only stands in for what Node cannot load or reach: the Deno globals,
// the npm:/jsr: packages, the network database and the Supabase token check.

import { registerHooks } from "node:module";
import type { PGlite } from "@electric-sql/pglite";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  createMembershipLookup,
  type Principal,
  type PrincipalAction,
  respondWithPrincipal,
} from "../../supabase/functions/_shared/principal.ts";
import { poolOf } from "../../supabase/functions/mcp/testDatabase.ts";

type Claims = Record<string, unknown>;
type Handler = (request: Request) => Promise<Response>;
type ClaimsHandler = (
  request: Request,
  context: { jwtClaims: Claims | null },
) => Promise<Response>;

export interface SourceEdit {
  file: string;
  from: string;
  to: string;
}

const FUNCTION_URL = new URL(
  "../../supabase/functions/mcp/index.ts",
  import.meta.url,
);
const REPLACED_IMPORTS =
  /^(jsr:@supabase\/functions-js|npm:(@modelcontextprotocol\/server|@supabase\/(middleware|server)|pg)@|\.\.\/_shared\/authentication\.ts$)/;
const FUNCTION_ENV: Record<string, string> = {
  SUPABASE_DB_URL: "postgres://postgres@127.0.0.1/postgres",
};

let database: PGlite;
let handler: Handler | undefined;

export async function claimsOf(userId: string): Promise<Claims | null> {
  const { rows } = await database.query<{ metadata: object }>(
    "select raw_app_meta_data as metadata from auth.users where id::text = $1",
    [userId],
  );
  return rows.length === 0
    ? null
    : { sub: userId, role: "authenticated", app_metadata: rows[0].metadata };
}

const findMembership = createMembershipLookup({
  async findSale(userId) {
    const { rows } = await database.query(
      "select id, user_id, administrator, disabled from public.sales where user_id = $1",
      [userId],
    );
    return (rows[0] ?? null) as never;
  },
  async findAuthUser(userId) {
    const { rows } = await database.query(
      "select raw_app_meta_data as app_metadata, banned_until, deleted_at from auth.users where id = $1",
      [userId],
    );
    return (rows[0] ?? null) as never;
  },
});

export { McpServer };

export const createMcpHandler = (createServer: () => McpServer) => ({
  async fetch(request: Request) {
    if (request.method !== "POST") return new Response(null, { status: 405 });
    const transport = new WebStandardStreamableHTTPServerTransport({
      enableJsonResponse: true,
    });
    await createServer().connect(transport);
    return transport.handleRequest(request);
  },
});

export const withCors = () => undefined;
export const withOAuthProtectedResource = () => undefined;
export const withSupabase = () => undefined;

export const pipeline =
  (_steps: unknown[], respond: ClaimsHandler): Handler =>
  async (request) => {
    const userIdAsToken =
      request.headers.get("authorization")?.replace("Bearer ", "") ?? "";
    return respond(request, { jwtClaims: await claimsOf(userIdAsToken) });
  };

export const respondForMcpClaims = (
  jwtClaims: Claims | null,
  action: PrincipalAction,
  handle: (principal: Principal) => Promise<Response>,
) =>
  respondWithPrincipal(
    jwtClaims ? { userId: String(jwtClaims.sub), client: "mcp" } : null,
    findMembership,
    action,
    handle,
  );

export default {
  types: { builtins: {}, setTypeParser: () => {} },
  Pool: class {
    connect = () => poolOf(database).connect();
  },
};

function editOnLoad({ file, from, to }: SourceEdit) {
  let isApplied = false;
  const url = new URL(file, FUNCTION_URL).href;
  registerHooks({
    load(requested, context, nextLoad) {
      const loaded = nextLoad(requested, context);
      if (requested !== url) return loaded;
      const source = String(loaded.source);
      if (source.split(from).length !== 2) {
        throw new Error(`Cannot edit ${file}: the expected code has changed`);
      }
      isApplied = true;
      return { ...loaded, source: source.replace(from, to) };
    },
  });
  return () => isApplied;
}

// One server per process, because the function keeps its pool in module state.
export async function startLocalServer(
  target: PGlite,
  edit?: SourceEdit,
): Promise<Handler> {
  if (handler) throw new Error("The local MCP server is already running");
  database = target;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (REPLACED_IMPORTS.test(specifier)) {
        return { url: import.meta.url, shortCircuit: true };
      }
      return nextResolve(
        specifier.startsWith("npm:zod@") ? "zod" : specifier,
        context,
      );
    },
  });
  const isEditApplied = edit ? editOnLoad(edit) : () => true;
  Object.assign(globalThis, {
    Deno: {
      env: { get: (name: string) => FUNCTION_ENV[name] },
      serve: (served: Handler) => {
        handler = served;
      },
    },
  });
  await import(FUNCTION_URL.href);
  if (!handler) throw new Error("The MCP function did not start");
  if (!isEditApplied()) {
    throw new Error(`${edit?.file} was loaded before it could be edited`);
  }
  return handler;
}

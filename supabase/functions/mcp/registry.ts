import type { Principal, PrincipalAction } from "../_shared/principal.ts";

export const SERVER_NAME = "aut0-crm";
export const CATALOG_VERSION = "2.0.0";

export const GENERIC_SQL_TOOL_NAMES: readonly string[] = [
  "query",
  "mutate",
  "get_schema",
  "execute_sql",
  "sql",
];

export type ToolAction = Exclude<PrincipalAction, "approve">;

export interface ToolRegistrar {
  registerTool(name: string, ...rest: never[]): unknown;
}

export interface CrmTool<Server extends ToolRegistrar, Context> {
  name: string;
  action: ToolAction;
  register(server: Pick<Server, "registerTool">, context: Context): void;
}

function assertValidCatalog(names: string[]) {
  for (const [index, name] of names.entries()) {
    if (GENERIC_SQL_TOOL_NAMES.includes(name)) {
      throw new Error(`Generic SQL tool "${name}" is not allowed`);
    }
    if (names.indexOf(name) !== index) {
      throw new Error(`Duplicate tool "${name}"`);
    }
  }
}

// The permission check covers `tool.name`, so a tool cannot register another.
function registrarFor<Server extends ToolRegistrar>(
  server: Server,
  toolName: string,
): Pick<Server, "registerTool"> {
  const registerTool = (name: string, ...rest: never[]) => {
    if (name !== toolName) {
      throw new Error(`Tool "${toolName}" cannot register "${name}"`);
    }
    return server.registerTool(name, ...rest);
  };
  return { registerTool } as Pick<Server, "registerTool">;
}

/** Registers the tools the principal may use and returns their names. */
export function registerCrmTools<Server extends ToolRegistrar, Context>(
  server: Server,
  tools: readonly CrmTool<Server, Context>[],
  { permissions }: Principal,
  context: Context,
): string[] {
  assertValidCatalog(tools.map(({ name }) => name));
  const permitted = tools.filter(({ action }) => permissions[action]);
  for (const tool of permitted) {
    tool.register(registrarFor(server, tool.name), context);
  }
  return permitted.map(({ name }) => name);
}

import type { Principal, PrincipalAction } from "../_shared/principal.ts";

export const SERVER_NAME = "aut0-crm";
export const CATALOG_VERSION = "2.6.0";

export const GENERIC_SQL_TOOL_NAMES: readonly string[] = [
  "query",
  "mutate",
  "get_schema",
  "execute_sql",
  "sql",
];

export const FORBIDDEN_OUTREACH_TOOL_NAMES: readonly string[] = [
  "approve_outreach",
  "reject_outreach",
  "decide_outreach",
  "decide_outreach_draft",
  "send_outreach",
  "send_email",
  "manage_approvers",
  "change_approvers",
];

export const FORBIDDEN_CAMPAIGN_TOOL_NAMES: readonly string[] = [
  "approve_campaign",
  "reject_campaign",
  "decide_campaign",
  "start_campaign",
  "resume_campaign",
  "send_campaign",
  "set_campaign_status",
  "set_campaign_inboxes",
  "change_campaign_inboxes",
  "update_campaign_inboxes",
  "set_sending_settings",
  "change_sending_settings",
  "update_campaign_settings",
  "save_campaign_settings",
  "save_campaign_sending",
];

export type ToolAction = Exclude<PrincipalAction, "approve">;

const TOOL_ACTIONS: readonly ToolAction[] = ["read", "edit"];

export interface ToolRegistrar {
  registerTool(name: string, ...rest: never[]): unknown;
}

export interface CrmTool<Server extends ToolRegistrar, Context> {
  name: string;
  action: ToolAction;
  register(server: Pick<Server, "registerTool">, context: Context): void;
}

function assertValidCatalog(
  tools: readonly { name: string; action: ToolAction }[],
) {
  const names = tools.map(({ name }) => name);
  for (const [index, { name, action }] of tools.entries()) {
    if (!TOOL_ACTIONS.includes(action)) {
      throw new Error(`Tool "${name}" cannot take the action "${action}"`);
    }
    if (FORBIDDEN_OUTREACH_TOOL_NAMES.includes(name)) {
      throw new Error(`Outreach authority tool "${name}" is not allowed`);
    }
    if (FORBIDDEN_CAMPAIGN_TOOL_NAMES.includes(name)) {
      throw new Error(`Campaign authority tool "${name}" is not allowed`);
    }
    if (GENERIC_SQL_TOOL_NAMES.includes(name)) {
      throw new Error(`Generic SQL tool "${name}" is not allowed`);
    }
    if (names.indexOf(name) !== index) {
      throw new Error(`Duplicate tool "${name}"`);
    }
  }
}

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

export function registerCrmTools<Server extends ToolRegistrar, Context>(
  server: Server,
  tools: readonly CrmTool<Server, Context>[],
  { permissions }: Principal,
  context: Context,
): string[] {
  assertValidCatalog(tools);
  const permitted = tools.filter(({ action }) => permissions[action]);
  for (const tool of permitted) {
    tool.register(registrarFor(server, tool.name), context);
  }
  return permitted.map(({ name }) => name);
}
